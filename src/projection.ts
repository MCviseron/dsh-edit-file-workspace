/**
 * Re-bind the persisted projection cache to a session header whose `cwd` changed.
 *
 * The cache binds every checkpoint to a lifecycle identity built from
 * `formatVersion`, `createdAt`, `cwd`, `isSeeded` and the inherited cut. A move
 * changes `cwd`, so the stored row stops matching and every listing surface
 * loses the projections it reads from it: the session title (blank row) and
 * `sessionListMetadata.lastPromptAt` (the list then falls back to `createdAt`,
 * i.e. the wrong timestamp). Nothing repairs that on its own — a listing is a
 * zero-I/O cache read — so the move has to re-checkpoint the new identity.
 */
import { headerOf, type StoredSessionHeader } from './persistence.ts'

export interface ProjectionCacheLike {
  /** 0.3.0 renamed the zero-I/O read; it returns the rows map itself. */
  checkpointRowsForHeader?(header: StoredSessionHeader, options?: { acceptLowerFormatVersion?: boolean }): Record<string, unknown> | undefined
  /** <=0.2.2 wrapped the same rows in `{ values }`. */
  cachedSnapshot?(header: StoredSessionHeader, keys?: readonly string[]): { values?: Record<string, unknown> } | undefined
  coldSnapshot?(header: StoredSessionHeader, inheritedEventCount: number, events: readonly unknown[]): unknown
  recordFor?(id: string, identity: unknown): { rows?: Record<string, unknown> } | undefined
  put?(id: string, identity: unknown, rows: Record<string, unknown>): Promise<void>
}

export interface SessionQueryLike {
  readSession?(id: string): Promise<{ session?: unknown; inheritedEventCount?: number; events?: unknown }>
}

export interface ProjectionHost {
  get(name: string): unknown
}

/** How the cache ended up bound to the moved header. */
export type ProjectionRebind = 'bound' | 'folded' | 'retagged' | 'unavailable' | 'failed'

/** The identity fields the cache binds a checkpoint to (see the projection cache's `identityOf`). */
function identityOf(header: StoredSessionHeader, inheritedEventCount: number): Record<string, unknown> {
  return {
    formatVersion: header.version,
    createdAt: header.createdAt,
    ...header.cwd === undefined ? {} : { cwd: header.cwd },
    isSeeded: header.isSeeded ?? false,
    inheritedEventCount,
  }
}

/**
 * Read the checkpoint rows bound to one header, across both cache shapes.
 *
 * 0.3.0 dropped `cachedSnapshot`/`coldSnapshot` and serves the same rows through
 * `checkpointRowsForHeader`; asking the new name first keeps titles working there,
 * and the old name keeps every 0.2.x build working.
 */
/**
 * Unwrap one stored row's value.
 *
 * `checkpointRowsForHeader` hands back the raw checkpoint cells
 * (`{ ver, seq, val }`); `cachedSnapshot` already decoded them. Reading `val`
 * when it is present makes both shapes produce the same values map, and a plain
 * value passes through unchanged.
 */
function rowValue(entry: unknown): unknown {
  if (entry !== null && typeof entry === 'object' && 'val' in entry) {
    return (entry as { val: unknown }).val
  }
  return entry
}

export function cachedProjectionRows(
  cache: ProjectionCacheLike,
  header: StoredSessionHeader,
): Record<string, unknown> | undefined {
  const raw = cache.checkpointRowsForHeader?.(header)
  if (raw !== undefined) {
    const decoded: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(raw)) decoded[key] = rowValue(entry)
    return decoded
  }
  return cache.cachedSnapshot?.(header)?.values
}

function isBound(cache: ProjectionCacheLike, header: StoredSessionHeader, inheritedEventCount: number): boolean {
  if (typeof cache.recordFor === 'function') {
    return cache.recordFor(header.id, identityOf(header, inheritedEventCount)) !== undefined
  }
  return cachedProjectionRows(cache, header) !== undefined
}

async function waitForBound(cache: ProjectionCacheLike, header: StoredSessionHeader, inheritedEventCount: number): Promise<boolean> {
  const deadline = Date.now() + 2500
  for (;;) {
    if (isBound(cache, header, inheritedEventCount)) return true
    if (Date.now() > deadline) return false
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * Bind the cache to `header`, preferring a fresh fold of the complete log (exact
 * title and timestamps) over re-tagging the previous checkpoint.
 *
 * @param host - context exposing `get`, so absent services read as `undefined`.
 * @param header - the stored header with its new `cwd`.
 * @param previous - the header as stored before the move (identity of the old row).
 */
export async function rebindProjectionCache(
  host: ProjectionHost,
  header: StoredSessionHeader,
  previous: StoredSessionHeader,
): Promise<ProjectionRebind> {
  const cache = host.get('sessionProjectionCache') as ProjectionCacheLike | undefined
  if (cache === undefined || cache === null) return 'unavailable'
  const inherited = typeof header.isSeeded === 'boolean' && header.isSeeded ? undefined : 0
  if (inherited !== undefined && isBound(cache, header, inherited)) return 'bound'

  // 0.3.0 removed `coldSnapshot`, so there the move re-tags the previous rows below
  // instead of folding the log again: same rows, one longer replay on next open.
  const query = host.get('sessionQuery') as SessionQueryLike | undefined
  if (typeof query?.readSession === 'function' && typeof cache.coldSnapshot === 'function') {
    try {
      const snapshot = await query.readSession(header.id)
      const loadedHeader = headerOf(snapshot.session) ?? header
      const cut = typeof snapshot.inheritedEventCount === 'number' ? snapshot.inheritedEventCount : 0
      const events = Array.isArray(snapshot.events) ? snapshot.events : undefined
      if (events !== undefined) {
        cache.coldSnapshot(loadedHeader, cut, events)
        if (await waitForBound(cache, loadedHeader, cut)) return 'folded'
      }
    } catch {
      // The log could not be re-read (unsupported format, torn tail): fall through.
    }
  }

  if (previous.isSeeded === true) return 'failed'
  if (typeof cache.recordFor === 'function' && typeof cache.put === 'function') {
    try {
      const stored = cache.recordFor(previous.id, identityOf(previous, 0))
      const rows = stored?.rows
      if (rows !== undefined) {
        await cache.put(header.id, identityOf(header, 0), rows)
        if (await waitForBound(cache, header, 0)) return 'retagged'
      }
    } catch {
      // A lost write only costs a longer replay the next time the session opens.
    }
  }

  return 'failed'
}

export interface RepairReport {
  /** Cold sessions inspected. */
  scanned: number
  /** Sessions whose checkpoint was rebuilt for their current identity. */
  repaired: number
  /** Sessions already bound (or seeded without a known cut). */
  alreadyBound: number
  /** Sessions whose log could not be re-read. */
  failed: number
}

/**
 * Re-bind every cold session whose projection cache no longer matches its header.
 *
 * A move that changed `cwd` without re-checkpointing (anything written before
 * 0.3.0) leaves the row permanently unbound: the listing then shows no title and
 * a `createdAt` timestamp until that session is opened once. This repairs those
 * rows in bulk through the same documented cold path, without touching any log
 * or moving anything: a stale row is fail-soft, so the worst case is a longer
 * replay the next time the session opens.
 */
export async function repairProjectionCaches(
  host: ProjectionHost,
  headers: readonly StoredSessionHeader[],
  concurrency = 4,
): Promise<RepairReport> {
  const report: RepairReport = { scanned: headers.length, repaired: 0, alreadyBound: 0, failed: 0 }
  const cache = host.get('sessionProjectionCache') as ProjectionCacheLike | undefined
  if (cache === undefined || cache === null) {
    report.failed = headers.length
    return report
  }
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const at = next++
      if (at >= headers.length) return
      const header = headers[at]
      if (header.isSeeded !== true && isBound(cache, header, 0)) {
        report.alreadyBound += 1
        continue
      }
      let outcome: ProjectionRebind = 'failed'
      try {
        outcome = await rebindProjectionCache(host, header, header)
      } catch {
        outcome = 'failed'
      }
      if (outcome === 'failed' || outcome === 'unavailable') report.failed += 1
      else report.repaired += 1
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, 8)) }, worker))
  return report
}

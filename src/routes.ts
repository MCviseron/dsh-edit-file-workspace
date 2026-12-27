import type { Context } from '@deepseek-ai/cordis'
import type { ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isLoopbackRequest } from './loopback.ts'
import { moveSessionArtifacts } from './move.ts'
import {
  findSnapshot,
  listHeaders,
  snapshotLocation,
  type SessionPersistenceLike,
  type StoredSessionHeader,
} from './persistence.ts'
import { detachLiveSession } from './live.ts'
import { moveSessionOwnership } from './ownership.ts'
import { warmSandboxRoot, type SandboxWarmReport } from './sandbox.ts'
import { cachedProjectionRows, rebindProjectionCache, repairProjectionCaches, type ProjectionRebind, type RepairReport } from './projection.ts'

export const EDIT_FILE_WORKSPACE_API = {
  describe: '/api/dsh-edit-file-workspace/describe',
  move: '/api/dsh-edit-file-workspace/move',
  selftest: '/api/dsh-edit-file-workspace/selftest',
  repair: '/api/dsh-edit-file-workspace/repair',
  sandboxProbe: '/api/dsh-edit-file-workspace/sandbox-probe',
} as const

const MAX_BODY_BYTES = 64 * 1024

interface WorkspaceSummary {
  workspaceId: string
  path: string
  title: string
  sessionIds: string[]
}

interface SessionSummary {
  sessionId: string
  title?: string
  cwd?: string
  workspaceId: string | null
  live: boolean
}

interface DescribeState {
  workspaces: WorkspaceSummary[]
  sessions: SessionSummary[]
  move?: { projection: ProjectionRebind; liveClosed?: boolean; sandbox?: SandboxWarmReport }
}

interface SandboxProbeReport {
  ok: boolean
  root: string
  mode: string
  enforcement?: string
  exitCode: number | null
  wrote: boolean
}

function runConfined(argv: string[], cwd: string): Promise<{ exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0] as string, argv.slice(1), { cwd: cwd, windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('沙箱探针超时'))
    }, 20000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ exitCode: code }) })
  })
}

/**
 * Prove one root is writable under the file sandbox, in this process.
 *
 * Resolves the policy the way a tool layer would — from a session whose cwd is `root` —
 * wraps a marker write through `sandbox.confine`, and reports whether the file appeared.
 * That exercises the same grant path a moved session hits on its next execution, so a
 * pass here means moving needs no restart to become writable.
 */
async function probeSandboxWrite(ctx: Context, body: Record<string, unknown>): Promise<SandboxProbeReport> {
  const anyCtx = ctx as any
  const root = typeof body.root === 'string' ? body.root.trim() : ''
  if (root === '') throw new Error('缺少 root')
  const sessionId = typeof body.sessionId === 'string' && body.sessionId !== ''
    ? body.sessionId
    : 'dsh-edit-file-workspace-probe'
  const policyService = anyCtx.get?.('sandboxPolicy')
  if (policyService === undefined || typeof policyService.resolve !== 'function') throw new Error('sandboxPolicy 服务不可用')
  const sandbox = anyCtx.get?.('sandbox')
  if (sandbox === undefined || typeof sandbox.confine !== 'function') throw new Error('sandbox 服务不可用')
  const policy = policyService.resolve({ session: { id: sessionId, header: { cwd: root } }, mode: 'workspace-write' })
  const marker = '.dsh-sandbox-probe-' + Date.now().toString(36) + '.txt'
  const confined = await sandbox.confine(['cmd', '/d', '/s', '/c', 'echo probe> ' + marker], policy)
  const { exitCode } = await runConfined(confined.argv, root)
  const wrote = existsSync(join(root, marker))
  if (wrote) rmSync(join(root, marker), { force: true })
  return {
    ok: wrote && exitCode === 0,
    root: root,
    mode: policy.mode,
    enforcement: confined.enforcement,
    exitCode: exitCode,
    wrote: wrote,
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  res.end(JSON.stringify(body))
}

async function readJsonBody(req: Parameters<WebRoute['handler']>[0]): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function titleOf(block: { values?: Record<string, unknown> } | undefined): string | undefined {
  const title = block?.values?.title
  return typeof title === 'string' && title.trim() !== '' ? title : undefined
}

function liveTitle(ctx: Context, session: unknown): string | undefined {
  const projections = (ctx as any).get?.('sessionProjections')
  if (projections === undefined) return undefined
  try {
    return titleOf(projections.snapshot?.(session))
  } catch {
    return undefined
  }
}

function storedTitle(ctx: Context, header: StoredSessionHeader): string | undefined {
  const cache = (ctx as any).get?.('sessionProjectionCache')
  if (cache === undefined) return undefined
  try {
    return titleOf(cachedProjectionRows(cache, header))
  } catch {
    return undefined
  }
}

async function describeState(ctx: Context, move?: { projection: ProjectionRebind; liveClosed?: boolean; sandbox?: SandboxWarmReport }): Promise<DescribeState> {
  const anyCtx = ctx as any
  const registry = anyCtx.workspaceRegistry
  const persistence = anyCtx.sessionPersistence as SessionPersistenceLike
  const sessions = anyCtx.sessions

  const workspaces: WorkspaceSummary[] = registry.list().map((workspace: any) => ({
    workspaceId: String(workspace.id),
    path: workspace.path,
    title: workspace.title,
    sessionIds: [...workspace.sessionIds].map(String),
  }))

  const seen = new Set<string>()
  const items: SessionSummary[] = []

  for (const session of sessions.list()) {
    const id = String(session.id)
    seen.add(id)
    const workspace = workspaces.find(candidate => candidate.sessionIds.includes(id))
    items.push({
      sessionId: id,
      title: liveTitle(ctx, session),
      cwd: session.header.cwd,
      workspaceId: workspace === undefined ? null : workspace.workspaceId,
      live: true,
    })
  }

  for (const header of await listHeaders(persistence)) {
    if (seen.has(header.id)) continue
    seen.add(header.id)
    const workspace = workspaces.find(candidate => candidate.sessionIds.includes(header.id))
    items.push({
      sessionId: header.id,
      title: storedTitle(ctx, header),
      cwd: header.cwd,
      workspaceId: workspace === undefined ? null : workspace.workspaceId,
      live: false,
    })
  }

  items.sort((left, right) => {
    const a = left.title ?? left.sessionId
    const b = right.title ?? right.sessionId
    return a.localeCompare(b)
  })

  return move === undefined ? { workspaces, sessions: items } : { workspaces, sessions: items, move }
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

function samePath(left: string, right: string): boolean {
  if (left === right) return true
  return process.platform === 'win32' && left.toLowerCase() === right.toLowerCase()
}

async function reindexHeader(registry: any, header: StoredSessionHeader): Promise<void> {
  if (typeof registry.indexHeader === 'function') {
    await registry.indexHeader(header)
    return
  }
  if (typeof registry.indexHeaders === 'function') {
    await registry.indexHeaders([header])
    return
  }
  throw new Error('当前 DSH 版本的 workspaceRegistry 不提供头索引更新，无法移动会话')
}

/**
 * Move one session's artifacts, retrying only the transient refusals a just-closed
 * writer can leave behind (Windows keeps the directory busy for a moment).
 *
 * `moveSessionArtifacts` rejects before touching anything unless the failure is its own
 * first rename, so a retry can never continue a half-relocated session.
 */
async function moveArtifactsWithRetry(
  persistence: SessionPersistenceLike,
  oldHeader: StoredSessionHeader,
  newHeader: StoredSessionHeader,
  location: string | undefined,
): Promise<void> {
  const delays = [0, 120, 250, 400]
  let lastError: unknown
  for (const delay of delays) {
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    try {
      moveSessionArtifacts(persistence, oldHeader, newHeader, location)
      return
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') throw error
      lastError = error
    }
  }
  throw lastError
}

async function moveSession(ctx: Context, body: Record<string, unknown>): Promise<DescribeState> {
  const anyCtx = ctx as any
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
  if (sessionId === '') throw new Error('缺少 sessionId')

  const sessions = anyCtx.sessions
  // A live session is not refused: it is handed back to the host first (see src/live.ts),
  // because its log stays open until the host dispatches `session/disposed`.
  const live = sessions.get(sessionId) !== undefined

  const registry = anyCtx.workspaceRegistry
  const persistence = anyCtx.sessionPersistence as SessionPersistenceLike

  const stored = await findSnapshot(persistence, sessionId)
  if (stored === undefined) throw new Error('未找到该会话')
  const oldHeader = stored.header
  if (oldHeader.cwd === undefined) throw new Error('该会话没有 cwd，无法移动')

  const oldWorkspace = registry.list().find((workspace: any) => [...workspace.sessionIds].map(String).includes(sessionId))
  const rawWorkspaceId = body.workspaceId
  const rawPath = typeof body.path === 'string' ? body.path.trim() : ''
  const wantsUngrouped = rawPath === '' && (rawWorkspaceId === null || rawWorkspaceId === undefined || rawWorkspaceId === '')

  if (wantsUngrouped) {
    if (oldWorkspace !== undefined) await oldWorkspace.detachSession(sessionId)
    return describeState(ctx)
  }

  let targetPath: string
  let targetWorkspace: any
  if (rawPath !== '') {
    targetPath = await realpath(rawPath)
  } else {
    targetWorkspace = registry.get(String(rawWorkspaceId))
    if (targetWorkspace === undefined) throw new Error('目标工作区不存在')
    targetPath = targetWorkspace.path
  }

  let projection: ProjectionRebind | undefined
  let sandbox: SandboxWarmReport | undefined
  let liveClosed = false
  if (!samePath(targetPath, await canonicalPath(oldHeader.cwd))) {
    if (live) liveClosed = await detachLiveSession(anyCtx as { get(name: string): unknown }, sessionId)
    const newHeader: StoredSessionHeader = { ...oldHeader, cwd: targetPath }
    try {
      await moveArtifactsWithRetry(persistence, oldHeader, newHeader, stored.location)
      await reindexHeader(registry, newHeader)
      projection = await rebindProjectionCache(anyCtx as { get(name: string): unknown }, newHeader, oldHeader)
      // The policy's workspace root is the live Session's cwd and the sandbox grants its ACE
      // lazily, so point both at the directory the session just moved to.
      sandbox = warmSandboxRoot(anyCtx as { get(name: string): unknown }, sessionId, oldHeader.cwd, targetPath)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(liveClosed ? detail + '（已为该会话关闭页签，请重新打开）' : detail)
    }
  }

  if (targetWorkspace === undefined) targetWorkspace = await registry.resolveByPath(targetPath)
  if (targetWorkspace === undefined) targetWorkspace = await registry.create(targetPath, basename(targetPath))

  // Detach first: 0.4.0's attachSession throws WorkspaceSessionOwnedError while
  // another workspace still accounts the session. moveSessionOwnership re-attaches
  // to the old owner if the new attach fails, so a failed move is not an orphan.
  const previousOwner = oldWorkspace !== undefined && String(oldWorkspace.id) !== String(targetWorkspace.id)
    ? oldWorkspace
    : undefined
  await moveSessionOwnership(sessionId, previousOwner, targetWorkspace)

  return describeState(
    ctx,
    projection === undefined && sandbox === undefined
      ? undefined
      : { projection: projection ?? 'bound', liveClosed: liveClosed, ...sandbox === undefined ? {} : { sandbox } },
  )
}

/**
 * Read-only health report: proves the persistence shapes this build normalizes
 * and whether the projection cache is bound to every listed session (a binding
 * miss is exactly what made a moved session lose its title and timestamp).
 */
async function selfTest(ctx: Context): Promise<Record<string, unknown>> {
  const anyCtx = ctx as any
  const persistence = anyCtx.sessionPersistence as SessionPersistenceLike
  const raw = await persistence.list()
  const headers = await listHeaders(persistence)
  const sessions = anyCtx.sessions.list()
  const liveIds = new Set(sessions.map((session: any) => String(session.id)))

  const cache = anyCtx.get?.('sessionProjectionCache')
  let titled = 0
  let bound = 0
  let unbound = 0
  for (const header of headers) {
    if (storedTitle(ctx, header) !== undefined) titled += 1
    if (cache?.recordFor === undefined) continue
    try {
      const identity = { formatVersion: header.version, createdAt: header.createdAt, ...header.cwd === undefined ? {} : { cwd: header.cwd }, isSeeded: header.isSeeded ?? false, inheritedEventCount: 0 }
      if (header.isSeeded === true) continue
      if (cache.recordFor(header.id, identity) !== undefined) bound += 1
      else unbound += 1
    } catch {
      unbound += 1
    }
  }

  // Which artifact-location mechanism this build offers: the snapshot's own
  // `location` (0.2.2+) and/or the backend's `locate`. The move prefers the
  // former and falls back to the latter, so this is the health signal for it.
  const probe = headers.length === 0 ? undefined : await findSnapshot(persistence, headers[0].id)
  const artifacts = {
    locationFromSnapshot: probe?.location !== undefined || raw.some(snapshot => snapshotLocation(snapshot) !== undefined),
    locate: typeof persistence.locate === 'function',
  }

  return {
    persistence: {
      listed: raw.length,
      normalized: headers.length,
      unreadable: raw.length - headers.length,
    },
    artifacts,
    sessions: {
      live: sessions.length,
      cold: headers.filter(header => !liveIds.has(header.id)).length,
      titled,
      titleMissing: headers.length - titled,
      projectionBound: bound,
      projectionUnbound: unbound,
    },
    workspaces: anyCtx.workspaceRegistry.list().length,
    services: {
      sessionQuery: anyCtx.get?.('sessionQuery') !== undefined,
      sessionProjectionCache: cache !== undefined,
      sessionProjections: anyCtx.get?.('sessionProjections') !== undefined,
    },
  }
}

/**
 * Re-bind the metadata checkpoint of every cold session whose header moved
 * without its cache row (the damage an earlier plugin build left behind).
 * Live sessions are skipped: their projections are computed live.
 */
async function repairColdProjections(ctx: Context): Promise<RepairReport> {
  const anyCtx = ctx as any
  const persistence = anyCtx.sessionPersistence as SessionPersistenceLike
  const live = new Set(anyCtx.sessions.list().map((session: any) => String(session.id)))
  const cold = (await listHeaders(persistence)).filter(header => !live.has(header.id))
  return await repairProjectionCaches(anyCtx as { get(name: string): unknown }, cold)
}
export function makeEditFileWorkspaceRoutes(ctx: Context): WebRoute[] {
  const describe: WebRoute = {
    kind: 'exact',
    path: EDIT_FILE_WORKSPACE_API.describe,
    handler: async (req, res): Promise<void> => {
      if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' })
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: 'forbidden' })
      try {
        json(res, 200, { ok: true, value: await describeState(ctx) })
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const move: WebRoute = {
    kind: 'exact',
    path: EDIT_FILE_WORKSPACE_API.move,
    handler: async (req, res): Promise<void> => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' })
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: 'forbidden' })
      const body = await readJsonBody(req)
      if (body === undefined || typeof body !== 'object' || body === null) {
        return json(res, 400, { ok: false, error: 'unreadable JSON body' })
      }
      try {
        json(res, 200, { ok: true, value: await moveSession(ctx, body as Record<string, unknown>) })
      } catch (error) {
        json(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const selftest: WebRoute = {
    kind: 'exact',
    path: EDIT_FILE_WORKSPACE_API.selftest,
    handler: async (req, res): Promise<void> => {
      if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' })
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: 'forbidden' })
      try {
        json(res, 200, { ok: true, value: await selfTest(ctx) })
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const repair: WebRoute = {
    kind: 'exact',
    path: EDIT_FILE_WORKSPACE_API.repair,
    handler: async (req, res): Promise<void> => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' })
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: 'forbidden' })
      try {
        json(res, 200, { ok: true, value: await repairColdProjections(ctx) })
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const sandboxProbe: WebRoute = {
    kind: 'exact',
    path: EDIT_FILE_WORKSPACE_API.sandboxProbe,
    handler: async (req, res): Promise<void> => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method-not-allowed' })
      if (!isLoopbackRequest(req)) return json(res, 403, { ok: false, error: 'forbidden' })
      const body = await readJsonBody(req)
      if (body === undefined || typeof body !== 'object' || body === null) {
        return json(res, 400, { ok: false, error: 'unreadable JSON body' })
      }
      try {
        json(res, 200, { ok: true, value: await probeSandboxWrite(ctx, body as Record<string, unknown>) })
      } catch (error) {
        json(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  return [describe, move, selftest, repair, sandboxProbe]
}

/**
 * Hand a live session back to the host so its log can be moved.
 *
 * A session that is still attached keeps its artifact open: the JSONL backend holds a
 * write handle plus a kernel lease, and only closes them when the host dispatches
 * `session/disposed`. `ctx.sessions` exposes no `close`/`dispose`, but `enter()` hands
 * its single-shot detach capability to `SessionStore`, which is reachable as
 * `liveEntryFor` + `detachEntered`. Detaching through it makes the backend drain, flush
 * and release the lease before we touch the file.
 *
 * Both entry points are internal, so every step is capability-probed: on a build that
 * renames or removes them this refuses instead of moving a file out from under a writer.
 */

export interface LiveSessionsLike {
  get(id: string): unknown
  liveEntryFor?(session: unknown): unknown
  detachEntered?(entry: unknown): void
}

export interface AgentsLike {
  get(id: string): { status?: string } | undefined
}

export interface ServiceHost {
  get(name: string): unknown
}

/**
 * Detach one live session so its artifact becomes cold.
 *
 * @param host - context exposing `get`, so absent services read as `undefined`.
 * @param sessionId - the session to hand back to the host.
 * @returns `true` when a live session was detached, `false` when it was already cold.
 */
export async function detachLiveSession(host: ServiceHost, sessionId: string): Promise<boolean> {
  const sessions = host.get('sessions') as LiveSessionsLike | undefined
  if (sessions === undefined || sessions === null) return false
  const session = sessions.get(sessionId)
  if (session === undefined) return false

  // Guard 1: never pull the rug from under a running turn.
  const agents = host.get('agents') as AgentsLike | undefined
  if (agents?.get(sessionId)?.status === 'running') {
    throw new Error('该会话正在执行回合，无法移动。请等这一轮结束后重试。')
  }

  // Guard 2: refuse on a build that no longer offers the internal detach pair.
  // 0.3.0 removed both (`liveEntry`/`detach` vanish from the package), so there is
  // no safe way to release the log handle: say so instead of moving a file a live
  // writer still holds.
  if (typeof sessions.liveEntryFor !== 'function' || typeof sessions.detachEntered !== 'function') {
    throw new Error('当前 DSH 版本不提供安全关闭会话的接口，无法移动正在使用的会话。请先关闭该会话页签再重试。')
  }

  const entry = sessions.liveEntryFor(session)
  sessions.detachEntered(entry)

  // Guard 3: wait until the store really dropped it. `detachEntered` deletes synchronously;
  // the poll only covers a host that defers the removal.
  const deadline = Date.now() + 2000
  while (sessions.get(sessionId) !== undefined) {
    if (Date.now() > deadline) throw new Error('关闭会话超时：宿主仍持有该会话，已中止移动。')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return true
}

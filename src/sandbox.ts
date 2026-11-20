/**
 * Re-point the Windows sandbox at the directory a session just moved to.
 *
 * The file policy's `workspaceRoot` is the live Session's `header.cwd`
 * (`sandboxPolicy.resolve` -> `sessionWorkspaceRoot`), and `sandbox-local` grants the
 * workspace-root ACE lazily on the first execution and caches it in `workspaceGrants`
 * keyed by root. A session that moved therefore keeps a policy pointing at the old root,
 * while only the old root carries the ACE - the first write afterwards fails in the
 * grant step. Warming the new root during the move turns that late, confusing failure
 * into either a success or an error raised while the user is still looking at the move.
 *
 * Every step is capability-probed: off Windows, or on a provider without the internal
 * grant helpers, this reports `skipped` instead of guessing.
 */

export interface AclCapability {
  dir: string
  writeSid: string
  grant: { dispose(): void }
}

export interface AclProviderLike {
  materializeAclGrant?: (sessionId: string, workspaceRoot: string) => unknown
  tempCapabilities?: Map<string, AclCapability>
  removeTempDir?: (dir: string) => void
}

export interface SandboxWarmReport {
  granted: 'granted' | 'skipped' | 'failed'
  detail?: string
}

function capabilityKey(sessionId: string, root: string): string {
  return JSON.stringify([sessionId, root])
}

/**
 * Drop the revocable private-temp grant the moved session still holds for the old root.
 *
 * The standing workspace ACE is deliberately left alone: it is documented as the
 * cross-session reuse cache and revoking it would slow every other session down.
 */
function releaseStaleCapability(provider: AclProviderLike, sessionId: string, oldRoot: string | undefined): void {
  if (oldRoot === undefined || provider.tempCapabilities === undefined) return
  const key = capabilityKey(sessionId, oldRoot)
  const capability = provider.tempCapabilities.get(key)
  if (capability === undefined) return
  provider.tempCapabilities.delete(key)
  try {
    capability.grant.dispose()
  } catch {
    // A leaked ACL grant is not worth aborting a completed move over.
  }
  try {
    provider.removeTempDir?.(capability.dir)
  } catch {
    // Same: temp hygiene is best-effort.
  }
}

/**
 * Warm the sandbox for a session's new root and release its old-root capability.
 *
 * @param host - context exposing `get`.
 * @param sessionId - the session that moved.
 * @param oldRoot - the workspace root it left, so its private-temp grant can be released.
 * @param newRoot - the workspace root it now belongs to.
 */
export function warmSandboxRoot(
  host: { get(name: string): unknown },
  sessionId: string,
  oldRoot: string | undefined,
  newRoot: string,
): SandboxWarmReport {
  const provider = host.get('sandbox') as AclProviderLike | undefined
  if (provider === undefined || provider === null || typeof provider.materializeAclGrant !== 'function') {
    return { granted: 'skipped', detail: '当前沙箱提供方不暴露 ACL 授权入口' }
  }
  releaseStaleCapability(provider, sessionId, oldRoot)
  try {
    provider.materializeAclGrant(sessionId, newRoot)
    return { granted: 'granted' }
  } catch (error) {
    return { granted: 'failed', detail: error instanceof Error ? error.message : String(error) }
  }
}

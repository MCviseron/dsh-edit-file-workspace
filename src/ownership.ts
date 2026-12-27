/**
 * Hand a session from one workspace to another.
 *
 * DSH 0.4.0's `attachSession` refuses a session that another workspace still
 * accounts: it throws `WorkspaceSessionOwnedError` (code `WORKSPACE_SESSION_OWNED`).
 * So the old owner has to let go first; if the new attach then fails, the session
 * is put back where it was instead of being left ungrouped.
 *
 * The order also works on 0.2.x/0.3.x, where attach never checked ownership.
 */

export interface WorkspaceOwner {
  attachSession(sessionId: string): Promise<void>
  detachSession(sessionId: string): Promise<void>
}

/**
 * @param sessionId - the session changing hands.
 * @param oldWorkspace - its current owner, or `undefined` when it has none or the target is the same.
 * @param targetWorkspace - the workspace that should own it.
 */
export async function moveSessionOwnership(
  sessionId: string,
  oldWorkspace: WorkspaceOwner | undefined,
  targetWorkspace: WorkspaceOwner,
): Promise<void> {
  if (oldWorkspace !== undefined) await oldWorkspace.detachSession(sessionId)
  try {
    await targetWorkspace.attachSession(sessionId)
  } catch (error) {
    if (oldWorkspace !== undefined) {
      try {
        await oldWorkspace.attachSession(sessionId)
      } catch {
        // A failed rollback must not hide why the move failed.
      }
    }
    throw error
  }
}

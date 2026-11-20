import { useEffect, useState, type CSSProperties } from 'react'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

export interface WorkspaceView {
  workspaceId: string
  path: string
  title: string
  sessionIds: string[]
}

export interface SessionView {
  sessionId: string
  title?: string
  cwd?: string
  workspaceId: string | null
  live: boolean
}

/** How the host re-bound the projection cache after the move. */
export type ProjectionRebind = 'bound' | 'folded' | 'retagged' | 'unavailable' | 'failed'

export interface MoveReport {
  projection: ProjectionRebind
  /** True when the session was live and the host closed it so the log could move. */
  liveClosed?: boolean
  /** Whether the new workspace root was authorised for the file sandbox. */
  sandbox?: { granted: 'granted' | 'skipped' | 'failed'; detail?: string }
}

/** Counts from a metadata-cache repair run. */
export interface RepairReport {
  scanned: number
  repaired: number
  alreadyBound: number
  failed: number
}

export interface EditFileWorkspaceCardState {
  status: 'loading' | 'ready' | 'unavailable'
  workspaces: WorkspaceView[]
  sessions: SessionView[]
  notice?: { kind: 'ok' | 'error'; text: string }
  move?: MoveReport
  repair?: RepairReport
}

/** Whether the caller still needs a full page reload to show the new grouping. */
export type MoveOutcome = 'refreshed' | 'reload'

export interface EditFileWorkspaceCardFace {
  hooks: {
    editFileWorkspaceCard: SnapshotStore<EditFileWorkspaceCardState>
  }
  refresh(): Promise<void>
  move(sessionId: string, workspaceId: string | null): Promise<MoveOutcome>
  repair(): Promise<void>
}

/** Busy sentinel for the toolbar's repair action (rows use session ids). */
const REPAIR_KEY = '__repair__'

const API = {
  describe: '/api/dsh-edit-file-workspace/describe',
  move: '/api/dsh-edit-file-workspace/move',
  repair: '/api/dsh-edit-file-workspace/repair',
} as const

interface DescribeBody {
  ok?: boolean
  value?: { workspaces: WorkspaceView[]; sessions: SessionView[]; move?: MoveReport }
  error?: string
}

interface RepairBody {
  ok?: boolean
  value?: RepairReport
  error?: string
}

/** Minimal view of the client context: only the Session list service is used. */
export interface ClientHost {
  get?(name: string): unknown
}

export class EditFileWorkspaceCardController {
  private readonly store = createSnapshotStore<EditFileWorkspaceCardState>({ status: 'loading', workspaces: [], sessions: [] })

  constructor(private readonly host?: ClientHost) {
    void this.refresh()
  }

  async refresh(): Promise<void> {
    try {
      const response = await fetch(API.describe, { method: 'POST' })
      const body = await response.json() as DescribeBody
      if (body.ok !== true || body.value === undefined) throw new Error(body.error ?? 'describe failed')
      this.store.set({
        ...this.store.getSnapshot(),
        status: 'ready',
        workspaces: body.value.workspaces,
        sessions: body.value.sessions,
      })
    } catch {
      this.store.set({ status: 'unavailable', workspaces: [], sessions: [] })
    }
  }

  /**
   * Ask the DSH Session list to re-pull its baseline so the sidebar shows the
   * new grouping (and the re-bound title/time) without a page reload.
   */
  private async refreshSessionList(): Promise<boolean> {
    const sessions = this.host?.get?.('sessions') as { refresh?: () => Promise<unknown> } | undefined
    if (typeof sessions?.refresh !== 'function') return false
    try {
      await sessions.refresh()
      return true
    } catch {
      return false
    }
  }

  async move(sessionId: string, workspaceId: string | null): Promise<MoveOutcome> {
    try {
      const response = await fetch(API.move, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, workspaceId }),
      })
      const body = await response.json() as DescribeBody
      if (body.ok !== true || body.value === undefined) throw new Error(body.error ?? 'move failed')
      this.store.set({
        status: 'ready',
        workspaces: body.value.workspaces,
        sessions: body.value.sessions,
        notice: { kind: 'ok', text: 'ok' },
        move: body.value.move,
      })
      return await this.refreshSessionList() ? 'refreshed' : 'reload'
    } catch (error) {
      this.store.update((draft) => {
        draft.notice = { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      })
      await this.refresh().catch(() => {})
      return 'refreshed'
    }
  }

  /**
   * Re-bind every cold session whose metadata cache no longer matches its header
   * (sessions moved by a build that did not re-checkpoint them). Logs are never
   * touched: only the derived cache row is rebuilt.
   */
  async repair(): Promise<void> {
    try {
      const response = await fetch(API.repair, { method: 'POST' })
      const body = await response.json() as RepairBody
      if (body.ok !== true || body.value === undefined) throw new Error(body.error ?? 'repair failed')
      this.store.update((draft) => {
        draft.repair = body.value
        draft.notice = undefined
      })
      await this.refresh()
      await this.refreshSessionList()
    } catch (error) {
      this.store.update((draft) => {
        draft.notice = { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      })
    }
  }

  inject(): EditFileWorkspaceCardFace {
    return {
      hooks: { editFileWorkspaceCard: this.store },
      refresh: async () => { await this.refresh() },
      move: async (sessionId, workspaceId) => this.move(sessionId, workspaceId),
      repair: async () => { await this.repair() },
    }
  }

  dispose(): void {}
}

export type EditFileWorkspaceCardProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'dsh-edit-file-workspace'>
  & InjectFace<EditFileWorkspaceCardFace>

const SURFACE: CSSProperties = {
  borderRadius: 12,
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 12,
  padding: '16px 16px 12px',
}

const titleStyle: CSSProperties = {
  margin: 0,
  fontSize: 15,
  fontWeight: 600,
  lineHeight: 1.4,
  color: 'var(--dsw-alias-label-primary)',
}

const descriptionStyle: CSSProperties = {
  margin: '4px 0 0',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
  lineHeight: 1.5,
}

const statsStyle: CSSProperties = {
  display: 'flex',
  gap: 10,
  flex: '0 0 auto',
  paddingTop: 2,
  fontSize: 12,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}

const bodyStyle: CSSProperties = { padding: '0 16px 14px' }

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  paddingBottom: 8,
}

const inputStyle: CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
  height: 32,
  padding: '0 10px',
  boxSizing: 'border-box',
  fontSize: 12.5,
  font: 'inherit',
  color: 'var(--dsw-alias-label-primary)',
  background: 'var(--dsw-alias-bg-layer-3)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 8,
}

const buttonStyle: CSSProperties = {
  flex: '0 0 auto',
  height: 32,
  padding: '0 12px',
  whiteSpace: 'nowrap',
  appearance: 'none',
  fontSize: 12.5,
  font: 'inherit',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const listStyle: CSSProperties = {
  maxHeight: 400,
  overflowY: 'auto',
  overscrollBehavior: 'contain',
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '8px 0',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
}

const rowMainStyle: CSSProperties = { flex: '1 1 auto', minWidth: 0 }

const rowTitleStyle: CSSProperties = {
  fontSize: 13,
  lineHeight: 1.45,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const rowMetaStyle: CSSProperties = {
  fontSize: 11.5,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const selectStyle: CSSProperties = {
  flex: '0 0 auto',
  width: 170,
  maxWidth: '48%',
  minWidth: 0,
  height: 30,
  padding: '0 6px',
  boxSizing: 'border-box',
  fontSize: 12.5,
  font: 'inherit',
  color: 'var(--dsw-alias-label-primary)',
  background: 'var(--dsw-alias-bg-layer-3)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 8,
}

const footerStyle: CSSProperties = {
  margin: '10px 0 0',
  fontSize: 12,
  lineHeight: 1.5,
}

export function EditFileWorkspaceCard(props: EditFileWorkspaceCardProps) {
  const { t } = props
  const state = props.useEditFileWorkspaceCard(snapshot => snapshot)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    void props.refresh()
  }, [])

  if (state.status === 'loading') return null
  if (state.status === 'unavailable') {
    return (
      <div style={SURFACE}>
        <header style={headerStyle}>
          <div>
            <h3 style={titleStyle}>{t('settings.title')}</h3>
            <p style={descriptionStyle}>{t('settings.unavailable')}</p>
          </div>
        </header>
      </div>
    )
  }

  const needle = filter.trim().toLowerCase()
  const sessions = state.sessions.filter((session) => {
    if (needle === '') return true
    const title = session.title ?? ''
    const id = session.sessionId ?? ''
    const cwd = session.cwd ?? ''
    return title.toLowerCase().includes(needle) || id.toLowerCase().includes(needle) || cwd.toLowerCase().includes(needle)
  })
  const grouped = state.sessions.filter(session => session.workspaceId !== null).length

  const projection = state.move?.projection
  const noticeText = state.notice?.kind === 'ok'
    ? t('settings.moved')
      + (projection === undefined || projection === 'bound' || projection === 'folded'
        ? ''
        : ' · ' + (projection === 'retagged' ? t('settings.projectionRetagged') : t('settings.projectionStale')))
      + (state.move?.liveClosed === true ? ' · ' + t('settings.liveMoved') : '')
    : state.notice?.kind === 'error'
      ? t('settings.moveFailed') + ': ' + state.notice.text
      : undefined
  const noticeIsWarning = state.notice?.kind === 'error' || (state.notice?.kind === 'ok' && projection !== undefined && projection !== 'bound' && projection !== 'folded')

  return (
    <div style={SURFACE}>
      <header style={headerStyle}>
        <div style={{ minWidth: 0 }}>
          <h3 style={titleStyle}>{t('settings.title')}</h3>
          <p style={descriptionStyle}>{t('settings.description')}</p>
        </div>
        <div style={statsStyle}>
          <span>{state.sessions.length + ' ' + t('settings.summarySessions')}</span>
          <span>{grouped + ' ' + t('settings.summaryGrouped')}</span>
        </div>
      </header>

      <div style={bodyStyle}>
        <div style={toolbarStyle}>
          <input
            value={filter}
            placeholder={t('settings.filterPlaceholder')}
            onChange={(event) => { setFilter(event.target.value) }}
            style={inputStyle}
          />
          <button type="button" style={buttonStyle} title={t('settings.refresh')} onClick={() => { void props.refresh() }}>
            {t('settings.refresh')}
          </button>
          <button
            type="button"
            style={buttonStyle}
            title={t('settings.repairMetadata')}
            disabled={busy === REPAIR_KEY}
            onClick={() => {
              setBusy(REPAIR_KEY)
              setLocalError(null)
              void props.repair().finally(() => { setBusy(null) })
            }}
          >
            {busy === REPAIR_KEY ? t('settings.repairing') : t('settings.repairMetadata')}
          </button>
        </div>

        <div style={listStyle}>
          {sessions.length === 0
            ? <p style={{ ...rowMetaStyle, padding: '10px 0', whiteSpace: 'normal' }}>{needle === '' ? t('settings.noSessions') : t('settings.noMatches')}</p>
            : sessions.map((session, index) => {
              const current = state.workspaces.find((workspace) => workspace.workspaceId === session.workspaceId)
              const value = session.workspaceId ?? ''
              const disabled = busy === session.sessionId
              const label = (session.title ?? '').trim() === '' ? session.sessionId : session.title
              const meta = [session.cwd ?? '', session.live ? t('settings.liveSession') : ''].filter(part => part !== '').join(' · ')
              return (
                <div key={session.sessionId} style={index === 0 ? { ...rowStyle, borderTop: 'none' } : rowStyle}>
                  <div style={rowMainStyle}>
                    <div style={rowTitleStyle} title={label}>{label}</div>
                    <div style={rowMetaStyle} title={meta}>{meta}</div>
                  </div>
                  <select
                    value={value}
                    disabled={disabled}
                    style={selectStyle}
                    title={current === undefined ? t('settings.ungrouped') : current.title + ' — ' + current.path}
                    onChange={(event) => {
                      const next = event.target.value === '' ? null : event.target.value
                      setBusy(session.sessionId)
                      setLocalError(null)
                      // A live session is closed by the host before the move; say so first.
                      if (session.live && !window.confirm(t('settings.liveMoveConfirm'))) {
                        setBusy(null)
                        return
                      }
                      void Promise.resolve()
                        .then(() => props.move(session.sessionId, next))
                        .then((outcome) => {
                          setBusy(null)
                          if (outcome === 'reload') window.location.reload()
                        })
                        .catch((error) => {
                          setBusy(null)
                          setLocalError(error instanceof Error ? error.message : String(error))
                        })
                    }}
                  >
                    <option value="">{t('settings.ungrouped')}</option>
                    {state.workspaces.map((workspace) => (
                      <option key={workspace.workspaceId} value={workspace.workspaceId}>
                        {workspace.title}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
        </div>

        {state.move?.sandbox?.granted === 'failed'
          ? (
            <p style={{ ...footerStyle, color: 'var(--dsw-alias-label-error)' }} role="status">
              {t('settings.sandboxFailed') + (state.move.sandbox.detail === undefined ? '' : ': ' + state.move.sandbox.detail)}
            </p>
          )
          : null}

        {localError !== null
          ? <p style={{ ...footerStyle, color: 'var(--dsw-alias-label-error)' }} role="status">{t('settings.moveFailed') + ': ' + localError}</p>
          : null}

        {state.repair !== undefined
          ? (
            <p style={{ ...footerStyle, color: 'var(--dsw-alias-label-tertiary)' }} role="status">
              {t('settings.repairDone') + ' — ' + state.repair.repaired + '/' + state.repair.scanned
                + (state.repair.failed > 0 ? ' · ' + t('settings.repairFailedCount') + ' ' + state.repair.failed : '')}
            </p>
          )
          : null}

        {noticeText !== undefined
          ? (
            <p
              style={{ ...footerStyle, color: noticeIsWarning ? 'var(--dsw-alias-label-error)' : 'var(--dsw-alias-state-success-primary)' }}
              role="status"
            >
              {noticeText}
            </p>
          )
          : null}
      </div>
    </div>
  )
}

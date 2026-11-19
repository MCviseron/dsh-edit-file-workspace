import test from 'node:test'
import assert from 'node:assert/strict'
import { detachLiveSession } from '../src/live.ts'

const session = { id: 'session-a' }

function host(parts: { sessions?: unknown; agents?: unknown }) {
  return { get: (name: string) => (name === 'sessions' ? parts.sessions : name === 'agents' ? parts.agents : undefined) }
}

test('reports a cold session without touching the store', async () => {
  let detached = 0
  const sessions = { get: () => undefined, liveEntryFor: () => ({}), detachEntered: () => { detached += 1 } }
  assert.equal(await detachLiveSession(host({ sessions }), 'session-a'), false)
  assert.equal(detached, 0)
})

test('refuses while a turn is running', async () => {
  const sessions = { get: () => session, liveEntryFor: () => ({}), detachEntered: () => {} }
  const agents = { get: () => ({ status: 'running' }) }
  await assert.rejects(detachLiveSession(host({ sessions, agents }), 'session-a'), /正在执行回合/)
})

test('refuses on a build without the internal detach pair', async () => {
  const sessions = { get: () => session }
  await assert.rejects(detachLiveSession(host({ sessions }), 'session-a'), /不提供安全关闭/)
})

test('detaches a live session through liveEntryFor + detachEntered', async () => {
  const entry = { id: 'session-a' }
  let live: unknown = session
  const seen: unknown[] = []
  const sessions = {
    get: () => live,
    liveEntryFor: (value: unknown) => { seen.push(value); return entry },
    detachEntered: (value: unknown) => { seen.push(value); live = undefined },
  }
  assert.equal(await detachLiveSession(host({ sessions, agents: { get: () => ({ status: 'idle' }) } }), 'session-a'), true)
  assert.deepEqual(seen, [session, entry])
})

test('aborts when the store keeps reporting the session as live', async () => {
  const sessions = { get: () => session, liveEntryFor: () => ({}), detachEntered: () => {} }
  await assert.rejects(detachLiveSession(host({ sessions }), 'session-a'), /超时/)
})

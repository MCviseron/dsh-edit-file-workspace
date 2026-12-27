import test from 'node:test'
import assert from 'node:assert/strict'
import { moveSessionOwnership } from '../src/ownership.ts'

function workspace(name: string, calls: string[], attachFails = false) {
  return {
    attachSession: async (id: string) => {
      calls.push(name + ':attach:' + id)
      if (attachFails) throw new Error('WORKSPACE_SESSION_OWNED')
    },
    detachSession: async (id: string) => { calls.push(name + ':detach:' + id) },
  }
}

test('detaches the old owner before attaching the target', async () => {
  const calls: string[] = []
  await moveSessionOwnership('session-a', workspace('old', calls), workspace('new', calls))
  assert.deepEqual(calls, ['old:detach:session-a', 'new:attach:session-a'])
})

test('attaches without a detach when the session had no owner', async () => {
  const calls: string[] = []
  await moveSessionOwnership('session-a', undefined, workspace('new', calls))
  assert.deepEqual(calls, ['new:attach:session-a'])
})

test('puts the session back with its old owner when the new attach fails', async () => {
  const calls: string[] = []
  const old = workspace('old', calls)
  const target = workspace('new', calls, true)
  await assert.rejects(moveSessionOwnership('session-a', old, target), /WORKSPACE_SESSION_OWNED/)
  assert.deepEqual(calls, ['old:detach:session-a', 'new:attach:session-a', 'old:attach:session-a'])
})

test('reports the attach failure even when the rollback also fails', async () => {
  const calls: string[] = []
  const old = {
    attachSession: async () => { calls.push('old:attach-failed'); throw new Error('rollback refused') },
    detachSession: async () => { calls.push('old:detach') },
  }
  const target = workspace('new', calls, true)
  await assert.rejects(moveSessionOwnership('session-a', old, target), /WORKSPACE_SESSION_OWNED/)
  assert.deepEqual(calls, ['old:detach', 'new:attach:session-a', 'old:attach-failed'])
})

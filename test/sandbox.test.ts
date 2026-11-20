import test from 'node:test'
import assert from 'node:assert/strict'
import { warmSandboxRoot } from '../src/sandbox.ts'

function hostOf(sandbox: unknown) {
  return { get: (name: string) => (name === 'sandbox' ? sandbox : undefined) }
}

test('skips when no sandbox provider is mounted', () => {
  assert.deepEqual(warmSandboxRoot(hostOf(undefined), 'session-a', 'D:/old', 'D:/new'), {
    granted: 'skipped',
    detail: '当前沙箱提供方不暴露 ACL 授权入口',
  })
})

test('skips when the provider has no ACL entry point', () => {
  const report = warmSandboxRoot(hostOf({ confine: () => {} }), 'session-a', 'D:/old', 'D:/new')
  assert.equal(report.granted, 'skipped')
})

test('grants the new root and releases the stale capability for the old one', () => {
  const calls: string[] = []
  const tempCapabilities = new Map<string, any>([
    [JSON.stringify(['session-a', 'D:/old']), { dir: 'C:/temp/dsh-x', writeSid: 'S-1', grant: { dispose: () => { calls.push('dispose') } } }],
  ])
  const sandbox = {
    tempCapabilities,
    removeTempDir: (dir: string) => { calls.push('rm:' + dir) },
    materializeAclGrant: (sessionId: string, root: string) => { calls.push('grant:' + sessionId + '@' + root) },
  }
  assert.deepEqual(warmSandboxRoot(hostOf(sandbox), 'session-a', 'D:/old', 'D:/new'), { granted: 'granted' })
  assert.deepEqual(calls, ['dispose', 'rm:C:/temp/dsh-x', 'grant:session-a@D:/new'])
  assert.equal(tempCapabilities.size, 0)
})

test('reports a failing grant but still drops the stale capability', () => {
  const tempCapabilities = new Map<string, any>([
    [JSON.stringify(['session-a', 'D:/old']), { dir: 'C:/temp/dsh-y', writeSid: 'S-1', grant: { dispose: () => {} } }],
  ])
  const sandbox = {
    tempCapabilities,
    materializeAclGrant: () => { throw new Error('workspace grant denied') },
  }
  const report = warmSandboxRoot(hostOf(sandbox), 'session-a', 'D:/old', 'D:/new')
  assert.equal(report.granted, 'failed')
  assert.match(report.detail ?? '', /workspace grant denied/)
  assert.equal(tempCapabilities.size, 0)
})

test('leaves other sessions capabilities alone', () => {
  const other = { dir: 'C:/temp/dsh-z', writeSid: 'S-2', grant: { dispose: () => { throw new Error('must not run') } } }
  const tempCapabilities = new Map<string, any>([[JSON.stringify(['session-b', 'D:/old']), other]])
  const sandbox = { tempCapabilities, materializeAclGrant: () => {} }
  assert.equal(warmSandboxRoot(hostOf(sandbox), 'session-a', 'D:/old', 'D:/new').granted, 'granted')
  assert.equal(tempCapabilities.size, 1)
})

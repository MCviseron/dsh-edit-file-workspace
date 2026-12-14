import test from 'node:test'
import assert from 'node:assert/strict'
import { cachedProjectionRows } from '../src/projection.ts'

const header = {
  id: 'session-a',
  version: 4,
  createdAt: 1,
  cwd: 'D:/target',
  isSeeded: false,
} as never

const rows = { title: 'moved session' }

test('0.3.0 shape: checkpointRowsForHeader rows are unwrapped from {ver,seq,val} cells', () => {
  const cache = {
    checkpointRowsForHeader: () => ({
      title: { ver: 1, seq: 9, val: 'moved session' },
      sessionListMetadata: { ver: 1, seq: 9, val: { lastPromptAt: 7 } },
    }),
  }
  assert.deepEqual(cachedProjectionRows(cache as never, header), {
    title: 'moved session',
    sessionListMetadata: { lastPromptAt: 7 },
  })
})

test('a plain value passes through untouched', () => {
  const cache = { checkpointRowsForHeader: () => ({ title: 'plain' }) }
  assert.deepEqual(cachedProjectionRows(cache as never, header), { title: 'plain' })
})

test('0.2.x shape: cachedSnapshot wraps the same rows in values', () => {
  const cache = { cachedSnapshot: () => ({ values: rows }) }
  assert.deepEqual(cachedProjectionRows(cache as never, header), rows)
})

test('prefers the new name when a build exposes both', () => {
  const cache = {
    checkpointRowsForHeader: () => rows,
    cachedSnapshot: () => ({ values: { title: 'stale' } }),
  }
  assert.deepEqual(cachedProjectionRows(cache as never, header), rows)
})

test('reports undefined when neither name is present', () => {
  assert.equal(cachedProjectionRows({} as never, header), undefined)
})

test('falls back to cachedSnapshot when the new name returns undefined', () => {
  const cache = {
    checkpointRowsForHeader: () => undefined,
    cachedSnapshot: () => ({ values: rows }),
  }
  assert.deepEqual(cachedProjectionRows(cache as never, header), rows)
})

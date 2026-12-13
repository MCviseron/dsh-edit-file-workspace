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

test('0.3.0 shape: checkpointRowsForHeader returns the rows map directly', () => {
  const cache = { checkpointRowsForHeader: () => rows }
  assert.deepEqual(cachedProjectionRows(cache as never, header), rows)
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

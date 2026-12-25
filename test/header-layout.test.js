import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')

test('header and content use the shared column instead of a header of their own', () => {
  // AppShell gives the header, the list and the detail one 760px column.
  assert.equal(source.match(/<AppShell\b/g)?.length, 3, 'list, detail and catalog each sit in the shared shell')
  assert.equal(source.match(/<AppHeader\b/g)?.length, 3)
  assert.doesNotMatch(source, /max-width:\s*760px/)
  assert.doesNotMatch(source, /\.sk-header/)
  assert.doesNotMatch(source, /<List\b[^>]*\binset\b/, 'lists are plain rows, not a box')
})

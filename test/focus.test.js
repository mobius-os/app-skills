import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')

test('opening Skills puts its unified search under the keyboard', () => {
  assert.match(
    source,
    /<SearchField autoFocus value=\{query\}/,
    'the installed-and-registry search should receive focus when it mounts',
  )
})

test('reviewing an update moves focus into the visible catalog and hides the list surface', () => {
  assert.match(source, /const backRef = useRef\(null\)/)
  assert.match(source, /if \(visible\) backRef\.current\?\.focus\(\)/)
  assert.match(source, /back=\{\{ ref: backRef, \.\.\.back \}\}/)
  assert.match(source, /<AppShell\s+aria-hidden=\{catalogOpen \? 'true' : undefined\} inert=\{catalogOpen\}\s+bodyRef=\{mainScrollRef\}/)
})

test('review and update actions keep a 44px touch target around the drawn button', () => {
  // The kit's Button gives a finger 44px whatever size it is drawn at; the app
  // must keep using it and not size buttons itself.
  assert.match(source, /<Button variant="outline" size="sm" onClick=\{\(\) => openRegistrySkill\(registryMatch\)\}>\s*Review update/)
  assert.doesNotMatch(source, /\.sk-btn|\.m-btn/)
})

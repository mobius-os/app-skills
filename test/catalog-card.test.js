import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

// Render-level regression tests for the catalog card's Install control, through
// the same Rolldown + react-dom/server harness as a11y.test.js. The install
// button's enabled/label state is derived, so assert it on the real markup a
// keyboard/SR user gets. Skips cleanly when the shell's frontend deps are
// unavailable (CI sets MOBIUS_FRONTEND_NODE_MODULES; a sibling mobius checkout
// also works).

function hasFrontendTestDeps(candidate) {
  if (!candidate) return false
  try {
    const requireFromCandidate = createRequire(join(candidate, 'noop.js'))
    for (const name of ['react', 'react-dom/server', 'rolldown']) requireFromCandidate.resolve(name)
    return true
  } catch {
    return false
  }
}

function frontendNodeModules() {
  const fromEnv = process.env.MOBIUS_FRONTEND_NODE_MODULES
  if (hasFrontendTestDeps(fromEnv)) return fromEnv
  const here = fileURLToPath(new URL('.', import.meta.url))
  for (const rel of ['../.mobius/frontend/node_modules', '../../mobius/frontend/node_modules']) {
    const candidate = join(here, '..', rel)
    if (hasFrontendTestDeps(candidate)) return candidate
  }
  return null
}

const nm = frontendNodeModules()

// The Install control is the kit Button marked `sk-install` in the card's button row.
function installButton(html) {
  const m = html.match(/<button[^>]*class="[^"]*\bsk-install\b[^"]*"[^>]*>[\s\S]*?<\/button>/)
  assert.ok(m, 'expected an Install button')
  return m[0]
}
const isDisabled = (btn) => /\bdisabled\b/.test(btn)

test(
  'catalog card: Install is disabled-and-unsupported / prop-driven installed state',
  { skip: nm ? false : 'frontend render deps unavailable (react, react-dom, rolldown)' },
  async () => {
    const require2 = createRequire(join(nm, 'noop.js'))
    // Möbius compiles mini-apps with Rolldown, so the test bundles the same way.
    const { rolldown } = await import(pathToFileURL(require2.resolve('rolldown')).href)
    const workDir = mkdtempSync(join(tmpdir(), 'skills-card-'))
    try {
      writeFileSync(join(workDir, 'marked-stub.mjs'), 'export const marked = { parse: () => "" }\n')
      writeFileSync(join(workDir, 'dompurify-stub.mjs'), 'export default { sanitize: (x) => x }\n')
      const build = await rolldown({
        input: fileURLToPath(new URL('../index.jsx', import.meta.url)),
        platform: 'node', tsconfig: false,
        transform: { jsx: 'react-jsx' },
        external: ['react', 'react-dom', 'react/jsx-runtime'],
        resolve: {
          alias: {
            '@mobius/ui': join(nm, '../public/mobius-ui.js'),
            marked: join(workDir, 'marked-stub.mjs'),
            dompurify: join(workDir, 'dompurify-stub.mjs'),
          },
          modules: [nm, 'node_modules'],
        },
      })
      const { output } = await build.generate({ format: 'es' })
      await build.close()
      symlinkSync(nm, join(workDir, 'node_modules'))
      const bundlePath = join(workDir, 'app.mjs')
      writeFileSync(bundlePath, output[0].code)
      const { CatalogCard } = await import(pathToFileURL(bundlePath))
      const React = require2('react')
      const { renderToStaticMarkup } = require2('react-dom/server')

      const base = {
        skill: { name: 'pdf', dir: 'skills/pdf', id: 'pdf' },
        desc: { description: 'Fill PDFs.', raw: 'body' },
        busy: false, anyBusy: false,
        onOpen: () => {}, onLoad: () => {}, onInstall: () => {},
        onCaveats: () => {}, onRetry: () => {},
      }
      const render = (props) => renderToStaticMarkup(
        React.createElement(CatalogCard, { ...base, ...props }),
      )

      // B1: a blocking compat caveat (SKILL.md over the fetch cap) → Install is
      // disabled and labelled Unsupported, never an amber-but-runnable action.
      const tooBig = render({
        installed: false,
        compat: { ok: false, caveats: [{ kind: 'skill-too-large', text: 'too big' }] },
      })
      const tooBigBtn = installButton(tooBig)
      assert.ok(isDisabled(tooBigBtn), 'over-cap Install must be disabled')
      assert.match(tooBigBtn, /Unsupported/)

      // B1: a soft caveat (scripts) stays installable.
      const scripts = render({
        installed: false,
        compat: { ok: false, caveats: [{ kind: 'scripts', text: 'has scripts' }] },
      })
      assert.ok(!isDisabled(installButton(scripts)), 'soft-caveat Install stays enabled')

      // A Skills app running on a pre-v2 platform remains browseable, but its
      // mutation control must explain the version boundary instead of firing
      // an endpoint that does not exist.
      const legacy = installButton(render({
        installed: false,
        compat: { ok: true, caveats: [] },
        canInstall: false,
      }))
      assert.ok(isDisabled(legacy), 'legacy-mode install stays disabled')
      assert.match(legacy, /Update needed/)

      // B2: installed-ness is purely a function of the `installed` prop (the
      // single root set) — no internal latch. false → Install + enabled;
      // true → Installed + disabled; and back to false → Install + enabled,
      // proving a card can go from installed to not-installed when the
      // authoritative set shrinks.
      const clean = { ok: true, caveats: [] }
      const notInstalled = installButton(render({ installed: false, compat: clean }))
      assert.match(notInstalled, /Install<\/button>|>Install</)
      assert.ok(!isDisabled(notInstalled))

      const installed = installButton(render({ installed: true, compat: clean }))
      assert.match(installed, /Installed/)
      assert.ok(isDisabled(installed))

      const backToNotInstalled = installButton(render({ installed: false, compat: clean }))
      assert.match(backToNotInstalled, />Install</)
      assert.ok(!isDisabled(backToNotInstalled), 'card follows the prop back to not-installed')
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  },
)

test('catalog detail recomputes when compatibility mode becomes installable', () => {
  const source = readFileSync(fileURLToPath(new URL('../index.jsx', import.meta.url)), 'utf8')
  const detailMemo = source.split('const detailHtml = useMemo(() => {', 2)[1]
    .split('// Pre-install compat', 1)[0]

  // An in-place platform update can keep the same catalog entry while changing
  // read-only legacy mode into the full v2 API. The Markdown preview must then
  // invalidate instead of retaining the compatibility-mode empty string.
  assert.match(detailMemo, /\}, \[detailEntry, canInstall\]\)/)
})

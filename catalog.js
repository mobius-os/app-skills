// Dependency-free core for the catalog screen — the curated source list,
// git-trees scan filtering, SKILL.md summary parsing, and the background
// summary prefetch pool. No React and no direct network: fetching is injected
// by index.jsx (which routes it through /api/proxy), so everything here is
// unit-testable (see test/catalog.test.js).

import { parseSkill, splitFrontmatter } from './domain.js'

// Verified catalogs that HOST SKILL.md-format skills — link-list "awesome"
// repos don't render here (nothing installable to scan); hand those to the
// agent instead. `path` scopes the tree scan to a subtree; '' scans the whole
// repo. The list is app data too: a sources.json in app storage overrides it,
// so "add this repo as a source" is a chat request, not a code change.
export const DEFAULT_SOURCES = [
  { label: 'Anthropic Skills', repo: 'anthropics/skills', path: 'skills', ref: 'main',
    blurb: 'Official Anthropic skills — documents, artifacts, MCP building, testing.' },
  { label: 'Anthropic Knowledge Work', repo: 'anthropics/knowledge-work-plugins', path: '', ref: 'main',
    blurb: 'Anthropic’s knowledge-worker plugins — research, bio, finance, legal, and more.' },
  { label: 'Superpowers', repo: 'obra/superpowers', path: 'skills', ref: 'main',
    blurb: 'The famous dev-methodology set — brainstorming, planning, TDD, debugging.' },
  { label: 'Trail of Bits Security', repo: 'trailofbits/skills', path: '', ref: 'main',
    blurb: 'Security research, vulnerability detection, and audit workflows.' },
  { label: 'Impeccable', repo: 'pbakaus/impeccable', path: '.claude/skills', ref: 'main',
    blurb: 'A focused frontend design toolkit for auditing, shaping, and polishing interfaces.' },
  { label: 'Cloudflare', repo: 'cloudflare/skills', path: 'skills', ref: 'main',
    blurb: 'Official Cloudflare skills for building on Workers and the CF platform.' },
  { label: 'Hermes bundled', repo: 'NousResearch/hermes-agent', path: 'skills', ref: 'main',
    blurb: 'Nous Research’s always-on Hermes agent skills.' },
  { label: 'Hermes optional', repo: 'NousResearch/hermes-agent', path: 'optional-skills', ref: 'main',
    blurb: 'The big Hermes catalog — blockchain, research, media, agents, and more.' },
]

// Includes `ref`: two sources sharing a repo+path but pinned to different refs
// (e.g. `main` vs a tag) are distinct scans and must not share cache/React-key
// state, or one ref's summaries could render under the other.
export function sourceKey(source) {
  return `${source?.repo || ''}/${source?.path || ''}@${source?.ref || 'main'}`
}

// Same shapes the backend installer/catalog accept.
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const REF_RE = /^[A-Za-z0-9._/-]{1,100}$/

// Bound + validate a sources.json override before anything renders or builds
// URLs from it: malformed or hostile entries are dropped, the list is capped,
// and every field is forced into the installer's repo/path/ref shapes.
// Returns [] when nothing survives — the caller keeps DEFAULT_SOURCES.
export function normalizeSources(raw, { max = 12 } = {}) {
  const out = []
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (out.length >= max) break
    if (!entry || typeof entry !== 'object') continue
    const repo = String(entry.repo || '')
    if (!REPO_RE.test(repo)) continue
    const path = String(entry.path || '').replace(/^\/+|\/+$/g, '')
    // Mirror the backend control-char check (catalog_index.normalize_sources):
    // path text flows into URL builders, so a control character must not slip
    // through even though the app also encodes segments downstream.
    if (
      path.length > 200 ||
      path.split('/').includes('..') ||
      path.includes('\\') ||
      /[\u0000-\u001f]/.test(path)
    ) continue
    const ref = String(entry.ref || 'main')
    if (!REF_RE.test(ref) || ref.includes('..')) continue
    const label = String(entry.label || repo).replace(/\s+/g, ' ').trim().slice(0, 80)
    const blurb = typeof entry.blurb === 'string' ? entry.blurb.slice(0, 200) : ''
    out.push({ label, repo, path, ref, ...(blurb ? { blurb } : {}) })
  }
  return out
}

// Parse the platform-owned catalog-index.md into the lightweight records the
// main Skills search needs. The index is already the shared, cached discovery
// surface used by agents; consuming it here keeps one registry scan/cache
// rather than teaching the app a second global crawler. Coordinates are
// validated through the same source contract as the catalog browser before a
// row can become interactive.
export function parseCatalogIndex(text) {
  const items = []
  const seen = new Set()
  let sourceLabel = ''

  for (const line of String(text || '').split(/\r?\n/)) {
    const section = line.match(/^##\s+(.+?)\s+\([^)]+\)\s*$/)
    if (section) {
      sourceLabel = section[1].trim()
      continue
    }
    if (!line.startsWith('- ')) continue

    // Read coordinates from the RIGHT edge. Descriptions routinely contain
    // parentheses, so splitting on the first "(" would corrupt real records.
    const coordinates = line.match(/\s+\(([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\s+(.+?)\s+@([^\s()]+)\)\s*$/)
    if (!coordinates || coordinates.index == null) continue
    const [, repo, path, ref] = coordinates
    const summary = line.slice(2, coordinates.index)
    const divider = summary.indexOf(' — ')
    if (divider < 1) continue
    const name = summary.slice(0, divider).trim()
    const description = summary.slice(divider + 3).trim()
    const [source] = normalizeSources([{ label: sourceLabel || repo, repo, path, ref }])
    if (!source) continue
    const key = `${repo}:${path}@${ref}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push({
      key,
      id: installIdOf(path.split('/').pop()),
      name,
      description,
      repo,
      path,
      ref,
      sourceLabel: sourceLabel || repo,
    })
  }
  return items
}

// Search only the not-yet-installed half of the registry. Ranking favors an
// exact/prefix name before a description or source hit, while the result cap
// keeps a broad one-letter query from mounting hundreds of rows at once.
export function searchCatalog(items, query, existingIds = new Set(), max = 60) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return { matches: [], total: 0 }
  const ids = existingIds instanceof Set ? existingIds : new Set(existingIds || [])
  const scored = []
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || (item.id != null && ids.has(item.id))) continue
    const name = String(item.name || '').toLowerCase()
    const path = String(item.path || '').toLowerCase()
    const description = String(item.description || '').toLowerCase()
    const source = `${item.sourceLabel || ''} ${item.repo || ''}`.toLowerCase()
    let score = null
    if (name === q) score = 0
    else if (name.startsWith(q)) score = 1
    else if (name.includes(q) || path.includes(q)) score = 2
    else if (description.includes(q)) score = 3
    else if (source.includes(q)) score = 4
    if (score != null) scored.push({ item, score })
  }
  scored.sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name))
  return {
    matches: scored.slice(0, Math.max(0, max)).map(({ item }) => item),
    total: scored.length,
  }
}

const CATALOG_INDEX_URL = '/api/storage/shared/skills/catalog-index.md'
const CATALOG_REFRESH_URL = '/api/skills/catalog-index/refresh'

// Ask Möbius to rebuild the agent's catalog index from the catalogs the owner
// browses. Möbius keeps the list, so a refresh that sends none (an agent's, or
// the registry loader's) scans the same catalogs.
export function refreshCatalogIndex(fetchImpl, headers, sources) {
  return fetchImpl(CATALOG_REFRESH_URL, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(sources ? { sources } : {}),
  })
}

async function fetchCatalogIndex(fetchImpl, headers) {
  const res = await fetchImpl(CATALOG_INDEX_URL, { headers })
  if (!res?.ok) throw new Error(`registry index ${res?.status}`)
  const text = await res.text()
  return {
    items: parseCatalogIndex(text),
    fingerprint: text.match(/^<!-- sources:(.*?) -->/m)?.[1] ?? '',
    sourceCount: (text.match(/^##\s+/gm) || []).length,
    failedSources: (text.match(/^_Scan failed:/gm) || []).length,
  }
}

// Commit the last-known-good index before waiting for its freshness-gated
// refresh. A missing cache still waits for refresh, while an older overlapping
// load can never publish items or errors after a newer one starts.
export function createCatalogIndexLoader({ fetchImpl, onItems }) {
  let generation = 0
  // A degraded refresh is itself written to disk. On the next load it
  // must not replace the complete list still held for the same sources.
  let completeFor = null

  function show(index) {
    if (!index.sourceCount) return false
    if (index.failedSources) {
      if (completeFor === index.fingerprint) return true
      if (!index.items.length) return false
    }
    completeFor = index.failedSources ? null : index.fingerprint
    onItems(index.items)
    return true
  }

  async function load(headers) {
    const requestGeneration = ++generation
    let hadCache = false

    try {
      const cached = await fetchCatalogIndex(fetchImpl, headers)
      if (requestGeneration === generation) hadCache = show(cached)
    } catch {
      // No usable cache: the refresh + second read below remain the first-load path.
    }

    if (requestGeneration !== generation) return { applied: false, ok: true, hadCache }
    try {
      const refresh = await fetchImpl(CATALOG_REFRESH_URL, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (requestGeneration !== generation) return { applied: false, ok: true, hadCache }
      if (!refresh?.ok) throw new Error(`registry refresh ${refresh?.status}`)
      const fresh = await fetchCatalogIndex(fetchImpl, headers)
      if (requestGeneration !== generation) return { applied: false, ok: true, hadCache }
      if (fresh.sourceCount === 0) throw new Error('registry refresh returned an invalid index')
      if (fresh.failedSources > 0) {
        // Do not let a rate limit or one broken source replace a complete cache.
        // On a first-ever load, a nonempty partial index remains better than no
        // registry at all and is surfaced with the refresh warning.
        if (!hadCache) hadCache = show(fresh)
        throw new Error(`registry refresh failed for ${fresh.failedSources} source(s)`)
      }
      show(fresh)
      return { applied: true, ok: true, hadCache }
    } catch (error) {
      return {
        applied: requestGeneration === generation,
        ok: hadCache,
        hadCache,
        error,
      }
    }
  }

  function invalidate() {
    generation += 1
  }

  return { load, invalidate }
}

// One recursive git-trees call finds every SKILL.md in the repo — flat cards,
// no folder drilling, no dead ends. This filters the raw tree down to skill
// directories under the source's path prefix.
export function treeToSkills(tree, pathPrefix) {
  const prefix = String(pathPrefix || '').replace(/^\/+|\/+$/g, '')
  const entries = Array.isArray(tree) ? tree : []
  const skills = entries
    .filter((t) => typeof t?.path === 'string' && t.path.endsWith('/SKILL.md'))
    .map((t) => t.path.slice(0, -'/SKILL.md'.length))
    .filter((dir) => !prefix || dir === prefix || dir.startsWith(`${prefix}/`))
    // `id` is what an install of this card will actually be named — compare
    // installed-ness and duplicates against it, never the cased basename.
    // `installable` is false when the id violates the backend name contract
    // (installIdOf → null), so such a card renders unsupported instead of
    // firing an install that 400s.
    .map((dir) => {
      const name = dir.split('/').pop()
      const id = installIdOf(name)
      return { dir, name, id, installable: id != null }
    })
  // COLLISION: two distinct directories normalizing to one install id (e.g.
  // `PDF/SKILL.md` + `pdf/SKILL.md`) can't be a trustworthy one-card→one-install
  // mapping — before either installs both actions are live, and after one both
  // read "Installed". Mark every colliding card non-installable so the owner
  // resolves it deliberately rather than racing two installs of the same id.
  const counts = new Map()
  for (const s of skills) {
    if (s.id != null) counts.set(s.id, (counts.get(s.id) || 0) + 1)
  }
  for (const s of skills) {
    if (s.id != null && counts.get(s.id) > 1) {
      s.installable = false
      s.collision = true
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

// A raw SKILL.md → what the card shows. Frontmatter `description` is the
// ecosystem's "when to use this" line, so it wins over the first body
// paragraph; parseSkill supplies the fence-aware fallback and the
// frontmatter-stripped body for the peek.
export function catalogSummary(text) {
  const { meta } = splitFrontmatter(text || '')
  const parsed = parseSkill('SKILL.md', text || '')
  return {
    description: meta.description || parsed.description || 'No description in SKILL.md.',
    license: meta.license || null,
    peek: (parsed.content || '').trim().slice(0, 700) || null,
  }
}

// Mirror of the backend's install bounds (backend/app/routes/skills.py —
// _RESOURCE_COUNT_MAX / _RESOURCE_TOTAL_MAX / _RESOURCE_MAX_DEPTH /
// _RESOURCE_SUFFIXES). Advisory display only: the backend enforces for real,
// this just predicts what it will do so the badge can warn before install.
export const INSTALL_LIMITS = {
  maxFiles: 256,
  maxTotalBytes: 8 * 1024 * 1024,
  // The backend caps the fetched SKILL.md itself (manifest_contract.
  // SKILL_MAX_BYTES = 256 KiB). A larger entry document doesn't install whole,
  // so the badge must warn instead of showing a false green.
  skillMaxBytes: 256 * 1024,
  // Maximum PATH SEGMENTS per resource, exactly the backend's
  // _RESOURCE_MAX_DEPTH semantics (`a/b/c/d/e/f/g/file.md` = 8 segments).
  maxDepth: 8,
  suffixes: ['.md', '.txt', '.json', '.yaml', '.yml', '.csv', '.py', '.js', '.mjs',
    '.cjs', '.ts', '.tsx', '.jsx', '.sh', '.cmd', '.toml', '.html', '.css'],
}

const SCRIPT_SUFFIXES = ['.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.sh', '.cmd']

function suffixOf(path) {
  const base = path.split('/').pop() || ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

function isScriptResource(path) {
  const value = String(path || '')
  const suffix = suffixOf(value)
  return SCRIPT_SUFFIXES.includes(suffix)
    || (value.startsWith('scripts/') && suffix === '')
}

// EXACT mirror of the backend's per-file rule (_resource_rel_ok): 1..8 plain
// segments — none empty, dot-prefixed, or containing a backslash — plus the
// suffix allowlist or a confined extensionless scripts/<name> launcher.
export function resourceRelOk(rel) {
  const segments = String(rel || '').split('/')
  if (segments.length < 1 || segments.length > INSTALL_LIMITS.maxDepth) return false
  for (const seg of segments) {
    if (!seg || seg.startsWith('.') || seg.includes('\\')) return false
  }
  if (INSTALL_LIMITS.suffixes.includes(suffixOf(rel))) return true
  const leaf = segments[segments.length - 1]
  return segments.length >= 2
    && segments[0] === 'scripts'
    && !leaf.includes('.')
    && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(leaf)
}

// The backend skill-name contract (routes/skills._SKILL_NAME_OK): lowercase,
// no leading punctuation, no traversal/space/markup. A derived id that doesn't
// match is one the installer will 400, so it must never be presented as
// installable.
export const SKILL_ID_RE = /^[a-z0-9][a-z0-9._-]*$/

// What the installer will actually name a skill: lowercased basename (backend
// _derive_name), but ONLY if it satisfies the name contract. Returns null for
// a name the backend would reject (spaces, `#`, `?`, `%`, leading punctuation,
// non-ASCII, …) so the card can be rendered unsupported with Install disabled
// instead of offering an install that inevitably 400s. Installed checks and
// duplicate detection compare THIS id, never the cased basename.
export function installIdOf(name) {
  const id = String(name || '').toLowerCase()
  return SKILL_ID_RE.test(id) ? id : null
}

// Relative paths mentioned in SKILL.md — markdown links/images plus bare
// inline-code paths like `scripts/helper.py`. External URLs and anchors are
// not the skill's files, so they're skipped.
export function relativeRefs(raw) {
  const refs = new Set()
  const consider = (target, { needsSlash } = {}) => {
    const t = String(target || '').trim().replace(/^\.\//, '').split(/[#?]/)[0]
    if (!t || t.startsWith('/') || t.startsWith('~') || t.includes('..') || /^[a-z][a-z0-9+.-]*:/i.test(t)) return
    // A shell snippet (`open /tmp/x.html`) or home path is not a bundled file.
    if (/\s/.test(t)) return
    if (needsSlash && !t.includes('/')) return
    // Files only — a trailing dir ref like `scripts/` isn't checkable.
    if (/\.[a-z0-9]{1,6}$/i.test(t)) refs.add(t)
  }
  for (const m of String(raw || '').matchAll(/!?\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) consider(m[1])
  // Inline code must be path-shaped (`scripts/helper.py`) — a bare `foo.json`
  // is usually a generic mention, not a bundled file.
  for (const m of String(raw || '').matchAll(/`([^`\n]+\.[a-z0-9]{1,5})`/gi)) consider(m[1], { needsSlash: true })
  return [...refs]
}

// Predict how POST /api/skills/install would treat a catalog skill, from data
// the screen already holds: the source's recursive git tree and the raw
// SKILL.md. Returns { ok, caveats: [{ kind, text }] } — ok means "installs
// whole and indexes cleanly", caveats are ordered most→least serious.
export function assessCompat(tree, dir, raw) {
  const caveats = []
  const prefix = `${String(dir || '').replace(/\/+$/g, '')}/`
  const entries = (Array.isArray(tree) ? tree : [])
    .filter((entry) => typeof entry?.path === 'string' && entry.path.startsWith(prefix))
  const kept = []
  const invalidResources = []
  const invalidEntries = []
  const invalidExecutables = []
  const skillEntries = []
  const seen = new Set()
  for (const entry of entries) {
    if (entry.type === 'tree') continue
    const rel = entry.path.slice(prefix.length)
    if (
      entry.type !== 'blob'
      || !['100644', '100755'].includes(entry.mode)
      || !Number.isInteger(entry.size)
      || entry.size < 0
      || seen.has(rel)
    ) {
      invalidEntries.push(rel || entry.path)
      continue
    }
    seen.add(rel)
    if (/^skill\.md$/i.test(rel)) {
      skillEntries.push(entry)
      if (entry.mode === '100755') invalidExecutables.push(rel)
      continue
    }
    if (!resourceRelOk(rel)) {
      invalidResources.push(rel)
      continue
    }
    if (entry.mode === '100755' && !(rel.startsWith('scripts/') && isScriptResource(rel))) {
      invalidExecutables.push(rel)
      continue
    }
    kept.push({ rel, size: entry.size })
  }
  let skillBytes = skillEntries.length === 1 ? skillEntries[0].size : 0
  // The tree blob size is the authoritative byte count; fall back to the raw
  // text's UTF-8 length when the tree omits it.
  if (!skillBytes && raw) {
    skillBytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(String(raw)).length
      : String(raw).length
  }
  // Most serious: the entry document itself is over the fetch cap, so the
  // instructions won't install whole.
  if (skillBytes > INSTALL_LIMITS.skillMaxBytes) {
    caveats.push({
      kind: 'skill-too-large',
      text: `Its SKILL.md is larger than Möbius's ${Math.round(INSTALL_LIMITS.skillMaxBytes / 1024)} KB limit (${(skillBytes / 1024).toFixed(0)} KB), so the instructions may not install completely.`,
    })
  }

  if (skillEntries.length !== 1) {
    caveats.push({
      kind: 'invalid-entry',
      text: skillEntries.length
        ? 'This package contains more than one case-variant of SKILL.md, so Möbius rejects the whole package.'
        : 'This package has no root SKILL.md, so Möbius cannot install it.',
    })
  }
  if (invalidEntries.length) {
    caveats.push({
      kind: 'invalid-entry',
      text: `${invalidEntries.length} package ${invalidEntries.length === 1 ? 'entry is' : 'entries are'} not a supported regular file (${nameSome(invalidEntries)}), so Möbius rejects the whole package.`,
    })
  }
  if (invalidResources.length) {
    caveats.push({
      kind: 'invalid-resource',
      text: `${invalidResources.length} package ${invalidResources.length === 1 ? 'path is' : 'paths are'} unsafe, too deep, or not an installable text resource (${nameSome(invalidResources)}), so Möbius rejects the whole package.`,
    })
  }
  if (invalidExecutables.length) {
    caveats.push({
      kind: 'invalid-executable',
      text: `${nameSome(invalidExecutables)} ${invalidExecutables.length === 1 ? 'is' : 'are'} executable outside the supported scripts launcher contract, so Möbius rejects the whole package.`,
    })
  }

  // A package is one reviewed tree. The backend rejects the whole tree before
  // fetching resources when either bound is exceeded; the catalog must never
  // advertise a best-effort partial install that cannot occur.
  const total = kept.reduce((n, f) => n + f.size, 0)
  const overCount = kept.length > INSTALL_LIMITS.maxFiles
  const overSize = total > INSTALL_LIMITS.maxTotalBytes

  // A ref is broken when it names a file the install will drop, or a file the
  // tree scan proves doesn't exist in the skill dir at all.
  const keptSet = new Set(kept.map((f) => f.rel))
  const brokenRefs = relativeRefs(raw).filter(
    (r) => !keptSet.has(r) && !/^skill\.md$/i.test(r),
  )
  if (brokenRefs.length) {
    caveats.push({
      kind: 'broken-refs',
      text: `Its instructions mention files that won't be there after install (${nameSome(brokenRefs)}), so the steps that use them may not work.`,
    })
  }
  if (overCount || overSize) {
    const parts = []
    if (overCount) parts.push(`${kept.length} files (max ${INSTALL_LIMITS.maxFiles})`)
    if (overSize) parts.push(`${(total / (1024 * 1024)).toFixed(1)} MB (max ${INSTALL_LIMITS.maxTotalBytes / (1024 * 1024)} MB)`)
    caveats.push({
      kind: 'over-budget',
      text: `This skill exceeds Möbius's install limit — ${parts.join(', ')} — so Möbius rejects the whole package.`,
    })
  }

  const scripts = kept.filter((f) => isScriptResource(f.rel))
  if (scripts.length) {
    caveats.push({
      kind: 'scripts',
      text: `Comes with ${scripts.length} helper ${scripts.length === 1 ? 'script' : 'scripts'}. Möbius saves them for the agent to read — nothing runs automatically.`,
    })
  }

  const fm = frontmatterCaveat(raw)
  if (fm) caveats.push(fm)

  return { ok: caveats.length === 0, caveats }
}

// Caveats the backend treats as a HARD reject: one skill is one reviewed tree,
// so no unsupported member or exceeded bound can degrade into a partial install.
export const BLOCKING_CAVEATS = new Set([
  'skill-too-large',
  'invalid-entry',
  'invalid-resource',
  'invalid-executable',
  'over-budget',
])

// One closed installability result for a catalog entry — the SINGLE source the
// Install control derives from, never the mere presence of a compat object:
//   'loading'      compat verdict not computed yet
//   'unsupported'  can never install cleanly (invalid/duplicate id, or a
//                  blocking compat caveat from the same hard contract as the
//                  backend) — Install disabled, with `reason`/`chip` to show
//   'installable'  safe to offer
export function installability(skill, compat) {
  if (skill && skill.installable === false) {
    return {
      status: 'unsupported',
      reason: skill.collision
        ? `Another directory in this source also installs as "${skill.id}", so neither can be installed cleanly — ask the agent to pick one.`
        : 'This name isn’t valid for a Möbius skill (lowercase letters, digits, and . _ - only), so it can’t be installed here.',
      chip: skill.collision ? 'Duplicate id' : 'Unsupported name',
    }
  }
  if (!compat) return { status: 'loading', reason: '', chip: '' }
  const blocking = compat.caveats.find((c) => BLOCKING_CAVEATS.has(c.kind))
  if (blocking) {
    return {
      status: 'unsupported',
      reason: blocking.text,
      chip: ['skill-too-large', 'over-budget'].includes(blocking.kind)
        ? 'Too large'
        : 'Unsupported package',
    }
  }
  return { status: 'installable', reason: '', chip: '' }
}

// Both flat parsers (here and backend) read only `key: value` scalars, so a
// YAML block scalar (`description: >`) leaves just the indicator behind.
function frontmatterCaveat(raw) {
  const desc = String(splitFrontmatter(raw || '').meta.description || '').trim()
  if (desc && !/^[>|][+-]?$/.test(desc)) return null
  return {
    kind: 'frontmatter',
    text: 'Missing its one-line summary, so skill lists will show its first paragraph instead. Purely cosmetic.',
  }
}

// The same verdict for an already-INSTALLED skill, from what's actually on
// disk: `files` is the installed resource list relative to the skill dir
// (empty for flat skills). The repo-side caveats (dropped, over-budget) are
// install-time facts we can no longer see — their lasting symptom is a
// reference to a file that isn't there, which this does catch.
export function assessInstalled(files, raw) {
  const caveats = []
  const rels = (Array.isArray(files) ? files : [])
    .map((f) => String(f || ''))
    .filter((r) => r && !/^skill\.md$/i.test(r))
  const have = new Set(rels)

  const broken = relativeRefs(raw).filter((r) => !have.has(r) && !/^skill\.md$/i.test(r))
  if (broken.length) {
    caveats.push({
      kind: 'broken-refs',
      text: `Its instructions mention files that aren't installed (${nameSome(broken)}), so the steps that use them may not work.`,
    })
  }

  const scripts = rels.filter((r) => isScriptResource(r))
  if (scripts.length) {
    caveats.push({
      kind: 'scripts',
      text: `Comes with ${scripts.length} helper ${scripts.length === 1 ? 'script' : 'scripts'}. Möbius saves them for the agent to read — nothing runs automatically.`,
    })
  }

  const fm = frontmatterCaveat(raw)
  if (fm) caveats.push(fm)

  return { ok: caveats.length === 0, caveats }
}

function nameSome(names, cap = 4) {
  const shown = names.slice(0, cap).join(', ')
  return names.length > cap ? `${shown}, +${names.length - cap} more` : shown
}

// The mutable ref (main, a tag) resolves to an immutable commit OID once per
// scan; the tree listing, every SKILL.md preview, the GitHub page link, and
// the install POST all name that OID. What the owner reviews is provably what
// installs, even if the source repo moves mid-browse.
export function resolveCommitUrl(source) {
  return `https://api.github.com/repos/${source.repo}/commits/${encodeURIComponent(source.ref || 'main')}`
}

export function commitOidOf(payload) {
  const sha = payload && typeof payload.sha === 'string' ? payload.sha : ''
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

// Scoped to the source's subtree via git's `<oid>:<path>` rev syntax — one
// request, and a large repo outside the path can't push the listing into
// GitHub's truncation.
export function treeScanUrl(source, oid) {
  const at = oid || source.ref || 'main'
  const spec = source.path ? `${at}:${source.path.replace(/^\/+|\/+$/g, '')}` : at
  return `https://api.github.com/repos/${source.repo}/git/trees/${encodeURIComponent(spec)}?recursive=1`
}

// A scoped tree's paths are subtree-relative; everything downstream (skill
// dirs, compat assessment, install coordinates) speaks repo-relative paths,
// so re-prefix once at the scan boundary.
export function prefixTree(tree, pathPrefix) {
  const prefix = String(pathPrefix || '').replace(/^\/+|\/+$/g, '')
  if (!prefix) return Array.isArray(tree) ? tree : []
  return (Array.isArray(tree) ? tree : []).map((e) =>
    e && typeof e.path === 'string' ? { ...e, path: `${prefix}/${e.path}` } : e,
  )
}

// Percent-encode a repo-relative path, one segment at a time so the `/`
// separators survive. The backend installer percent-encodes the same path
// (routes/skills._raw_url uses quote(..., safe='/')); without matching that
// here, a dir containing `#`, `?`, `%`, a space, or non-ASCII makes the app
// preview/assess ONE URL while the install fetches a DIFFERENT path — breaking
// the exact-preview/exact-install invariant even under a single pinned OID.
// `repo` is already validated to a safe charset (REPO_RE) and keeps its `/`.
export function encodePath(path) {
  return String(path == null ? '' : path)
    .split('/')
    .map(encodeURIComponent)
    .join('/')
}

export function rawSkillUrl(source, dir, oid) {
  const rev = encodePath(oid || source.ref || 'main')
  return `https://raw.githubusercontent.com/${source.repo}/${rev}/${encodePath(dir)}/SKILL.md`
}

export function githubSkillUrl(source, dir, oid) {
  const rev = encodePath(oid || source.ref || 'main')
  return `https://github.com/${source.repo}/blob/${rev}/${encodePath(dir)}/SKILL.md`
}

// Every installed file under shared/skills/<id>/, relative to the skill dir,
// via the NON-recursive shared-list API (`fetchJson(url)` is injected with
// auth by the caller and resolves to parsed JSON or null). Every path segment
// is URL-encoded — installed names may contain '.', and resources anything
// the installer allowed. Returns null ("no verdict") whenever the walk is
// incomplete: a failed page, a paginated directory, a directory too deep to
// enumerate, or the page budget running out with work left. Partial data must
// never be assessed as the complete skill.
export async function listInstalledFiles(fetchJson, id, {
  maxPages = 16,
  maxDepth = INSTALL_LIMITS.maxDepth,
} = {}) {
  const enc = (rel) => rel.split('/').map(encodeURIComponent).join('/')
  const queue = ['']
  const out = []
  let pages = 0
  while (queue.length) {
    if (pages >= maxPages) return null
    const sub = queue.shift()
    pages += 1
    const data = await fetchJson(
      `/api/storage/shared-list/${enc(`skills/${id}${sub ? `/${sub}` : ''}`)}?limit=200`,
    )
    if (!data || !Array.isArray(data.entries)) return null
    if (data.next_cursor) return null // a >200-entry directory: not walked whole
    for (const e of data.entries) {
      const name = String(e?.name || '')
      if (!name) continue
      const rel = sub ? `${sub}/${name}` : name
      if (e.type === 'directory') {
        // A dir whose FILES would exceed the depth cap can still hold content
        // we won't see — that is an unknown, not an implicit "empty".
        if (rel.split('/').length >= maxDepth) return null
        queue.push(rel)
      } else {
        out.push(rel)
      }
    }
  }
  return out
}

// Monotonic generation guard for the catalog's async flows: every new scan
// takes a token; any response holding a stale token must be dropped, never
// written into state that now belongs to a different source. Pure so the
// A→B reversed-response races are unit-testable.
export function createGenerationGuard() {
  let generation = 0
  return {
    next() { return ++generation },
    isCurrent(token) { return token === generation },
    cancel() { generation += 1 },
  }
}

// Background prefetch pool: after a scan, walk every dir through `loadOne`
// with bounded concurrency so all summaries are loaded before the owner
// scrolls to them (raw-file fetches — no GitHub API rate cost). start()
// supersedes any previous pool via a generation counter, so switching sources
// mid-prefetch strands the stale workers instead of racing them; cancel()
// stops without starting a new pool. `loadOne` must dedupe by dir itself —
// viewport-priority loads from the cards may race the pool.
// start() returns a completion promise for deterministic tests/diagnostics;
// rendering callers intentionally do not await background work.
export function createSummaryPrefetcher({ loadOne, concurrency = 5 }) {
  let generation = 0

  function start(dirs) {
    const gen = ++generation
    const queue = Array.isArray(dirs) ? [...dirs] : []
    let next = 0
    const worker = async () => {
      while (gen === generation) {
        const dir = queue[next++]
        if (dir === undefined) return
        try {
          await loadOne(dir)
        } catch {
          // One bad preview must not stall the rest of the bounded pool.
        }
      }
    }
    const workers = Math.min(concurrency, queue.length)
    return Promise.all(
      Array.from({ length: workers }, () => worker()),
    ).then(() => ({ completed: gen === generation }))
  }

  function cancel() {
    generation += 1
  }

  return { start, cancel }
}

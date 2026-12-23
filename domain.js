// Dependency-free helpers for the Skills app — no React or DOM. This is the
// testable core (see test/domain.test.js); index.jsx imports it. Network I/O is
// accepted only as an injected function, so parsing and load coordination can
// be unit-tested without bundling react/marked/dompurify.

export function splitFrontmatter(content) {
  const text = content || ''
  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return { body: text, meta: {} }
  const meta = {}
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      const body = lines.slice(i + 1).join('\n').replace(/^\n+/, '')
      return { body, meta }
    }
    const m = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*?)\s*$/)
    if (m) meta[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '').trim()
  }
  return { body: text, meta: {} }
}

// Parse a skill's markdown into a display title + one-line description.
// Skill files are usually "# Title\n\n<description paragraph>...", but
// installed Codex skills may carry YAML frontmatter. Strip that metadata from
// the rendered body so the detail view reads like documentation, not a raw file.
// Fenced code blocks are tracked so a `# comment` or a fence marker INSIDE a
// code block is never mistaken for the title or the description.
export function parseSkill(name, content) {
  const slug = name.replace(/\.md$/, '')
  const { body: text, meta } = splitFrontmatter(content)
  const lines = text.split('\n')
  const isFence = (l) => /^\s*(```|~~~)/.test(l)
  let title = ''
  let descStart = 0
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    if (isFence(lines[i])) { inFence = !inFence; continue }
    if (inFence) continue
    const m = lines[i].match(/^#\s+(.+?)\s*$/)
    if (m) { title = m[1].trim(); descStart = i + 1; break }
  }
  if (!title) title = meta.name || slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  let description = ''
  inFence = false
  for (let i = descStart; i < lines.length; i++) {
    if (isFence(lines[i])) { inFence = !inFence; if (description) break; else continue }
    if (inFence) continue
    const l = lines[i].trim()
    if (!l) { if (description) break; else continue }
    if (/^#{1,6}\s/.test(l) || l === '---') { if (description) break; else continue }
    description += (description ? ' ' : '') + l
    if (description.length > 240) break
  }
  return {
    slug,
    name,
    title,
    description: description.trim() || meta.description || '',
    version: meta.version || '',
    content: text,
  }
}

// Classify a link tapped inside a rendered skill so the detail view never lets
// the iframe navigate away (the whole app document lives in that iframe, so a
// raw navigation bricks the view until remount). Returns one of:
//   { kind: 'skill', slug }   — a same-folder `.md` link → open in-app
//   { kind: 'external', url } — an http/https link → open in a new browser tab
//   { kind: 'anchor' }        — an in-page `#fragment` → harmless, leave default
//   { kind: 'blocked', ... }  — anything else (other protocol, sub-path) → do not navigate
export function classifyLink(href, { dirSkill = false } = {}) {
  const raw = (href || '').trim()
  if (!raw) return { kind: 'blocked', reason: 'empty' }
  if (raw.startsWith('#')) return { kind: 'anchor' }
  const schemeMatch = raw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase()
    if (scheme === 'http' || scheme === 'https') return { kind: 'external', url: raw }
    // Every other protocol (mailto:, tel:, javascript:, data:, file:, …) is
    // unsupported inside the sandbox — block it rather than navigate.
    return { kind: 'blocked', reason: 'protocol', scheme }
  }
  const path = raw.split(/[?#]/)[0]
  if (dirSkill) {
    // Inside a `<id>/SKILL.md` directory skill, a relative link names a
    // bundled RESOURCE of that same skill (reference.md, scripts/x.py) — the
    // cross-skill slug convention belongs to legacy flat skills only.
    const clean = path.replace(/^\.\//, '')
    if (clean && !clean.startsWith('/') && !clean.split('/').includes('..')) {
      return { kind: 'resource', path: clean }
    }
    return { kind: 'blocked', reason: 'relative', path }
  }
  // Flat skill → a same-folder `.md` (optionally `./name.md`) maps to another
  // skill; a sub-path or bare relative link has no in-app target.
  const md = path.match(/^(?:\.\/)?([^/\\]+)\.md$/i)
  if (md) {
    let slug
    try { slug = decodeURIComponent(md[1]) } catch { slug = md[1] }
    return { kind: 'skill', slug }
  }
  return { kind: 'blocked', reason: 'relative', path }
}

// Pick the installed apps that contribute an always-on system-prompt fragment.
// GET /api/apps/ already omits soft-deleted apps, so no tombstone check belongs
// here. Sorting makes the read-only section stable regardless of install order.
export function selectSystemPromptApps(apps) {
  if (!Array.isArray(apps)) return []
  return apps
    .filter((app) => typeof app?.system_prompt_file === 'string' && Boolean(app.system_prompt_file))
    .sort((a, b) => (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase()))
}

// Supplemental app data must never participate in the primary skills error or
// loading flow. Every HTTP, JSON, and payload-shape failure therefore degrades
// to an empty section.
export async function fetchSystemPromptApps(fetchImpl, headers) {
  try {
    const res = await fetchImpl('/api/apps/', { headers })
    if (!res?.ok) return []
    return selectSystemPromptApps(await res.json())
  } catch {
    return []
  }
}

// Starts supplemental app requests without returning their promise, so a slow
// request cannot accidentally prolong the primary skills load/Refresh state.
// Only the newest generation may commit, preventing an older response from
// overwriting a newer refresh. invalidate() also prevents commits after unmount.
export function createSystemPromptAppsLoader({ fetchImpl, onApps }) {
  let generation = 0

  function load(headers) {
    const requestGeneration = ++generation
    void fetchSystemPromptApps(fetchImpl, headers).then((apps) => {
      if (requestGeneration === generation) onApps(apps)
    })
  }

  function invalidate() {
    generation += 1
  }

  return { load, invalidate }
}

// One /api/skills payload → sorted list rows. Pure so the loader tests can
// exercise it without React. Retains the immutable install identity and the
// platform-owned update capability reported for each installed skill.
export function mapSkillRows(data) {
  return (Array.isArray(data?.skills) ? data.skills : [])
    .map((s) => {
      const id = String(s?.id ?? '')
      const name = typeof s?.name === 'string' && s.name ? s.name : id
      return {
        id,
        name,
        title: skillDisplayTitle(name),
        description: typeof s?.description === 'string' ? s.description : '',
        provenance: typeof s?.provenance === 'string' ? s.provenance : '',
        is_dir: !!s?.is_dir,
        uses: Number(s?.uses_30d) || 0,
        commit: typeof s?.commit === 'string' ? s.commit : null,
        sourceRepo: typeof s?.source_repo === 'string' ? s.source_repo : null,
        sourcePath: typeof s?.source_path === 'string' ? s.source_path : null,
        sourceRef: typeof s?.source_ref === 'string' ? s.source_ref : null,
        sourceUrl: typeof s?.source_url === 'string' ? s.source_url : null,
        treeDigest: typeof s?.tree_digest === 'string' ? s.tree_digest : null,
        updateSupported: s?.update_supported === true,
        updateUnsupportedReason: typeof s?.update_unsupported_reason === 'string'
          ? s.update_unsupported_reason
          : null,
        // The installer-owned bounded file inventory (relative paths incl.
        // SKILL.md), authoritative and complete when present — preferred over
        // the shared-list walk, which can silently omit names. null for skills
        // with no such record (older installs, app/seed/agent skills).
        files: Array.isArray(s?.files) ? s.files.map((f) => String(f)) : null,
      }
    })
    .filter((s) => s.id)
    .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
}

// A confirmed mutation is authoritative even when the following list refresh
// fails. Fold its canonical GET-shaped row into the one root-owned list; the
// refresh then reconciles the rest of the world on top.
export function mergeConfirmedSkill(rows, rawSkill) {
  const [confirmed] = mapSkillRows({ skills: [rawSkill] })
  if (!confirmed) return Array.isArray(rows) ? rows : []
  return [
    ...(Array.isArray(rows) ? rows.filter((row) => row.id !== confirmed.id) : []),
    confirmed,
  ].sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
}

// Primary /api/skills loader with the same newest-generation-wins discipline
// as createSystemPromptAppsLoader: initial load, manual refresh, and
// post-install/-uninstall reloads may overlap, and an older response must
// never overwrite a newer list or error state. load() resolves to
//   { applied, ok, rows?, error? }
// where applied=false means a newer request superseded this one (its caller
// must change no state).
export function createSkillsLoader({ fetchImpl }) {
  let generation = 0

  async function load(headers) {
    const requestGeneration = ++generation
    try {
      const res = await fetchImpl('/api/skills', { headers })
      if (res?.ok) {
        const data = await res.json()
        if (!Array.isArray(data?.skills)) throw new Error('Missing installed skills list')
        if (!data.skills.every((skill) => isNonEmptyString(skill?.id))) {
          throw new Error('Invalid installed skill')
        }
        const rows = mapSkillRows(data)
        return {
          applied: requestGeneration === generation,
          ok: true,
          rows,
          mode: 'full',
          installContractVersion: Number.isInteger(data?.install_contract?.version)
            ? data.install_contract.version
            : 0,
        }
      }
      // App updates can reach an older Möbius instance before the matching
      // platform update. A missing v2 route is a compatibility signal, not a
      // broken skill collection: retain browsing through shared storage.
      if (res?.status === 404 || res?.status === 405) {
        // The walk can take many requests; a superseded load sends no more.
        const fetchWhileCurrent = (...args) => {
          if (requestGeneration !== generation) throw new Error('Superseded skills load')
          return fetchImpl(...args)
        }
        const rows = await loadLegacySkills(fetchWhileCurrent, headers)
        return {
          applied: requestGeneration === generation,
          ok: true,
          rows,
          mode: 'legacy',
          installContractVersion: 0,
        }
      }
      throw new Error(`list ${res?.status}`)
    } catch (error) {
      return { applied: requestGeneration === generation, ok: false, error }
    }
  }

  function invalidate() {
    generation += 1
  }

  return { load, invalidate }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== ''
}

async function listLegacyDir(fetchImpl, path, headers) {
  const rows = []
  const seen = new Set()
  let cursor = null
  while (true) {
    const suffix = cursor ? `?limit=200&cursor=${encodeURIComponent(cursor)}` : '?limit=200'
    const res = await fetchImpl(`/api/storage/shared-list/${path}${suffix}`, { headers })
    if (!res?.ok) throw new Error(`list ${res?.status}`)
    let data = await res.json()
    // Möbius v0.1.0 answers with one unpaginated array of files, without `type`.
    if (cursor === null && Array.isArray(data)) {
      data = { entries: data.map((file) => ({ ...file, type: 'file' })), next_cursor: null }
    }
    if (!Array.isArray(data?.entries)) throw new Error('Missing directory entries')
    if (!data.entries.every((entry) => isNonEmptyString(entry?.name) && isNonEmptyString(entry.type))) {
      throw new Error('Invalid directory entry')
    }
    rows.push(...data.entries)
    cursor = data.next_cursor
    if (cursor === null) return rows
    if (!isNonEmptyString(cursor) || seen.has(cursor)) throw new Error('Invalid directory cursor')
    seen.add(cursor)
  }
}

// Compatibility reader for platforms that predate GET /api/skills. It returns
// the same row shape as mapSkillRows, but older platforms cannot report
// provenance, usage, commit, or a complete installed-file inventory.
export async function loadLegacySkills(fetchImpl, headers) {
  const entries = await listLegacyDir(fetchImpl, 'skills/', headers)
  const candidates = []
  for (const entry of entries) {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    if (!name || name.startsWith('.')) continue
    if (entry?.type === 'file' && name.toLowerCase().endsWith('.md')) {
      candidates.push({
        id: name.slice(0, -3),
        name,
        is_dir: false,
        path: `/api/storage/shared/skills/${encodeURIComponent(name)}`,
      })
      continue
    }
    if (entry?.type === 'directory' || entry?.type === 'dir') {
      const children = await listLegacyDir(
        fetchImpl,
        `skills/${encodeURIComponent(name)}/`,
        headers,
      )
      if (children.some((child) =>
        child?.type === 'file' && String(child?.name || '').toLowerCase() === 'skill.md')) {
        candidates.push({
          id: name,
          name,
          is_dir: true,
          path: `/api/storage/shared/skills/${encodeURIComponent(name)}/SKILL.md`,
        })
      }
    }
  }

  async function readSkill(candidate) {
    let text = ''
    let unavailable = false
    try {
      const res = await fetchImpl(candidate.path, { headers })
      if (!res?.ok) unavailable = true
      else text = await res.text()
    } catch {
      unavailable = true
    }
    const parsed = parseSkill(
      candidate.is_dir ? candidate.name : `${candidate.id}.md`,
      text,
    )
    return {
      id: candidate.id,
      name: candidate.name,
      title: parsed.title,
      description: parsed.description,
      provenance: '',
      is_dir: candidate.is_dir,
      uses: 0,
      commit: null,
      sourceRepo: null,
      sourcePath: null,
      sourceRef: null,
      sourceUrl: null,
      updateSupported: false,
      updateUnsupportedReason: null,
      files: null,
      unavailable,
    }
  }

  // Each legacy row needs its own Markdown read. Avoid opening a request
  // for every installed skill at once; each free worker takes the next one.
  const rows = []
  let next = 0
  const worker = async () => {
    while (next < candidates.length) {
      const index = next++
      rows[index] = await readSkill(candidates[index])
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return rows
    .filter((row) => row.id)
    .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
}

export function installedAppDisplayName(app) {
  const name = typeof app?.name === 'string' ? app.name.trim() : ''
  const slug = typeof app?.slug === 'string' ? app.slug.trim() : ''
  return name || slug || 'Installed app'
}

// ---- v2: installed-list API + catalog screen helpers ----

// GET /api/skills row → the shared-storage path serving its markdown. Flat
// skills live at shared/skills/<id>.md, directory skills (the external
// SKILL.md convention) at shared/skills/<id>/SKILL.md.
export function skillContentPath(skill) {
  const id = encodeURIComponent(String(skill?.id ?? ''))
  return skill?.is_dir
    ? `/api/storage/shared/skills/${id}/SKILL.md`
    : `/api/storage/shared/skills/${id}.md`
}

// Provenance string from GET /api/skills → a chip the list can render.
// `kind` is a stable CSS modifier; `label` is the visible text; `title` is the
// hover/long-press explanation.
export function provenanceChip(provenance) {
  const p = typeof provenance === 'string' ? provenance.trim() : ''
  if (p === 'seed') return { kind: 'seed', label: 'built-in', title: 'Shipped with Möbius' }
  if (p === 'agent') return { kind: 'agent', label: 'agent-made', title: 'Authored by your agent' }
  if (p.startsWith('app:')) {
    const slug = p.slice('app:'.length)
    return { kind: 'app', label: `app · ${slug}`, title: `Owned by the ${slug} app` }
  }
  if (p.startsWith('installed:')) {
    const src = p.slice('installed:'.length)
    return { kind: 'installed', label: src || 'installed', title: `Installed from ${src || 'the ecosystem'}` }
  }
  return { kind: 'other', label: p || 'unknown', title: p || 'Unknown origin' }
}

// Only skills recorded by the install API may be removed in-app; seeds, agent
// files, and app-owned skills keep their own lifecycles.
export function isUninstallable(provenance) {
  return typeof provenance === 'string' && provenance.startsWith('installed:')
}

// Resolve the existing skill a catalog entry may update. Installer-managed
// skills are located by repo/path, not by the catalog basename: owners may have
// installed the same source under a custom local name. Update availability then
// verifies its tracking ref and server capability. Basename fallback is limited
// to agent-owned skills, where it represents the explicit adoption flow. A
// managed skill with the same basename but a different source is only a
// collision, never an update target.
export function catalogUpdateTarget(skills, source, path, installId) {
  const rows = skills instanceof Map
    ? [...skills.values()]
    : (Array.isArray(skills) ? skills : [])
  const repo = typeof source?.repo === 'string' ? source.repo : ''
  const sourcePath = String(path || '').replace(/^\/+|\/+$/g, '')
  const managed = rows.find((skill) => (
    isUninstallable(skill?.provenance)
    && skill?.sourceRepo === repo
    && String(skill?.sourcePath || '').replace(/^\/+|\/+$/g, '') === sourcePath
  ))
  if (managed) return managed
  const byId = rows.find((skill) => skill?.id === installId)
  return byId?.provenance === 'agent' ? byId : null
}

// Inverse lookup for the installed-detail “Review update” action. Managed
// provenance has exact repo/path coordinates and must use them; only an
// agent-owned local skill is eligible for basename-based adoption.
export function catalogEntryForInstalled(items, skill) {
  const entries = Array.isArray(items) ? items : []
  if (isUninstallable(skill?.provenance)) {
    const path = String(skill?.sourcePath || '').replace(/^\/+|\/+$/g, '')
    return entries.find((item) => (
      item?.repo === skill?.sourceRepo
      && String(item?.path || '').replace(/^\/+|\/+$/g, '') === path
      && (item?.ref || 'main') === skill?.sourceRef
    )) || null
  }
  if (skill?.provenance === 'agent') {
    return entries.find((item) => item?.id === skill?.id) || null
  }
  return null
}

const UPDATE_UNAVAILABLE_COPY = {
  directory_required: 'Only directory skills can be updated.',
  unfinished_transition: 'This skill has an unfinished install or update to repair first.',
  unverified_identity: 'This skill needs a verified installed-file identity before it can be updated.',
  source_not_updateable: 'This skill’s source cannot be safely updated here.',
  not_installer_managed: 'This skill is managed by its app or the platform.',
}

// Installer-managed skills follow the platform's explicit capability. Agent
// skills keep the separate, deliberate catalog-adoption path: the update route
// requires `adopt` and never treats app/seed ownership as replaceable.
export function catalogUpdateAvailability(skill, source = null) {
  if (!skill?.treeDigest) {
    return { supported: false, reason: 'This skill has no current file identity to compare.' }
  }
  if (skill.provenance === 'agent') {
    return skill.is_dir === true
      ? { supported: true, reason: '' }
      : { supported: false, reason: UPDATE_UNAVAILABLE_COPY.directory_required }
  }
  if (
    isUninstallable(skill.provenance)
    && source
    && skill.sourceRef !== (source.ref || 'main')
  ) {
    return { supported: false, reason: 'This skill tracks a different catalog ref.' }
  }
  if (skill.updateSupported === true) return { supported: true, reason: '' }
  return {
    supported: false,
    reason: UPDATE_UNAVAILABLE_COPY[skill.updateUnsupportedReason]
      || 'This skill cannot be safely updated here.',
  }
}

// The update route accepts one closed source union. Keeping its wire shape at
// this boundary prevents UI callers from rebuilding a permissive flat payload.
export function catalogUpdatePayload(skill, source, path, commit) {
  return {
    expected_tree_digest: skill.treeDigest,
    source: {
      kind: 'github',
      repo: source.repo,
      path,
      ref: source.ref || 'main',
      commit,
    },
    adopt: skill.provenance === 'agent',
  }
}

// Contract v2 persists the mutable tracking ref while atomically verifying the
// reviewed commit. Older platforms ignore unknown request fields, so pin `ref`
// itself to the reviewed OID there rather than silently installing a moved
// branch. Those older platforms have no managed-update contract to preserve.
export function catalogInstallPayload(source, path, commit, contractVersion) {
  if (contractVersion >= 2) {
    return {
      repo: source.repo,
      path,
      ref: source.ref || 'main',
      expected_commit: commit,
    }
  }
  return { repo: source.repo, path, ref: commit }
}

// API skill names are usually slugs; render a readable title without mangling
// a name that already carries real casing or spacing.
export function skillDisplayTitle(name) {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) return 'Untitled skill'
  if (/[A-Z ]/.test(n)) return n
  return n.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export function usageLabel(uses) {
  const n = Number(uses)
  if (!Number.isFinite(n) || n <= 0) return ''
  return `${n}× in 30d`
}

// Turn a developer-facing fetch error into copy the owner can act on.
export function friendlyLoadError(err) {
  const raw = String((err && err.message) || err || '')
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return 'Couldn’t reach shared storage. Check your connection and try again.'
  }
  if (/^list \d/i.test(raw) || /\b5\d\d\b/.test(raw)) {
    return 'Shared storage returned an error. Try again in a moment.'
  }
  return raw || 'Something went wrong loading skills.'
}

// Manages the shell back-sentinel lifecycle for ONE detail level and closes the
// double-tap-during-pending-push race. A handle from nav.open is only a LIVE
// sentinel once its `.ready` resolves TRUE; until then a second open() must not
// render detail (there is no sentinel yet to pop) nor stack a second handle —
// it retargets the in-flight open, which renders whatever key was requested
// last once its handle resolves. onShow(key) opens or swaps detail content;
// onClose() returns to the list; getNavOpen() resolves window.mobius.nav.open at
// call time (the runtime may not be present at mount). Pure of React.
//
// The nav contract (locked by mobius-runtime's own tests): `handle.ready`
// RESOLVES to true (shell owns the back target) or false (push refused / timed
// out) — it does NOT reject. On false we still show the content (blocking the
// detail on a refused back target is worse UX), but we DROP our handle so
// close()/isOpen() never claim to own a sentinel the shell doesn't have, and no
// phantom nav-pop is sent. (An older runtime with no `.ready` resolves
// undefined → treated as owned, best-effort.)
export function createDetailNav({ getNavOpen, label, onShow, onClose }) {
  let handle = null
  let ready = false
  let pending = null
  function reset() { handle = null; ready = false; pending = null }

  async function open(key) {
    if (handle && ready) { onShow(key); return }          // detail open — swap content
    if (handle) { pending = key; return }                 // push in flight — retarget only
    const navOpen = typeof getNavOpen === 'function' ? getNavOpen() : null
    if (typeof navOpen !== 'function') { onShow(key); return } // no shell nav — open directly
    let h
    try { h = navOpen(label, () => { reset(); onClose() }) } catch { h = null }
    if (!h) { onShow(key); return }
    handle = h; ready = false; pending = key
    // ready resolves true/false; a defensive catch only guards a broken runtime
    // that throws (treated as "not owned"), never the normal refused-push path.
    let owned
    try { owned = await h.ready } catch { owned = false }
    if (handle !== h) return                               // superseded by another open/close
    const key2 = pending || key
    if (owned === false) {
      // Shell refused the back target: show the content but own NO sentinel, so
      // close()/isOpen() stay honest and device back falls through to the shell.
      reset()
      onShow(key2)
      return
    }
    ready = true
    onShow(key2)                                           // render the LATEST requested key
  }

  function close() {
    try { handle && handle.close && handle.close() } catch {}
    reset()
    onClose()
  }

  return { open, close, isOpen: () => handle != null }
}

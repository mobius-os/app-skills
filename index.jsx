import { Fragment, useState, useEffect, useRef, useMemo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  ArrowRotateCw,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Search,
  ToolsSkills,
  Trash,
} from '@openai/apps-sdk-ui/components/Icon'
import {
  Alert,
  AppHeader,
  AppIcon,
  AppShell,
  Badge,
  Button,
  Card,
  ContentContainer,
  EmptyState,
  ErrorState,
  IconButton,
  List,
  ListRow,
  LoadingState,
  PageHeader,
  SearchField,
  Section,
  Spinner,
  Stack,
  StatusIndicator,
  Tooltip,
} from '@mobius/ui'
import {
  parseSkill,
  classifyLink,
  friendlyLoadError,
  createDetailNav,
  createSystemPromptAppsLoader,
  createSkillsLoader,
  mergeConfirmedSkill,
  installedAppDisplayName,
  skillContentPath,
  provenanceChip,
  isUninstallable,
  catalogUpdateTarget,
  catalogEntryForInstalled,
  catalogUpdateAvailability,
  catalogUpdatePayload,
  catalogInstallPayload,
  usageLabel,
} from './domain.js'
import {
  DEFAULT_SOURCES,
  sourceKey,
  normalizeSources,
  treeToSkills,
  installIdOf,
  catalogSummary,
  resolveCommitUrl,
  commitOidOf,
  treeScanUrl,
  prefixTree,
  rawSkillUrl,
  githubSkillUrl,
  createSummaryPrefetcher,
  createGenerationGuard,
  assessCompat,
  assessInstalled,
  installability,
  searchCatalog,
  createCatalogIndexLoader,
  refreshCatalogIndex,
} from './catalog.js'

// Skills — browse, read, and grow the agent's skills (the SKILL-style markdown
// under /data/shared/skills). v1 was a read-only browser; v2 keeps that and
// adds the write half:
//
//   - the list comes from GET /api/skills, so directory-shaped skills
//     (<name>/SKILL.md) appear too, with provenance + 30-day usage,
//   - a catalog screen scans public skill repos (one git-trees call per source
//     through /api/proxy) and installs via POST /api/skills/install,
//   - install-provenance skills can be removed from the detail view.
//
// Creating/editing belongs in a chat the owner chooses, rather than a button
// that unexpectedly opens and pre-fills another chat. Install/uninstall go
// through the skills API (gated by permissions.manage_skills). Pure logic lives
// in ./domain.js and ./catalog.js so it stays unit-testable.

// Everything around the text is a part of the Möbius UI Kit; these rules cover
// only what is the app's own: the rendered skill, plain rows with three lines and
// the catalog lying over the list.
const CSS = `
/* Lists are plain rows split by inset hairlines, with no box around them: the
   text stays on the page's line and only the hover wash reaches past it. */
.sk-rows { margin-inline: calc(-1 * var(--m-space-3, 12px)); }
.sk-rows > li { position: relative; }
.sk-rows > li + li::before { content: ''; position: absolute; top: 0; left: var(--m-space-3, 12px); right: var(--m-space-3, 12px);
  border-top: 1px solid var(--border-light, var(--border)); }
/* catalog entries are the same plain rows, with controls of their own */
.sk-cards > .m-card.sk-card { padding: 14px 0; border: 0; border-radius: 0; }
.sk-cards > .m-card.sk-card + .sk-card { border-top: 1px solid var(--border-light, var(--border)); }

.sk-root { position: relative; height: 100%; -webkit-user-select: text; user-select: text; }
.sk-root button { -webkit-user-select: none; user-select: none; }
/* A server's own message can come in several lines, or hold a long address. */
.m-alert__body { white-space: pre-wrap; overflow-wrap: anywhere; }
.m-app.sk-cat { position: absolute; inset: 0; z-index: 10; }

.sk-desc { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
  margin: 2px 0 4px; font-size: var(--m-text-row, 13px); line-height: var(--m-leading-row, 20px); color: var(--muted); }
.sk-meta { display: block; color: var(--muted); font-size: var(--m-text-secondary, 12px); line-height: 18px; overflow-wrap: anywhere; }
.sk-meta .m-status { gap: 7px; font: inherit; vertical-align: top; }
.sk-meta a { color: var(--text); text-underline-offset: 3px; }
.sk-mono { font-family: var(--mono); }
/* in the page the verdict's dot sits on the text's line, not its button */
.sk-notes { margin-left: -12px; }
.sk-list-notes { margin: 0; padding-left: 18px; }
.sk-list-notes li + li { margin-top: 4px; }

/* a long catalog keeps its filter in reach */
.sk-filter { position: sticky; top: 0; z-index: 2; padding: 4px 0; background: var(--bg); }

/* the card's open action: a real, focusable control (keyboard + SR reachable) */
.sk-cardopen { display: block; width: 100%; margin: 0; padding: 0; border: 0; background: none; color: inherit;
  font: inherit; text-align: left; cursor: pointer; }
.sk-cardname { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; font-size: var(--m-text-body, 14px);
  line-height: var(--m-leading-body, 20px); font-weight: var(--m-weight-medium, 500); overflow-wrap: anywhere; }

.sk-md { font-size: var(--m-text-read, 15px); line-height: 1.6; overflow-wrap: anywhere; }
.sk-md h1 { font-size: 20px; font-weight: 600; margin: 4px 0 12px; }
.sk-md h2 { font-size: 18px; font-weight: 600; margin: 26px 0 10px; padding-top: 6px; border-top: 1px solid var(--border-light, var(--border)); }
.sk-md h3 { font-size: 15.5px; font-weight: 600; margin: 20px 0 8px; }
.sk-md p { margin: 0 0 12px; }
.sk-md ul, .sk-md ol { margin: 0 0 12px; padding-left: 22px; }
.sk-md li { margin: 4px 0; }
.sk-md a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.sk-md code { font-family: var(--mono); font-size: 0.86em; background: color-mix(in srgb, var(--text) 8%, transparent);
  padding: 1px 5px; border-radius: 5px; word-break: break-word; }
.sk-md pre { background: var(--surface-2, var(--surface)); border: 1px solid var(--border); border-radius: 10px;
  padding: 12px 14px; overflow-x: auto; margin: 0 0 14px; }
.sk-md pre code { background: none; padding: 0; font-size: 12.5px; line-height: 1.55; }
.sk-md blockquote { margin: 0 0 12px; padding: 10px 14px; border: 0;
  border-radius: 8px; background: var(--surface); color: var(--muted); }
.sk-md table { border-collapse: collapse; width: 100%; margin: 0 0 14px; font-size: 13.5px; display: block; overflow-x: auto; }
.sk-md th, .sk-md td { border: 1px solid var(--border); padding: 7px 10px; text-align: left; }
.sk-md th { background: color-mix(in srgb, var(--text) 5%, transparent); font-weight: 600; }
.sk-md hr { border: none; border-top: 1px solid var(--border); margin: 20px 0; }
.sk-md img { max-width: 100%; }
/* a first heading that repeats the screen's own title */
.sk-md--titled > h1:first-child { display: none; }
.sk-md > :first-child { margin-top: 0; padding-top: 0; border-top: 0; }
.sk-md pre, .sk-md table { scrollbar-width: none; }
.sk-plain { margin: 0; white-space: pre-wrap; font-family: var(--font); }
`

// How many card summaries to warm eagerly after a scan. A large catalog holds
// hundreds of skills; prefetching all of them would fire hundreds of raw
// fetches on open. The rest load lazily as the owner scrolls (CatalogCard's
// IntersectionObserver), which also jumps the queue for anything on screen.
const PREFETCH_MAX = 40

function initialOnline() {
  if (typeof window !== 'undefined' && typeof window.mobius?.online === 'boolean') return window.mobius.online
  if (typeof navigator !== 'undefined') return navigator.onLine
  return true
}

// Short facts on one line, separated the same way in every row.
function Meta({ items }) {
  return items.filter(Boolean).map((item, i) => <Fragment key={i}>{i ? ' · ' : ''}{item}</Fragment>)
}

// A skill's first heading is left out only when it is the title the screen shows.
const mdClass = (parsed, title = parsed?.title) => (
  parsed?.title === title && /^\s*#\s/.test(parsed?.content || '') ? 'sk-md sk-md--titled' : 'sk-md'
)

function thingsToKnow(compat) {
  return `${compat.caveats.length} ${compat.caveats.length === 1 ? 'thing' : 'things'} to know`
}

// The compatibility verdict: a dot and words. Where the notes can be opened
// from it, it is a button.
function CompatNote({ inst, compat, onOpen, expanded, title, className }) {
  if (inst?.status === 'unsupported') {
    return <span title={inst.reason}><StatusIndicator state="waiting" label={inst.chip} /></span>
  }
  if (!compat) return null
  if (compat.ok) return <StatusIndicator state="success" label="Works with Möbius" />
  if (!onOpen) return <StatusIndicator state="waiting" label={thingsToKnow(compat)} />
  return (
    <Button variant="ghost" size="sm" className={className} onClick={onOpen} title={title} aria-expanded={expanded}
      iconEnd={expanded === undefined ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}>
      <StatusIndicator state="waiting" label={thingsToKnow(compat)} />
    </Button>
  )
}

function CompatNotes({ compat }) {
  return (
    <Alert tone="warning" title="Good to know">
      <ul className="sk-list-notes">{compat.caveats.map((c) => <li key={c.kind}>{c.text}</li>)}</ul>
    </Alert>
  )
}

function InstalledRows({ rows, onOpen, compatById, label }) {
  return (
    <List className="sk-rows" label={label}>
      {rows.map((skill) => {
        const chip = provenanceChip(skill.provenance)
        const usage = usageLabel(skill.uses)
        const compat = compatById[skill.id]
        return (
          <ListRow key={skill.id} wrap chevron onClick={() => onOpen(skill.id)} title={skill.title}
            subtitle={<>
              {skill.description && <span className="sk-desc">{skill.description}</span>}
              <span className="sk-meta">
                <Meta items={[
                  <span className="sk-mono">{skill.id}</span>,
                  // Older platforms can list the skill files but cannot report
                  // provenance or usage; leave the fact out there instead of
                  // filling every row with an unhelpful "unknown".
                  (skill.provenance || usage || compat) && <span title={chip.title}>{chip.label}</span>,
                  usage,
                ]} />
              </span>
              {compat && <span className="sk-meta"><CompatNote compat={compat} /></span>}
            </>} />
        )
      })}
    </List>
  )
}

function RegistryRows({ rows, onOpen, label }) {
  return (
    <List className="sk-rows" label={label}>
      {rows.map((skill) => (
        <ListRow key={skill.key} wrap chevron onClick={() => onOpen(skill)} title={skill.name}
          subtitle={<>
            {skill.description && <span className="sk-desc">{skill.description}</span>}
            <span className="sk-meta">
              <Meta items={[<span className="sk-mono">{skill.path}</span>, 'not installed', skill.sourceLabel]} />
            </span>
          </>} />
      ))}
    </List>
  )
}

// One catalog card. Summaries prefetch in the background after the source
// scan; the IntersectionObserver only lets visible cards jump that queue (and
// is the fallback when the pool is cancelled mid-run). The open action is a
// REAL button (name + summary are its accessible content), so keyboard users
// can reach the skill page for every card, not just its Install control.
// Exported for the a11y render test.
export function CatalogCard({ skill, desc, installed, busy, anyBusy, compat, canInstall = true, onOpen, onLoad, onInstall, onCaveats, onRetry }) {
  const ref = useRef(null)

  useEffect(() => {
    if (desc || !ref.current || typeof IntersectionObserver === 'undefined') return undefined
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { onLoad(); obs.disconnect() }
    }, { rootMargin: '250px' })
    obs.observe(ref.current)
    return () => obs.disconnect()
  }, [desc])

  const loaded = desc && desc !== 'loading' && desc !== 'failed'
  // One closed installability result: an id that violates the name contract or
  // collides with a twin, OR a blocking compat caveat (a SKILL.md over the hard
  // fetch cap the backend rejects), makes this 'unsupported' — Install disabled,
  // not an amber-but-runnable action. Every control below derives from `inst`.
  const inst = installability(skill, compat)
  const supported = inst.status !== 'unsupported'
  return (
    <Card ref={ref} as="li" variant="plain" className="sk-card">
      <button type="button" className="sk-cardopen" onClick={onOpen}>
        <h3 className="sk-cardname">
          {skill.name}
          {installed && <Badge>installed</Badge>}
        </h3>
        <p className="sk-desc">
          {loaded ? desc.description
            : desc === 'failed' ? 'Could not load SKILL.md.'
              : 'Loading summary…'}
        </p>
      </button>
      <Stack direction="row" gap={2} align="center">
        {/* Install arms only once the exact SKILL.md AND its compat verdict
            are in hand — a quick tap can never install unreviewed bytes. On a
            failed fetch it stays disabled and Retry takes its place beside it. */}
        <Button
          size="sm" className="sk-install"
          // `anyBusy` (an install of ANY card in flight) disables the rest, so
          // installs never overlap — a completing install can't re-enable a
          // sibling that a stale write is about to touch. Enabled ONLY when the
          // closed result says installable (compat known, no blocking caveat).
          disabled={!canInstall || anyBusy || installed || inst.status !== 'installable' || !loaded}
          onClick={(e) => { e.stopPropagation(); onInstall() }}
          title={
            !canInstall ? 'Catalog installs need a newer Möbius version'
              : inst.status === 'unsupported' ? inst.reason
              : installed ? 'Already in your agent’s skills'
                : inst.status === 'loading' || !loaded ? 'Install unlocks once the skill has loaded'
                  : anyBusy ? 'Another skill is installing…'
                    : 'Install this skill for your agent'
          }
        >
          {!canInstall ? 'Update needed' : inst.status === 'unsupported' ? 'Unsupported' : installed ? 'Installed' : busy ? 'Installing…' : 'Install'}
        </Button>
        {desc === 'failed' && supported && (
          <Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); onRetry() }}>Retry</Button>
        )}
        <CompatNote inst={inst} compat={compat} title="See what to know before installing"
          onOpen={(e) => { e.stopPropagation(); onCaveats() }} />
      </Stack>
    </Card>
  )
}

// The catalog screen: curated sources → one git-trees scan each → flat cards.
// Rendered as a hidden-not-unmounted overlay so scan results and scroll
// survive closing and reopening it.
function CatalogScreen({ visible, authHeaders, existingSkills, canInstall, installContractVersion, onInstalled, onClose, target, syncStatus }) {
  const [sources, setSources] = useState(DEFAULT_SOURCES)
  const [sourcesReady, setSourcesReady] = useState(false)
  const [open, setOpen] = useState(null) // { source } | null = source list
  const [skillList, setSkillList] = useState(null)
  const [descs, setDescs] = useState({}) // dir -> { ...summary, raw } | 'loading' | 'failed'
  const [filter, setFilter] = useState('')
  const [detailDir, setDetailDir] = useState(null) // dir open as a full page
  const [direct, setDirect] = useState(false) // opened on one skill, not by browsing
  const [showCaveats, setShowCaveats] = useState(false)
  const [busyDir, setBusyDir] = useState(null)
  const [scanBusy, setScanBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const descsRef = useRef(descs)
  descsRef.current = descs
  const inflightRef = useRef(new Set()) // synchronous dedupe (descs lags a render)
  const prefetcherRef = useRef(null)
  const compatCacheRef = useRef({}) // dir -> assessCompat result, per source scan
  const scrollRef = useRef(null)
  const backRef = useRef(null)
  const listScrollRef = useRef(0) // card-list offset, restored when a page closes
  // Every scan takes a generation token; a response carrying a stale token is
  // dropped, so a slow source A can never overwrite state after B is current.
  const guardRef = useRef(null)
  if (!guardRef.current) guardRef.current = createGenerationGuard()
  const consumedTargetRef = useRef(null)

  // The catalog is a sibling full-screen surface over the installed list. Its
  // first visible control owns focus immediately; no hidden list control can
  // become the active element during the transition.
  useEffect(() => {
    if (visible) backRef.current?.focus()
  }, [visible])

  useEffect(() => {
    // Sources are app data: a saved sources.json overrides the defaults, so
    // "add this repo as a source" is a chat request, not a code change. The
    // override is normalized before anything renders or builds URLs from it —
    // ill-typed or hostile entries are dropped, and an override with nothing
    // valid keeps the defaults.
    const storage = window.mobius?.storage
    if (storage && typeof storage.get === 'function') {
      Promise.resolve(storage.get('sources.json'))
        .then((saved) => {
          const cleaned = normalizeSources(saved)
          if (cleaned.length) setSources(cleaned)
        })
        .catch(() => {})
        .finally(() => setSourcesReady(true))
    } else {
      setSourcesReady(true)
    }
    return () => prefetcherRef.current?.cancel()
  }, [])

  useEffect(() => {
    // Owner browsing is the natural freshness signal for the agent's cached
    // catalog index — fire-and-forget; the server's 24h gate absorbs repeats.
    // It waits for a saved source list so the index scans what the owner sees.
    if (!visible || !canInstall || !sourcesReady) return
    refreshCatalogIndex((...args) => fetch(...args), authHeaders, sources).catch(() => {})
  }, [visible, canInstall, sourcesReady, sources])

  // The sources list, the card list, and the skill page all share this one
  // scroller, so a scrolled card list would otherwise bleed its offset into
  // the page. Open a page at the top; restore the list position on the way back.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (detailDir) {
      listScrollRef.current = el.scrollTop
      el.scrollTop = 0
    } else {
      el.scrollTop = listScrollRef.current
    }
  }, [detailDir])

  const proxied = async (url) => {
    const res = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`, { headers: authHeaders })
    if (!res.ok) throw new Error(`fetch failed (${res.status}) for ${url}`)
    return res.text()
  }

  const loadDescription = async (source, dir, oid, token, { force = false } = {}) => {
    if (!force && (descsRef.current[dir] || inflightRef.current.has(dir))) return
    inflightRef.current.add(dir)
    if (!guardRef.current.isCurrent(token)) return
    setDescs((d) => ({ ...d, [dir]: 'loading' }))
    try {
      // Keep the raw markdown next to the summary: the card only needs the
      // description, but the full-page detail view renders the whole file.
      // Fetched at the scan's pinned OID — the previewed bytes are the exact
      // bytes an install of this scan would materialize.
      const text = await proxied(rawSkillUrl(source, dir, oid))
      if (!guardRef.current.isCurrent(token)) return
      setDescs((d) => ({ ...d, [dir]: { ...catalogSummary(text), raw: text } }))
    } catch {
      if (!guardRef.current.isCurrent(token)) return
      setDescs((d) => ({ ...d, [dir]: 'failed' }))
    }
  }

  const retryDescription = (dir) => {
    if (!open) return
    inflightRef.current.delete(dir)
    loadDescription(open.source, dir, open.oid, open.token, { force: true })
  }

  const openSource = async (source, targetDir = null) => {
    prefetcherRef.current?.cancel()
    const token = guardRef.current.next()
    setOpen({ source }); setDirect(targetDir !== null)
    setSkillList(null); setDescs({}); setFilter(''); setDetailDir(null)
    setScanBusy(true); setError(null); setNotice(null)
    inflightRef.current = new Set()
    compatCacheRef.current = {}
    listScrollRef.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    try {
      // Pin this scan to one immutable commit: tree, previews, verdicts, and
      // the install POST all name this OID.
      const oid = commitOidOf(JSON.parse(await proxied(resolveCommitUrl(source))))
      if (!oid) throw new Error('could not pin this source to a commit')
      if (!guardRef.current.isCurrent(token)) return
      const data = JSON.parse(await proxied(treeScanUrl(source, oid)))
      if (!guardRef.current.isCurrent(token)) return
      if (!Array.isArray(data.tree)) throw new Error(data.message || 'unexpected GitHub response (no tree)')
      if (data.truncated) {
        // An incomplete listing is an error, not a catalog — arbitrary skills
        // would silently be missing from what looks like a complete list.
        throw new Error(
          'GitHub truncated the listing for this source, so results would be '
          + 'incomplete. Use a source with a narrower path.',
        )
      }
      // Re-prefix the scoped tree to repo-relative paths; keep it on `open` —
      // the compat badge predicts installer behavior from it, zero refetches.
      const fullTree = prefixTree(data.tree, source.path)
      const skills = treeToSkills(fullTree, source.path)
      setOpen({ source, oid, token, tree: fullTree })
      setSkillList(skills)
      window.mobius?.signal?.('item_opened', { type: 'catalog-source', slug: source.repo })
      if (targetDir) {
        const targetSkill = skills.find((skill) => skill.dir === targetDir)
        if (!targetSkill) throw new Error('This skill is no longer present in the registry source.')
        setDetailDir(targetDir)
        loadDescription(source, targetDir, oid, token)
        window.mobius?.signal?.('item_opened', { type: 'catalog-skill', slug: targetDir })
      }
      const prefetcher = createSummaryPrefetcher({
        loadOne: (dir) => loadDescription(source, dir, oid, token),
      })
      prefetcherRef.current = prefetcher
      // Only warm the first screenful-plus; a big source (hundreds of skills)
      // must not fire hundreds of raw fetches on open. The CatalogCard
      // IntersectionObserver lazily loads the rest as the owner scrolls.
      prefetcher.start(skills.slice(0, PREFETCH_MAX).map((s) => s.dir))
    } catch (e) {
      if (!guardRef.current.isCurrent(token)) return
      setError(String(e?.message || e))
      window.mobius?.signal?.('error', { message: String(e?.message || e), source: 'catalog_scan' })
    } finally {
      if (guardRef.current.isCurrent(token)) setScanBusy(false)
    }
  }

  useEffect(() => {
    if (!visible) return
    if (target && consumedTargetRef.current !== target.key) {
      consumedTargetRef.current = target.key
      openSource(target.source, target.dir)
    } else if (direct) {
      // Browsing the catalogs later starts at their list, not at that one skill.
      backToSources()
    }
  }, [visible, target])

  const backToSources = () => {
    prefetcherRef.current?.cancel()
    guardRef.current.cancel() // in-flight scan/preview responses become stale
    setOpen(null); setDirect(false)
    setSkillList(null); setError(null); setNotice(null); setDetailDir(null); setFilter('')
    listScrollRef.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  // withCaveats: a card's amber chip opens the page with the notes already out.
  const openSkillPage = (dir, withCaveats = false) => {
    setDetailDir(dir)
    setShowCaveats(!!withCaveats)
    if (open) loadDescription(open.source, dir, open.oid, open.token)
    window.mobius?.signal?.('item_opened', { type: 'catalog-skill', slug: dir })
  }

  const install = async (source, dir) => {
    if (!canInstall) return
    // The scan token this op belongs to: presentation (notice/error) is written
    // back only if the owner is still on this same source view when it settles.
    const opToken = open?.token
    setBusyDir(dir); setError(null); setNotice(null)
    try {
      // Install the exact revision that was previewed: the scan's pinned OID,
      // never the mutable branch name.
      const res = await fetch('/api/skills/install', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(catalogInstallPayload(
          source, dir, open?.oid, installContractVersion,
        )),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || `install failed (${res.status})`)
      if (!data?.skill?.id) throw new Error('install succeeded without a skill result')
      window.mobius?.signal?.('skill_installed', { slug: data.skill.id, source: source.repo })
      // The confirmed mutation updates the root-owned list first, then the
      // awaited refresh reconciles every other skill. If that refresh fails,
      // the successful install remains visible and cannot be repeated.
      await onInstalled(data.skill)
      if (guardRef.current.isCurrent(opToken)) {
        setNotice(`Installed "${data.skill.name}" — it's in your agent's skills now.`)
      }
    } catch (e) {
      if (guardRef.current.isCurrent(opToken)) setError(String(e?.message || e))
      window.mobius?.signal?.('error', { message: String(e?.message || e), source: 'skill_install' })
    } finally {
      // Clear the busy marker only if it still refers to THIS op — a later
      // install of a different dir must not be re-enabled by this one finishing.
      setBusyDir((cur) => (cur === dir ? null : cur))
    }
  }

  const update = async (source, dir, existing) => {
    if (!canInstall || !catalogUpdateAvailability(existing, source).supported) return
    const opToken = open?.token
    setBusyDir(dir); setError(null); setNotice(null)
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(existing.id)}`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(catalogUpdatePayload(existing, source, dir, open?.oid)),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || `update failed (${res.status})`)
      if (!data?.skill?.id) throw new Error('update succeeded without a skill result')
      window.mobius?.signal?.('skill_updated', {
        slug: data.skill.id,
        source: source.repo,
        changed: !!data.changed,
      })
      await onInstalled(data.skill)
      if (guardRef.current.isCurrent(opToken)) {
        setNotice(data.changed
          ? `Updated "${data.skill.name}" — the previous version is preserved in git history.`
          : `"${data.skill.name}" is already current and is now managed by Skills.`)
      }
    } catch (e) {
      if (guardRef.current.isCurrent(opToken)) setError(String(e?.message || e))
      window.mobius?.signal?.('error', { message: String(e?.message || e), source: 'skill_update' })
    } finally {
      setBusyDir((cur) => (cur === dir ? null : cur))
    }
  }

  const shown = useMemo(() => {
    if (!skillList) return null
    const q = filter.trim().toLowerCase()
    if (!q) return skillList
    return skillList.filter((s) => s.dir.toLowerCase().includes(q))
  }, [skillList, filter])

  // The way back is one step, named after the screen it opens. A skill opened
  // straight from search or an installed skill goes back to where it came from.
  const back = !open || direct ? { label: 'Skills', onClick: onClose }
    : detailDir ? { label: open.source.label, onClick: () => setDetailDir(null) }
      : { label: 'Skill catalogs', onClick: backToSources }

  const detailName = detailDir ? detailDir.split('/').pop() : null
  const detailSkill = detailDir && skillList ? skillList.find((s) => s.dir === detailDir) : null
  // Installed-ness compares the id an install would actually create (lowercased
  // basename), matching the server's derivation, against the single root set —
  // existingIds, derived from /api/skills and refreshed after every install and
  // uninstall. No session-local overlay, so this never lies "Installed" about a
  // skill that was removed elsewhere.
  const detailIdForInstalled = detailName ? installIdOf(detailName) : null
  const detailUpdateTarget = detailIdForInstalled != null
    ? catalogUpdateTarget(existingSkills, open?.source, detailDir, detailIdForInstalled)
    : null
  const detailIdCollision = detailIdForInstalled != null
    ? existingSkills.get(detailIdForInstalled) || null
    : null
  const detailExisting = detailUpdateTarget || detailIdCollision
  const detailInstalled = detailExisting != null
  const detailUpdateAvailability = catalogUpdateAvailability(detailUpdateTarget, open?.source)
  const detailCanUpdate = detailUpdateAvailability.supported
  const detailEntry = detailDir ? descs[detailDir] : null
  const detailLoaded = detailEntry && detailEntry !== 'loading' && detailEntry !== 'failed'
  const detailHtml = useMemo(() => {
    if (!detailLoaded) return ''
    // The platform generation that lacks the skills API also resolves Marked's
    // documented named export through its UMD browser build, where it becomes
    // undefined. Compatibility mode renders safe plain text below instead.
    if (!canInstall) return ''
    try {
      return DOMPurify.sanitize(marked.parse(parseSkill('SKILL.md', detailEntry.raw || '').content || ''))
    } catch (err) {
      window.mobius?.signal?.('error', { message: String(err?.message || err), source: 'markdown_render' })
      return ''
    }
  }, [detailEntry, canInstall])

  // Pre-install compat, per card: predict what the installer would drop, from
  // the tree scan we already have. A verdict appears once a card's SKILL.md is
  // loaded; cached per dir (cleared each scan) so every new description doesn't
  // re-assess the whole list against the tree.
  const compatByDir = useMemo(() => {
    if (!Array.isArray(open?.tree) || !skillList) return {}
    const cache = compatCacheRef.current
    const out = {}
    for (const s of skillList) {
      const d = descs[s.dir]
      if (!d || d === 'loading' || d === 'failed') continue
      out[s.dir] = cache[s.dir] || (cache[s.dir] = assessCompat(open.tree, s.dir, d.raw || ''))
    }
    return out
  }, [open, skillList, descs])
  const compat = (detailDir && compatByDir[detailDir]) || null
  // The detail Install button mirrors the card's rule from the same closed
  // result: invalid/duplicate id or a blocking compat caveat -> unsupported.
  const detailInst = installability(detailSkill, compat)

  // An amber verdict must be on screen BEFORE the first moment Install can be
  // tapped — the notes open themselves rather than waiting behind the chip.
  useEffect(() => {
    if (detailDir && compat && !compat.ok) setShowCaveats(true)
  }, [detailDir, compat])

  // Links in a catalog SKILL.md: external → new tab; relative refs are the
  // (not-yet-installed) skill's own bundled resources — blocked so the app
  // stays mounted, never misread as other skills.
  function onDetailClick(e) {
    const a = e.target.closest && e.target.closest('a')
    if (!a) return
    const link = classifyLink(a.getAttribute('href'), { dirSkill: true })
    if (link.kind === 'anchor') return
    e.preventDefault()
    if (link.kind === 'external') window.open(link.url, '_blank', 'noopener,noreferrer')
  }

  return (
    <AppShell
      className="sk-cat" style={visible ? undefined : { display: 'none' }} aria-hidden={!visible}
      bodyRef={scrollRef}
      header={(
        <AppHeader
          back={{ ref: backRef, ...back }}
          actions={detailDir && open ? <>
            {/* Same arming rule as the cards: no install before the exact
                SKILL.md and its verdict are on screen, and never when the closed
                result is anything but installable. */}
            <Button
              disabled={!canInstall || busyDir !== null || (detailInstalled && !detailCanUpdate) || detailInst.status !== 'installable' || !detailLoaded}
              onClick={() => (detailInstalled
                ? update(open.source, detailDir, detailUpdateTarget)
                : install(open.source, detailDir))}
              title={
                !canInstall ? 'Catalog installs need a newer Möbius version'
                  : detailInst.status === 'unsupported' ? detailInst.reason
                  : detailInstalled && !detailCanUpdate ? detailUpdateAvailability.reason
                    : detailInstalled ? 'Replace this skill with the reviewed catalog revision'
                    : detailInst.status === 'loading' || !detailLoaded ? 'Install unlocks once the skill has loaded'
                      : 'Install this skill for your agent'
              }
            >
              {!canInstall ? 'Update needed'
                : detailInst.status === 'unsupported' ? 'Unsupported'
                  : busyDir === detailDir ? (detailInstalled ? 'Updating…' : 'Installing…')
                    : detailInstalled && detailCanUpdate ? 'Update'
                      : detailUpdateTarget ? 'Update unavailable'
                        : detailInstalled ? 'Managed elsewhere'
                        : 'Install'}
            </Button>
            <IconButton
              variant="outline" icon={<ExternalLink />} label="View on GitHub"
              title="View on GitHub (at the reviewed revision)"
              href={githubSkillUrl(open.source, detailDir, open.oid)} target="_blank" rel="noopener noreferrer"
            />
          </> : undefined}
        >
          {(error || notice || !canInstall) && (
            <Stack gap={2}>
              {error && <Alert tone="danger">{error}</Alert>}
              {notice && !error && <Alert tone="success">{notice}</Alert>}
              {!canInstall && (
                <Alert>Browsing still works. Installing from catalogs needs a newer Möbius version.</Alert>
              )}
            </Stack>
          )}
        </AppHeader>
      )}
    >
      <ContentContainer>
        <PageHeader large title={detailDir ? detailName : open ? open.source.label : 'Skill catalogs'} description={syncStatus} />
        {!open && (
          <Stack gap={4}>
            <p className="m-section__description">
              Public catalogs that host installable skills. Open one to see every skill it
              holds. For a broader search or a custom skill, ask in whichever chat you choose.
            </p>
            <List className="sk-rows" label="Skill catalogs">
              {sources.map((s) => (
                <ListRow key={sourceKey(s)} wrap chevron onClick={() => openSource(s)} title={s.label}
                  subtitle={<>
                    {s.blurb && <span className="sk-desc">{s.blurb}</span>}
                    <span className="sk-meta sk-mono">{s.repo}{s.path ? `/${s.path}` : ''}</span>
                  </>} />
              ))}
            </List>
          </Stack>
        )}

        {detailDir && (
          <Stack gap={4}>
            {(detailInst.status === 'unsupported' || compat) && (
              <div>
                <CompatNote className="sk-notes" inst={detailInst} compat={compat} expanded={showCaveats} onOpen={() => setShowCaveats((v) => !v)} />
              </div>
            )}
            {showCaveats && compat && !compat.ok && <CompatNotes compat={compat} />}
            {detailEntry === 'failed' ? (
              <ErrorState title="Couldn’t load this skill" onRetry={() => retryDescription(detailDir)}
                actions={open && (
                  <Button variant="outline" iconEnd={<ExternalLink />} href={githubSkillUrl(open.source, detailDir, open.oid)}
                    target="_blank" rel="noopener noreferrer">Read on GitHub</Button>
                )}>
                SKILL.md for “{detailName}” couldn’t be fetched from GitHub, so
                it can’t be reviewed — and Install stays off until it can.
              </ErrorState>
            ) : detailLoaded ? (
              canInstall ? (
                <div className={mdClass(parseSkill('SKILL.md', detailEntry.raw || ''), detailName)}
                  onClick={onDetailClick} dangerouslySetInnerHTML={{ __html: detailHtml }} />
              ) : (
                <pre className="sk-md sk-plain">{parseSkill('SKILL.md', detailEntry.raw || '').content || ''}</pre>
              )
            ) : (
              <LoadingState />
            )}
          </Stack>
        )}

        {open && !detailDir && (
          <Stack gap={3}>
            {skillList?.length > 8 && (
              <div className="sk-filter">
                <SearchField value={filter} onChange={setFilter} label="Filter skills" placeholder={`Filter ${skillList.length} skills…`} />
              </div>
            )}
            {skillList !== null && (
              <p className="m-section__description">{skillList.length} {skillList.length === 1 ? 'skill' : 'skills'}</p>
            )}
            {scanBusy && <LoadingState label={`Scanning ${open.source.repo}…`} />}
            {shown && shown.length > 0 && (
              <Stack as="ul" gap={0} className="sk-cards" aria-label="Skills in this catalog">
                {shown.map((s) => (
                  <CatalogCard
                    key={s.dir}
                    skill={s}
                    desc={descs[s.dir]}
                    installed={existingSkills.has(s.id) || !!catalogUpdateTarget(existingSkills, open.source, s.dir, s.id)}
                    busy={busyDir === s.dir}
                    anyBusy={busyDir !== null}
                    compat={compatByDir[s.dir] || null}
                    canInstall={canInstall}
                    onOpen={() => openSkillPage(s.dir)}
                    onLoad={() => loadDescription(open.source, s.dir, open.oid, open.token)}
                    onInstall={() => install(open.source, s.dir)}
                    onCaveats={() => openSkillPage(s.dir, true)}
                    onRetry={() => retryDescription(s.dir)}
                  />
                ))}
              </Stack>
            )}
            {shown && shown.length === 0 && !scanBusy && (
              <EmptyState icon={<Search />} title={skillList.length ? 'No matches' : 'No skills here'}>
                {skillList.length ? `No skills match “${filter}”.` : 'No SKILL.md files found in this source.'}
              </EmptyState>
            )}
          </Stack>
        )}
      </ContentContainer>
    </AppShell>
  )
}

export default function SkillsApp({ appId, token }) {
  const [skills, setSkills] = useState(null) // null = never loaded; [] or [..] = last-known-good
  const [systemPromptApps, setSystemPromptApps] = useState([])
  const [skillsMode, setSkillsMode] = useState('unknown') // full API or read-only legacy fallback
  const [installContractVersion, setInstallContractVersion] = useState(0)
  const [loadError, setLoadError] = useState(null) // user-facing copy for the latest failed load
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [registryItems, setRegistryItems] = useState(null)
  const [registryBusy, setRegistryBusy] = useState(true)
  const [registryError, setRegistryError] = useState(null)
  const [selected, setSelected] = useState(null) // id of open skill
  const [contents, setContents] = useState({}) // id -> { status, text } (lazy detail fetch)
  const [removeArmed, setRemoveArmed] = useState(false)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [copyState, setCopyState] = useState('') // '' | 'ok' | 'fail'
  const copyTimerRef = useRef(null)
  const [removeError, setRemoveError] = useState(null)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [catalogMounted, setCatalogMounted] = useState(false)
  const [catalogTarget, setCatalogTarget] = useState(null)
  const [online, setOnline] = useState(initialOnline)
  const [instCompat, setInstCompat] = useState({}) // id -> assessInstalled verdict (installed:* skills)
  const [showInstCaveats, setShowInstCaveats] = useState(false)
  const [linkNotice, setLinkNotice] = useState(null) // tapped bundled-resource link
  const mainScrollRef = useRef(null)
  const mainListScrollRef = useRef(0) // list offset, restored when a detail closes
  // Detail and catalog are sibling routes inside one full-screen app surface,
  // so one sentinel owns both. Swapping siblings changes only the visible
  // route; it never races a physical Back pop against a second push.
  const surfaceNavRef = useRef(null)
  if (!surfaceNavRef.current) {
    surfaceNavRef.current = createDetailNav({
      label: 'skills-surface',
      getNavOpen: () => window.mobius?.nav?.open,
      onShow: (route) => {
        if (route?.kind === 'catalog') {
          setSelected(null)
          setCatalogMounted(true)
          setCatalogOpen(true)
          window.mobius?.signal?.('item_opened', { type: 'catalog' })
        } else {
          setCatalogOpen(false)
          setSelected(route?.id || null)
          if (route?.id) window.mobius?.signal?.('item_opened', { type: 'skill', slug: route.id })
        }
      },
      onClose: () => { setSelected(null); setCatalogOpen(false) },
    })
  }
  const surfaceNav = surfaceNavRef.current
  const readySignalledRef = useRef(false) // gate app_ready to the first successful load
  const refreshCountRef = useRef(0) // in-flight refresh count, so the spinner ends on the LAST
  const catalogTargetKeyRef = useRef(0)
  const contentGenRef = useRef(0) // detail/compat fetch generation — newest wins
  const contentsRef = useRef(contents)
  contentsRef.current = contents
  const registryLoaderRef = useRef(null)
  if (!registryLoaderRef.current) {
    registryLoaderRef.current = createCatalogIndexLoader({
      fetchImpl: (...args) => fetch(...args),
      onItems: (items) => {
        setRegistryItems(items)
        setRegistryError(null)
        setRegistryBusy(false)
      },
    })
  }
  const systemPromptAppsLoaderRef = useRef(null)
  if (!systemPromptAppsLoaderRef.current) {
    systemPromptAppsLoaderRef.current = createSystemPromptAppsLoader({
      fetchImpl: (...args) => fetch(...args),
      onApps: setSystemPromptApps,
    })
  }
  const skillsLoaderRef = useRef(null)
  if (!skillsLoaderRef.current) {
    skillsLoaderRef.current = createSkillsLoader({
      fetchImpl: (...args) => fetch(...args),
    })
  }

  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token])

  // A failed refresh must NOT wipe the already-loaded list. load() keeps the
  // last-known-good `skills` on failure and only records `loadError`; the full
  // error empty state is reserved for the very first load (skills === null).
  async function load({ isRefresh = false } = {}) {
    // Fire-and-forget by construction: Refresh completion depends only on the
    // skills request. Both loaders ignore stale generations when requests
    // overlap — an older /api/skills response can never overwrite a newer
    // list, error state, or the app_ready count.
    systemPromptAppsLoaderRef.current.load(authHeaders)
    const result = await skillsLoaderRef.current.load(authHeaders)
    // Return the settled outcome so mutation callers (uninstall/install) can
    // tell a real reconciliation from a swallowed failure instead of assuming
    // the list is "already current."
    if (!result.applied) return { applied: false, ok: false } // superseded
    if (result.ok) {
      setSkills(result.rows)
      setSkillsMode(result.mode || 'full')
      setInstallContractVersion(result.installContractVersion || 0)
      setLoadError(null)
      if (!readySignalledRef.current) {
        readySignalledRef.current = true
        window.mobius?.signal?.('app_ready', { item_count: result.rows.length })
      }
    } else {
      setLoadError(friendlyLoadError(result.error))
      window.mobius?.signal?.('error', {
        message: String(result.error?.message || result.error),
        source: isRefresh ? 'refresh' : 'load',
      })
      // Keep the last-known-good list intact; on the first load skills stays null.
    }
    return { applied: true, ok: result.ok }
  }

  async function loadRegistry() {
    setRegistryBusy(true)
    setRegistryError(null)
    const result = await registryLoaderRef.current.load(authHeaders)
    if (!result.applied) return
    if (!result.ok || result.error) {
      setRegistryError('The skill registry could not be loaded. You can still search installed skills or browse catalogs.')
      window.mobius?.signal?.('error', {
        message: String(result.error?.message || result.error),
        source: 'registry_load',
      })
    }
    setRegistryBusy(false)
  }

  useEffect(() => {
    load()
    loadRegistry()
    return () => {
      systemPromptAppsLoaderRef.current.invalidate()
      skillsLoaderRef.current.invalidate()
      registryLoaderRef.current.invalidate()
    }
  }, []) // the skills API has no subscribe(); refresh is explicit

  async function refresh() {
    // Ref-count overlapping refreshes: an older call finishing first must not
    // flip the spinner off while a newer one is still in flight.
    refreshCountRef.current += 1
    setRefreshing(true)
    contentGenRef.current += 1 // invalidate in-flight detail/compat fetches
    setContents({}) // an explicit refresh also drops cached detail markdown
    setInstCompat({}) // compat verdicts derive from that markdown — drop them too
    try {
      await Promise.all([load({ isRefresh: true }), loadRegistry()])
    } finally {
      refreshCountRef.current -= 1
      if (refreshCountRef.current === 0) setRefreshing(false)
    }
  }

  async function acceptInstalledSkill(rawSkill) {
    setSkills((rows) => mergeConfirmedSkill(rows, rawSkill))
    return load({ isRefresh: true })
  }

  // React reuses the scroller DOM node when the list swaps to the detail tree
  // (same element type, same position), so a scrolled list would open every
  // skill part-way down the page. Open at the top; restore the list offset on
  // the way back. Same fix as the catalog screen's shared scroller.
  useEffect(() => {
    const el = mainScrollRef.current
    if (!el) return
    if (selected) {
      mainListScrollRef.current = el.scrollTop
      el.scrollTop = 0
    } else {
      el.scrollTop = mainListScrollRef.current
    }
  }, [selected])

  // Track connectivity for the Offline pill (silent-sync: pill only when offline).
  useEffect(() => {
    if (typeof window.mobius?.onOnlineChange === 'function') {
      return window.mobius.onOnlineChange((next) => setOnline(!!next))
    }
    // Runtime fallback: standalone/older shells may expose only browser events.
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    if (typeof window.mobius?.online === 'boolean') setOnline(window.mobius.online)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])

  // Open (or cross-link-swap) a skill detail through the await-ready state
  // machine. All the sentinel lifecycle + race handling lives in detailNav.
  const openSkill = (id) => surfaceNav.open({ kind: 'skill', id })
  const closeSkill = () => surfaceNav.close()
  const openCatalog = () => surfaceNav.open({ kind: 'catalog' })
  // Browsing starts at the catalog list, not at a skill reviewed earlier.
  const browseCatalogs = () => { setCatalogTarget(null); openCatalog() }
  const closeCatalog = () => surfaceNav.close()
  const openRegistrySkill = (skill) => {
    const source = {
      label: skill.sourceLabel || skill.repo,
      repo: skill.repo,
      // Scan this exact skill subtree. The catalog screen still pins the repo
      // commit, fetches the complete SKILL.md, and runs its compatibility
      // review before Install can become active.
      path: skill.path,
      ref: skill.ref,
    }
    setCatalogTarget({
      key: ++catalogTargetKeyRef.current,
      source,
      dir: skill.path,
    })
    openCatalog()
  }

  // If a refresh drops the currently-open skill, close the detail so we don't
  // leak the nav sentinel (a later device back would otherwise be consumed).
  useEffect(() => {
    if (selected && skills && !skills.some((s) => s.id === selected)) closeSkill()
  }, [selected, skills])

  const current = selected && skills ? skills.find((s) => s.id === selected) : null

  // Lazy detail fetch: the list is metadata-only now, so the full markdown is
  // pulled from shared storage the first time a skill opens (then cached until
  // an explicit refresh).
  useEffect(() => {
    if (!current || contentsRef.current[current.id]) return
    const { id } = current
    const path = skillContentPath(current)
    // Newest-generation-wins: a refresh (which clears the cache) bumps the
    // generation, so a detail fetch that started earlier can't complete late
    // and overwrite the freshly-invalidated state with stale bytes.
    const gen = contentGenRef.current
    setContents((c) => ({ ...c, [id]: { status: 'loading' } }))
    fetch(path, { headers: authHeaders })
      .then(async (r) => {
        if (!r.ok) throw new Error(`content ${r.status}`)
        const text = await r.text()
        if (gen !== contentGenRef.current) return
        setContents((c) => ({ ...c, [id]: { status: 'ready', text } }))
      })
      .catch((err) => {
        window.mobius?.signal?.('error', { message: String(err?.message || err), source: 'skill_load', status: 0 })
        if (gen !== contentGenRef.current) return
        setContents((c) => ({ ...c, [id]: { status: 'failed' } }))
      })
  }, [selected, skills])

  // Assess every installed:* skill in the background once the list loads, so
  // the chip shows on the top-level rows too — not only after opening one.
  // Sequential on purpose: a handful of installed skills at most, and the
  // fetched markdown seeds the detail cache so opening the skill is instant.
  useEffect(() => {
    if (!skills) return undefined
    const todo = skills.filter((s) => isUninstallable(s.provenance) && !instCompat[s.id])
    if (!todo.length) return undefined
    let stale = false
    ;(async () => {
      for (const s of todo) {
        // v2 and the platform API ship together, so an installed row always
        // carries the authoritative `files` inventory. A row without it is a
        // contract violation, not a legacy case to walk around with a partial
        // shared-list crawl — skip it (no verdict beats a wrong one).
        if (s.files == null) continue
        try {
          const res = await fetch(skillContentPath(s), { headers: authHeaders })
          if (!res.ok) continue
          const raw = await res.text()
          if (stale) return
          setContents((c) => (c[s.id] ? c : { ...c, [s.id]: { status: 'ready', text: raw } }))
          setInstCompat((m) => ({ ...m, [s.id]: assessInstalled(s.files, raw) }))
        } catch { /* no verdict beats a wrong one */ }
        if (stale) return
      }
    })()
    return () => { stale = true }
  }, [skills])

  // Post-install compat for the open skill. installed:* provenance only —
  // seed and agent-authored skills are written against this instance and
  // routinely mention files elsewhere in /data, which would read as false
  // alarms here. Keyed off the authoritative `files` inventory only.
  useEffect(() => {
    if (!current || !isUninstallable(current.provenance)) return undefined
    const { id } = current
    const entry = contents[id]
    if (entry?.status !== 'ready' || instCompat[id]) return undefined
    if (current.files == null) return undefined // require the authoritative inventory
    const verdict = assessInstalled(current.files, entry.text || '')
    setInstCompat((m) => ({ ...m, [id]: verdict }))
    return undefined
  }, [current, contents])

  // Uninstall is a two-tap: first tap arms (danger ring + explainer), a second
  // within 4s executes. Modal confirms don't exist inside the sandboxed iframe.
  useEffect(() => {
    setRemoveArmed(false); setRemoveError(null); setShowInstCaveats(false); setLinkNotice(null)
  }, [selected])
  useEffect(() => {
    if (!removeArmed) return undefined
    const t = setTimeout(() => setRemoveArmed(false), 4000)
    return () => clearTimeout(t)
  }, [removeArmed])

  async function deleteSkill(id) {
    const res = await fetch(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: authHeaders,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.detail || `uninstall ${res.status}`)
    window.mobius?.signal?.('skill_uninstalled', { slug: id })
  }

  async function uninstallCurrent() {
    if (!current || removeBusy) return
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const removedId = current.id
      await deleteSkill(removedId)
      // The DELETE is confirmed, so the skill is gone regardless of what the
      // reconciling reload does next. Drop it from authoritative local state
      // NOW: if load() then fails (it swallows the error into loadError and
      // returns ok:false), the list still must not show a skill the server
      // already removed. The awaited reload is the full reconciliation on top.
      setSkills((rows) => (Array.isArray(rows) ? rows.filter((s) => s.id !== removedId) : rows))
      await load({ isRefresh: true })
      closeSkill()
    } catch (err) {
      setRemoveError(String(err?.message || err))
      window.mobius?.signal?.('error', { message: String(err?.message || err), source: 'skill_uninstall' })
    } finally {
      setRemoveBusy(false)
      setRemoveArmed(false)
    }
  }

  // Keep the app mounted when a link is tapped inside a rendered skill.
  function onDetailClick(e) {
    const a = e.target.closest && e.target.closest('a')
    if (!a) return
    // Inside a directory skill, relative links name that skill's own bundled
    // files — never other top-level skills (that convention is flat-skill
    // only, preserved below).
    const link = classifyLink(a.getAttribute('href'), { dirSkill: !!current?.is_dir })
    if (link.kind === 'anchor') return // in-page fragment — harmless, leave default
    if (link.kind === 'resource') {
      e.preventDefault()
      setLinkNotice(
        `“${link.path}” is a file bundled inside this skill. The agent reads `
        + 'it when using the skill — ask in chat if you want to see it.',
      )
      return
    }
    if (link.kind === 'skill') {
      e.preventDefault()
      if (skills && skills.some((s) => s.id === link.slug)) {
        openSkill(link.slug)
      } else {
        window.mobius?.signal?.('error', { message: `unknown skill link ${link.slug}`, source: 'skill_link' })
      }
      return
    }
    if (link.kind === 'external') {
      e.preventDefault()
      window.open(link.url, '_blank', 'noopener,noreferrer')
      return
    }
    // Unsupported protocol or sub-path: block the navigation, keep the app up.
    e.preventDefault()
    window.mobius?.signal?.('error', { message: `blocked link (${link.reason})`, source: 'skill_link' })
  }

  const existingSkills = useMemo(
    () => new Map((skills || []).map((s) => [s.id, s])),
    [skills],
  )
  const existingIds = useMemo(() => new Set(existingSkills.keys()), [existingSkills])
  const hasQuery = query.trim().length > 0
  const filtered = useMemo(() => {
    if (!skills) return []
    const q = query.trim().toLowerCase()
    if (!q) return skills
    return skills.filter((s) =>
      s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
  }, [skills, query])
  const registrySearch = useMemo(
    () => searchCatalog(registryItems || [], query, existingIds),
    [registryItems, query, existingIds],
  )

  // Search analytics for Reflection: emit once per settled query (debounced so a
  // single search isn't counted once per keystroke). Payload is counts only —
  // never the raw term, which is free-text owner input. Wait for the registry
  // cache as well as the debounce so a slow first load cannot emit a false
  // no-results event for a query that has public matches.
  useEffect(() => {
    const q = query.trim()
    if (!q || registryBusy) return
    const t = setTimeout(() => {
      const resultCount = filtered.length + registrySearch.total
      window.mobius?.signal?.('search_performed', { query_length: q.length, result_count: resultCount })
      if (resultCount === 0) window.mobius?.signal?.('search_no_results', { query_length: q.length })
    }, 500)
    return () => clearTimeout(t)
  }, [query, registryBusy])

  const currentContent = current ? contents[current.id] : null
  const detailParsed = useMemo(() => {
    if (!current || currentContent?.status !== 'ready') return null
    return parseSkill(`${current.id}.md`, currentContent.text || '')
  }, [current, currentContent])
  const detailHtml = useMemo(() => {
    if (!detailParsed) return ''
    if (skillsMode === 'legacy') return ''
    try {
      return DOMPurify.sanitize(marked.parse(detailParsed.content || ''))
    } catch (err) {
      window.mobius?.signal?.('error', { message: String(err?.message || err), source: 'markdown_render' })
      return ''
    }
  }, [detailParsed, skillsMode])
  const registryMatch = current && registryItems
    ? catalogEntryForInstalled(registryItems, current)
    : null
  const currentUpdateAvailability = catalogUpdateAvailability(current)

  // Copy the full raw SKILL.md body. navigator.clipboard can be withheld in
  // the sandboxed app frame; fall back to a selection + execCommand copy, and
  // never fail silently.
  const copyCurrentSkill = async () => {
    const text = detailParsed?.content || currentContent?.text || ''
    let ok = false
    try {
      await navigator.clipboard.writeText(text)
      ok = true
    } catch { /* fall through */ }
    if (!ok) {
      const ta = document.createElement('textarea')
      ta.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0'
      ta.value = text
      document.body.appendChild(ta)
      ta.focus(); ta.select()
      try { ok = document.execCommand('copy') } catch { ok = false }
      ta.remove()
    }
    setCopyState(ok ? 'ok' : 'fail')
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopyState(''), 1800)
  }

  // Silent when healthy: a word in the header only when offline or when a
  // refresh failed.
  const syncStatus = !online
    ? <span role="status"><StatusIndicator state="waiting" label="Offline" /></span>
    : (loadError && skills)
      ? <span role="status"><StatusIndicator state="error" label="Couldn’t refresh" /></span>
      : null

  // ---- Detail view ----
  if (current) {
    const removable = isUninstallable(current.provenance)
    const compatInfo = instCompat[current.id] || null
    return (
      <div className="sk-root">
        <style>{CSS}</style>
        <AppShell
          bodyRef={mainScrollRef}
          header={(
            <AppHeader
              back={{ label: 'Skills', onClick: closeSkill }}
              actions={<>
                <IconButton
                  label={copyState === 'ok' ? 'Copied' : copyState === 'fail' ? 'Copy failed' : 'Copy skill content'}
                  title="Copy skill content" icon={copyState === 'ok' ? <Check /> : <Copy />}
                  onClick={copyCurrentSkill} disabled={!detailParsed}
                />
                {removable && (
                  <Tooltip content="Delete – removes the skill (asks once more before deleting)">
                    <IconButton
                      label={removeArmed ? 'Tap again to remove this skill' : 'Remove this skill'} title={undefined}
                      icon={<Trash />} variant={removeArmed ? 'outline' : 'ghost'} color={removeArmed ? 'danger' : undefined}
                      disabled={removeBusy} onClick={() => (removeArmed ? uninstallCurrent() : setRemoveArmed(true))}
                    />
                  </Tooltip>
                )}
              </>}
            >
              {removeError ? (
                <Alert tone="danger">{removeError}</Alert>
              ) : (removeArmed || linkNotice) && (
                <Stack gap={2}>
                  {removeArmed && (
                    <Alert tone="warning">Tap the bin again to remove “{current.id}”. Its bytes are saved to git history first.</Alert>
                  )}
                  {linkNotice && <Alert>{linkNotice}</Alert>}
                </Stack>
              )}
            </AppHeader>
          )}
        >
          <ContentContainer>
            <PageHeader large title={detailParsed?.title || current.title} description={syncStatus} />
            <Stack gap={4}>
              <Stack direction="row" gap={2} align="center">
                <span className="sk-meta">
                  <Meta items={[
                    (current.provenance || current.uses > 0) && (
                      <span title={provenanceChip(current.provenance).title}>{provenanceChip(current.provenance).label}</span>
                    ),
                    usageLabel(current.uses),
                    detailParsed?.version && `version ${detailParsed.version}`,
                    /* the exact reviewed+installed revision — same OID the catalog
                       pinned at install time, straight from provenance. Built through
                       the one segment-encoding helper (like the catalog links), so a
                       path with #, ?, spaces, etc. can't point at different bytes. */
                    current.commit && current.sourceRepo && current.sourcePath && (
                      <a href={githubSkillUrl({ repo: current.sourceRepo }, current.sourcePath, current.commit)}
                        target="_blank" rel="noopener noreferrer">source @ {current.commit.slice(0, 7)}</a>
                    ),
                    compatInfo?.ok && <CompatNote compat={compatInfo} />,
                  ]} />
                </span>
                {compatInfo && !compatInfo.ok && (
                  <CompatNote className="sk-notes" compat={compatInfo} expanded={showInstCaveats} onOpen={() => setShowInstCaveats((v) => !v)} />
                )}
                {skillsMode === 'full' && registryMatch
                  && currentUpdateAvailability.supported && (
                  <Button variant="outline" size="sm" onClick={() => openRegistrySkill(registryMatch)}>
                    Review update
                  </Button>
                )}
              </Stack>
              {compatInfo && !compatInfo.ok && showInstCaveats && <CompatNotes compat={compatInfo} />}
              {currentContent?.status === 'failed' ? (
                <ErrorState title="Couldn’t load this skill">
                  The file for “{current.id}” couldn’t be read. Try refreshing, or ask the agent to check it.
                </ErrorState>
              ) : currentContent?.status === 'ready' ? (
                skillsMode === 'legacy' ? (
                  <pre className="sk-md sk-plain">{detailParsed?.content || currentContent.text || ''}</pre>
                ) : (
                  <div className={mdClass(detailParsed)} onClick={onDetailClick} dangerouslySetInnerHTML={{ __html: detailHtml }} />
                )
              ) : (
                <LoadingState />
              )}
            </Stack>
          </ContentContainer>
        </AppShell>
      </div>
    )
  }

  // ---- List view (the catalog screen overlays it when open) ----
  const loading = skills === null && !loadError
  const initialError = skills === null && loadError
  return (
    <div className="sk-root">
      <style>{CSS}</style>
      <AppShell
        aria-hidden={catalogOpen ? 'true' : undefined} inert={catalogOpen}
        bodyRef={mainScrollRef}
        header={(
          <AppHeader
            title="Skills"
            icon={<AppIcon name="Skills" src={appId ? `/api/apps/${appId}/icon?size=64` : undefined} size={34} />}
            subtitle={<Meta items={[
              syncStatus,
              skills && `${skills.length} installed`,
              skills && registryItems && `${registryItems.length} in registry`,
            ]} />}
            actions={<>
              <Tooltip content="Browse – look at the public skill catalogs">
                <IconButton label="Browse skill catalogs" title={undefined} icon={<BookOpen />} onClick={browseCatalogs} />
              </Tooltip>
              <Tooltip content="Refresh – update the skills list">
                <IconButton label="Refresh skills" title={undefined} icon={<ArrowRotateCw />} onClick={refresh} loading={refreshing} />
              </Tooltip>
            </>}
          >
            {skills !== null && (
              <SearchField autoFocus value={query} onChange={setQuery}
                placeholder="Search installed and registry skills…" label="Search installed and registry skills" />
            )}
          </AppHeader>
        )}
      >
        <ContentContainer>
          {loading && <LoadingState label="Loading skills…" />}

          {initialError && <ErrorState title="Couldn’t load skills" onRetry={refresh}>{loadError}</ErrorState>}

          <Stack gap={6}>
            {skills !== null && skillsMode === 'legacy' && (
              <Alert>Read-only compatibility mode. Your skills are available; catalog installs and removals need a newer Möbius version.</Alert>
            )}

            {skills !== null && skills.length === 0 && !hasQuery && (
              <EmptyState icon={<ToolsSkills />} title="No skills yet" actions={<Button onClick={browseCatalogs}>Browse catalogs</Button>}>
                Browse the public catalogs, or ask for a custom skill in whichever chat you choose.
              </EmptyState>
            )}

            {skills !== null && !hasQuery && filtered.length > 0 && (
              <InstalledRows rows={filtered} onOpen={openSkill} compatById={instCompat} label="Installed skills" />
            )}

            {skills !== null && hasQuery && (
              <Section title={`Installed · ${filtered.length}`} aria-label="Installed">
                {filtered.length > 0
                  ? <InstalledRows rows={filtered} onOpen={openSkill} compatById={instCompat} label="Installed" />
                  : <p className="m-section__description">No installed skills match “{query}”.</p>}
              </Section>
            )}

            {skills !== null && hasQuery && (
              <Section
                title={`Available in registry${registryBusy || registryError ? ''
                  : ` · ${registrySearch.matches.length < registrySearch.total
                    ? `${registrySearch.matches.length} of ${registrySearch.total}`
                    : registrySearch.total}`}`}
                aria-label="Available in registry"
              >
                {registryBusy && registryItems === null ? (
                  <Stack direction="row" gap={2} align="center" role="status">
                    <Spinner size={16} label="" /><span className="m-section__description">Loading registry…</span>
                  </Stack>
                ) : registryError && registryItems === null ? (
                  <Alert tone="warning" actions={<Button size="sm" onClick={loadRegistry}>Try again</Button>}>{registryError}</Alert>
                ) : registrySearch.matches.length > 0 ? (
                  <RegistryRows rows={registrySearch.matches} onOpen={openRegistrySkill} label="Available in registry" />
                ) : (
                  <p className="m-section__description">No not-installed skills match “{query}”.</p>
                )}
                {registryError && registryItems !== null && (
                  <p className="m-section__description">Registry refresh failed; showing the last available index.</p>
                )}
              </Section>
            )}

            {skills !== null && !hasQuery && systemPromptApps.length > 0 && (
              <Section title="Apps that extend the agent"
                description="These installed apps add always-on instructions to the agent for as long as they stay installed. Start a new chat after installing or uninstalling one to be sure the agent is working from the latest set.">
                <List className="sk-rows" label="Apps that extend the agent">
                  {systemPromptApps.map((app) => {
                    const displayName = installedAppDisplayName(app)
                    const description = typeof app.description === 'string' ? app.description.trim() : ''
                    return (
                      <ListRow key={app.id} wrap title={displayName}
                        lead={<AppIcon name={displayName} src={`/api/apps/${app.id}/icon?size=64`} size={34} />}
                        subtitle={description ? <span className="sk-desc">{description}</span> : undefined} />
                    )
                  })}
                </List>
              </Section>
            )}
          </Stack>
        </ContentContainer>
      </AppShell>

      {catalogMounted && (
        <CatalogScreen
          visible={catalogOpen}
          authHeaders={authHeaders}
          existingSkills={existingSkills}
          canInstall={skillsMode === 'full'}
          installContractVersion={installContractVersion}
          onInstalled={acceptInstalledSkill}
          onClose={closeCatalog}
          target={catalogTarget}
          syncStatus={syncStatus}
        />
      )}
    </div>
  )
}

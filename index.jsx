import { useState, useEffect, useRef, useMemo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  ArrowLeft,
  ArrowRotateCw,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Search,
  ToolsSkills,
  Trash,
} from '@openai/apps-sdk-ui/components/Icon'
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

const CSS = `
/* mobius-ui:Root v1 — keep in sync; library candidate. */
.sk-root { position: relative; display: flex; flex-direction: column; height: 100%;
  width: 100%; max-width: 100%; overflow: hidden; background: var(--bg); color: var(--text); font-family: var(--font);
  -webkit-font-smoothing: antialiased; -webkit-tap-highlight-color: transparent; }
.sk-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; -webkit-overflow-scrolling: touch; }
/* /mobius-ui:Root */

/* mobius-ui:Page — app-owned; a future-library candidate (no sync owed).
   Reading column: the scroll owns the full-bleed scrollbar; this caps the CONTENT.
   Full-bleed on phones, centered at 760px (matches the header cap) on wide
   viewports so list and detail agree. */
.sk-page { width: 100%; }
@media (min-width: 760px) { .sk-page { max-width: 760px; margin-inline: auto; } }
/* /mobius-ui:Page */

/* mobius-ui:Scrollskin v2 — keep in sync; hidden by default, content stays scrollable. */
.sk-scroll,
.sk-md pre,
.sk-md table {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.sk-scroll::-webkit-scrollbar,
.sk-md pre::-webkit-scrollbar,
.sk-md table::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
/* /mobius-ui:Scrollskin */

/* mobius-ui:Header v1 — keep in sync; library candidate. */
.sk-header { flex: 0 0 auto; display: flex; align-items: center; gap: 12px; min-height: 48px;
  padding: 0; background: var(--bg); }
/* The divider is inset to the content column: 16px margins on a phone, the
   same 728px line the detail header draws inside the 760px rail. */
.sk-header-inner { flex: 1 1 auto; min-width: 0; max-width: 760px; margin-inline: max(16px, calc((100% - 728px) / 2));
  display: flex; align-items: center; gap: 12px;
  padding: max(12px, env(safe-area-inset-top)) 0 12px; border-bottom: 1px solid var(--border); }
.sk-brand { display: flex; align-items: center; gap: 11px; min-width: 0; flex: 1; }
.sk-mark { flex: 0 0 auto; width: 34px; height: 34px; border-radius: 8px; display: flex;
  align-items: center; justify-content: center; overflow: hidden; color: var(--text); }
.sk-mark img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; display: block; }
.sk-mark-fallback { width: 34px; height: 34px; border-radius: 8px; display: none;
  align-items: center; justify-content: center; font-size: 32px; font-weight: 700; line-height: 1;
  background: var(--surface-2, var(--surface)); color: var(--text); }
.sk-title { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: 0; }
.sk-subtitle { display: block; margin-top: 1px; font-size: 12px; color: var(--muted); }
.sk-iconbtn { position: relative; flex: 0 0 auto; width: 36px; height: 36px; display: inline-flex; align-items: center;
  justify-content: center; border-radius: 9px; border: 1px solid var(--border); background: var(--surface);
  color: var(--text); cursor: pointer; transition: background .14s ease, transform .1s ease; }
/* custom tooltip — faster than the native title (~0.15s vs ~1s) and stylable */
.sk-tip { position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; pointer-events: none;
  background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 8px;
  padding: 5px 10px; font-size: 12px; font-weight: 400; line-height: 1.35; white-space: nowrap;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18); opacity: 0; transform: translateY(-2px);
  transition: opacity .12s ease .15s, transform .12s ease .15s; }
.sk-iconbtn:focus-visible .sk-tip { opacity: 1; transform: none; }
@media (hover: hover) {
  .sk-iconbtn:hover .sk-tip { opacity: 1; transform: none; }
  .sk-iconbtn:hover:not(:disabled) { background: var(--hover-wash, color-mix(in srgb, var(--text) 6%, var(--surface))); }
}
/* Icon-only buttons: a 36px visible box, a 44px hit area. */
.sk-iconbtn::after, .sk-back::after, .sk-copybtn::after { content: ''; position: absolute; inset: -4px; }
.sk-iconbtn:active { transform: scale(0.94); }
.sk-iconbtn:disabled { opacity: 0.5; cursor: default; }
.sk-iconbtn svg { width: 18px; height: 18px; }
.sk-iconbtn.is-spinning svg { animation: sk-spin 0.9s linear infinite; }
.sk-iconbtn.is-armed { border-color: var(--danger); color: var(--danger-text, var(--danger)); }
@keyframes sk-spin { to { transform: rotate(360deg); } }
/* /mobius-ui:Header */

/* search */
.sk-searchwrap { position: sticky; top: 0; z-index: 5; padding: 12px 16px 8px; background: var(--bg); }
.sk-search { position: relative; display: flex; align-items: center; }
.sk-search svg { position: absolute; left: 12px; width: 17px; height: 17px; color: var(--muted); pointer-events: none; }
.sk-input { width: 100%; box-sizing: border-box; min-height: 40px; padding: 8px 14px 8px 38px;
  background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 10px;
  outline: none; font-family: var(--font); font-size: 16px;
  transition: border-color .15s ease, box-shadow .15s ease; }
.sk-input:focus,
.sk-input:focus-visible { border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); box-shadow: 0 0 0 1px var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }

/* list */
.sk-list { display: flex; flex-direction: column; padding: 4px 12px 32px; }
.sk-results { padding: 4px 12px 10px; }
.sk-result-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  padding: 14px 8px 6px; }
.sk-result-title { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: .02em; color: var(--text); }
.sk-result-count { color: var(--muted); font-size: 12px; white-space: nowrap; }
.sk-result-list { display: flex; flex-direction: column; }
.sk-result-empty { margin: 0; padding: 12px 8px 18px; color: var(--muted); font-size: 13.5px; line-height: 1.45; }
.sk-result-status { display: flex; align-items: center; gap: 10px; min-height: 48px;
  padding: 8px; color: var(--muted); font-size: 13.5px; }
.sk-result-status .sk-spinner { width: 18px; height: 18px; border-width: 2px; }
.sk-row { display: flex; align-items: flex-start; gap: 13px; width: 100%; box-sizing: border-box;
  text-align: left; padding: 14px 8px; background: none; border: none; border-bottom: 1px solid var(--border-light, var(--border));
  color: var(--text); font-family: var(--font); cursor: pointer; }
.sk-row:last-child { border-bottom: none; }
.sk-row:active { background: color-mix(in srgb, var(--text) 5%, transparent); }
@media (hover: hover) { .sk-row:hover { background: var(--hover-wash, color-mix(in srgb, var(--text) 4%, transparent)); } }
.sk-rowicon { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 20px; display: flex;
  align-items: center; justify-content: center; font-size: 18px;
  background: var(--surface-2, var(--surface)); }
.sk-rowbody { flex: 1; min-width: 0; }
.sk-rowname { display: block; font-size: 16px; font-weight: 650; letter-spacing: 0; word-break: break-word; }
.sk-rowslug { display: block; font-size: 12px; color: var(--muted); font-family: var(--mono); margin-top: 1px; }
.sk-rowdesc { margin-top: 4px; font-size: 13.5px; line-height: 1.5; color: var(--muted);
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.sk-rowtag { display: inline-block; margin-top: 5px; font-size: 12px; font-weight: 600; color: var(--danger-text, var(--danger));
  padding: 1px 7px; border-radius: 999px; border: 1px solid var(--danger); }
.sk-chev { flex: 0 0 auto; align-self: center; color: var(--muted); opacity: 0.6; }
.sk-chev svg { width: 18px; height: 18px; }


/* provenance + usage chips (rows and detail) */
.sk-provrow { display: flex; align-items: center; gap: 7px; margin-top: 6px; flex-wrap: wrap; min-width: 0; }
.sk-prov { font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px;
  border: 1px solid var(--border); color: var(--muted); max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-prov.seed { color: var(--text); border-color: color-mix(in srgb, var(--text) 30%, var(--border)); }
.sk-prov.installed { color: var(--green-text, var(--green)); border-color: color-mix(in srgb, var(--green) 55%, transparent); }
.sk-prov.available { color: var(--text); border-color: color-mix(in srgb, var(--text) 30%, var(--border)); }
.sk-uses { font-size: 12px; color: var(--muted); white-space: nowrap; }
.sk-srclink { font-size: 12px; font-weight: 600; color: inherit; text-decoration: underline; text-underline-offset: 2px;
  white-space: nowrap; }
.sk-detailmeta { display: flex; align-items: center; gap: 7px; flex-wrap: wrap;
  max-width: 760px; margin: 0 auto; padding: 14px 18px 0; }

/* installed apps that contribute read-only, always-on prompt context */
.sk-system-apps { margin: 0 20px; padding: 24px 0 max(32px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--border); }
.sk-section-title { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: 0; text-wrap: balance; }
.sk-section-copy { margin: 6px 0 0; max-width: 68ch; color: var(--muted); font-size: 13.5px; line-height: 1.5;
  text-wrap: pretty; }
.sk-app-list { display: flex; flex-direction: column; margin-top: 12px; }
.sk-app-row { display: flex; align-items: center; gap: 13px; min-height: 44px; padding: 10px 0;
  border-bottom: 1px solid var(--border-light, var(--border)); }
.sk-app-row:last-child { border-bottom: none; }
.sk-app-icon { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 10px; overflow: hidden;
  background: var(--surface-2, var(--surface)); }
.sk-app-icon img { display: block; width: 100%; height: 100%; object-fit: cover; }
.sk-app-icon-fallback { display: none; width: 100%; height: 100%; align-items: center; justify-content: center;
  color: var(--muted); font-size: 17px; font-weight: 700; }
.sk-app-note { margin-top: 3px; color: var(--muted); font-size: 13.5px; line-height: 1.4;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

/* empty / status */
.sk-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px;
  margin: auto; padding: 56px 28px; color: var(--muted); }
.sk-empty-mark { width: 64px; height: 64px; margin-bottom: 8px; border-radius: 18px; display: flex;
  align-items: center; justify-content: center; font-size: 30px;
  background: var(--surface); }
.sk-empty-title { font-size: 17px; font-weight: 700; color: var(--text); }
.sk-empty-text { margin: 0; font-size: 14px; line-height: 1.6; max-width: 30ch; }
.sk-spinner { width: 26px; height: 26px; border-radius: 50%; border: 2.5px solid var(--border);
  border-top-color: var(--accent); animation: sk-spin 0.8s linear infinite; }
.sk-retry { margin-top: 6px; }

/* mobius-ui:SyncPill v2 — keep in sync; library candidate. SILENT WHEN HEALTHY:
   not mounted while online (never "Saving" / pending counts); plain "Offline"
   when offline; .is-error only for a failure the owner can act on. */
.sk-sync-pill { position: absolute; right: 12px; bottom: 12px; z-index: 40;
  display: inline-flex; align-items: center; padding: 6px 12px; border-radius: 999px;
  background: var(--surface); border: 1px solid var(--border); color: var(--muted);
  font-size: 12px; font-weight: 600; box-shadow: 0 2px 8px rgba(0,0,0,0.18); }
.sk-sync-pill.is-error { border-color: var(--danger); color: var(--danger-text, var(--danger)); }
/* /mobius-ui:SyncPill */

/* detail */
/* mobius-ui:IntegrationsHeader pattern — bg bar, 760 column, inner hairline. */
.sk-detail-head { position: sticky; top: 0; z-index: 5; background: var(--bg); }
.sk-detail-head-inner { position: relative; width: 100%; max-width: 760px; margin-inline: auto; display: flex;
  align-items: center; gap: 10px; flex-wrap: wrap; padding: max(12px, env(safe-area-inset-top)) 16px 12px; }
.sk-detail-head-inner::after { content: ''; position: absolute; inset-inline: 16px; bottom: 0; height: 1px;
  background: var(--border); }
/* The action cluster (compat chip + Install + GitHub) stays together and drops
   to its own row on a narrow viewport instead of overflowing horizontally
   (measured clip at 320px). min-width lets the breadcrumb keep a usable width
   rather than collapsing to zero as the actions squeeze it. */
.sk-detail-actions { flex: 0 0 auto; margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sk-back { position: relative; flex: 0 0 auto; width: 36px; height: 36px; display: inline-flex; align-items: center;
  justify-content: center; border: 0; border-radius: 9px; background: transparent; color: var(--muted);
  font-family: var(--font); cursor: pointer; transition: background .15s, color .15s; }
@media (hover: hover) { .sk-back:hover { color: var(--text); background: var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); } }
.sk-back svg { width: 18px; height: 18px; }
.sk-detail-title { font-size: 18px; font-weight: 700; letter-spacing: -0.015em; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.sk-md { padding: 18px 18px 48px; font-size: 15px; line-height: 1.65; max-width: 760px; margin: 0 auto; }
.sk-md h1 { font-size: 22px; font-weight: 750; letter-spacing: 0; margin: 4px 0 12px; }
.sk-md h2 { font-size: 18px; font-weight: 700; margin: 26px 0 10px; padding-top: 6px; border-top: 1px solid var(--border-light, var(--border)); }
.sk-md h3 { font-size: 15.5px; font-weight: 700; margin: 20px 0 8px; }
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
.sk-md th { background: color-mix(in srgb, var(--text) 5%, transparent); font-weight: 650; }
.sk-md hr { border: none; border-top: 1px solid var(--border); margin: 20px 0; }
.sk-md img { max-width: 100%; }
/* The shell app-frame locks body selection for native-app chrome feel.
   Skills content is meant to be read AND copied, so re-enable selection
   app-wide, then re-lock controls so taps never select button labels. */
.sk-root { -webkit-user-select: text; user-select: text; }
.sk-root button { -webkit-user-select: none; user-select: none; }
.sk-copybtn { position: relative; flex: 0 0 auto; width: 36px; height: 36px; display: inline-flex; align-items: center;
  justify-content: center; border: none; border-radius: 8px; background: none; color: var(--muted);
  cursor: pointer; transition: background .14s ease, color .14s ease; }
@media (hover: hover) { .sk-copybtn:hover:not(:disabled) { background: var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); color: var(--text); } }
.sk-copybtn:disabled { opacity: 0.45; cursor: default; }
.sk-copybtn.is-done { color: var(--green-text, var(--green)); }
.sk-copybtn svg { width: 16px; height: 16px; }
.sk-plain { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font); }

/* alerts (catalog + detail actions) */
.sk-alert { flex: 0 0 auto; margin: 10px 16px 0; padding: 9px 12px; border-radius: 10px; font-size: 13px;
  line-height: 1.45; border: 1px solid var(--border); color: var(--muted); background: var(--surface); }
@media (min-width: 760px) { .sk-alert { max-width: 760px; margin-inline: auto; } }
.sk-alert.is-error { border-color: var(--danger); color: var(--danger-text, var(--danger)); white-space: pre-wrap; }

/* catalog screen (overlay over the list, so list state/scroll survive) */
.sk-cat { position: absolute; inset: 0; z-index: 10; display: flex; flex-direction: column; background: var(--bg); }
.sk-cat-note { margin: 12px 20px 4px; max-width: 68ch; color: var(--muted); font-size: 13.5px; line-height: 1.5;
  text-wrap: pretty; }
/* pre-install compat chip — on every catalog card next to Install, and in the
   skill page's header next to Install. Amber chips open the plain-language
   notes panel (.sk-caveats) under the skill page's header. */
/* Older hosts have no warning role. Follow the shipped status hues with an
   amber mix, and tint the fallback label toward the theme's text for contrast. */
.sk-root { --sk-warning: var(--warning, color-mix(in hsl shorter hue, var(--danger) 76%, var(--green))); }
.sk-compat { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 5px; padding: 4px 11px;
  border-radius: 999px; font-family: var(--font); font-size: 12.5px; font-weight: 600; border: 1px solid;
  background: none; white-space: nowrap; }
.sk-compat.is-ok { color: var(--green-text, color-mix(in srgb, var(--green) 70%, var(--text))); border-color: color-mix(in srgb, var(--green) 45%, transparent);
  background: color-mix(in srgb, var(--green) 10%, transparent); }
.sk-compat.is-warn { color: var(--warning-text, color-mix(in srgb, var(--sk-warning) 45%, var(--text))); border-color: color-mix(in srgb, var(--sk-warning) 45%, transparent);
  background: color-mix(in srgb, var(--sk-warning) 10%, transparent); cursor: pointer; }
.sk-compat.sm { font-size: 12px; padding: 1px 8px; cursor: inherit; }
.sk-caveats { flex: 0 0 auto; margin: 10px 16px 0; padding: 9px 12px 9px 28px; border-radius: 10px;
  font-size: 13px; line-height: 1.5;
  border: 1px solid color-mix(in srgb, var(--sk-warning) 35%, var(--border)); color: var(--muted);
  background: color-mix(in srgb, var(--sk-warning) 6%, transparent); }
.sk-caveats li { margin: 3px 0; }
/* variant for panels living inside the reading column (installed-skill detail) */
.sk-caveats.in-page { width: calc(100% - 36px); max-width: 684px; margin: 12px auto 0; box-sizing: border-box; }

/* catalog breadcrumb chain — every ancestor segment is clickable */
.sk-crumbs { flex: 1 1 140px; min-width: 120px; display: flex; align-items: center; gap: 6px; overflow: hidden; }
.sk-crumb { border: none; background: none; padding: 0; font-family: var(--font); font-size: 14.5px;
  color: var(--text); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-crumb.cur { color: var(--text); font-weight: 700; text-decoration: none; cursor: default; }
.sk-crumbsep { flex: 0 0 auto; width: 14px; height: 14px; color: var(--muted); }
.sk-cat-count { padding: 2px 16px 8px; font-size: 12.5px; color: var(--muted); }
.sk-cards { padding: 0 12px 32px; }
/* Catalog entries are plain rows split by hairlines, like the installed list. */
.sk-card { border: 0; background: transparent; padding: 14px 8px; }
.sk-card + .sk-card { border-top: 1px solid var(--border-light, var(--border)); }
/* the card's open action — a real, focusable control (keyboard + SR reachable) */
.sk-cardopen { display: block; width: 100%; text-align: left; background: none; border: none;
  padding: 0; margin: 0; color: inherit; font-family: inherit; cursor: pointer; }
.sk-card h3 { margin: 0 0 4px; font-size: 15px; font-weight: 650; display: flex; align-items: center;
  gap: 8px; flex-wrap: wrap; word-break: break-word; }
.sk-carddesc { margin: 0 0 10px; font-size: 13.5px; color: var(--muted); line-height: 1.5; }
.sk-cardbtns { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
/* Möbius's question-block Submit size for every text button, at natural width; a coarse pointer
   gets a 44px band. .ghost and .sk-retry are the outlined secondary. */
.sk-btn, .sk-retry { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  width: fit-content; min-height: var(--card-action-height, 36px); padding: 0 var(--card-action-pad, 16px);
  border: 1px solid var(--btn-edge, color-mix(in srgb, var(--text) 12%, transparent)); border-radius: var(--card-action-radius, 9px);
  background: var(--btn-fill, var(--surface-2)); color: var(--text);
  font: 600 var(--card-action-font, 14px)/1.2 var(--font); white-space: nowrap; text-decoration: none;
  cursor: pointer; transition: background .14s ease; }
@media (any-pointer: coarse) { .sk-btn::after, .sk-retry::after { content: ''; position: absolute; inset: -5px 0; } }
.sk-btn:disabled, .sk-retry:disabled { opacity: 0.5; cursor: default; }
.sk-btn.ghost, .sk-retry { background: transparent; border-color: var(--border); }
@media (hover: hover) {
  .sk-btn:hover:not(:disabled) { background: var(--btn-fill-hover, color-mix(in srgb, var(--surface-2) 88%, var(--text))); }
  .sk-btn.ghost:hover:not(:disabled), .sk-retry:hover:not(:disabled) { background: var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); }
}
.sk-btn.ghost svg { width: 15px; height: 15px; }

/* mobius-ui:Focus v1 — keep in sync; library candidate. Required once per app.
   A visible keyboard-focus ring on every interactive control (WCAG 2.4.7).
   :focus-visible only shows for keyboard nav, so mouse/touch taps stay clean. */
:where(button, a, input, textarea, select, summary, [role="button"],
       [tabindex]:not([tabindex="-1"])):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
/* /mobius-ui:Focus */

/* mobius-ui:ReducedMotion v1 — keep in sync; library candidate. Required once per app. */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
/* /mobius-ui:ReducedMotion */

/* Centered application rail on one continuous Möbius canvas. */
@media (min-width: 900px) {
  .sk-header { width: min(100%, 760px); margin-inline: auto; }
}
`

const HAMMER = <ToolsSkills aria-hidden="true" />
const REFRESH = <ArrowRotateCw aria-hidden="true" />
const SEARCH = <Search aria-hidden="true" />
const CHEV = <ChevronRight aria-hidden="true" />
const BACK = <ArrowLeft aria-hidden="true" />
const BOOK = <BookOpen aria-hidden="true" />
const TRASH = <Trash aria-hidden="true" />
const EXTERNAL = <ExternalLink aria-hidden="true" />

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

function ProvChips({ provenance, uses, compat }) {
  const chip = provenanceChip(provenance)
  const usage = usageLabel(uses)
  // Older platforms can list the skill files but cannot report provenance or
  // usage. Omit the metadata row there instead of filling every card with an
  // unhelpful "unknown" chip.
  if (!provenance && !usage && !compat) return null
  return (
    <span className="sk-provrow">
      <span className={`sk-prov ${chip.kind}`} title={chip.title}>{chip.label}</span>
      {usage && <span className="sk-uses">{usage}</span>}
      {compat && (compat.ok ? (
        <span className="sk-compat is-ok sm">✓ Works with Möbius</span>
      ) : (
        <span className="sk-compat is-warn sm" title="Open the skill to see the notes">
          ⚠ {compat.caveats.length} {compat.caveats.length === 1 ? 'thing' : 'things'} to know
        </span>
      ))}
    </span>
  )
}

function InstalledRows({ rows, onOpen, compatById }) {
  return rows.map((skill) => (
    <button key={skill.id} className="sk-row" onClick={() => onOpen(skill.id)} title={`Open “${skill.title}”`}>
      <span className="sk-rowicon" aria-hidden="true">{HAMMER}</span>
      <span className="sk-rowbody">
        <span className="sk-rowname">{skill.title}</span>
        <span className="sk-rowslug">{skill.id}</span>
        {skill.description && <span className="sk-rowdesc">{skill.description}</span>}
        <ProvChips provenance={skill.provenance} uses={skill.uses} compat={compatById[skill.id]} />
      </span>
      <span className="sk-chev" aria-hidden="true">{CHEV}</span>
    </button>
  ))
}

function RegistryRows({ rows, onOpen }) {
  return rows.map((skill) => (
    <button key={skill.key} className="sk-row" onClick={() => onOpen(skill)} title={`Review “${skill.name}” in the registry`}>
      <span className="sk-rowicon" aria-hidden="true">{BOOK}</span>
      <span className="sk-rowbody">
        <span className="sk-rowname">{skill.name}</span>
        <span className="sk-rowslug">{skill.path}</span>
        {skill.description && <span className="sk-rowdesc">{skill.description}</span>}
        <span className="sk-provrow">
          <span className="sk-prov available">not installed</span>
          <span className="sk-uses">{skill.sourceLabel}</span>
        </span>
      </span>
      <span className="sk-chev" aria-hidden="true">{CHEV}</span>
    </button>
  ))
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
    <div ref={ref} className="sk-card">
      <button type="button" className="sk-cardopen" onClick={onOpen}>
        <h3>
          {skill.name}
          {installed && <span className="sk-prov installed">installed</span>}
        </h3>
        <p className="sk-carddesc">
          {loaded ? desc.description
            : desc === 'failed' ? 'Could not load SKILL.md.'
              : 'Loading summary…'}
        </p>
      </button>
      <div className="sk-cardbtns">
        {/* Install arms only once the exact SKILL.md AND its compat verdict
            are in hand — a quick tap can never install unreviewed bytes. On a
            failed fetch it stays disabled and Retry takes its place beside it. */}
        <button
          className="sk-btn"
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
        </button>
        {desc === 'failed' && supported && (
          <button
            className="sk-btn ghost"
            onClick={(e) => { e.stopPropagation(); onRetry() }}
          >
            Retry
          </button>
        )}
        {inst.status === 'unsupported' ? (
          <span className="sk-compat is-warn" title={inst.reason}>
            ⚠ {inst.chip}
          </span>
        ) : compat && (compat.ok ? (
          <span className="sk-compat is-ok">✓ Works with Möbius</span>
        ) : (
          <button
            className="sk-compat is-warn"
            onClick={(e) => { e.stopPropagation(); onCaveats() }}
            title="See what to know before installing"
          >
            ⚠ {compat.caveats.length} {compat.caveats.length === 1 ? 'thing' : 'things'} to know
          </button>
        ))}
      </div>
    </div>
  )
}

// The catalog screen: curated sources → one git-trees scan each → flat cards.
// Rendered as a hidden-not-unmounted overlay so scan results and scroll
// survive closing and reopening it.
function CatalogScreen({ visible, authHeaders, existingSkills, canInstall, installContractVersion, onInstalled, onClose, target }) {
  const [sources, setSources] = useState(DEFAULT_SOURCES)
  const [sourcesReady, setSourcesReady] = useState(false)
  const [open, setOpen] = useState(null) // { source } | null = source list
  const [skillList, setSkillList] = useState(null)
  const [descs, setDescs] = useState({}) // dir -> { ...summary, raw } | 'loading' | 'failed'
  const [filter, setFilter] = useState('')
  const [detailDir, setDetailDir] = useState(null) // dir open as a full page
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
    setOpen({ source })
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
    if (!visible || !target || consumedTargetRef.current === target.key) return
    consumedTargetRef.current = target.key
    openSource(target.source, target.dir)
  }, [visible, target])

  const backToSources = () => {
    prefetcherRef.current?.cancel()
    guardRef.current.cancel() // in-flight scan/preview responses become stale
    setOpen(null)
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
    <div className="sk-cat" style={visible ? undefined : { display: 'none' }} aria-hidden={!visible}>
      <div className="sk-detail-head">
        <div className="sk-detail-head-inner">
        <button ref={backRef} className="sk-back" onClick={onClose} aria-label="Back to skills">
          {BACK}
        </button>
        {/* Full breadcrumb chain — tap any ancestor to jump straight back to it. */}
        <nav className="sk-crumbs" aria-label="Catalog navigation">
          {open ? (
            <button className="sk-crumb" onClick={backToSources}>Skill catalogs</button>
          ) : (
            <span className="sk-crumb cur">Skill catalogs</span>
          )}
          {open && <ChevronRight className="sk-crumbsep" aria-hidden="true" />}
          {open && (detailDir ? (
            <button className="sk-crumb" onClick={() => setDetailDir(null)}>{open.source.label}</button>
          ) : (
            <span className="sk-crumb cur">{open.source.label}</span>
          ))}
          {detailDir && <ChevronRight className="sk-crumbsep" aria-hidden="true" />}
          {detailDir && <span className="sk-crumb cur">{detailName}</span>}
        </nav>
        {detailDir && open && (
          <div className="sk-detail-actions">
            {detailInst.status === 'unsupported' ? (
              <span className="sk-compat is-warn" title={detailInst.reason}>
                ⚠ {detailInst.chip}
              </span>
            ) : compat && (compat.ok ? (
              <span className="sk-compat is-ok">✓ Works with Möbius</span>
            ) : (
              <button
                className="sk-compat is-warn"
                onClick={() => setShowCaveats((v) => !v)}
                aria-expanded={showCaveats}
              >
                ⚠ {compat.caveats.length} {compat.caveats.length === 1 ? 'thing' : 'things'} to know
              </button>
            ))}
            {/* Same arming rule as the cards: no install before the exact
                SKILL.md and its verdict are on screen, and never when the closed
                result is anything but installable. */}
            <button
              className="sk-btn"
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
            </button>
            <a
              className="sk-iconbtn"
              href={githubSkillUrl(open.source, detailDir, open.oid)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View on GitHub"
              title="View on GitHub (at the reviewed revision)"
            >{EXTERNAL}</a>
          </div>
        )}
        </div>
      </div>
      {error && <div className="sk-alert is-error" role="alert">{error}</div>}
      {notice && !error && <div className="sk-alert" role="status">{notice}</div>}
      {!canInstall && (
        <div className="sk-alert" role="status">
          Browsing still works. Installing from catalogs needs a newer Möbius version.
        </div>
      )}
      {detailDir && showCaveats && compat && !compat.ok && (
        <ul className="sk-caveats" role="status">
          {compat.caveats.map((c) => <li key={c.kind}>{c.text}</li>)}
        </ul>
      )}
      <div className="sk-scroll" ref={scrollRef}>
        <div className="sk-page">
          {!open && (
            <>
              <p className="sk-cat-note">
                Public catalogs that host installable skills. Open one to see every skill it
                holds. For a broader search or a custom skill, ask in whichever chat you choose.
              </p>
              <div className="sk-list">
                {sources.map((s) => (
                  <button key={sourceKey(s)} className="sk-row" onClick={() => openSource(s)}>
                    <span className="sk-rowicon" aria-hidden="true">{BOOK}</span>
                    <span className="sk-rowbody">
                      <div className="sk-rowname">{s.label}</div>
                      <div className="sk-rowslug">{s.repo}{s.path ? `/${s.path}` : ''}</div>
                      {s.blurb && <div className="sk-rowdesc">{s.blurb}</div>}
                    </span>
                    <span className="sk-chev" aria-hidden="true">{CHEV}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {detailDir && (
            detailEntry === 'failed' ? (
              <div className="sk-empty">
                <div className="sk-empty-mark" aria-hidden="true">⚠️</div>
                <div className="sk-empty-title">Couldn’t load this skill</div>
                <p className="sk-empty-text">
                  SKILL.md for “{detailName}” couldn’t be fetched from GitHub, so
                  it can’t be reviewed — and Install stays off until it can.
                </p>
                <button className="sk-retry" onClick={() => retryDescription(detailDir)}>Try again</button>
                {open && (
                  <a className="sk-btn ghost" href={githubSkillUrl(open.source, detailDir, open.oid)} target="_blank" rel="noopener noreferrer">
                    Read on GitHub {EXTERNAL}
                  </a>
                )}
              </div>
            ) : detailLoaded ? (
              canInstall ? (
                <div className="sk-md" onClick={onDetailClick} dangerouslySetInnerHTML={{ __html: detailHtml }} />
              ) : (
                <pre className="sk-md sk-plain">{parseSkill('SKILL.md', detailEntry.raw || '').content || ''}</pre>
              )
            ) : (
              <div className="sk-empty"><div className="sk-spinner" /></div>
            )
          )}

          {open && !detailDir && (
            <>
              {skillList !== null && skillList.length > 8 && (
                <div className="sk-searchwrap">
                  <div className="sk-search">
                    {SEARCH}
                    <input
                      className="sk-input" type="search" value={filter}
                      placeholder={`Filter ${skillList.length} skills…`}
                      onChange={(e) => setFilter(e.target.value)}
                      aria-label="Filter skills"
                    />
                  </div>
                </div>
              )}
              {skillList !== null && (
                <div className="sk-cat-count">
                  {skillList.length} {skillList.length === 1 ? 'skill' : 'skills'}
                </div>
              )}
              {scanBusy && (
                <div className="sk-empty"><div className="sk-spinner" /><div className="sk-empty-title">Scanning {open.source.repo}…</div></div>
              )}
              {shown && shown.length > 0 && (
                <div className="sk-cards">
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
                </div>
              )}
              {shown && shown.length === 0 && !scanBusy && (
                <div className="sk-empty">
                  <div className="sk-empty-mark" aria-hidden="true">{SEARCH}</div>
                  <div className="sk-empty-title">{skillList.length ? 'No matches' : 'No skills here'}</div>
                  <p className="sk-empty-text">
                    {skillList.length ? `No skills match “${filter}”.` : 'No SKILL.md files found in this source.'}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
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

  const syncPill = !online
    ? <div className="sk-sync-pill" role="status">Offline</div>
    : (loadError && skills)
      ? <div className="sk-sync-pill is-error" role="status">Couldn’t refresh</div>
      : null

  // ---- Detail view ----
  if (current) {
    const removable = isUninstallable(current.provenance)
    const compatInfo = instCompat[current.id] || null
    return (
      <div className="sk-root">
        <style>{CSS}</style>
        {syncPill}
        <div className="sk-detail-head">
          <div className="sk-detail-head-inner">
            <button className="sk-back" onClick={closeSkill} aria-label="Back to skills">{BACK}</button>
            <div className="sk-detail-title">{detailParsed?.title || current.title}</div>
            <button
              className={`sk-copybtn${copyState === 'ok' ? ' is-done' : ''}`}
              onClick={copyCurrentSkill}
              disabled={!detailParsed}
              aria-label={copyState === 'ok' ? 'Copied' : copyState === 'fail' ? 'Copy failed' : 'Copy skill content'}
              title="Copy skill content"
            >
              {copyState === 'ok'
                ? <Check width={15} height={15} aria-hidden="true" />
                : <Copy width={15} height={15} aria-hidden="true" />}
            </button>
            {removable && (
              <button
                className={`sk-iconbtn${removeArmed ? ' is-armed' : ''}`}
                disabled={removeBusy}
                onClick={() => (removeArmed ? uninstallCurrent() : setRemoveArmed(true))}
                aria-label={removeArmed ? 'Tap again to remove this skill' : 'Remove this skill'}
              >{TRASH}<span className="sk-tip" aria-hidden="true">Delete – removes the skill (asks once more before deleting)</span></button>
            )}
          </div>
        </div>
        {removeArmed && !removeError && (
          <div className="sk-alert" role="status">Tap the bin again to remove “{current.id}”. Its bytes are saved to git history first.</div>
        )}
        {removeError && <div className="sk-alert is-error" role="alert">{removeError}</div>}
        {linkNotice && !removeError && (
          <div className="sk-alert" role="status">{linkNotice}</div>
        )}
        <div className="sk-scroll" ref={mainScrollRef}>
          <div className="sk-detailmeta">
            <ProvChips provenance={current.provenance} uses={current.uses} />
            {detailParsed?.version && (
              <span className="sk-uses">version {detailParsed.version}</span>
            )}
            {current.commit && current.sourceRepo && current.sourcePath && (
              /* the exact reviewed+installed revision — same OID the catalog
                 pinned at install time, straight from provenance. Built through
                 the one segment-encoding helper (like the catalog links), so a
                 path with #, ?, spaces, etc. can't point at different bytes. */
              <a
                className="sk-srclink"
                href={githubSkillUrl({ repo: current.sourceRepo }, current.sourcePath, current.commit)}
                target="_blank"
                rel="noopener noreferrer"
              >
                source @ {current.commit.slice(0, 7)}
              </a>
            )}
            {compatInfo && (compatInfo.ok ? (
              <span className="sk-compat is-ok">✓ Works with Möbius</span>
            ) : (
              <button
                className="sk-compat is-warn"
                onClick={() => setShowInstCaveats((v) => !v)}
                aria-expanded={showInstCaveats}
              >
                ⚠ {compatInfo.caveats.length} {compatInfo.caveats.length === 1 ? 'thing' : 'things'} to know
              </button>
            ))}
            {skillsMode === 'full' && registryMatch
              && currentUpdateAvailability.supported && (
              <button className="sk-btn ghost" onClick={() => openRegistrySkill(registryMatch)}>
                Review update
              </button>
            )}
          </div>
          {compatInfo && !compatInfo.ok && showInstCaveats && (
            <ul className="sk-caveats in-page" role="status">
              {compatInfo.caveats.map((c) => <li key={c.kind}>{c.text}</li>)}
            </ul>
          )}
          {currentContent?.status === 'failed' ? (
            <div className="sk-empty">
              <div className="sk-empty-mark" aria-hidden="true">⚠️</div>
              <div className="sk-empty-title">Couldn’t load this skill</div>
              <p className="sk-empty-text">The file for “{current.id}” couldn’t be read. Try refreshing, or ask the agent to check it.</p>
            </div>
          ) : currentContent?.status === 'ready' ? (
            skillsMode === 'legacy' ? (
              <pre className="sk-md sk-plain">{detailParsed?.content || currentContent.text || ''}</pre>
            ) : (
              <div className="sk-md" onClick={onDetailClick} dangerouslySetInnerHTML={{ __html: detailHtml }} />
            )
          ) : (
            <div className="sk-empty"><div className="sk-spinner" /></div>
          )}
        </div>
      </div>
    )
  }

  // ---- List view (the catalog screen overlays it when open) ----
  const loading = skills === null && !loadError
  const initialError = skills === null && loadError
  return (
    <div className="sk-root">
      <style>{CSS}</style>
      {syncPill}
      <header className="sk-header" aria-hidden={catalogOpen ? 'true' : undefined} inert={catalogOpen}>
        <div className="sk-header-inner">
        <div className="sk-brand">
          <span className="sk-mark">
            {appId ? (
              <img
                src={`/api/apps/${appId}/icon?size=64`}
                alt=""
                width={34}
                height={34}
                onError={(e) => {
                  e.currentTarget.style.display = 'none'
                  const f = e.currentTarget.nextElementSibling
                  if (f) f.style.display = 'flex'
                }}
              />
            ) : null}
            <span className="sk-mark-fallback" aria-hidden="true">·</span>
          </span>
          <div>
            <h1 className="sk-title">Skills</h1>
            {skills && (
              <span className="sk-subtitle">
                {`${skills.length} installed${registryItems ? ` · ${registryItems.length} in registry` : ''}`}
              </span>
            )}
          </div>
        </div>
        <button className="sk-iconbtn" onClick={openCatalog} aria-label="Browse skill catalogs">
          {BOOK}<span className="sk-tip" aria-hidden="true">Browse – look at the public skill catalogs</span>
        </button>
        <button className={`sk-iconbtn${refreshing ? ' is-spinning' : ''}`} onClick={refresh} disabled={refreshing} aria-label="Refresh skills">
          {REFRESH}<span className="sk-tip" aria-hidden="true">Refresh – update the skills list</span>
        </button>
        </div>
      </header>

      <div className="sk-scroll" ref={mainScrollRef} aria-hidden={catalogOpen ? 'true' : undefined} inert={catalogOpen}>
        <div className="sk-page">
        {skills !== null && (
          <div className="sk-searchwrap">
            <div className="sk-search">
              {SEARCH}
              <input className="sk-input" type="search" autoFocus value={query} placeholder="Search installed and registry skills…"
                onChange={(e) => setQuery(e.target.value)} aria-label="Search installed and registry skills" />
            </div>
          </div>
        )}

        {loading && (
          <div className="sk-empty"><div className="sk-spinner" /><div className="sk-empty-title">Loading skills…</div></div>
        )}

        {initialError && (
          <div className="sk-empty">
            <div className="sk-empty-mark" aria-hidden="true">⚠️</div>
            <div className="sk-empty-title">Couldn’t load skills</div>
            <p className="sk-empty-text">{loadError}</p>
            <button className="sk-retry" onClick={refresh}>Try again</button>
          </div>
        )}

        {skills !== null && skillsMode === 'legacy' && (
          <div className="sk-alert" role="status">
            Read-only compatibility mode. Your skills are available; catalog installs and removals need a newer Möbius version.
          </div>
        )}

        {skills !== null && skills.length === 0 && !hasQuery && (
          <div className="sk-empty">
            <div className="sk-empty-mark" aria-hidden="true">{HAMMER}</div>
            <div className="sk-empty-title">No skills yet</div>
            <p className="sk-empty-text">Browse the public catalogs, or ask for a custom skill in whichever chat you choose.</p>
            <button className="sk-retry" onClick={openCatalog}>Browse catalogs</button>
          </div>
        )}

        {skills !== null && !hasQuery && filtered.length > 0 && (
          <div className="sk-list">
            <InstalledRows rows={filtered} onOpen={openSkill} compatById={instCompat} />
          </div>
        )}

        {skills !== null && hasQuery && (
          <div className="sk-results" aria-label="Skill search results">
            <section aria-labelledby="installed-results-title">
              <div className="sk-result-head">
                <h2 className="sk-result-title" id="installed-results-title">Installed</h2>
                <span className="sk-result-count">{filtered.length}</span>
              </div>
              {filtered.length > 0 ? (
                <div className="sk-result-list">
                  <InstalledRows rows={filtered} onOpen={openSkill} compatById={instCompat} />
                </div>
              ) : (
                <p className="sk-result-empty">No installed skills match “{query}”.</p>
              )}
            </section>

            <section aria-labelledby="registry-results-title">
              <div className="sk-result-head">
                <h2 className="sk-result-title" id="registry-results-title">Available in registry</h2>
                {!registryBusy && !registryError && (
                  <span className="sk-result-count">
                    {registrySearch.matches.length < registrySearch.total
                      ? `${registrySearch.matches.length} of ${registrySearch.total}`
                      : registrySearch.total}
                  </span>
                )}
              </div>
              {registryBusy && registryItems === null ? (
                <div className="sk-result-status" role="status"><div className="sk-spinner" />Loading registry…</div>
              ) : registryError && registryItems === null ? (
                <div>
                  <p className="sk-result-empty">{registryError}</p>
                  <button className="sk-retry" onClick={loadRegistry}>Try again</button>
                </div>
              ) : registrySearch.matches.length > 0 ? (
                <div className="sk-result-list">
                  <RegistryRows rows={registrySearch.matches} onOpen={openRegistrySkill} />
                </div>
              ) : (
                <p className="sk-result-empty">No not-installed skills match “{query}”.</p>
              )}
              {registryError && registryItems !== null && (
                <p className="sk-result-empty">Registry refresh failed; showing the last available index.</p>
              )}
            </section>
          </div>
        )}

        {skills !== null && !hasQuery && systemPromptApps.length > 0 && (
          <section className="sk-system-apps" aria-labelledby="system-prompt-apps-title">
            <h2 className="sk-section-title" id="system-prompt-apps-title">Apps that extend the agent</h2>
            <p className="sk-section-copy">These installed apps add always-on instructions to the agent for as long as they stay installed. Start a new chat after installing or uninstalling one to be sure the agent is working from the latest set.</p>
            <div className="sk-app-list">
              {systemPromptApps.map((app) => {
                const displayName = installedAppDisplayName(app)
                const description = typeof app.description === 'string' ? app.description.trim() : ''
                return (
                  <div className="sk-app-row" key={app.id}>
                    <span className="sk-app-icon" aria-hidden="true">
                      <img
                        src={`/api/apps/${app.id}/icon?size=64`}
                        alt=""
                        width={40}
                        height={40}
                        loading="lazy"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none'
                          const fallback = e.currentTarget.nextElementSibling
                          if (fallback) fallback.style.display = 'flex'
                        }}
                      />
                      <span className="sk-app-icon-fallback">{displayName.charAt(0).toUpperCase()}</span>
                    </span>
                    <div className="sk-rowbody">
                      <div className="sk-rowname">{displayName}</div>
                      {description && <div className="sk-app-note">{description}</div>}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}
        </div>
      </div>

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
        />
      )}
    </div>
  )
}

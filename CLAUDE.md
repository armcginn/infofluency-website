# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

The infoFluency marketing site: hand-authored static HTML deployed to Cloudflare Workers static assets. There is no `package.json`, no bundler, no framework, and no test suite. Editing an `.html` file is the deploy artifact.

## Commands

```bash
npx wrangler dev      # local preview at the same URL shapes as production
npx wrangler deploy   # deploy (wrangler.jsonc serves ./ as static assets)
node build-learning-center.js   # regenerate learning-center.html from content/learning-center.json
node build-alpha-layer.js       # pull new Alpha Layer editions from Kit into articles/ + the JSON
node build-alpha-layer.js --dry-run   # same, without writing anything
```

## Architecture

**Pages are standalone documents.** Every `.html` file carries its own `<head>`, nav, and footer markup. There is no include/partial system, so a nav, footer, or meta change means editing all ~32 HTML files (root pages, `articles/*.html`, `assessment/*.html`). Grep for the anchor you're changing and update every hit.

**Three layers of CSS, in this order:**
1. `css/style.css` — global tokens (`:root` custom properties for colors, spacing, transitions) plus every shared component class (`.nav`, `.footer`, `.container`, `.btn-primary`, `.card`, `.section-tag`, `.fade-in`, `.glow-section`, `.phase-*`, `.kpi-*`, …). New reusable styling belongs here.
2. A page-specific `<style>` block in that page's `<head>` — the normal home for one-off layout (heroes, carousels, page sections). Most pages have one.
3. Inline `style=""` for true one-offs.

Always build from the existing custom properties (`var(--accent-cyan)`, `var(--bg-section)`, `var(--text-body)`, `var(--section-pad)`) rather than hardcoding hex values.

**`js/main.js`** is the only shared script: mobile hamburger, nav dropdown toggles, mobile CTA visibility, `IntersectionObserver` fade-ins for `.fade-in`, and nav background on scroll. Page-specific behavior goes in an inline `<script>` at the bottom of that page. `demo.html` is the exception — it pulls Chart.js 4.4.0 from jsDelivr and holds a large inline dashboard simulation.

**`learning-center.html` is generated.** Do not hand-edit it; it will be overwritten. Add or change entries in `content/learning-center.json` (`articles[]`, `caseStudies[]`), edit page markup/styles inside the template string in `build-learning-center.js`, then re-run the build. The template string is the single source of truth for the page chrome (head, nav, footer, filter pills); it was re-synced from the deployed page in Dec 2026 after hand-edits had drifted from it, so hand-editing `learning-center.html` again just means the next build silently reverts the change.

**The Alpha Layer newsletter archive is generated.** `build-alpha-layer.js` scrapes the public Kit
page (`https://infofluencydatasolutions.kit.com/`), finds editions whose `sourceUrl` is not already in
`content/learning-center.json`, renders each from `articles/_template.html` into
`articles/alpha-layer-<kit-slug>.html`, and prepends a `category: "alpha-layer"` entry. It is
idempotent, so re-running it only picks up what is new. Always run `node build-learning-center.js`
afterwards. Do not hand-edit the `alpha-layer-*.html` pages; change the generator instead.
`.github/workflows/alpha-layer-weekly.yml` runs both builders every Thursday, commits, and deploys.
It needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repo secrets to deploy.

**Articles** live in `articles/` as full standalone pages. Copy `articles/_template.html` (placeholders: `ARTICLE_TITLE`, `ARTICLE_DESCRIPTION`) and add a matching entry to `content/learning-center.json` + rebuild, or the article won't be linked anywhere.

## Path conventions (depth-dependent, easy to get wrong)

- Root pages: relative — `css/style.css?v=3`, `assets/…`, `buy-side.html`
- `articles/*`: parent-relative — `../css/style.css?v=3`, `../assets/…`
- `assessment/*`: root-absolute — `/css/style.css?v=3`, `/assets/…`, `/buy-side.html`

`style.css` is cache-busted with `?v=3`; bump it on every page when the global stylesheet changes meaningfully.

## Routing and funnels

Cloudflare's static-asset handling serves extensionless URLs, so `/assessment` → `assessment/index.html` and `/assessment/book` → `assessment/book.html`. Internal links to the assessment funnel use the extensionless form. `assessment/start.html` is a legacy `noindex` redirect stub pointing at `/assessment/book` — keep it.

Two distinct booking CTAs, don't mix them up:
- General discovery / demo → `https://calendly.com/alyssamcginn/intro-and-demo` (used ~80 times across the site)
- Data + AI Blueprint → the Microsoft Bookings URL on `assessment/book.html`

The `data.processwebsitedata.com` visitor-tracking script is a `<script defer>` in `<head>`; it is on about half the pages. Add it when creating a page that matters for attribution.

## Copy conventions

Em dashes have been deliberately stripped from site copy (see commit `64c59af`); titles use commas instead — e.g. `Data + AI Blueprint, infoFluency`. Match that when writing or editing copy.

## Deploy hygiene

`.assetsignore` lists what is excluded from the deployed bundle (`.git`, `wrangler.jsonc`, `build-learning-center.js`, `*.md`). Any new non-shipping file — scripts, notes, source data — needs an entry there or it goes live.

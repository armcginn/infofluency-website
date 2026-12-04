#!/usr/bin/env node

/**
 * Build script for The Alpha Layer newsletter archive
 *
 * Usage: node build-alpha-layer.js [--dry-run]
 *
 * Scrapes the public Kit page for The Alpha Layer, finds editions that are not
 * yet in content/learning-center.json, generates a standalone article page for
 * each from articles/_template.html, and adds an entry to the Learning Center
 * content file. Run `node build-learning-center.js` afterwards to regenerate
 * learning-center.html.
 *
 * Idempotent: an edition already present (matched on sourceUrl) is skipped.
 */

const fs = require('fs');
const path = require('path');

const KIT_BASE = 'https://infofluencydatasolutions.kit.com';
const CATEGORY = 'alpha-layer';
const CATEGORY_LABEL = 'The Alpha Layer';

const ROOT = __dirname;
const TEMPLATE_PATH = path.join(ROOT, 'articles', '_template.html');
const CONTENT_PATH = path.join(ROOT, 'content', 'learning-center.json');
const ARTICLES_DIR = path.join(ROOT, 'articles');

const DRY_RUN = process.argv.includes('--dry-run');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------------------------------------------------------------- fetching --

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'infofluency-site-build/1.0' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
}

function listEditionUrls(listingHtml) {
  const urls = new Set();
  const re = /href="(https:\/\/[a-z0-9.-]*kit\.com\/posts\/[a-z0-9-]+)"/gi;
  let m;
  while ((m = re.exec(listingHtml)) !== null) urls.add(m[1]);
  return [...urls];
}

// ----------------------------------------------------------------- parsing --

/** Extract the inner HTML of the first <div class="content font-body ..."> by depth matching. */
function extractContentDiv(html) {
  const open = html.indexOf('<div class="content font-body');
  if (open === -1) throw new Error('post body container not found');
  const start = html.indexOf('>', open) + 1;
  const re = /<div\b[^>]*>|<\/div>/gi;
  re.lastIndex = start;
  let depth = 1;
  let m;
  while ((m = re.exec(html)) !== null) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index);
  }
  throw new Error('post body container never closed');
}

function decode(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&hellip;/g, '...')
    .replace(/&mdash;/g, ', ')
    .replace(/&ndash;/g, '-');
}

function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function textOf(fragment) {
  return decode(fragment.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/** Reduce Kit's inline-styled email HTML to the handful of inline tags the site styles. */
function cleanInline(fragment) {
  let s = fragment;
  s = s.replace(/<(img|figure|table|tbody|tr|td|th|center|style|script)\b[^>]*>/gi, '');
  s = s.replace(/<\/(img|figure|table|tbody|tr|td|th|center|style|script)>/gi, '');
  s = s.replace(/<(b|strong)\b[^>]*>/gi, '<strong>').replace(/<\/(b|strong)>/gi, '</strong>');
  s = s.replace(/<(i|em)\b[^>]*>/gi, '<em>').replace(/<\/(i|em)>/gi, '</em>');
  s = s.replace(/<a\b[^>]*?href="([^"]*)"[^>]*>/gi, (_, href) => {
    const url = href.startsWith('/') ? KIT_BASE + href : href;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">`;
  });
  s = s.replace(/<br\s*\/?>/gi, '<br>');
  // Unwrap everything else (spans, divs, h-tags nested in cells, ...)
  s = s.replace(/<(?!\/?(?:strong|em|a|br)\b)[^>]*>/gi, '');
  s = decode(s);
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Walk the body in document order and emit the block elements we care about.
 * List blocks are consumed whole so their <li> children are not matched twice.
 */
function parseBlocks(body) {
  const re = /<(ul|ol)\b[^>]*>[\s\S]*?<\/\1>|<(h1|h2|h3|h4|h5|h6|p|blockquote)\b[^>]*>([\s\S]*?)<\/\2>/gi;
  const blocks = [];
  let guard = -1;
  let m;
  while ((m = re.exec(body)) !== null) {
    if (m.index < guard) continue;
    if (m[1]) {
      const items = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let li;
      while ((li = liRe.exec(m[0])) !== null) {
        const t = cleanInline(li[1]);
        if (t) items.push(t);
      }
      if (items.length) blocks.push({ tag: m[1].toLowerCase(), items });
      guard = m.index + m[0].length;
    } else {
      const text = cleanInline(m[3]);
      if (text) blocks.push({ tag: m[2].toLowerCase(), text });
    }
  }
  return blocks;
}

const DROP_PATTERNS = [
  /unsubscribe/i,
  /^p\.?\s*p\.?\s*s\.?\b/i,
  /^p\.?\s*s\.?\b/i,
  /^share this post$/i,
  /^subscribe$/i,
  /^read more from/i,
];

function parseEdition(html, url) {
  const body = extractContentDiv(html);
  const blocks = parseBlocks(body);

  // The email header is: h6/h3 edition meta, h1 title, p subtitle.
  const metaBlock = blocks.find((b) => /Edition #\d+/i.test(b.text || ''));
  const meta = metaBlock ? metaBlock.text : '';
  const editionNo = (meta.match(/Edition #(\d+)/i) || [, null])[1];
  const readTime = (meta.match(/(\d+\s*min read)/i) || [, null])[1] || '5 min read';
  const dateMatch = meta.match(/([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})/);
  if (!dateMatch) throw new Error(`could not read a date from "${meta}" (${url})`);
  const monthIdx = MONTHS.indexOf(dateMatch[1]);
  const publishedAt = `${dateMatch[3]}-${String(monthIdx + 1).padStart(2, '0')}-${String(
    dateMatch[2]
  ).padStart(2, '0')}`;

  // Kit presents each edition as: post title, then a deck headline, then a
  // one-line summary. The post title is canonical and is the only one that
  // matches how the edition is listed, so it becomes the article title; the
  // deck <h1> inside the email body becomes the subtitle.
  const ogTitle = html.match(/<meta property="og:title" content="([^"]*)"/i);
  const docTitle = html.match(/<title>([^<]*)<\/title>/i);
  const title = decode((ogTitle && ogTitle[1]) || (docTitle && docTitle[1]) || '').trim();
  if (!title) throw new Error(`no post title in ${url}`);

  const deckIdx = blocks.findIndex((b) => b.tag === 'h1');
  if (deckIdx === -1) throw new Error(`no deck <h1> in ${url}`);
  // These land in <title>, meta tags and the hero, so they must be plain text,
  // not the inline markup cleanInline() preserves for body copy.
  const subtitle = textOf(blocks[deckIdx].text);

  const titleIdx = deckIdx;
  const summaryBlock = blocks.slice(titleIdx + 1).find((b) => b.tag === 'p');
  const summary = summaryBlock ? textOf(summaryBlock.text) : '';
  const subtitleBlock = summaryBlock;

  // When the deck just restates the post title, the one-line summary reads
  // better under the headline than a near-duplicate of it.
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const deck = norm(subtitle).startsWith(norm(title)) ? summary : subtitle;

  // Body = everything after the subtitle, minus the newsletter plumbing.
  const startIdx = subtitleBlock ? blocks.indexOf(subtitleBlock) + 1 : titleIdx + 1;
  const seen = new Map();
  const content = [];

  for (const b of blocks.slice(startIdx)) {
    if (b.items) {
      content.push(b);
      continue;
    }
    const plain = textOf(b.text);
    if (!plain) continue;
    if (DROP_PATTERNS.some((p) => p.test(plain))) continue;
    if (b.tag === 'p' && seen.has(plain)) {
      // Kit renders pull quotes as a repeat of a line already in the prose.
      content.push({ tag: 'blockquote', text: b.text });
      continue;
    }
    if (b.tag === 'p') seen.set(plain, true);
    content.push(b);
  }

  return {
    url,
    editionNo,
    title,
    subtitle: deck,
    summary,
    readTime: readTime.replace(/\s+/g, ' '),
    publishedAt,
    dateLabel: `${MONTHS[monthIdx]} ${dateMatch[3]}`,
    content,
  };
}

// ----------------------------------------------------------------- output --

function renderBody(edition) {
  const out = [];
  for (const b of edition.content) {
    if (b.items) {
      const tag = b.tag;
      out.push(`<${tag}>`);
      for (const li of b.items) out.push(`  <li>${li}</li>`);
      out.push(`</${tag}>`);
      continue;
    }
    switch (b.tag) {
      case 'h1':
      case 'h2':
        out.push(`<h2>${b.text}</h2>`);
        break;
      case 'h3':
      case 'h4':
        out.push(`<h3>${b.text}</h3>`);
        break;
      case 'h5':
      case 'h6':
        out.push(`<p class="al-eyebrow">${b.text}</p>`);
        break;
      case 'blockquote':
        out.push(`<blockquote>${b.text}</blockquote>`);
        break;
      default:
        out.push(`<p>${b.text}</p>`);
    }
  }
  out.push(
    `<p class="al-source">This edition first went out to subscribers of <a href="${escapeHtml(
      KIT_BASE
    )}" target="_blank" rel="noopener">The Alpha Layer</a>, our weekly read for operating partners, portfolio CFOs, and the teams building roll-ups. <a href="${escapeHtml(
      KIT_BASE
    )}" target="_blank" rel="noopener">Subscribe to get the next one.</a></p>`
  );
  return out.map((line) => '          ' + line).join('\n');
}

const EXTRA_STYLES = `
    .article-body .al-eyebrow {
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.12em;
      color: var(--accent-cyan);
      margin-top: 48px;
      margin-bottom: 8px;
    }
    .article-body .al-eyebrow + h2 {
      margin-top: 0;
    }
    .article-body .al-source {
      margin-top: 48px;
      padding-top: 24px;
      border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
      font-size: 0.95rem;
      color: var(--text-muted);
    }
`;

function slugFromUrl(url) {
  return url.split('/posts/')[1].replace(/\/$/, '');
}

function buildPage(template, edition) {
  const slug = slugFromUrl(edition.url);
  const description = edition.summary || edition.subtitle || edition.title;
  let html = template;

  html = html.replace(
    /<!-- PASTE YOUR CONTENT HERE -->[\s\S]*?<!-- END CONTENT -->/,
    renderBody(edition)
  );
  html = html.replace(/ARTICLE_TITLE/g, escapeHtml(edition.title));
  html = html.replace(/ARTICLE_DESCRIPTION/g, escapeHtml(description));
  html = html.replace(/ARTICLE_SUBTITLE/g, escapeHtml(edition.subtitle));
  html = html.replace(
    /CATEGORY_LABEL/g,
    edition.editionNo ? `${CATEGORY_LABEL} &middot; #${edition.editionNo}` : CATEGORY_LABEL
  );
  html = html.replace(/ARTICLE_DATE/g, edition.dateLabel);
  html = html.replace(/READ_TIME/g, edition.readTime);
  html = html.replace('  </style>', EXTRA_STYLES + '  </style>');
  // These pages are a newsletter-to-site funnel, so they carry the visitor
  // tracking script the other attribution-relevant pages use.
  if (!html.includes('processwebsitedata')) {
    const stylesheetTag = '<link rel="stylesheet" href="../css/style.css?v=3">';
    const trackingTag =
      "  <script defer src='https://data.processwebsitedata.com/cscripts/St0oemfOud-5a7bf643.js'></script>";
    html = html.replace(stylesheetTag, `${stylesheetTag}\n${trackingTag}`);
  }

  return { slug, filename: `alpha-layer-${slug}.html`, html };
}

// ------------------------------------------------------------------- main --

async function main() {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const content = JSON.parse(fs.readFileSync(CONTENT_PATH, 'utf8'));

  const known = new Set(content.articles.map((a) => a.sourceUrl).filter(Boolean));

  console.log(`Fetching ${KIT_BASE} ...`);
  const urls = listEditionUrls(await get(KIT_BASE));
  console.log(`  ${urls.length} edition link(s) on the page`);

  const fresh = urls.filter((u) => !known.has(u));
  if (fresh.length === 0) {
    console.log('Nothing new. Archive is up to date.');
    return;
  }

  const added = [];
  for (const url of fresh) {
    console.log(`Fetching ${url} ...`);
    let edition;
    try {
      edition = parseEdition(await get(url), url);
    } catch (err) {
      console.error(`  ! skipped: ${err.message}`);
      continue;
    }
    const page = buildPage(template, edition);
    const outPath = path.join(ARTICLES_DIR, page.filename);
    if (!DRY_RUN) fs.writeFileSync(outPath, page.html);
    console.log(
      `  + ${page.filename} (edition #${edition.editionNo || '?'}, ${edition.dateLabel}, ${
        edition.content.length
      } blocks)`
    );
    added.push({
      title: edition.title,
      category: CATEGORY,
      categoryLabel: CATEGORY_LABEL,
      date: edition.dateLabel,
      description: edition.summary || edition.subtitle || edition.title,
      readTime: edition.readTime,
      url: `articles/${page.filename}`,
      sourceUrl: url,
      publishedAt: edition.publishedAt,
    });
  }

  if (added.length === 0) return;

  // Newest first, consistent with the rest of the Learning Center.
  content.articles = [...added, ...content.articles].sort((a, b) => {
    if (a.publishedAt && b.publishedAt) return b.publishedAt.localeCompare(a.publishedAt);
    if (a.publishedAt) return -1;
    if (b.publishedAt) return 1;
    return 0;
  });

  if (!DRY_RUN) {
    fs.writeFileSync(CONTENT_PATH, JSON.stringify(content, null, 2) + '\n');
  }
  console.log(`\n${DRY_RUN ? '[dry run] would add' : 'Added'} ${added.length} edition(s).`);
  console.log('Next: node build-learning-center.js');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

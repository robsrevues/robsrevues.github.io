// Render the static site into dist/: the one-page home, a page per review, privacy/terms,
// sitemap and robots. No dependencies. `--sample` builds from data-sample/, `--preview`
// also writes a single-file preview to dist-preview/index.html.
import { readFile, writeFile, mkdir, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { readJSON, p, today, daysBetween, slugify, compact, clock, isoDuration, esc } from './lib.mjs';

const args = new Set(process.argv.slice(2));
const SAMPLE = args.has('--sample');
const PREVIEW = args.has('--preview');
const DATA = SAMPLE ? 'data-sample' : 'data';
const OUT = p('dist');

const cfg = await readJSON(p('site.config.json'));
const rawPosts = await readJSON(p(DATA, 'posts.json'), []);
const history = await readJSON(p(DATA, 'history.json'), {});
const channels = await readJSON(p(DATA, 'channels.json'), {});
const meta = await readJSON(p(DATA, 'meta.json'), {});
const overrides = await readJSON(p('data/overrides.json'), { posts: {}, reviews: {} });
// Written reviews (first-hand notes from Rob) keyed by review slug. Shown under the video on /reviews/<slug>/.
const writeups = await readJSON(p('data/writeups.json'), {});
// Rob's hand-picked best reviews, shown first on home (data/featured.json).
const featuredSlugs = (await readJSON(p('data/featured.json'), { reviews: [] })).reviews || [];
const relatedGroups = (await readJSON(p('data/related.json'), {})).groups || [];
// Frames from Rob's own footage (public/gallery), with alt text describing what he's doing in each.
const gallery = await readJSON(p('data/gallery.json'), {});
// Amazon-style departments for /reviews/ and its category pages.
const catData = await readJSON(p('data/categories.json'), { categories: [], assign: {} });
const CATS = catData.categories.length ? catData.categories : [{ id: 'more', name: 'More reviews', intro: '' }];
// Amazon storefront videos with no YouTube/TikTok version (snapshot in data/storefront-videos.json).
const storefront = (await readJSON(p('data/storefront-videos.json'), { videos: [] })).videos || [];
const catOf = (slug) => CATS.find((c) => c.id === catData.assign[slug]) || CATS.find((c) => c.id === 'more') || CATS[CATS.length - 1];
const css = await readFile(p('src/site.css'), 'utf8');
const js = await readFile(p('src/app.js'), 'utf8');

const NOW = SAMPLE && meta.updated ? new Date(meta.updated) : new Date();
const DAY = today(NOW);
const SITE = cfg.url.replace(/\/$/, '');
const PLATFORM_ORDER = Object.keys(cfg.platforms);
const pname = (k) => cfg.platforms[k]?.name || k[0].toUpperCase() + k.slice(1);
const pshort = (k) => ({ youtube: 'YT', tiktok: 'TT', instagram: 'IG', facebook: 'FB' })[k] || pname(k).slice(0, 2).toUpperCase();

// ---------- helpers ----------
const fmtDate = (iso, opts = { month: 'short', day: 'numeric' }) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...opts }).format(new Date(iso));
const fullDate = (iso) => fmtDate(iso, { month: 'short', day: 'numeric', year: 'numeric' });
const full = (n) => (n == null ? '—' : n.toLocaleString('en-US'));
const statNum = (n) => (n == null ? '—' : n < 10000 ? full(n) : compact(n));
const sum = (arr) => arr.reduce((a, b) => a + (b || 0), 0);
const STOP = new Set('the and for with this that what you your are was its it’s it\'s how why does did from into vs review reviews worth amazon product test honest new my our'.split(' '));
const words = (s) => new Set(String(s).toLowerCase().replace(/#\w+/g, '').match(/[a-z0-9$]+/g)?.filter((w) => w.length > 2 && !STOP.has(w)) || []);
const jaccard = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / (A.size + B.size - n); };
const cleanTitle = (s = '') => s.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s{2,}/g, ' ').replace(/[\s|·\-–—:]+$/, '').trim();
const TINTS = ['#ead9a6', '#c9d3de', '#cbd8cc', '#dccfc2', '#cdc8dc', '#dccaca', '#d6d0bd', '#c6d6d6'];
const tintFor = (s) => TINTS[[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length];

// Description text for the site: drop links, hashtags, "#ad" and Amazon disclosure lines (the site shows its own
// disclosure next to the Amazon button), and lead-ins like "Get it here:" that would be left hanging without the link.
// YouTube descriptions -> page text. Links, chapters, hashtags, disclosure and channel sign-offs belong to YouTube;
// the page has its own buttons and disclosure. A line that only labels a link ("🛒 Shop it: <url>") goes with its link.
const DESC_DROP = [
  /^\d{1,2}:\d{2}(:\d{2})?\s/, /^chapters:?$/i,                                   // chapter timestamps
  /^rob'?s revues:/i,                                            // channel sign-off
  /^full review \+ shop link/i, /storefront is linked/i, /tap the related video/i, // Shorts template lines
  /^(get it here|link|amazon(\s*🔗)?|shop( it)?|buy( it)?( here)?|part \d+( \([^)]*\))?)\s*[:🔗]*\s*$/i,
];
function cleanDesc(text = '') {
  return text
    .split('\n')
    .filter((l, i, all) => {
      if (!/https?:\/\//.test(l)) {
        // a short "Shop it:" label whose link sits on the next line
        const next = all.slice(i + 1).find((x) => x.trim());
        const label = l.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').trim();
        return !(label && label.length < 30 && /:\s*$/.test(label) && next && /^\s*\S*https?:\/\/\S+\s*$/.test(next));
      }
      const rest = l.replace(/https?:\/\/\S+/g, '').replace(/As an Amazon Associate I earn from qualifying purchases\.?/gi, '').replace(/[\p{Extended_Pictographic}️‍]/gu, '').trim();
      return !(rest === '' || /:\s*$/.test(rest) || rest.length < 30); // label-only line: drop it with its link
    })
    .map((l) => l.replace(/https?:\/\/\S+/g, '').replace(/#[\p{L}\p{N}_]+/gu, '')
      .replace(/As an Amazon Associate I earn from qualifying purchases\.?/gi, '').replace(/\(paid link\)\.?/gi, '')
      .replace(/\s+/g, ' ').trim())
    .filter((l) => !l || (!DESC_DROP.some((re) => re.test(l)) && !/^[\p{P}\p{S}\s]+$/u.test(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
// Cleaned description -> HTML: known section names become headings, the short lines under them a list.
const DESC_HEAD = /^(what i cover|what you'll see|what i like|what i'd change|what i would change|good for( \/ skip it if)?|skip it if|who it's for|key details|the verdict|pros|cons)\b[^.]{0,40}$/i;
function descHtml(text = '') {
  const blocks = text.split(/\n{2,}/).map((b) => b.split('\n').filter(Boolean)).filter((b) => b.length);
  let out = '', underHead = false;
  for (const b of blocks) {
    if (b.length === 1 && DESC_HEAD.test(b[0].replace(/:$/, ''))) { out += `<h2 class="desc__h">${esc(b[0].replace(/:$/, ''))}</h2>`; underHead = true; continue; }
    const listy = b.length > 1 && b.every((l) => l.length < 140);
    if (listy || (underHead && b.length === 1 && b[0].length < 140 && blocks.length > 1 && false)) out += `<ul class="desc__list">${b.map((l) => `<li>${esc(l.replace(/^[•\-*]\s*/, ''))}</li>`).join('')}</ul>`;
    else out += b.map((l) => `<p>${esc(l)}</p>`).join('');
    underHead = false;
  }
  return out;
}

function productLink(text = '') {
  // amzn.to and link.amazon are Amazon's affiliate short links; a.co and amazon.com are full or share links.
  const m = text.match(/https?:\/\/(?:amzn\.to|link\.amazon|a\.co|(?:www\.)?amazon\.com)\/[^\s)<>"']+/i);
  if (!m) return null;
  return affiliate(m[0].replace(/[.,]+$/, ''));
}
// Every Amazon link must carry our Associates tag or we don't get paid (see scripts/check-affiliate.mjs).
// Direct amazon.com links get the tag set (a wrong tag is replaced). Short links use the redirect check:
// a short link that points to a missing or wrong tag becomes amazon.com/dp/ASIN?tag=<ours>.
const affLinks = (await readJSON(p('data/affiliate-links.json'), { links: {} })).links || {};
// Non-Amazon stores pay only through their tracked link formats. A plain store URL gets flagged in the build log.
const RETAILER_TRACKED = { walmart: /^https?:\/\/(goto\.walmart\.com\/c\/|walmrt\.us\/|.*[?&](wmlspartner|affiliates_ad_id|irgwc)=)/i, target: /^https?:\/\/(goto\.target\.com\/c\/|.*[?&](afid|clkid)=)/i, 'home depot': /^https?:\/\/(homedepot\.sjv\.io\/|.*[?&]irgwc=)/i, 'best buy': /^https?:\/\/(bestbuy\.7tiv\.net\/|.*[?&]irgwc=)/i };
function retailerLink(x) {
  const rule = RETAILER_TRACKED[String(x.name).toLowerCase()];
  if (rule && !rule.test(x.url)) affProblems.set(x.url, `${x.name} link is not an affiliate link (make it from the ${x.name} affiliate dashboard)`);
  return x.url;
}
const affProblems = new Map();
function affiliate(url) {
  if (!url || !cfg.amazonTag) return url;
  if (/^https?:\/\/(www\.)?amazon\.(com|ca)\//i.test(url)) {
    try { const u = new URL(url); if (u.searchParams.get('tag') !== cfg.amazonTag) { u.searchParams.set('tag', cfg.amazonTag); return u.href; } } catch { /* leave as is */ }
    return url;
  }
  const rec = affLinks[url];
  if (!rec || !rec.final) { affProblems.set(url, 'not verified yet'); return url; }
  if (rec.tag === cfg.amazonTag) return url;
  if (rec.asin) { affProblems.set(url, `tag "${rec.tag || 'none'}" replaced`); return `https://www.amazon.com/dp/${rec.asin}?tag=${encodeURIComponent(cfg.amazonTag)}`; }
  affProblems.set(url, `tag "${rec.tag || 'none'}", ASIN unknown: fix this link`); return url;
}

function weekGain(key, post, idx) {
  const h = history[key];
  if (!h || !h.length) return null;
  const latest = h[h.length - 1][idx];
  if (latest == null) return null;
  const cutoff = new Date(NOW.getTime() - 7 * 86400000);
  if (new Date(post.publishedAt) >= cutoff) return latest; // all of it happened this week
  let base = null;
  for (const row of h) if (daysBetween(row[0], DAY) >= 7) base = row; else break;
  if (!base || base[idx] == null) return null;
  return Math.max(0, latest - base[idx]);
}

const icon = {
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11h10.2L20 7H6.2"/><circle cx="9" cy="19.5" r="1.25"/><circle cx="17" cy="19.5" r="1.25"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  out: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16L16 8"/><path d="M9 8h7v7"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
};

// ---------- posts -> reviews ----------
const posts = rawPosts
  .filter((x) => !x.removed && !overrides.posts?.[x.key]?.hidden)
  .map((x) => ({ ...x, ...(overrides.posts?.[x.key]?.title ? { title: overrides.posts[x.key].title } : {}) }))
  .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));

const groups = [];
const byId = new Map();
for (const post of posts) {
  const forced = overrides.posts?.[post.key]?.review;
  let g = forced ? byId.get(forced) : null;
  if (!g && !forced) {
    let best = 0;
    for (const cand of groups) {
      if (cand.forced || cand.posts.some((q) => q.platform === post.platform)) continue;
      if (Math.abs(daysBetween(cand.posts[0].publishedAt.slice(0, 10), post.publishedAt.slice(0, 10))) > 3) continue;
      // Titles only: descriptions often share boilerplate (affiliate notes, hashtags) across videos.
      const label = (x) => cleanTitle(x.title) || (x.description || '').split('\n')[0];
      const score = Math.max(...cand.posts.map((q) => jaccard(label(q), label(post))));
      if (score >= 0.5 && score > best) { best = score; g = cand; }
    }
  }
  if (!g) { g = { id: forced || null, forced: !!forced, posts: [] }; groups.push(g); if (forced) byId.set(forced, g); }
  g.posts.push(post);
}

// One card per product: a YouTube Short (or TikTok) and the full-length YouTube review of the same product
// become one review when they share an Amazon link and were posted within 10 days of each other.
// The Short leads the card; the full review is one tap away in the review sheet.
const isShortPost = (x) => x.platform !== 'youtube' || !!x.thumbVertical;
const isLongYt = (x) => x.platform === 'youtube' && !x.thumbVertical;
const groupLinks = (g) => new Set(g.posts.map((x) => productLink(x.description)).filter(Boolean));
const standaloneSlug = (g) => g.id || slugify(cleanTitle(g.posts[0].title) || 'untitled');
const autoRedirects = {};
for (const L of groups.filter((g) => g.posts.some(isLongYt) && !g.posts.some((x) => x.platform === 'youtube' && x.thumbVertical))) {
  if (L.absorbed) continue;
  const lLinks = groupLinks(L);
  if (!lLinks.size) continue;
  const lDate = L.posts.find(isLongYt).publishedAt.slice(0, 10);
  const S = groups.find((g) => g !== L && !g.absorbed && !g.forced && !g.posts.some(isLongYt) &&
    g.posts.some((x) => x.platform === 'youtube' && x.thumbVertical) &&
    [...groupLinks(g)].some((u) => lLinks.has(u)) &&
    Math.abs(daysBetween(lDate, g.posts[0].publishedAt.slice(0, 10))) <= 10);
  if (!S) continue;
  autoRedirects[standaloneSlug(S)] = L;
  L.posts.push(...S.posts); S.absorbed = true;
}
// Shorts often go up without an Amazon link (Shorts links aren't clickable), so the shared-link rule above misses them.
// Rob uploads a full review and its Short back to back: a link-less Short pairs with the closest full review
// posted within 60 minutes that doesn't already have a Short.
const minutesBetween = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 60000;
for (const S of groups.filter((g) => !g.absorbed && !g.forced && !g.posts.some(isLongYt) && g.posts.some((x) => x.platform === 'youtube' && x.thumbVertical) && !groupLinks(g).size)) {
  const sAt = S.posts.find((x) => x.platform === 'youtube').publishedAt;
  const L = groups.filter((g) => g !== S && !g.absorbed && !g.forced && g.posts.some(isLongYt) && !g.posts.some((x) => x.platform === 'youtube' && x.thumbVertical))
    .map((g) => ({ g, d: minutesBetween(g.posts.find(isLongYt).publishedAt, sAt) }))
    .filter((x) => x.d <= 60).sort((a, b) => a.d - b.d)[0]?.g;
  if (!L) continue;
  autoRedirects[standaloneSlug(S)] = L;
  L.posts.push(...S.posts); S.absorbed = true;
}
for (let i = groups.length - 1; i >= 0; i--) if (groups[i].absorbed) groups.splice(i, 1);

const usedSlugs = new Set();
const reviews = groups.map((g) => {
  // Platform order, then Shorts before full-length videos so the vertical Short leads the card.
  g.posts.sort((a, b) => (PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform)) || (isLongYt(a) - isLongYt(b)));
  const hasPair = g.posts.some(isLongYt) && g.posts.some((x) => x.platform === 'youtube' && x.thumbVertical);
  // Titles come from the full review when there is one: they name the product, which is better for search.
  const primary = (hasPair && g.posts.find(isLongYt)) || g.posts[0];
  const ovById = (g.id && overrides.reviews?.[g.id]) || {};
  const title = ovById.title || cleanTitle(primary.title) || cleanTitle(g.posts.find((x) => cleanTitle(x.title))?.title) || ovById.product || 'Untitled review';
  let slug = g.id || slugify(ovById.product || title);
  while (usedSlugs.has(slug)) slug += '-' + (usedSlugs.size + 1);
  usedSlugs.add(slug);
  // Overrides can also be keyed by the review's slug (its page address).
  const ov = { ...(overrides.reviews?.[slug] || {}), ...ovById };
  const description = g.posts.map((x) => x.description || '').sort((a, b) => b.length - a.length)[0] || '';
  const productUrl = affiliate(ov.productUrl) || g.posts.map((x) => productLink(x.description)).find(Boolean) || null;
  const published = g.posts.map((x) => x.publishedAt).sort()[0];
  const platforms = g.posts.map((x) => ({
    platform: x.platform, kind: hasPair && x.platform === 'youtube' ? (isLongYt(x) ? 'full' : 'short') : null, url: x.url, embedUrl: x.embedUrl, vertical: x.vertical !== false,
    views: x.stats.views ?? 0, likes: x.stats.likes, comments: x.stats.comments, shares: x.stats.shares,
    week: weekGain(x.key, x, 1), weekLikes: weekGain(x.key, x, 2), weekComments: weekGain(x.key, x, 3),
    publishedAt: x.publishedAt, durationSec: x.durationSec, title: x.title, thumb: x.thumb, thumbVertical: x.thumbVertical, thumbWide: x.thumbWide,
  }));
  const weekVals = platforms.map((x) => x.week).filter((x) => x != null);
  const tt = g.posts.find((x) => x.platform === 'tiktok' && x.thumb);
  const yt = g.posts.find((x) => x.platform === 'youtube');
  const full = hasPair ? g.posts.find(isLongYt) : null;
  // Combined Short + full review: the Short's own vertical thumbnail leads (TikTok covers can be letterboxed).
  const thumb = ov.thumb || (hasPair && yt?.thumbVertical) || tt?.thumb || yt?.thumbVertical || yt?.thumbWide || g.posts.find((x) => x.thumb)?.thumb || null;
  const thumbFallback = yt?.thumbVertical && thumb === yt.thumbVertical ? (yt.thumbWide || yt.thumb) : null;
  const wide = !!yt && !ov.thumb && !tt?.thumb && !yt.thumbVertical;
  return {
    slug, title, description, productUrl, product: ov.product || null, published,
    // overrides.json reviews[slug].lead: the video ID the page plays first (when a product has two full reviews).
    lead: ov.lead || null,
    // Other stores (overrides.json reviews[slug].retailers: [{ "name": "Walmart", "url": "<affiliate link>" }]).
    retailers: (ov.retailers || []).filter((x) => x && x.name && x.url).map((x) => ({ name: x.name, url: retailerLink(x) })),
    isNew: (NOW - new Date(published)) / 3600000 <= 48,
    durationSec: g.posts.find((x) => x.durationSec)?.durationSec || null,
    fullDurationSec: full?.durationSec || null,
    thumb, thumbFallback, wide, tint: tintFor(slug), art: ov.product || title.split(/[:?.!]/)[0],
    platforms,
    views: sum(platforms.map((x) => x.views)),
    likes: platforms.some((x) => x.likes != null) ? sum(platforms.map((x) => x.likes)) : null,
    comments: platforms.some((x) => x.comments != null) ? sum(platforms.map((x) => x.comments)) : null,
    shares: platforms.some((x) => x.shares != null) ? sum(platforms.map((x) => x.shares)) : null,
    week: weekVals.length ? sum(weekVals) : null,
    weekLikes: sum(platforms.map((x) => x.weekLikes)), weekComments: sum(platforms.map((x) => x.weekComments)),
    hidden: !!ov.hidden,
    // noindex: stays on the home page, but its own page is kept out of Google (non-review posts).
    noindex: !!ov.noindex,
    // tab: which home-page tab the card sits on. Non-review posts (noindex) default to Extras;
    // overrides.json reviews[slug].tab ("reviews" | "extras") moves anything by hand.
    tab: ov.tab === 'reviews' || ov.tab === 'extras' ? ov.tab : (ov.noindex ? 'extras' : 'reviews'),
  };
}).filter((r) => !r.hidden).sort((a, b) => b.published.localeCompare(a.published));
// Addresses of Shorts that now live inside a combined review keep working (see the redirect pages below).
for (const [from, g] of Object.entries(autoRedirects)) {
  const r = reviews.find((x) => x.platforms.some((p) => g.posts.some((q) => q.url === p.url)));
  if (r && from !== r.slug && !reviews.some((x) => x.slug === from)) (overrides.redirects ||= {})[from] ??= r.slug;
}

const reviewTab = reviews.filter((r) => r.tab === 'reviews');
const extrasTab = reviews.filter((r) => r.tab === 'extras');
const totals = {
  reviews: reviewTab.length,
  extras: extrasTab.length,
  reviewsWeek: reviewTab.filter((r) => (NOW - new Date(r.published)) / 86400000 <= 7).length,
  views: sum(reviews.map((r) => r.views)), likes: sum(reviews.map((r) => r.likes)), comments: sum(reviews.map((r) => r.comments)),
  hasWeek: reviews.some((r) => r.week != null),
  viewsWeek: sum(reviews.map((r) => r.week)), likesWeek: sum(reviews.map((r) => r.weekLikes)), commentsWeek: sum(reviews.map((r) => r.weekComments)),
};
const updatedLabel = meta.updated ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(meta.updated)) + ' CT' : null;

// ---------- shared chrome ----------
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&family=Barlow+Condensed:wght@600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap">';
const enabledPlatforms = PLATFORM_ORDER.filter((k) => cfg.platforms[k].enabled);
const follower = (k) => { const c = channels[k]; return c?.followers != null ? `${compact(c.followers)} ${c.followerLabel || 'followers'}` : cfg.platforms[k].handle; };

const P = cfg.pitch || null;
const videoMail = (title) => cfg.contactEmail ? `mailto:${cfg.contactEmail}?subject=${encodeURIComponent(`A video like "${title}"`)}` : '';
const mail = cfg.contactEmail ? `mailto:${cfg.contactEmail}?subject=${encodeURIComponent(`Working with ${cfg.name}`)}` : '';
function pitchCta() {
  if (!cfg.contactEmail) return '';
  return `  <div class="hero__brands">
    <p><strong>Brands:</strong> ${esc(P?.pitchLine || 'Reach me directly.')}</p>
    <div class="hero__cta"><a class="rr-btn rr-btn--primary" href="${esc(mail)}">Work with me</a><a class="hero__email" href="${esc(mail)}">${esc(cfg.contactEmail)}</a></div>
  </div>`;
}
function pitchPlayer() {
  if (!P) return '';
  return `  <div class="pitch">
    <video id="pitch-video" controls preload="none" playsinline poster="${esc(P.poster)}" width="1600" height="900" aria-label="${esc(P.title)} (${Math.round(P.durationSec)} seconds)">
      <source src="${esc(P.video)}" type="video/mp4">
      <track kind="captions" src="${esc(P.captions)}" srclang="en" label="English" default>
    </video>
    <button class="pitch__play" type="button" hidden>${icon.play}<span>Watch my UGC reel</span></button>
  </div>`;
}

function header(home) {
  const h = home ? '' : '/';
  return `<header class="site-header"><div class="wrap">
  <a class="brand" href="/" aria-label="${esc(cfg.name)} home"><img class="brand__photo" src="/rob.jpg" alt="" width="48" height="48"><span class="rr-wordmark">Rob's <span class="rr-mark">Revues</span></span></a>
  <nav aria-label="Site">
    <a class="rr-btn rr-btn--primary rr-btn--sm nav-shop" href="/reviews/">Shop my picks</a>
    <a class="rr-btn rr-btn--ghost rr-btn--sm nav-reviews" href="${h}#reviews">Reviews</a>
    ${cfg.contactEmail ? `<a class="rr-btn rr-btn--ghost rr-btn--sm work-btn" href="${h}#work-with-me">Work with me</a>` : ''}
    <button class="rr-btn rr-btn--ghost rr-btn--sm theme-btn" type="button" aria-label="Switch to light mode" title="Switch theme"><svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg></button>
    ${enabledPlatforms.map((k) => `<a class="rr-btn rr-btn--secondary rr-btn--sm platform-btn" href="${esc(cfg.platforms[k].url)}" rel="me noopener" target="_blank"><span class="rr-dot rr-dot--${k}"></span>${pname(k)}</a>`).join('\n    ')}
  </nav>
</div></header>`;
}

function footer() {
  return `<footer class="site-footer"><div class="wrap">
  <a class="rr-wordmark" href="/">Rob's <span class="rr-mark">Revues</span></a>
  <p class="rr-disclosure">As an Amazon Associate I earn from qualifying purchases. Product links on this site are affiliate links.</p>
  <p class="small">${updatedLabel ? `Numbers updated ${esc(updatedLabel)} · ` : ''}© ${NOW.getFullYear()} ${esc(cfg.name)} · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a></p>
</div></footer>`;
}

const orgLd = {
  '@type': 'Organization', '@id': SITE + '/#org', name: cfg.name, url: SITE + '/',
  logo: SITE + '/icon-512.png', founder: { '@type': 'Person', '@id': SITE + '/#rob', name: cfg.author },
  ...(cfg.contactEmail ? { email: cfg.contactEmail, contactPoint: { '@type': 'ContactPoint', contactType: 'business inquiries', email: cfg.contactEmail } } : {}),
  sameAs: enabledPlatforms.map((k) => cfg.platforms[k].url),
};
const personLd = { '@type': 'Person', '@id': SITE + '/#rob', name: cfg.author, url: SITE + '/', image: SITE + '/rob.jpg', sameAs: enabledPlatforms.map((k) => cfg.platforms[k].url) };

function doc({ title, description, path, ld, body, ogImage, ogType = 'website', extraHead = '', canonical = true }) {
  const url = SITE + path;
  const img = ogImage || SITE + '/og.png';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<script>try{var t=localStorage.getItem("rr-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}</script>
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${canonical ? `<link rel="canonical" href="${url}">` : ''}
<meta name="theme-color" content="#f3f4f1" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1113" media="(prefers-color-scheme: dark)">
<meta property="og:site_name" content="${esc(cfg.name)}">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${esc(img)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.png" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${FONTS}
<style>${css}</style>
${extraHead}
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': ld }).replace(/</g, '\\u003c')}</script>
</head>
<body>
${body}
</body>
</html>
`;
}

// ---------- home ----------
function card(r, i) {
  const wq = writeups[r.slug] || {};
  const q = [r.title, r.product, r.description.slice(0, 300), wq.verdict, wq.usage, wq.forWho, (wq.likes || []).join(' '), catOf(r.slug).name].filter(Boolean).join(' ').toLowerCase().replace(/\s+/g, ' ');
  const load = i < 4 ? 'fetchpriority="high"' : 'loading="lazy"';
  const img = !r.thumb
    ? `<span class="rr-thumb__art" style="background:${r.tint}">${esc(r.art)}</span>`
    : r.wide
      ? `<img class="bg" src="${esc(r.thumb)}" alt="" aria-hidden="true" ${load} decoding="async"><img class="fit" src="${esc(r.thumb)}" alt="" width="640" height="360" ${load} decoding="async">`
      : `<img src="${esc(r.thumb)}" alt="" width="360" height="640" ${load} decoding="async"${r.thumbFallback ? ` data-fallback="${esc(r.thumbFallback)}"` : ''}>`;
  return `<article class="rr-card" data-slug="${r.slug}" data-tab="${r.tab}" data-platforms="${r.platforms.map((x) => x.platform).join(' ')}" data-date="${Date.parse(r.published)}" data-views="${r.views}" data-likes="${r.likes ?? 0}" data-week="${r.week ?? 0}" data-q="${esc(q)}">
  <a class="rr-thumb${r.wide && r.thumb ? ' rr-thumb--wide' : ''}" href="/reviews/${r.slug}/" data-open="${r.slug}" aria-label="${esc(r.title)}">${img}${r.isNew ? '<span class="rr-thumb__new">New</span>' : ''}${r.durationSec ? `<span class="rr-thumb__dur">${clock(r.durationSec)}</span>` : ''}${r.fullDurationSec ? `<span class="rr-thumb__full">＋ Full review ${clock(r.fullDurationSec)}</span>` : ''}<span class="rr-thumb__views">${icon.play}${compact(r.views)}<span class="sr-only"> views</span></span></a>
  <h3 class="rr-card__title"><a href="/reviews/${r.slug}/" data-open="${r.slug}">${esc(r.title)}</a></h3>
  <div class="rr-card__meta">${r.platforms.filter((x, i, a) => a.findIndex((y) => y.platform === x.platform) === i).map((x) => `<span class="rr-chip rr-chip--bare rr-chip--${x.platform}" title="${pname(x.platform)}">${pshort(x.platform)}</span>`).join('')}<time datetime="${r.published}">${fmtDate(r.published)}</time></div>
  <div class="rr-card__stats">${r.likes != null ? `<span>${icon.heart}${statNum(r.likes)}<span class="sr-only"> likes</span></span>` : ''}${r.comments != null ? `<span>${icon.comment}${statNum(r.comments)}<span class="sr-only"> comments</span></span>` : ''}${r.week ? `<span class="rr-delta">+${compact(r.week)} wk</span>` : ''}</div>${r.productUrl ? `
  <div class="rr-card__cta"><a class="rr-card__buy" href="${esc(r.productUrl)}" rel="sponsored nofollow noopener" target="_blank">${icon.cart}See on Amazon<span class="sr-only">: ${esc(r.title)} (affiliate link, opens Amazon)</span></a></div>` : r.retailers?.length ? `
  <div class="rr-card__cta"><a class="rr-card__buy" href="${esc(r.retailers[0].url)}" rel="sponsored nofollow noopener" target="_blank">${icon.cart}See at ${esc(r.retailers[0].name)}<span class="sr-only">: ${esc(r.title)} (affiliate link)</span></a></div>` : ''}
</article>`;
}

function stat(label, value, delta) {
  return `<div class="rr-stat"><span class="rr-label">${label}</span><span class="rr-stat__value">${value}</span><span class="rr-stat__delta">${delta || ''}</span></div>`;
}

const sheetData = reviews.map((r) => ({
  slug: r.slug, title: r.title, date: fullDate(r.published), productUrl: r.productUrl,
  description: cleanDesc(r.description).slice(0, 700),
  thumb: r.thumb, thumbFallback: r.thumbFallback, wide: r.wide,
  pitch: cfg.contactEmail && r.tab === 'reviews' ? videoMail(r.title) : '',
  platforms: r.platforms.map((x) => ({ platform: x.platform, name: x.kind === 'short' ? `${pname(x.platform)} Short` : x.kind === 'full' ? 'Full review' : pname(x.platform), url: x.url, embedUrl: x.embedUrl, vertical: x.vertical, views: x.views, likes: x.likes, comments: x.comments, week: x.week })),
  views: r.views, likes: r.likes, comments: r.comments, week: r.week,
}));

// First sentence of a verdict; a leading question keeps its answer ("Would I buy it again? Yes, ...").
const firstSentence = (t) => { const m = (t || '').match(/^.+?[.!?](\s|$)/); const a = (m ? m[0] : t || '').trim(); return a.endsWith('?') ? a + ' ' + firstSentence((t || '').slice(m[0].length)) : a; };
const featured = () => featuredSlugs.map((s) => reviews.find((r) => r.slug === s)).filter((r) => r && !r.noindex);
function featuredHtml() {
  const list = featured();
  if (!list.length) return '';
  const total = indexable().length;
  return `<section class="feat" id="featured" aria-labelledby="feat-h"><div class="wrap">
  <div class="hub__head"><h2 id="feat-h">Featured videos</h2>${list.length > 1 ? `<div class="feat__nav"><button class="feat__btn" type="button" data-dir="-1" aria-label="Previous featured video" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button><button class="feat__btn" type="button" data-dir="1" aria-label="Next featured video"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button></div>` : ''}</div>
  <p class="feat__lede">My best work, all in one spot. Every one of these is a product we actually use in our house.</p>
  <div class="feat__rail"><div class="feat__grid" id="feat-grid" role="list">${list.map((x) => {
    const w = writeups[x.slug];
    const c = catOf(x.slug);
    const plats = [...new Set(x.platforms.map((v) => pname(v.platform)))].join(' + ');
    return `<article class="feat-card" role="listitem">
    <a class="feat-card__thumb" href="/reviews/${x.slug}/" tabindex="-1" aria-hidden="true">${relThumb(x) ? `<img src="${esc(relThumb(x))}" alt="" width="480" height="270" loading="lazy" decoding="async">` : ''}<span class="feat-card__play">${icon.play || ''}</span></a>
    <div class="feat-card__body">
      <span class="rr-label">${esc(c.name)}</span>
      <h3 class="feat-card__title"><a href="/reviews/${x.slug}/">${esc(relName(x))}</a></h3>
      ${w?.verdict ? `<p class="feat-card__verdict">${esc(firstSentence(w.verdict))}</p>` : ''}
      <p class="feat-card__meta">${esc(plats)}</p>
      ${x.productUrl ? `<a class="rr-card__buy" href="${esc(x.productUrl)}" rel="sponsored nofollow noopener" target="_blank">${icon.cart}See on Amazon<span class="sr-only"> (affiliate link)</span></a>` : ''}
    </div>
  </article>`;
  }).join('')}</div></div>
  <script>(()=>{const g=document.getElementById('feat-grid');if(!g)return;const bs=[...document.querySelectorAll('.feat__btn')];const step=()=>{const c=g.firstElementChild;return c?c.getBoundingClientRect().width+parseFloat(getComputedStyle(g).columnGap||20):g.clientWidth};const upd=()=>{if(bs.length){bs[0].disabled=g.scrollLeft<4;bs[1].disabled=g.scrollLeft+g.clientWidth>=g.scrollWidth-4;}};bs.forEach(b=>b.addEventListener('click',()=>g.scrollBy({left:step()*Number(b.dataset.dir),behavior:'smooth'})));g.addEventListener('scroll',upd,{passive:true});addEventListener('resize',upd);upd();})();</script>
</div></section>`;
}

// ---------- home: Shop my picks band ----------
// Search goes to the reviews hub (/reviews/?q=); chips are searches that match real reviews; tiles are the departments.
const NEEDS = [['For the kitchen', 'kitchen'], ['For the truck and EV', 'truck'], ['Hunting', 'hunting'], ['Kids', 'kids'], ['Christmas', 'christmas'], ['Gifts', 'gift']];
const catPhoto = (c) => { for (const r of c.list) { const g = gallery[r.slug]?.[0]; if (g) return { src: g.src, alt: g.alt || '' }; } return null; };
function shopHtml() {
  const groups = byCat().filter((c) => c.id !== 'more');
  const n = indexable().length;
  return `<section class="shop" id="shop" aria-labelledby="shop-title"><div class="wrap">
  <div class="shop__head">
    <span class="rr-label">Shopping for something?</span>
    <h2 id="shop-title"><span class="rr-mark">Shop</span> my picks</h2>
    <p class="shop__lede">Every product here is one we use in our house, filmed on camera. Search by what you need or browse by category.</p>
  </div>
  <form class="shop__search" action="/reviews/" method="get" role="search">
    <label class="rr-field search" for="shop-q">${icon.search}<span class="sr-only">Search my picks</span><input id="shop-q" name="q" type="search" placeholder="Try &quot;dog&quot;, &quot;truck&quot; or &quot;taco night&quot;" autocomplete="off"></label>
    <button class="rr-btn rr-btn--primary" type="submit">Search ${n} products</button>
  </form>
  <ul class="shop__needs" aria-label="Shop by need">${NEEDS.map(([label, q]) => `<li><a href="/reviews/?q=${encodeURIComponent(q)}">${esc(label)}</a></li>`).join('')}</ul>
  <ul class="shop__cats">${groups.map((c) => { const ph = catPhoto(c); return `<li><a class="shop__cat" href="/reviews/${c.id}/">${ph ? `<img src="${esc(ph.src)}" alt="" width="480" height="320" loading="lazy" decoding="async">` : `<span class="shop__cat-art">${esc(c.name)}</span>`}<span class="shop__cat-name">${esc(c.name)}<small>${c.list.length}</small></span></a></li>`; }).join('')}</ul>
  <p class="rr-disclosure">As an Amazon Associate I earn from qualifying purchases.</p>
</div></section>`;
}

function homeBody({ embeds }) {
  const wk = (n, label = 'this week') => (totals.hasWeek && n ? `+${n < 10000 ? full(n) : compact(n)} ${label}` : '');
  const grid = reviews.length
    ? `<div class="grid" id="grid">\n${reviews.map(card).join('\n')}\n</div>
<p class="empty" id="no-results" hidden><strong>Nothing matches that.</strong>Try a different word, platform or tab.</p>
<div class="more"><button class="rr-btn rr-btn--secondary" type="button" id="more" hidden>Show more</button></div>`
    : `<p class="empty"><strong>The first reviews are on their way.</strong>Follow along on ${enabledPlatforms.map(pname).join(' and ')} in the meantime.</p>`;
  return `${header(true)}
<main>
<section class="hero" id="top"><div class="wrap">
  <div class="hero__main">
    <span class="rr-label">${esc(cfg.name)} · UGC creator and product reviewer</span>
    <h1>UGC Content Creator, shot in a real, lived-in home</h1>
    <p class="hero__lede">I make UGC for brands: reviews, demos, unboxings and ads, shot in 4K.</p>
    <div class="hero__cta">${cfg.contactEmail ? `<a class="rr-btn rr-btn--primary" href="${esc(mail)}">Work with me</a>` : ''}<a class="rr-btn rr-btn--secondary" href="#featured">See my brand videos</a></div>
    <p class="hero__meta">${full(totals.reviews)} reviews · ${statNum(totals.views)} views${cfg.contactEmail ? ` · <a href="${esc(mail)}">${esc(cfg.contactEmail)}</a>` : ''}</p>
  </div>
${pitchPlayer()}
</div></section>

${featuredHtml()}
${shopHtml()}
<section class="reviews" id="reviews" aria-labelledby="reviews-title">
  <div class="toolbar"><div class="wrap">
    <h2 id="reviews-title" class="sr-only">Videos</h2>
    <div class="tabs" role="group" aria-label="Show">
      <button type="button" data-tab="reviews" aria-pressed="true">Reviews <small>${totals.reviews}</small></button>
      ${totals.extras ? `<button type="button" data-tab="extras" aria-pressed="false">Extras <small>${totals.extras}</small></button>` : ''}
    </div>
    <label class="rr-field search" for="q">${icon.search}<span class="sr-only">Search videos</span><input id="q" type="search" placeholder="Search" autocomplete="off"></label>
    <div class="controls">
      <div class="rr-seg" role="group" aria-label="Platform">
        <button type="button" data-platform="all" aria-pressed="true">All</button>
        ${enabledPlatforms.map((k) => `<button type="button" data-platform="${k}" aria-pressed="false">${pname(k)}</button>`).join('\n        ')}
      </div>
      <label class="rr-field" for="sort"><span class="rr-label">Sort</span><select id="sort">
        <option value="new">Newest</option><option value="views">Most viewed</option><option value="week">Hot this week</option><option value="likes">Most liked</option>
      </select></label>
    </div>
  </div></div>
  <div class="wrap">
${grid}
    <div class="dept-home"><h2 class="dept-home__title">Browse reviews by department</h2>${deptChips(undefined, 'Browse reviews by department')}</div>
  </div>
</section>
${storefrontRow('sf-home')}

${cfg.contactEmail && cfg.brands ? `<section class="about brands" id="work-with-me" aria-labelledby="brands-title"><div class="wrap">
  <div class="about__head"><span class="rr-label">${esc(cfg.brands.label)}</span><h2 id="brands-title">${esc(cfg.brands.title)}</h2></div>
  <div class="about__body">
    <p>${esc(cfg.brands.body)}</p>
    <ul class="brands__list">${cfg.brands.points.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <div class="hero__cta"><a class="rr-btn rr-btn--primary" href="${esc(mail)}">Work with me</a><a class="hero__email" href="${esc(mail)}">${esc(cfg.contactEmail)}</a></div>
  </div>
</div></section>
` : ''}<section class="about" id="about"><div class="wrap">
  <div class="about__head"><span class="rr-label">About</span><h2>${esc(cfg.aboutTitle)}</h2></div>
  <div class="about__body">
    <p>${esc(cfg.about)}</p>
    <div class="row">${enabledPlatforms.map((k) => `<a class="rr-btn rr-btn--secondary" href="${esc(cfg.platforms[k].url)}" rel="me noopener" target="_blank">Follow on ${pname(k)}</a>`).join('')}</div>
  </div>
</div></section>
</main>
${footer()}

<dialog class="sheet" id="sheet" aria-labelledby="sheet-title"><div class="sheet__inner" id="sheet-inner"></div></dialog>
<script type="application/json" id="rr-data">${JSON.stringify({ embeds, size: cfg.pageSize, initial: cfg.initialVisible, reviews: sheetData }).replace(/</g, '\\u003c')}</script>
<script>${js}</script>`;
}

const homeLd = [
  { '@type': 'WebSite', '@id': SITE + '/#site', url: SITE + '/', name: cfg.name, description: cfg.description, publisher: { '@id': SITE + '/#org' } },
  orgLd, personLd,
  ...(P ? [{ '@type': 'VideoObject', name: P.title, description: P.description, thumbnailUrl: SITE + P.poster, contentUrl: SITE + P.video, uploadDate: P.uploaded, duration: `PT${Math.round(P.durationSec)}S`, author: { '@id': SITE + '/#rob' }, publisher: { '@id': SITE + '/#org' } }] : []),
  ...(featured().length ? [{ '@type': 'ItemList', name: `${cfg.name}: featured reviews`, itemListElement: featured().map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/reviews/${r.slug}/`, name: r.product || writeups[r.slug]?.seoTitle || r.title })) }] : []),
  { '@type': 'ItemList', name: `${cfg.name}: all reviews`, itemListElement: reviews.filter((r) => !r.noindex).map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/reviews/${r.slug}/`, name: r.title })) },
];
const homeTitle = `${cfg.name} · Honest product reviews on ${enabledPlatforms.map(pname).join(' and ')}`;


// ---------- breadcrumbs ----------
// items: [{ name, url }]; the last one is the current page.
function crumbs(items) {
  return `<nav class="crumbs" aria-label="Breadcrumb"><ol>${items.map((c, i) => i === items.length - 1
    ? `<li aria-current="page">${esc(c.name)}</li>`
    : `<li><a href="${esc(c.url)}">${esc(c.name)}</a></li>`).join('')}</ol></nav>`;
}
const crumbLd = (items) => ({ '@type': 'BreadcrumbList', itemListElement: items.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: SITE + c.url })) });

// ---------- reviews hub + category pages ----------
const indexable = () => reviews.filter((r) => !r.noindex && r.tab === 'reviews');
const byCat = () => {
  const m = new Map(CATS.map((c) => [c.id, []]));
  for (const r of indexable()) m.get(catOf(r.slug).id).push(r);
  for (const list of m.values()) list.sort((a, b) => b.views - a.views);
  return CATS.map((c) => ({ ...c, list: m.get(c.id) })).filter((c) => c.list.length);
};
function deptChips(current, label = 'Departments') {
  const groups = byCat();
  const all = indexable().length;
  const item = (href, name, n, on) => `<li><a class="dept__link" href="${href}"${on ? ' aria-current="page"' : ''}>${name}<small>${n}</small></a></li>`;
  return `<nav class="dept" aria-label="${label}"><ul>
    ${item('/reviews/', 'All', all, current === null)}
    ${groups.map((c) => item(`/reviews/${c.id}/`, esc(c.name), c.list.length, current === c.id)).join('')}
  </ul></nav>`;
}
function hubPage() {
  const groups = byCat();
  const path = [{ name: 'Home', url: '/' }, { name: 'Shop my picks', url: '/reviews/' }];
  const body = `${header(false)}
<main class="page hub"><div class="wrap">
  ${crumbs(path)}
  <h1>Shop my picks</h1>
  <p class="hub__lede">Everything here is something we bought, use at home, and filmed. Pick a department or scroll through all of them.</p>
  <label class="rr-field search hub__search" for="hub-q">${icon.search}<span class="sr-only">Search reviews</span><input id="hub-q" type="search" placeholder="Search reviews (product, brand, what it does)" autocomplete="off"></label>
  ${deptChips(null)}
  <p class="hub__none" id="hub-none" hidden>No reviews match that yet. Try a brand or a simpler word.</p>
  ${groups.map((c) => `<section class="hub__sec" aria-labelledby="sec-${c.id}">
    <div class="hub__head"><h2 id="sec-${c.id}"><a href="/reviews/${c.id}/">${esc(c.name)}</a></h2><a class="hub__all" href="/reviews/${c.id}/">See all ${c.list.length}</a></div>
    <div class="reviews"><div class="grid">${c.list.map((r, i) => card(r, i + 10)).join('')}</div></div>
  </section>`).join('\n')}
</div>
${storefrontRow('sf-hub')}
</main>
${footer()}
<script>${js}</script>
<script>(function(){var q=document.getElementById('hub-q'),none=document.getElementById('hub-none'),main=document.querySelector('.hub');if(!q)return;
function run(){var t=q.value.trim().toLowerCase(),words=t.split(/\s+/).filter(Boolean),any=false;main.classList.toggle('is-searching',!!words.length);
document.querySelectorAll('.hub__sec').forEach(function(sec){var hit=0;sec.querySelectorAll('.rr-card').forEach(function(c){var ok=words.every(function(w){return (c.dataset.q||'').indexOf(w)>-1});c.hidden=words.length?!ok:false;if(ok)hit++;});sec.hidden=words.length?!hit:false;if(hit)any=true;});
none.hidden=!words.length||any;}
q.addEventListener('input',run);var p=new URLSearchParams(location.search).get('q');if(p){q.value=p;run();}})();</script>`;
  const ld = [orgLd, crumbLd(path), { '@type': 'CollectionPage', name: `${cfg.name}: product reviews`, url: SITE + '/reviews/', hasPart: groups.map((c) => ({ '@type': 'CollectionPage', name: `${c.name} reviews`, url: `${SITE}/reviews/${c.id}/` })) }];
  return doc({ title: `Product reviews by department · ${cfg.name}`, description: `Honest, first-hand product reviews from Rob's Revues, grouped by department: ${groups.map((c) => c.name).join(', ')}.`.slice(0, 160), path: '/reviews/', ld, body });
}
function catPage(c) {
  const heading = c.heading || `${c.name} reviews`;
  const path = [{ name: 'Home', url: '/' }, { name: 'Shop my picks', url: '/reviews/' }, { name: c.name, url: `/reviews/${c.id}/` }];
  const updated = newest(c.list);
  const pick = (r) => {
    const w = writeups[r.slug] || {};
    const g = gallery[r.slug]?.[0];
    const img = g ? { src: g.src, alt: g.alt || '' } : productImg(r) ? { src: productImg(r), alt: `${relName(r)}, from my video` } : { src: relThumb(r), alt: '' };
    const buy = r.productUrl ? { name: 'Amazon', url: r.productUrl } : r.retailers[0];
    return `<li class="pick">
    <a class="pick__img" href="/reviews/${r.slug}/" tabindex="-1" aria-hidden="true"><img src="${esc(img.src)}" alt="" width="480" height="360" loading="lazy" decoding="async"></a>
    <div class="pick__body">
      ${w.owned ? `<p class="pick__owned">${esc(w.owned)}</p>` : ''}
      <h2 class="pick__name"><a href="/reviews/${r.slug}/">${esc(relName(r))}</a></h2>
      ${w.verdict ? `<p class="pick__verdict">“${esc(firstSentence(w.verdict))}”</p>` : ''}
      <div class="pick__cta">${buy ? `<a class="rr-btn rr-btn--primary rr-btn--sm" href="${esc(buy.url)}" rel="sponsored nofollow noopener" target="_blank">See on ${esc(buy.name)}${icon.out}<span class="sr-only"> (affiliate link)</span></a>` : ''}<a class="rr-btn rr-btn--secondary rr-btn--sm" href="/reviews/${r.slug}/">Watch my review</a></div>
    </div>
  </li>`;
  };
  const body = `${header(false)}
<main class="page hub cat"><div class="wrap">
  ${crumbs(path)}
  <div class="cat__head">
    <h1>${esc(heading)}</h1>
    ${c.intro ? `<p class="hub__lede">${esc(c.intro)}</p>` : ''}
    <p class="cat__meta">${c.list.length} product${c.list.length === 1 ? '' : 's'} · updated ${fullDate(updated + 'T12:00:00Z')}</p>
  </div>
  <ol class="picks">${c.list.map(pick).join('')}</ol>
  <p class="rr-disclosure">As an Amazon Associate I earn from qualifying purchases.</p>
  <div class="cat__more"><h2 class="dept-home__title">Other categories</h2>${deptChips(c.id, 'Other categories')}</div>
</div></main>
${footer()}
<script>${js}</script>`;
  const ld = [orgLd, crumbLd(path), { '@type': 'ItemList', name: heading, numberOfItems: c.list.length, itemListElement: c.list.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/reviews/${r.slug}/`, name: relName(r) })) }];
  return doc({ title: `${heading} · ${cfg.name}`, description: (c.intro ? `${c.intro} ` : '') + `${c.list.length} first-hand picks from Rob's Revues, each filmed in our house.`, path: `/reviews/${c.id}/`, ld, body });
}

// ---------- product button (review pages only) ----------
// Uses Rob's own product shot from public/products/<slug>.jpg (pulled from his footage), never Amazon's images.
const productImg = (r) => (existsSync(p('public/products', `${r.slug}.jpg`)) ? `/products/${r.slug}.jpg` : null);
function buyBox(r) {
  const img = productImg(r);
  if (!img || !(r.productUrl || r.retailers.length)) return '';
  const main = r.productUrl ? { name: 'Amazon', url: r.productUrl } : r.retailers[0];
  const more = r.productUrl ? r.retailers : r.retailers.slice(1);
  const name = r.product || r.title;
  return `<div class="buybox-wrap">
  <a class="buybox" href="${esc(main.url)}" rel="sponsored nofollow noopener" target="_blank">
    <img src="${img}" alt="${esc(name)}, from my video" width="112" height="112" loading="lazy" decoding="async">
    <span class="buybox__body"><span class="buybox__name">${esc(name)}</span><span class="buybox__cta">See on ${esc(main.name)}${icon.out}</span></span>
  </a>
  ${more.map((x) => `<a class="rr-btn rr-btn--secondary rr-btn--sm" href="${esc(x.url)}" rel="sponsored nofollow noopener" target="_blank">See at ${esc(x.name)}${icon.out}</a>`).join('')}
  <p class="rr-disclosure">Affiliate link${more.length ? 's' : ''}. I may earn a commission. Photo from my own video.</p>
</div>`;
}

// ---------- phone: See on Amazon bar pinned to the bottom ----------
// Shown on phones only (CSS), and hidden while the page's own buy button is on screen (app.js).
function buyBar(r) {
  const buy = r.productUrl ? { name: 'Amazon', url: r.productUrl } : r.retailers[0];
  if (!buy) return '';
  const img = productImg(r) || gallery[r.slug]?.[0]?.src;
  return `<div class="buybar" id="buybar" hidden>${img ? `<img src="${esc(img)}" alt="" width="44" height="44" loading="lazy" decoding="async">` : ''}<span class="buybar__name">${esc(relName(r))}</span><a class="rr-btn rr-btn--primary rr-btn--sm" href="${esc(buy.url)}" rel="sponsored nofollow noopener" target="_blank">See on ${esc(buy.name)}<span class="sr-only"> (affiliate link)</span></a></div>`;
}

// ---------- other products seen in the video ----------
// writeups.json "extraLinks" or overrides.json reviews[slug].alsoInVideo: [{ "label": "Delta faucet", "url": "<tagged Amazon link>", "img": "/products/also/<file>.jpg" }].
// img is optional and must be a frame from Rob's own video (never an Amazon image), approved by Rob.
// Shown right under the main Amazon button. Links go through affiliate(), so a wrong or missing tag is fixed.
const alsoLinks = (r) => [...(writeups[r.slug]?.extraLinks || []), ...(overrides.reviews?.[r.slug]?.alsoInVideo || [])].filter((l) => l?.url && l?.label);
function alsoHtml(r) {
  const list = alsoLinks(r);
  if (!list.length) return '';
  return `<div class="also"><p class="also__h">Also in this video</p><ul class="also__list">${list.map((l) => `<li><a class="${l.img ? 'also__item also__item--img' : 'also__item'}" href="${esc(affiliate(l.url))}" rel="sponsored nofollow noopener" target="_blank">${l.img ? `<img src="${esc(l.img)}" alt="" width="56" height="56" loading="lazy" decoding="async">` : ''}<span class="also__txt"><span class="also__name">${esc(l.label)}</span><span class="also__cta">See on Amazon${icon.out}</span></span></a></li>`).join('')}</ul></div>`;
}

// ---------- storefront row ----------
function storefrontRow(id) {
  if (!storefront.length) return '';
  const shop = 'https://www.amazon.com/shop/robsrevues';
  const cardsHtml = storefront.map((v) => {
    const url = affiliate(`https://www.amazon.com/dp/${v.asin}`);
    const local = existsSync(p('public/thumbs/amazon', `${v.id}.jpg`)) ? `/thumbs/amazon/${v.id}.jpg` : null;
    return `<article class="sf-card">
    <a class="sf-card__thumb" href="${esc(url)}" rel="sponsored nofollow noopener" target="_blank" tabindex="-1" aria-hidden="true">${local ? `<img src="${local}" alt="" width="320" height="180" loading="lazy" decoding="async">` : ''}<span class="rr-thumb__dur">${clock(v.duration)}</span></a>
    <h3 class="sf-card__title"><a href="${esc(url)}" rel="sponsored nofollow noopener" target="_blank">${esc(v.title)}<span class="sr-only"> (opens Amazon, affiliate link)</span></a></h3>
    <a class="rr-card__buy" href="${esc(url)}" rel="sponsored nofollow noopener" target="_blank" tabindex="-1">${icon.cart}See on Amazon</a>
  </article>`;
  }).join('');
  return `<section class="sf" aria-labelledby="${id}"><div class="wrap">
  <div class="hub__head"><h2 id="${id}">Only on my Amazon storefront</h2><a class="hub__all" href="${shop}" rel="noopener" target="_blank">Visit my storefront</a></div>
  <p class="sf__lede">${storefront.length} more videos I've posted on Amazon that aren't on YouTube yet.</p>
  <div class="sf__row">${cardsHtml}</div>
</div></section>`;
}

// ---------- related reviews (internal links between review pages) ----------
// Up to 4: the review's group in data/related.json first, then its department, most viewed first.
function relatedReviews(r) {
  const pool = indexable().filter((x) => x.slug !== r.slug);
  const grp = (relatedGroups.find((g) => g.includes(r.slug)) || []).map((s) => pool.find((x) => x.slug === s)).filter(Boolean);
  const dept = pool.filter((x) => catOf(x.slug) === catOf(r.slug) && !grp.includes(x)).sort((a, b) => b.views - a.views);
  // Small departments: fill the row to 4 with the most-watched reviews from other departments.
  const rest = pool.filter((x) => !grp.includes(x) && !dept.includes(x)).sort((a, b) => b.views - a.views);
  return [...grp, ...dept, ...rest].slice(0, 4);
}
const relName = (x) => x.product || writeups[x.slug]?.seoTitle || x.title;
// 16:9 cards use the full-length video's own thumbnail when the review has one (a Short's thumbnail is a vertical frame).
const relThumb = (x) => x.platforms.find((v) => v.platform === 'youtube' && !v.thumbVertical && v.thumbWide)?.thumbWide || x.thumbFallback || x.thumb;
function relatedHtml(r) {
  const list = relatedReviews(r);
  if (!list.length) return '';
  const c = catOf(r.slug);
  return `<section class="sf related" aria-labelledby="rel-h"><div class="wrap">
  <div class="hub__head"><h2 id="rel-h">Related reviews</h2>${c ? `<a class="hub__all" href="/reviews/${c.id}/">All ${esc(c.name)} reviews</a>` : ''}</div>
  <div class="sf__row">${list.map((x) => `<article class="sf-card">
    <a class="sf-card__thumb" href="/reviews/${x.slug}/" tabindex="-1" aria-hidden="true">${relThumb(x) ? `<img src="${esc(relThumb(x))}" alt="" width="320" height="180" loading="lazy" decoding="async">` : ''}</a>
    <h3 class="sf-card__title"><a href="/reviews/${x.slug}/">${esc(relName(x))}</a></h3>
    ${x.productUrl ? `<a class="rr-card__buy" href="${esc(x.productUrl)}" rel="sponsored nofollow noopener" target="_blank">${icon.cart}See on Amazon<span class="sr-only"> (affiliate link)</span></a>` : ''}
  </article>`).join('')}</div>
</div></section>`;
}

// ---------- review pages ----------
// Meta/video descriptions: whole sentences up to ~155 characters, never cut mid-word.
const snippet = (s, max = 155) => {
  const t = (s || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 60 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:]$/, '') + '…';
};
// Button label for one of several full reviews: the part of its title after the brand, trimmed.
const btnTitle = (t) => { const s = cleanTitle(t).replace(/^[^|]*\|\s*/, '').replace(/\s*Review$/i, ''); return s.length > 44 ? s.slice(0, s.lastIndexOf(' ', 42)) + '…' : s; };
// The thumbnail of one video (not the review card's), as an absolute URL.
const videoThumb = (x, r) => { const t = x.thumbWide || x.thumb || x.thumbVertical; return t ? (t.startsWith('http') ? t : SITE + t) : absThumb(r); };
const absThumb = (r) => { const t = r.thumbFallback || r.thumb; return t ? (t.startsWith('http') ? t : SITE + t) : SITE + '/og.png'; };
function statsTable(r) {
  const cell = (n) => (n == null ? '—' : full(n));
  const rows = r.platforms.map((x) => `<tr><td><span class="rr-chip rr-chip--bare rr-chip--${x.platform}">${pname(x.platform)}${x.kind === 'short' ? ' Short' : x.kind === 'full' ? ' (full)' : ''}</span></td><td>${cell(x.views)}</td><td>${cell(x.likes)}</td><td>${cell(x.comments)}</td><td class="up">${x.week ? '+' + compact(x.week) : '—'}</td></tr>`).join('');
  const foot = r.platforms.length > 1 ? `<tfoot><tr><td>Total</td><td>${cell(r.views)}</td><td>${cell(r.likes)}</td><td>${cell(r.comments)}</td><td class="up">${r.week ? '+' + compact(r.week) : '—'}</td></tr></tfoot>` : '';
  return `<div class="table-wrap"><table class="rr-table"><thead><tr><th scope="col">Platform</th><th scope="col">Views</th><th scope="col">Likes</th><th scope="col">Comments</th><th scope="col">7 days</th></tr></thead><tbody>${rows}</tbody>${foot}</table></div>`;
}
function galleryHtml(r) {
  const g = gallery[r.slug];
  if (!g?.length) return '';
  return `<h2>From my video</h2><div class="writeup__gallery">${g.map((x) => `<img src="${esc(x.src)}" alt="${esc(x.alt)}" width="${x.w || 1200}" height="${x.h || 900}" loading="lazy" decoding="async">`).join('')}</div>`;
}
function writeupHtml(r, w) {
  const li = (a) => a.map((x) => `<li>${esc(x)}</li>`).join('');
  return `<section class="writeup" aria-labelledby="w-short">
  <h2 id="w-short">The short version</h2>
  <p class="writeup__verdict">${esc(w.verdict)}</p>
  <dl class="writeup__facts"><div><dt>How long I've had it</dt><dd>${esc(w.owned)}</dd></div><div><dt>Last updated</dt><dd><time datetime="${esc(w.updated)}">${fullDate(w.updated + 'T12:00:00')}</time></dd></div></dl>
  <h2>How we use it</h2>
  <p>${esc(w.usage)}</p>
  ${w.likes?.length ? `<h2>What I like</h2><ul>${li(w.likes)}</ul>` : ''}
  ${w.knowBefore?.length ? `<h2>Good to know before you buy</h2><ul>${li(w.knowBefore)}</ul>` : ''}
  ${w.forWho ? `<h2>Who it's for</h2><p>${esc(w.forWho)}</p>` : ''}
  ${galleryHtml(r)}
  ${r.productUrl ? `<p class="writeup__cta"><a class="rr-btn rr-btn--primary" href="${esc(r.productUrl)}" rel="sponsored nofollow noopener" target="_blank">See it on Amazon${icon.out}</a></p><p class="rr-disclosure">As an Amazon Associate I earn from qualifying purchases.</p>` : ''}
  <aside class="writeup__author"><img src="/rob.jpg" alt="" width="56" height="56" loading="lazy"><p><strong>Rob Armstrong</strong> reviews stuff we actually use at home, on camera, as a dad and an endless hobbyist. Everything on this page comes from using it ourselves. <a href="/#about">More about me</a></p></aside>
</section>`;
}
function reviewPage(r) {
  const w = writeups[r.slug];
  // Pages with a written review lead with the full-length video (the watch page Google indexes); others keep the Short first.
  const first = (r.lead && r.platforms.find((x) => x.url.includes(r.lead))) || (w && r.platforms.find((x) => x.kind === 'full')) || r.platforms[0];
  const cat = catOf(r.slug);
  const pagePath = [{ name: 'Home', url: '/' }, { name: 'Shop my picks', url: '/reviews/' }, ...(cat.id !== 'more' ? [{ name: cat.name, url: `/reviews/${cat.id}/` }] : []), { name: w?.seoTitle || r.title, url: `/reviews/${r.slug}/` }];
  const desc = sheetData.find((s) => s.slug === r.slug).description;
  const metaDesc = w?.metaDescription || snippet(desc) || `${cfg.name} reviews ${r.title}.`;
  const thumb = r.thumb ? `<img src="${esc(r.thumb)}" alt=""${r.thumbFallback ? ` data-fallback="${esc(r.thumbFallback)}"` : ''}>` : `<span class="rr-thumb__art" style="background:${r.tint}">${esc(r.art)}</span>`;
  const body = `${header(false)}
<main class="page"><div class="wrap">
  ${r.noindex ? `<a class="page__crumb" href="/#reviews">${icon.back}All reviews</a>` : crumbs(pagePath)}
  <div class="page__grid">
    <div class="page__media">
      <div class="player${first.vertical ? '' : ' player--wide'}" data-embed="${esc(cfg.embedPlayers ? first.embedUrl || '' : '')}" data-href="${esc(first.url)}">${thumb}<button class="player__play" type="button" aria-label="Play video">${icon.play}</button></div>
      ${w && !first.vertical ? writeupHtml(r, w) : ''}
    </div>
    <article class="page__body">
      <span class="rr-label">Review · <time datetime="${r.published}">${fullDate(r.published)}</time></span>
      <h1>${esc(w?.seoTitle || r.title)}</h1>
      ${statsTable(r)}
      ${buyBox(r)}
      ${(r.productUrl || r.retailers.length) && !productImg(r) ? `<div class="buy-plain" style="display:flex;flex-direction:column;gap:8px;max-width:360px">${r.productUrl ? `<a class="rr-btn rr-btn--primary" href="${esc(r.productUrl)}" rel="sponsored nofollow noopener" target="_blank">See on Amazon${icon.out}</a>` : ''}${r.retailers.map((x, i) => `<a class="rr-btn ${!r.productUrl && i === 0 ? 'rr-btn--primary' : 'rr-btn--secondary'}" href="${esc(x.url)}" rel="sponsored nofollow noopener" target="_blank">See at ${esc(x.name)}${icon.out}</a>`).join('')}<p class="rr-disclosure" style="margin:0">Affiliate link${r.retailers.length + (r.productUrl ? 1 : 0) > 1 ? 's' : ''}. I may earn a commission.</p></div>` : ''}
      ${alsoHtml(r)}
      ${desc && !w ? `<div class="page__desc">${descHtml(desc)}</div>` : ''}
      <div class="row">${r.platforms.map((x) => `<a class="rr-btn rr-btn--secondary rr-btn--sm" href="${esc(x.url)}" target="_blank" rel="noopener">${x.kind === 'full' ? (r.platforms.filter((y) => y.kind === 'full').length > 1 ? `Watch: ${esc(btnTitle(x.title))}` : 'Watch full review') : `Watch on ${pname(x.platform)}${x.kind === 'short' ? ' Short' : ''}`}</a>`).join('')}</div>
      ${cfg.contactEmail && r.tab === 'reviews' ? `<p class="video-pitch"><strong>Brands &amp; businesses:</strong> want a video like this for your product? <a href="${esc(videoMail(r.title))}">Work with me</a></p>` : ''}
    </article>
  </div>
  ${w && first.vertical ? writeupHtml(r, w) : ''}
  ${!w && gallery[r.slug]?.length ? `<section class="writeup">${galleryHtml(r)}</section>` : ''}
</div>
${r.noindex ? '' : relatedHtml(r)}</main>
${buyBar(r)}
${footer()}
<script>${js}</script>`;
  const ld = [
    orgLd,
    // One VideoObject: the video this page actually plays first. Google indexes at most one video per page,
    // and the other platforms are only links. Its own thumbnail, title and upload date.
    ...[first].map((x) => ({
      '@type': 'VideoObject', '@id': `${SITE}/reviews/${r.slug}/#video`,
      name: cleanTitle(x.title) || r.title,
      description: metaDesc, thumbnailUrl: [videoThumb(x, r)], uploadDate: x.publishedAt,
      ...(x.durationSec ? { duration: isoDuration(x.durationSec) } : {}),
      ...(x.embedUrl ? { embedUrl: x.embedUrl.split('?')[0] } : {}), url: x.url,
      author: { '@id': SITE + '/#rob' }, publisher: { '@id': SITE + '/#org' },
      interactionStatistic: [
        { '@type': 'InteractionCounter', interactionType: { '@type': 'WatchAction' }, userInteractionCount: x.views },
        ...(x.likes != null ? [{ '@type': 'InteractionCounter', interactionType: { '@type': 'LikeAction' }, userInteractionCount: x.likes }] : []),
        ...(x.comments != null ? [{ '@type': 'InteractionCounter', interactionType: { '@type': 'CommentAction' }, userInteractionCount: x.comments }] : []),
      ],
    })),
    crumbLd(pagePath),
  ];
  return doc({ title: `${w?.seoTitle || r.title} · ${cfg.name}`, description: metaDesc, path: `/reviews/${r.slug}/`, ld, body, ogImage: absThumb(r), ogType: 'video.other', extraHead: r.noindex ? '<meta name="robots" content="noindex, follow">' : '' });
}

// ---------- legal pages ----------
const contact = cfg.contactEmail ? `email <strong>${esc(cfg.contactEmail)}</strong>` : 'send a message through YouTube or TikTok (@robsrevues)';
const prosePage = (path, title, html) => doc({
  title: `${title} · ${cfg.name}`, description: `${title} for ${cfg.name}.`, path, ld: [orgLd],
  body: `${header(false)}\n<main class="page"><div class="wrap prose">\n<a class="page__crumb" href="/">${icon.back}Home</a>\n<h1>${title}</h1>\n<p class="rr-label">Last updated ${fullDate(NOW.toISOString())}</p>\n${html}\n</div></main>\n${footer()}`,
});
const privacyHtml = `
<p>${esc(cfg.name)} (robsrevues.com) is run by ${esc(cfg.author)}. This page explains what information the site and its connected apps use.</p>
<h2>What this site collects</h2>
<p>Nothing from you directly. There are no accounts, forms, comments or tracking cookies on robsrevues.com. Our host may keep standard server logs (such as IP address and browser type) for security and reliability.</p>
<h2>Embedded videos</h2>
<p>When you press play, the video loads from YouTube or TikTok, and those services handle data under their own privacy policies. YouTube videos use YouTube's privacy-enhanced mode.</p>
<h2>Affiliate links</h2>
<p>Some links go to Amazon. As an Amazon Associate I earn from qualifying purchases. Amazon may set cookies when you follow those links, under Amazon's privacy notice.</p>
<h2>Connected platform data</h2>
<p>This site uses the YouTube Data API and TikTok's developer APIs to show public information about videos published by @robsrevues: titles, descriptions, thumbnails, publish dates and counts of views, likes, comments and shares. Access to the TikTok account is authorized only by the account owner. The data is used solely to display Rob's own videos and their performance on this site. It is not sold or shared with anyone, and no information about viewers or other TikTok or YouTube users is collected. YouTube data is handled under the <a href="https://www.youtube.com/t/terms" rel="noopener">YouTube Terms of Service</a> and <a href="https://policies.google.com/privacy" rel="noopener">Google Privacy Policy</a>.</p>
<p>Daily snapshots of those public counts are kept so the site can show growth over time. The account owner can revoke access at any time in TikTok's settings, and the stored data is deleted on request.</p>
<h2>Children</h2>
<p>The site does not knowingly collect information from anyone, including children under 13.</p>
<h2>Contact</h2>
<p>Questions or deletion requests: ${contact}.</p>`;
const termsHtml = `
<p>By using robsrevues.com you agree to these terms.</p>
<h2>Reviews are opinions</h2>
<p>Reviews on this site are ${esc(cfg.author)}'s honest opinions based on personal use. They are not professional advice. Prices, availability and products change, so check the seller's page before you buy.</p>
<h2>Affiliate disclosure</h2>
<p>Some product links are affiliate links. As an Amazon Associate I earn from qualifying purchases, at no extra cost to you. Earning a commission doesn't change what I say about a product.</p>
<h2>Content</h2>
<p>The videos, text and design on this site belong to ${esc(cfg.name)} unless noted. Product names and trademarks belong to their owners. Videos are hosted by YouTube and TikTok and are subject to their terms.</p>
<h2>Platform data</h2>
<p>Video statistics are pulled from YouTube and TikTok and may lag behind the platforms by up to a day.</p>
<h2>No warranty</h2>
<p>The site is provided as is. ${esc(cfg.name)} isn't liable for purchases made from third-party sellers or for the content of external sites.</p>
<h2>Contact</h2>
<p>${contact[0].toUpperCase() + contact.slice(1)}.</p>`;

// ---------- sitemap ----------
// lastmod = when the page's content last really changed (newest video or written review), not the build day.
// The site rebuilds every 2 hours for stats; stamping every page with today teaches Google to ignore lastmod.
const lastmod = (r) => [writeups[r.slug]?.updated, ...r.platforms.map((p) => p.publishedAt)].filter(Boolean).map((d) => String(d).slice(0, 10)).sort().pop() || DAY;
const newest = (list) => list.map(lastmod).sort().pop() || DAY;
function sitemap() {
  const x = (s) => esc(s);
  const urls = [
    `<url><loc>${SITE}/</loc><lastmod>${newest(reviews.filter((r) => !r.noindex))}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`,
    ...reviews.filter((r) => !r.noindex).map((r) => {
      const v = r.platforms[0];
      const video = v.embedUrl ? `<video:video><video:thumbnail_loc>${x(absThumb(r))}</video:thumbnail_loc><video:title>${x(r.title)}</video:title><video:description>${x((r.description.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() || r.title).slice(0, 2000))}</video:description><video:player_loc>${x(v.embedUrl.split('?')[0])}</video:player_loc>${v.durationSec ? `<video:duration>${Math.round(v.durationSec)}</video:duration>` : ''}<video:view_count>${r.views}</video:view_count><video:publication_date>${x(r.published)}</video:publication_date><video:family_friendly>yes</video:family_friendly></video:video>` : '';
      const imgs = (gallery[r.slug] || []).map((g) => `<image:image><image:loc>${x(SITE + g.src)}</image:loc></image:image>`).join('');
      return `<url><loc>${SITE}/reviews/${r.slug}/</loc><lastmod>${lastmod(r)}</lastmod>${imgs}${video}</url>`;
    }),
    `<url><loc>${SITE}/reviews/</loc><lastmod>${newest(indexable())}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>`,
    ...byCat().map((c) => `<url><loc>${SITE}/reviews/${c.id}/</loc><lastmod>${newest(c.list)}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`),
    `<url><loc>${SITE}/privacy/</loc></url>`,
    `<url><loc>${SITE}/terms/</loc></url>`,
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls.join('\n')}\n</urlset>\n`;
}

// ---------- write ----------
async function put(rel, content) { const f = join(OUT, rel); await mkdir(join(f, '..'), { recursive: true }); await writeFile(f, content); }

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
await cp(p('public'), OUT, { recursive: true });
await put('index.html', doc({ title: homeTitle, description: cfg.description, path: '/', ld: homeLd, body: homeBody({ embeds: cfg.embedPlayers }) }));
for (const r of reviews) await put(`reviews/${r.slug}/index.html`, reviewPage(r));
await put('reviews/index.html', hubPage());
for (const c of byCat()) {
  if (reviews.some((r) => r.slug === c.id)) throw new Error(`Category id "${c.id}" collides with a review slug`);
  await put(`reviews/${c.id}/index.html`, catPage(c));
}

// Old review addresses Google already knows -> their current page (overrides.json "redirects": { "old-slug": "new-slug" }).
// GitHub Pages can't send real 301s; an instant meta refresh plus a canonical is what Google treats as a permanent redirect.
for (const [from, to] of Object.entries(overrides.redirects || {})) {
  if (reviews.some((r) => r.slug === from)) continue; // never shadow a live page
  const target = `${SITE}/reviews/${to}/`;
  await put(`reviews/${from}/index.html`, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Moved · ${esc(cfg.name)}</title><link rel="canonical" href="${esc(target)}"><meta http-equiv="refresh" content="0; url=${esc(target)}"><script>location.replace(${JSON.stringify(target)}+location.hash)</script></head><body><p>This review moved to <a href="${esc(target)}">${esc(target)}</a>.</p></body></html>`);
}
await put('privacy/index.html', prosePage('/privacy/', 'Privacy policy', privacyHtml));
await put('terms/index.html', prosePage('/terms/', 'Terms of service', termsHtml));
await put('404.html', doc({ title: `Not found · ${cfg.name}`, description: cfg.description, path: '/404.html', canonical: false, ld: [orgLd], body: `${header(false)}<main class="page"><div class="wrap prose"><h1>That page isn't here.</h1><p>It may have moved. <a href="/">See every review</a>.</p></div></main>${footer()}` }));
await put('tiktok-callback/index.html', doc({
  title: `TikTok connected · ${cfg.name}`, description: 'TikTok login callback.', path: '/tiktok-callback/', ld: [orgLd],
  extraHead: '<meta name="robots" content="noindex">',
  body: `${header(false)}<main class="page"><div class="wrap prose"><h1>Almost connected</h1>
<p id="msg">Copy this code and run <code>node scripts/tiktok-auth.mjs &lt;code&gt;</code> within a few minutes.</p>
<p><code id="code" style="font:500 14px/22px var(--font-mono);word-break:break-all;user-select:all"></code></p></div></main>${footer()}
<script>(function(){var q=new URLSearchParams(location.search);var c=q.get('code');var e=q.get('error_description')||q.get('error');document.getElementById('code').textContent=c||'';if(!c)document.getElementById('msg').textContent=e?('TikTok returned an error: '+e):'No code found. Start the login again from the script.';})();</script>`,
}));
await put('sitemap.xml', sitemap());
// llms.txt: a plain-text map of the site for AI search tools (ChatGPT, Perplexity, Gemini, Claude).
// Only facts already on the site: product names, departments, and Rob's own verdicts from data/writeups.json.
await put('llms.txt', [
  `# ${cfg.name}`, '',
  `> ${cfg.description}`, '',
  `${cfg.name} is run by ${cfg.author}. Every review is of a product he uses at home, filmed on camera. Videos are on YouTube (${cfg.platforms.youtube.url}) and TikTok (${cfg.platforms.tiktok.url}). Amazon links on the site are affiliate links.`, '',
  ...(featured().length ? ['## Featured reviews', ...featured().map((r) => `- [${relName(r)}](${SITE}/reviews/${r.slug}/): ${firstSentence(writeups[r.slug]?.verdict || '') || 'Video review.'}`), ''] : []),
  ...byCat().flatMap((c) => [`## ${c.name}`, ...(c.intro ? [c.intro] : []), ...c.list.map((r) => `- [${relName(r)}](${SITE}/reviews/${r.slug}/)${writeups[r.slug]?.verdict ? `: ${firstSentence(writeups[r.slug].verdict)}` : ''}`), '']),
  '## More', `- [All reviews by department](${SITE}/reviews/)`, `- [Work with me (brands)](${SITE}/#work-with-me)`, '',
].join('\n'));
await put('robots.txt', `User-agent: *\nAllow: /\nDisallow: /tiktok-callback/\n\nSitemap: ${SITE}/sitemap.xml\n`);
await put('CNAME', new URL(SITE).hostname + '\n');

// Affiliate report: reviews with no Amazon link earn nothing; flagged links need a look.
const noLink = reviews.filter((r) => !r.noindex && r.tab === 'reviews' && !r.productUrl && !r.retailers.length).map((r) => r.slug);
if (noLink.length) console.warn(`Affiliate: ${noLink.length} review page(s) have no Amazon link: ${noLink.join(', ')}`);
for (const [u, why] of affProblems) console.warn(`Affiliate: ${u} (${why})`);
console.log(`Built ${reviews.length} reviews from ${posts.length} posts into dist/${SAMPLE ? ' (SAMPLE DATA)' : ''}`);

if (PREVIEW) {
  const banner = SAMPLE ? '<div style="background:var(--marker);color:var(--marker-ink);font:600 13px/18px var(--font-sans);padding:8px 16px;text-align:center">Preview with sample videos and numbers. The live site shows your real ones.</div>' : '';
  const html = `<title>Rob's Revues</title>
<meta name="claude:viewport-fit-sides" content="cover">
${FONTS}
<style>${css}</style>
${banner}
${homeBody({ embeds: false })}`;
  await mkdir(p('dist-preview'), { recursive: true });
  await writeFile(p('dist-preview/index.html'), html);
  console.log('Preview written to dist-preview/index.html');
}

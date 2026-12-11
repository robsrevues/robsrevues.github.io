// Affiliate link check. Every Amazon link the site shows must carry our Associates tag (site.config.json "amazonTag"),
// or we don't get paid. Short links (amzn.to, link.amazon, a.co) hide the tag, so this follows their redirect
// (without loading Amazon itself) and records which tag and ASIN they point to in data/affiliate-links.json.
// build.mjs then swaps any link with a missing or wrong tag for a direct amazon.com/dp/ASIN?tag=... link,
// and prints a report. Runs in GitHub Actions before the build; never fails the deploy.
import { readJSON, writeJSON, p } from './lib.mjs';
import { appendFile } from 'node:fs/promises';

const cfg = await readJSON(p('site.config.json'));
const TAG = cfg.amazonTag;
const OUT = p('data/affiliate-links.json');
const RECHECK_DAYS = 7;
const SHORT = /^https?:\/\/(amzn\.to|link\.amazon|a\.co)\//i;
const AMAZON = /^https?:\/\/(www\.)?amazon\.(com|ca)\//i;
const LINK_RE = /https?:\/\/(?:amzn\.to|link\.amazon|a\.co|(?:www\.)?amazon\.(?:com|ca))\/[^\s)<>"']+/gi;

const posts = await readJSON(p('data/posts.json'), []);
const manual = await readJSON(p('data/manual-posts.json'), { posts: [] });
const writeups = await readJSON(p('data/writeups.json'), {});
const overrides = await readJSON(p('data/overrides.json'), { reviews: {} });

const links = new Set();
const add = (u) => u && links.add(u.replace(/[.,]+$/, ''));
for (const x of [...posts, ...(manual.posts || [])]) for (const m of String(x.description || '').match(LINK_RE) || []) add(m);
for (const w of Object.values(writeups)) for (const l of w.extraLinks || []) add(l.url);
for (const r of Object.values(overrides.reviews || {})) add(r.productUrl);

const prev = process.env.RECHECK_ALL ? { links: {} } : await readJSON(OUT, { links: {} });
const now = Date.now();
const asinOf = (u) => (u.match(/\/(?:dp|gp\/product|d)\/([A-Z0-9]{10})/i) || [])[1] || null;
const tagOf = (u) => { try { return new URL(u).searchParams.get('tag'); } catch { return null; } };

async function resolve(url) {
  let u = url;
  // link.amazon hops through amzlinks.in; keep following until we reach an amazon.com/.ca address.
  for (let hop = 0; hop < 8 && !AMAZON.test(u); hop++) {
    const res = await fetch(u, { method: 'GET', redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (robsrevues link check)' } });
    const loc = res.headers.get('location');
    if (!loc) throw new Error(`HTTP ${res.status}, no redirect`);
    u = new URL(loc, u).href;
  }
  return u;
}

const out = { tag: TAG, checkedAt: new Date().toISOString(), links: {} };
for (const url of links) {
  const old = prev.links?.[url];
  if (old && old.final && now - Date.parse(old.checked) < RECHECK_DAYS * 864e5) { out.links[url] = old; continue; }
  try {
    const final = SHORT.test(url) ? await resolve(url) : url;
    const tag = AMAZON.test(final) ? tagOf(final) : null;
    const storefront = /amazon\.com\/shop\//i.test(final); // our storefront, not a product link
    out.links[url] = { final, asin: asinOf(final), tag, ok: storefront || tag === TAG, checked: new Date().toISOString() };
  } catch (e) {
    out.links[url] = { ...(old || {}), error: String(e.message || e), checked: new Date().toISOString() };
  }
}
await writeJSON(OUT, out);

const bad = Object.entries(out.links).filter(([, v]) => v.final && !v.ok);
const err = Object.entries(out.links).filter(([, v]) => v.error && !v.final);
const lines = [`### Affiliate links (tag ${TAG})`, `${links.size} links checked. ${bad.length} with a missing or wrong tag (auto-fixed on the site if the ASIN is known). ${err.length} could not be resolved.`,
  ...bad.map(([u, v]) => `- WRONG TAG (${v.tag || 'none'}): ${u} → ASIN ${v.asin || '?'}`),
  ...err.map(([u, v]) => `- UNRESOLVED: ${u} (${v.error})`)];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');

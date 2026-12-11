// Copies Amazon storefront video thumbnails (data/storefront-videos.json) into public/thumbs/amazon/<id>.jpg,
// so the site serves its own copies. Only fetches ones it doesn't have yet. Runs in GitHub Actions before the build.
import { readJSON, p } from './lib.mjs';
import { mkdir, writeFile, access } from 'node:fs/promises';
const data = await readJSON(p('data/storefront-videos.json'), { videos: [] });
const dir = p('public/thumbs/amazon');
await mkdir(dir, { recursive: true });
let got = 0, failed = 0;
for (const v of data.videos) {
  const f = `${dir}/${v.id}.jpg`;
  try { await access(f); continue; } catch { /* missing: fetch it */ }
  try {
    const res = await fetch(v.thumbSrc, { headers: { 'user-agent': 'Mozilla/5.0 (robsrevues thumbnail copy)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(f, Buffer.from(await res.arrayBuffer())); got++;
  } catch (e) { failed++; console.warn(`Storefront thumb ${v.id}: ${e.message}`); }
}
console.log(`Storefront thumbnails: ${got} fetched, ${failed} failed, ${data.videos.length} total.`);

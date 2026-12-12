// IndexNow: tells Bing (and other IndexNow search engines) which URLs are new or changed.
//
//   node scripts/indexnow.mjs --all                    submit every URL in the sitemap
//   node scripts/indexnow.mjs --changed <before> <after>   submit URLs for content changed between two commits
//   node scripts/indexnow.mjs --urls <url> [<url> ...] submit specific URLs
//   add --dry-run to print what would be sent without sending it
//
// The key lives in public/<key>.txt (file name = key = file content). It is public by design:
// search engines fetch https://homeservice-usa.com/<key>.txt to confirm you own the site.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOST = 'homeservice-usa.com';
const ORIGIN = `https://${HOST}`;
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function findKey() {
  const dir = path.join(root, 'public');
  const hit = fs
    .readdirSync(dir)
    .find((f) => /^[a-f0-9]{32}\.txt$/.test(f) && fs.readFileSync(path.join(dir, f), 'utf-8').trim() === f.slice(0, -4));
  if (!hit) throw new Error('No IndexNow key file found in public/ (expected <32 hex chars>.txt containing the same key).');
  return hit.slice(0, -4);
}

function frontmatter(file) {
  const text = fs.readFileSync(path.join(root, file), 'utf-8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z]+):\s*"?(.*?)"?\s*$/);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

function urlsFromChangedFiles(files) {
  const urls = new Set();
  const add = (p) => urls.add(ORIGIN + p);
  for (const f of files) {
    let m;
    if ((m = f.match(/^src\/content\/blog\/([^/]+)\.mdx?$/))) {
      add(`/blog/${m[1]}/`);
      add('/blog/');
      add('/');
    } else if ((m = f.match(/^src\/content\/locations\/([^/]+)\.md$/))) {
      add(`/locations/${m[1]}/`);
      add('/locations/');
    } else if (/^src\/content\/city-services\/[^/]+\.md$/.test(f)) {
      const fm = frontmatter(f);
      if (fm.citySlug && fm.service) add(`/locations/${fm.citySlug}/${fm.service}/`);
    } else if ((m = f.match(/^src\/pages\/(.+)\.astro$/)) && !m[1].includes('[') && m[1] !== '404') {
      const route = m[1].replace(/(^|\/)index$/, '');
      add(route ? `/${route}/` : '/');
    }
  }
  return [...urls];
}

async function sitemapUrls(location) {
  const text = location.startsWith('http')
    ? await (await fetch(location)).text()
    : fs.readFileSync(location, 'utf-8');
  const locs = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((x) => x[1].trim());
  const out = [];
  for (const loc of locs) {
    if (loc.endsWith('.xml')) out.push(...(await sitemapUrls(loc)));
    else out.push(loc);
  }
  return out;
}

async function allUrls() {
  const local = path.join(root, 'dist', 'sitemap-index.xml');
  return sitemapUrls(fs.existsSync(local) ? local : `${ORIGIN}/sitemap-index.xml`);
}

function changedFiles(before, after) {
  const run = (a, b) =>
    execFileSync('git', ['diff', '--name-only', '--diff-filter=AM', a, b], { cwd: root, encoding: 'utf-8' })
      .split(/\r?\n/)
      .filter(Boolean);
  try {
    if (before && !/^0+$/.test(before)) return run(before, after);
  } catch {}
  try {
    return run(`${after}~1`, after);
  } catch {
    return [];
  }
}

async function submit(urls, key, dryRun) {
  const list = [...new Set(urls)].filter((u) => {
    try {
      return new URL(u).hostname === HOST;
    } catch {
      return false;
    }
  });
  if (list.length === 0) {
    console.log('IndexNow: nothing to submit.');
    return true;
  }
  console.log(`IndexNow: ${list.length} URL(s)`);
  if (dryRun) {
    list.forEach((u) => console.log('  ' + u));
    return true;
  }
  let ok = true;
  for (let i = 0; i < list.length; i += 10000) {
    const chunk = list.slice(i, i + 10000);
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: HOST, key, keyLocation: `${ORIGIN}/${key}.txt`, urlList: chunk }),
    });
    const body = (await res.text()).slice(0, 200);
    const good = res.status === 200 || res.status === 202;
    if (!good) ok = false;
    console.log(`  batch of ${chunk.length}: HTTP ${res.status} ${good ? 'accepted' : 'FAILED'} ${body}`);
  }
  return ok;
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const flags = args.filter((a) => a !== '--dry-run');
const key = findKey();

let urls = [];
if (flags[0] === '--all') urls = await allUrls();
else if (flags[0] === '--changed') urls = urlsFromChangedFiles(changedFiles(flags[1], flags[2] || 'HEAD'));
else if (flags[0] === '--urls') urls = flags.slice(1);
else {
  console.log('Usage: node scripts/indexnow.mjs --all | --changed <before> <after> | --urls <url...>  [--dry-run]');
  process.exit(2);
}

const ok = await submit(urls, key, dryRun);
process.exit(ok ? 0 : 1);

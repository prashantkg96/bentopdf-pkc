#!/usr/bin/env node
// PKC: list the SHA-256 of every EXECUTABLE inline <script> in the built dist/,
// so APP_INLINE_SCRIPT_HASHES in scripts/generate-security-headers.mjs (and the
// matching list in public/_headers) can drop 'unsafe-inline' from script-src and
// still let every inline script run. Run `npm run build` first, then this.
//
//   node scripts/pkc/list-inline-script-hashes.mjs
//
// It prints each hash and where it is used, then the exact array to paste. It
// ignores <script src=...> (covered by 'self'/origins) and
// <script type="application/ld+json"> (a data block script-src does not govern).
// Inline <script type="module"> in src/pages is bundled by Vite into /assets, so
// it shows up here only for the passthrough viewer HTML under public/.
//
// Exit code 1 if dist/ holds a hash that is NOT in APP_INLINE_SCRIPT_HASHES, so
// this doubles as a check: a page whose inline script is not listed would be
// blocked by the hash-based CSP at runtime.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_INLINE_SCRIPT_HASHES } from '../generate-security-headers.mjs';

function walkHtml(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkHtml(full));
    else if (entry.isFile() && entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const distDir = join(repoRoot, 'dist');

const JS_TYPES = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'module',
]);

function executableInlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    if (/\bsrc\s*=/i.test(attrs)) continue; // external, covered by 'self'/origins
    const typeMatch = attrs.match(/type\s*=\s*"([^"]*)"/i);
    const type = (typeMatch ? typeMatch[1] : '').trim().toLowerCase();
    if (!JS_TYPES.has(type)) continue; // e.g. application/ld+json data block
    out.push(body);
  }
  return out;
}

function sha256(body) {
  return 'sha256-' + createHash('sha256').update(body, 'utf8').digest('base64');
}

const files = existsSync(distDir) ? walkHtml(distDir) : [];
if (files.length === 0) {
  console.error(
    '[inline-hashes] no dist/*.html found — run `npm run build` first.'
  );
  process.exit(2);
}

const uses = new Map(); // hash -> [files]
for (const file of files) {
  const html = readFileSync(file, 'utf8');
  for (const body of executableInlineScripts(html)) {
    const h = sha256(body);
    const rel = relative(distDir, file);
    if (!uses.has(h)) uses.set(h, []);
    uses.get(h).push(rel);
  }
}

const found = [...uses.keys()].sort();
console.log(`Executable inline scripts in dist/ (${found.length} distinct):\n`);
for (const h of found) {
  const list = uses.get(h);
  console.log(`  '${h}',  // ${list.length} use(s), e.g. ${list[0]}`);
}

const known = new Set(APP_INLINE_SCRIPT_HASHES);
const missing = found.filter((h) => !known.has(h));
const unused = APP_INLINE_SCRIPT_HASHES.filter((h) => !uses.has(h));

if (missing.length) {
  console.error(
    `\n[inline-hashes] ${missing.length} hash(es) in dist/ are NOT in APP_INLINE_SCRIPT_HASHES:`
  );
  for (const h of missing) console.error(`  ${h}  (${uses.get(h)[0]})`);
  console.error('Add them, or the inline script will be blocked by CSP.');
}
if (unused.length) {
  console.error(
    `\n[inline-hashes] ${unused.length} hash(es) in APP_INLINE_SCRIPT_HASHES are unused in dist/:`
  );
  for (const h of unused) console.error(`  ${h}`);
}
process.exit(missing.length ? 1 : 0);

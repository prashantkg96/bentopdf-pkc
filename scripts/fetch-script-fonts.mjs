// PKC: puts the Noto fonts that OCR, Edit PDF Text and text boxes need into
// public/fonts/noto, so the site serves its own copies and no visitor's browser
// asks an outside host for one (upstream uses rawcdn.githack.com).
//
// The addresses are the pinned commits in src/js/config/font-mappings.ts, and
// each file must match its SHA-256 in script-fonts.sha256.json, or the build
// stops. Files already here and right are left alone, so only the first build on
// a machine downloads them (67 MB). They are not in git: the four CJK fonts are
// 16 MB each. Their licence files are, and ship beside them.
//
// Run by `npm run build`; alone: `npm run fonts:fetch`.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public/fonts/noto');
// Cloudflare refuses a static file over 25 MiB.
const MAX_BYTES = 25 * 1024 * 1024;

const pinned = JSON.parse(
  readFileSync(join(root, 'scripts/script-fonts.sha256.json'), 'utf8')
);
const mappings = readFileSync(
  join(root, 'src/js/config/font-mappings.ts'),
  'utf8'
);
const sources = new Map(
  [...mappings.matchAll(/'(https:\/\/[^']+\/([^'/]+\.(?:ttf|otf)))'/g)].map(
    ([, url, file]) => [file, url]
  )
);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function download(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`could not download ${url}: ${lastError?.message}`);
}

async function ensure([file, url]) {
  const path = join(outDir, file);
  if (!pinned[file]) {
    throw new Error(
      `${file} has no SHA-256 in scripts/script-fonts.sha256.json`
    );
  }
  if (existsSync(path) && sha256(readFileSync(path)) === pinned[file]) {
    return false;
  }
  const bytes = await download(url);
  const actual = sha256(bytes);
  if (actual !== pinned[file]) {
    throw new Error(
      `${file} is not the pinned file (SHA-256 ${actual}, expected ${pinned[file]})`
    );
  }
  if (bytes.length > MAX_BYTES) {
    throw new Error(`${file} is over Cloudflare's 25 MiB limit`);
  }
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return true;
}

if (process.env.VITE_OCR_FONT_BASE_URL?.trim()) {
  console.log('[script-fonts] VITE_OCR_FONT_BASE_URL is set: nothing to fetch');
} else {
  mkdirSync(outDir, { recursive: true });
  const queue = [...sources];
  let fetched = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (await ensure(next)) fetched++;
      }
    })
  );
  console.log(
    `[script-fonts] ${sources.size} fonts ready in public/fonts/noto (${fetched} downloaded)`
  );
}

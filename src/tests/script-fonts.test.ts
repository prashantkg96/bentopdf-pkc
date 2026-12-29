import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import {
  fontFamilyToUrl,
  getFontAssetFileName,
  languageToFontFamily,
} from '../js/config/font-mappings';
import { resolveFontUrl } from '../js/utils/font-loader';
import pinned from '../../scripts/script-fonts.sha256.json';

// OCR, Edit PDF Text and text boxes need a Noto font for each script. Upstream
// has the visitor's browser fetch it from rawcdn.githack.com, an outside host;
// here the site serves its own copies.

const root = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('fonts for other scripts', () => {
  it('come from this app for every language', () => {
    const families = new Set([
      ...Object.values(languageToFontFamily),
      ...Object.keys(fontFamilyToUrl),
      'a family nobody mapped',
    ]);
    expect(families.size).toBeGreaterThan(25);
    for (const family of families) {
      const url = resolveFontUrl(family, { BASE_URL: '/toolkits/pdf-tools/' });
      expect(url).toMatch(
        /^\/toolkits\/pdf-tools\/fonts\/noto\/Noto\w+-Regular\.(ttf|otf)$/
      );
    }
  });

  it('are pinned by hash, each to one commit upstream', () => {
    const files = Object.keys(fontFamilyToUrl).map(getFontAssetFileName);
    expect(new Set(files).size).toBe(files.length);
    expect(Object.keys(pinned).sort()).toEqual([...files].sort());
    for (const hash of Object.values(pinned)) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const url of Object.values(fontFamilyToUrl)) {
      expect(url).toMatch(
        /^https:\/\/raw\.githubusercontent\.com\/googlefonts\/noto-(cjk|fonts)\/[0-9a-f]{40}\//
      );
    }
  });

  it('are fetched and checked before every build', () => {
    const { scripts } = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['fonts:fetch']).toBe('node scripts/fetch-script-fonts.mjs');
    // build:deploy is the one that goes live, with a chain of its own.
    for (const name of ['build', 'build:deploy', 'build:docker']) {
      const at = scripts[name].indexOf('npm run fonts:fetch && ');
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(at, name).toBeLessThan(scripts[name].indexOf('vite build'));
    }
  });

  it('ship with their licence', () => {
    for (const file of ['OFL-Noto.txt', 'OFL-NotoSansCJK.txt']) {
      expect(read(`public/fonts/noto/${file}`)).toContain(
        'SIL OPEN FONT LICENSE Version 1.1'
      );
    }
  });

  it('are the only font host the security header needs', () => {
    const headers = read('public/_headers');
    expect(headers).toContain("font-src 'self' data:;");
    // Nothing in the app or its header names the outside host any more.
    const app = (
      readdirSync(join(root, 'src/js'), { recursive: true }) as string[]
    )
      .filter((f) => /\.(ts|js)$/.test(f))
      .map((f) => join('src/js', f))
      .filter((f) => /['"`]https:\/\/[\w.]*githack\.com/.test(read(f)));
    expect(app).toEqual([]);
    expect(headers).not.toContain('githack');
    expect(headers).not.toContain('githubusercontent');
  });

  it('leave only the four large CJK fonts out of Offline mode', () => {
    const otf = Object.keys(pinned).filter((f) => f.endsWith('.otf'));
    expect(otf).toHaveLength(4);
    expect(otf.every((f) => f.startsWith('NotoSansCJK'))).toBe(true);
    const cacheable = /const CACHEABLE =\s*(\/.*\/i);/.exec(
      read('scripts/generate-offline-manifest.mjs')
    );
    expect(cacheable![1]).toContain('ttf');
    expect(cacheable![1]).not.toContain('otf');
    expect(existsSync(join(root, 'public/fonts/noto'))).toBe(true);
  });
});

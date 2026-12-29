import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

// The privacy page on the main site says "Google Fonts is not used". The home
// page here used to load Manrope from Google all the same.

const root = resolve(__dirname, '../..');
const GOOGLE_FONTS = /fonts\.(googleapis|gstatic)\.com/;

const shipped = ['src', 'public'].flatMap((dir) =>
  (readdirSync(join(root, dir), { recursive: true }) as string[])
    .filter(
      (f) => /\.(html|css|js|mjs|ts|json)$/.test(f) && !/^tests[\\/]/.test(f)
    )
    .map((f) => join(dir, f))
);
const rootPages = readdirSync(root).filter((f) => f.endsWith('.html'));

describe('Google Fonts', () => {
  it('are asked for by no page, script or stylesheet', () => {
    const files = [...rootPages, ...shipped];
    expect(files.length).toBeGreaterThan(300);
    expect(
      files.filter((f) =>
        GOOGLE_FONTS.test(readFileSync(join(root, f), 'utf8'))
      )
    ).toEqual([]);
  });

  it('are blocked by the security header, for any library that asks', () => {
    const headers = readFileSync(join(root, 'public/_headers'), 'utf8');
    expect(headers).toContain("style-src 'self' 'unsafe-inline';");
    expect(headers).not.toMatch(GOOGLE_FONTS);
    // The generator mirrors the header, all but its policy for the docs site.
    const generator = readFileSync(
      join(root, 'scripts/generate-security-headers.mjs'),
      'utf8'
    );
    const app = /const directives = \[[\s\S]*?\n {2}\];/.exec(generator);
    expect(app).not.toBeNull();
    expect(app![0]).not.toMatch(GOOGLE_FONTS);
  });

  it('are replaced on the home page by the main site’s own files', () => {
    const home = readFileSync(join(root, 'simple-index.html'), 'utf8');
    expect(home).toMatch(
      /<link rel="stylesheet" href="\/assets\/shared\/fonts\.css" vite-ignore \/>/
    );
    // Not in this repo, so Vite must not try to bundle it.
    expect(existsSync(join(root, 'assets/shared/fonts.css'))).toBe(false);
  });
});

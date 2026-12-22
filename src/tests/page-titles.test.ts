import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('page titles', () => {
  it('main.ts leaves each tool page its own title', () => {
    const set =
      read('src/js/main.ts').match(/document\.title\s*=[^;]+;/g) ?? [];
    // The one allowed: a tool that is switched off says so.
    expect(set).toHaveLength(1);
    expect(set[0]).toContain('disabledTool.title');
  });

  it('the home page says it is private and works offline', () => {
    const html = read('simple-index.html');
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1].trim() ?? '';
    expect(title).toMatch(/private/i);
    expect(title).toMatch(/offline/i);
    expect(title.length).toBeLessThanOrEqual(60);
  });
});

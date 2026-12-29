import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

// The blue notes were unreadable in light mode: pale blue text on a see-through
// blue that turns grey-blue over a cream panel. This works their contrast out
// from the theme's own colours, in both modes.

const root = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const theme = read('src/css/pkc-theme.css');

// Tailwind 4's own blues
const BLUE_300 = '#8ec5ff';
const BLUE_400 = '#51a2ff';
const BLUE_900 = '#1c398e';

type Rgb = number[];
const rgb = (hex: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const over = (top: Rgb, alpha: number, below: Rgb): Rgb =>
  top.map((v, i) => v * alpha + below[i] * (1 - alpha));
const luminance = (color: Rgb) =>
  color
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
function contrast(a: Rgb, b: Rgb): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

function panel(blockStart: string): Rgb {
  const block = theme.slice(theme.indexOf(blockStart));
  return rgb(/--surface-2: (#[0-9a-f]{6})/.exec(block)![1]);
}

describe('blue notes', () => {
  it('are readable in light mode', () => {
    const rule =
      /\[data-theme='light'\]\s+:is\(\.text-blue-300, \.text-blue-400, \.text-blue-400\\\/80\) \{\s+color: (#[0-9a-f]{6});/.exec(
        theme
      );
    expect(rule).not.toBeNull();
    const note = over(rgb(BLUE_900), 0.3, panel("[data-theme='light'] {"));
    expect(contrast(rgb(rule![1]), note)).toBeGreaterThan(4.5);
  });

  it('stay readable in dark mode', () => {
    const note = over(rgb(BLUE_900), 0.3, panel(':root {'));
    expect(contrast(rgb(BLUE_300), note)).toBeGreaterThan(4.5);
    expect(contrast(over(rgb(BLUE_400), 0.8, note), note)).toBeGreaterThan(4.5);
  });

  it('use only the text colours the light theme darkens', () => {
    const files = [
      ...readdirSync(join(root, 'src/pages')).map((f) => `src/pages/${f}`),
      ...readdirSync(join(root, 'src/js/logic')).map(
        (f) => `src/js/logic/${f}`
      ),
    ].filter((f) => /\.(html|ts)$/.test(f));
    const notes = files.flatMap((file) => {
      const text = read(file);
      return [...text.matchAll(/bg-blue-900\/\d+/g)].map(({ index }) => ({
        file,
        colours: text.slice(index, index + 900).match(/text-blue-[\d/]+/g),
      }));
    });
    expect(notes.length).toBeGreaterThan(3);
    for (const { file, colours } of notes) {
      expect(colours, file).not.toBeNull();
      for (const colour of colours!) {
        expect(
          ['text-blue-300', 'text-blue-400', 'text-blue-400/80'],
          file
        ).toContain(colour);
      }
    }
  });
});

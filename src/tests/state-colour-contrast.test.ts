import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

// Pale green, yellow, red and other "state" text was made for dark panels. In
// light mode the theme darkens it (pkc-theme.css); this works out that every
// pale colour in use is covered, and readable on the tints it sits on.

const root = resolve(__dirname, '../..');
const theme = readFileSync(join(root, 'src/css/pkc-theme.css'), 'utf8');

// Tailwind 4's own colours, for the tints in use behind this text
const TINTS: Record<string, string> = {
  'green-900': '#0d542b',
  'green-600': '#00a63e',
  'yellow-900': '#733e0a',
  'yellow-600': '#d08700',
  'yellow-500': '#f0b100',
  'amber-900': '#7b3306',
  'amber-500': '#fe9a00',
  'red-900': '#82181a',
  'red-600': '#e7000b',
  'red-500': '#fb2c36',
};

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

// class -> its colour in light mode, from every light rule that sets one
const lightText = new Map<string, string>();
for (const [, selector, colour] of theme.matchAll(
  /\[data-theme='light'\]\s*([^{}]*)\{\s*color: (#[0-9a-f]{6});\s*\}/g
)) {
  const covered = selector.replace(/:not\([^)]*\)/g, '');
  for (const [, name] of covered.matchAll(/\.(text-[a-z]+-\d+)/g)) {
    lightText.set(name, colour);
  }
}

// The upstream index.html is not shipped: the home page is simple-index.html.
const files = [
  ...readdirSync(root).filter((f) => f.endsWith('.html') && f !== 'index.html'),
  ...(readdirSync(join(root, 'src'), { recursive: true }) as string[])
    .filter((f) => /\.(html|ts)$/.test(f) && !/^tests[\\/]/.test(f))
    .map((f) => join('src', f)),
];
const HUES = 'green|yellow|amber|red|violet|rose|teal|purple|blue|indigo';
const classLists = files.flatMap((file) =>
  [...readFileSync(join(root, file), 'utf8').matchAll(/["'`]([^"'`]*)["'`]/g)]
    .map(([, list]) => ({ file, classes: list.trim().split(/\s+/) }))
    .filter(({ classes }) => classes.some((c) => /^text-[a-z]+-\d/.test(c)))
);

const panel = (name: string) =>
  rgb(
    new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(
      theme.slice(theme.indexOf("[data-theme='light'] {"))
    )![1]
  );
// Cream, and the panel in glass mode over the strongest part of its backdrop
const PANELS = {
  'surface-2': panel('surface-2'),
  'surface-3': panel('surface-3'),
  glass: over(rgb('#fffcf8'), 0.62, over(rgb('#e25f00'), 0.3, rgb('#fff6ee'))),
};

describe('state colours in light mode', () => {
  it('has a dark version of every pale text colour in use', () => {
    const missing = classLists.flatMap(({ file, classes }) =>
      classes
        .map((c) => new RegExp(`^(text-(${HUES})-[2-4]00)$`).exec(c))
        .filter((m) => m !== null)
        .filter(
          ([, name, hue]) =>
            // indigo-400 is the brand orange, dark enough in light mode
            name !== 'text-indigo-400' &&
            !lightText.has(name) &&
            !classes.includes(`bg-${hue}-900`)
        )
        .map(([, name]) => `${file}: ${name}`)
    );
    expect(classLists.length).toBeGreaterThan(300);
    expect(missing).toEqual([]);
  });

  it('is readable on every panel, and on every tint of its own colour', () => {
    const tints = new Set(
      classLists
        .concat(
          files.map((file) => ({
            file,
            classes:
              readFileSync(join(root, file), 'utf8').match(
                /(?<![\w:-])bg-(green|yellow|amber|red)-\d+\/\d+/g
              ) ?? ([] as string[]),
          }))
        )
        .flatMap(({ classes }) =>
          classes.filter((c) =>
            /^bg-(green|yellow|amber|red)-\d+\/\d+$/.test(c)
          )
        )
    );
    // Page thumbnails marked for deletion, with no text of their own on them
    tints.delete('bg-red-500/50');
    expect(tints.size).toBeGreaterThan(6);

    for (const [name, colour] of lightText) {
      const hue = name.split('-')[1];
      for (const [where, below] of Object.entries(PANELS)) {
        expect(
          contrast(rgb(colour), below),
          `${name} on ${where}`
        ).toBeGreaterThan(4.5);
        for (const tint of tints) {
          const [, tintHue, shade, alpha] = /^bg-([a-z]+)-(\d+)\/(\d+)$/.exec(
            tint
          )!;
          if (tintHue !== hue) continue;
          const hex = TINTS[`${tintHue}-${shade}`];
          expect(hex, `${tint}: add its colour to TINTS`).toBeDefined();
          // surface-3 is for pills and wells; the 900 notes sit on a panel
          if (where === 'surface-3' && shade === '900') continue;
          expect(
            contrast(rgb(colour), over(rgb(hex), Number(alpha) / 100, below)),
            `${name} on ${tint} over ${where}`
          ).toBeGreaterThan(4.5);
        }
      }
    }
  });
});

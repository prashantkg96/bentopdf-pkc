import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import postcss from 'postcss';

// Pale green, yellow, red and other "state" text was made for dark panels. In
// light mode the theme darkens it (pkc-theme.css). This runs the theme's real
// rules against every class list in the app, and works out the contrast.

const root = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const theme = read('src/css/pkc-theme.css');

// Tailwind 4's own colours, for the fills in use behind this text
const FILLS: Record<string, string> = {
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

// Top level only: a rule inside a layer loses to Tailwind's utilities.
// Hover rules sit in the media query Tailwind uses for its own, and only there.
const topLevel = postcss.parse(theme).nodes;
const hoverRules = topLevel.flatMap((node) =>
  node.type === 'atrule' && node.params === '(hover: hover)'
    ? (node.nodes ?? [])
    : []
);
const lightRules = [...topLevel, ...hoverRules].flatMap((node) => {
  if (node.type !== 'rule' || !node.selector.includes("[data-theme='light']"))
    return [];
  return node.nodes.flatMap((d) =>
    d.type === 'decl' && d.prop === 'color' && d.value.startsWith('#')
      ? [{ selector: node.selector, colour: d.value }]
      : []
  );
});

/** The colour the light theme gives this element, if it gives one. */
function lightColour(html: string): string | undefined {
  document.body.innerHTML = html;
  const target = document.querySelector('[data-target]')!;
  return lightRules.filter(({ selector }) => target.matches(selector)).at(-1)
    ?.colour;
}
const span = (classes: string) =>
  `<span data-target class="${classes}"></span>`;

// The upstream index.html is not shipped: the home page is simple-index.html.
const files = [
  ...readdirSync(root).filter((f) => f.endsWith('.html') && f !== 'index.html'),
  ...(readdirSync(join(root, 'src'), { recursive: true }) as string[])
    .filter((f) => /\.(html|ts)$/.test(f) && !/^tests[\\/]/.test(f))
    .map((f) => join('src', f)),
];
const classLists = new Set(
  files.flatMap((file) =>
    [...read(file).matchAll(/["'`]([^"'`]*)["'`]/g)].map(([, list]) =>
      list.trim().replace(/\s+/g, ' ')
    )
  )
);
const PALE =
  /^text-((green|yellow|amber|red)-[2-5]00|(violet|rose|teal|purple|blue)-[2-4]00|indigo-[23]00)$/;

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
  beforeAll(() => document.documentElement.setAttribute('data-theme', 'light'));
  afterAll(() => {
    document.documentElement.removeAttribute('data-theme');
    document.body.innerHTML = '';
  });

  it('darkens every pale text colour in use, but not on its own dark fill', () => {
    let checked = 0;
    for (const list of classLists) {
      const classes = list.split(' ');
      const pale = classes.map((c) => PALE.exec(c)).find((m) => m !== null);
      if (!pale) continue;
      checked++;
      const hue = pale[1].split('-')[0];
      const colour = lightColour(span(list));
      if (classes.includes(`bg-${hue}-900`)) {
        expect(colour, `keeps its pale text: ${list}`).toBeUndefined();
      } else if (!classes.includes('text-2xl')) {
        expect(colour, `is still pale: ${list}`).toBeDefined();
      }
    }
    expect(checked).toBeGreaterThan(60);
  });

  it('keeps the label of a strongly coloured button readable, also hovered', () => {
    // jsdom has no mouse: `.is-hovered` stands for :hover in the rules.
    const rules = lightRules.map(({ selector, colour }) => ({
      selector: selector.replaceAll(':hover', '.is-hovered'),
      colour,
    }));
    const STRONG: Record<string, string> = {
      ...FILLS,
      'red-700': '#c10007',
      'orange-600': '#f54900',
      'orange-700': '#ca3500',
      'green-700': '#008236',
      'yellow-700': '#a65f00',
      'blue-500': '#2b7fff',
      'blue-600': '#155dfc',
    };
    const strongText = '#2a1605'; // --text-strong, what `white` is in light mode
    let checked = 0;
    for (const list of classLists) {
      const classes = list.split(' ');
      if (!classes.includes('text-white')) continue;
      for (const hovered of [false, true]) {
        const fill = classes
          .map((c) =>
            (hovered
              ? /^hover:bg-((?:red|green|orange|yellow|blue)-\d+)$/
              : /^bg-((?:red|green|orange|yellow|blue)-\d+)$/
            ).exec(c)
          )
          .find((m) => m !== null)?.[1];
        if (!fill) continue;
        checked++;
        expect(STRONG[fill], `add ${fill} to STRONG`).toBeDefined();
        document.body.innerHTML = span(hovered ? `${list} is-hovered` : list);
        const target = document.querySelector('[data-target]')!;
        const colour =
          rules.filter(({ selector }) => target.matches(selector)).at(-1)
            ?.colour ?? strongText;
        // Round delete buttons: the theme darkens red 500 for them, checked below
        if (hovered && fill === 'red-500') continue;
        expect(
          contrast(rgb(colour), rgb(STRONG[fill])),
          `${hovered ? 'hovered: ' : ''}${list}`
        ).toBeGreaterThan(4.5);
      }
    }
    expect(checked).toBeGreaterThan(15);
    expect(contrast(rgb('#ffffff'), rgb('#c10007'))).toBeGreaterThan(4.5);
    expect(theme).toMatch(
      /\.hover\\:bg-red-500\.text-white:hover \{\s*background-color: #c10007;/
    );
  });

  it('changes nothing on :hover outside a device that has one', () => {
    const stray = topLevel.filter(
      (node) =>
        node.type === 'rule' &&
        node.selector.includes('hover\\:') &&
        node.selector.includes(':hover')
    );
    expect(stray).toEqual([]);
    expect(hoverRules.length).toBeGreaterThan(4);
  });

  it('leaves text alone where the surface stays dark, or the button is off', () => {
    const inside = (outer: string, classes: string) =>
      lightColour(`<div class="${outer}">${span(classes)}</div>`);
    expect(inside('pkc-on-dark', 'text-red-400')).toBeUndefined();
    expect(inside('pkc-on-dark', 'text-yellow-400')).toBeUndefined();
    expect(inside('faq-d', 'text-indigo-300')).toBeUndefined();
    expect(
      lightColour('<button disabled data-target class="text-red-400"></button>')
    ).toBeUndefined();
    expect(read('src/js/utils/page-preview.ts')).toContain(
      "'pkc-on-dark fixed"
    );
  });

  it('is readable on every panel, and on every tint of its own colour', () => {
    // Nothing else on the page is that strong: the theme lightens this one.
    expect(theme).toMatch(
      /\[data-theme='light'\] \.bg-yellow-900\\\/50 \{\s*background-color: rgb\(115 62 10 \/ 0\.3\);/
    );
    const tints = new Set(
      files.flatMap(
        (file) =>
          read(file).match(
            /(?<![\w:-])bg-(green|yellow|amber|red)-\d+\/\d+/g
          ) ?? ([] as string[])
      )
    );
    tints.delete('bg-yellow-900/50');
    // Page thumbnails marked for deletion, with no text of their own on them
    tints.delete('bg-red-500/50');
    expect(tints.size).toBeGreaterThan(6);

    for (const name of [
      ...['green', 'yellow', 'red'].flatMap((h) => [`${h}-200`, `${h}-400`]),
      ...['amber-300', 'blue-300', 'purple-400', 'violet-300', 'rose-300'],
      ...['teal-300', 'indigo-200', 'indigo-300', 'green-600', 'yellow-600'],
    ]) {
      const colour = lightColour(span(`text-${name}`));
      expect(colour, name).toBeDefined();
      const hue = name.split('-')[0];
      for (const [where, below] of Object.entries(PANELS)) {
        expect(
          contrast(rgb(colour!), below),
          `${name} on ${where}`
        ).toBeGreaterThan(4.5);
        // The bookmark colours sit on the panel itself
        if (name.endsWith('-600')) continue;
        for (const tint of tints) {
          const [, tintHue, shade, alpha] = /^bg-([a-z]+)-(\d+)\/(\d+)$/.exec(
            tint
          )!;
          if (tintHue !== hue) continue;
          const hex = FILLS[`${tintHue}-${shade}`];
          expect(hex, `${tint}: add its colour to FILLS`).toBeDefined();
          // surface-3 is for pills and wells; the 900 notes sit on a panel
          if (where === 'surface-3' && shade === '900') continue;
          expect(
            contrast(rgb(colour!), over(rgb(hex), Number(alpha) / 100, below)),
            `${name} on ${tint} over ${where}`
          ).toBeGreaterThan(4.5);
        }
      }
    }
  });
});

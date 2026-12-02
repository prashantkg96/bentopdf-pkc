import type { ThemeConfig, ThemePreference } from 'bentopdf-viewer';

// The PDF Editor's colours, matched to the site (upstream 3ce02c9e matched
// them to BentoPDF's indigo; these are PKC's). Source: the main site's
// tokens in PKC_In/assets/shared/auth.css and the glass panels in
// top-pills.css. The viewer needs solid colours, so the dark panels are the
// glass tints laid over the near-black page.
//
// Light mode uses the site's darker orange (#ad4700, its --primary-strong):
// white text on the brighter #e25f00 is only ~3.4:1.

const ORANGE = '#ff6a00';

export const viewerTheme: ThemeConfig = {
  light: {
    background: {
      app: '#fff8f2',
      surface: '#ffffff',
      surfaceAlt: '#fff1e1',
      elevated: '#fffdf9',
      input: '#ffffff',
    },
    border: {
      default: '#efcfae',
      subtle: '#ffe6cc',
      strong: '#c9a27c',
    },
    accent: {
      primary: '#ad4700',
      primaryHover: '#963d00',
      primaryActive: '#7f3400',
      primaryLight: '#fff1e1',
      primaryForeground: '#ffffff',
    },
    interactive: {
      hover: '#fff1e1',
      active: '#ffe6cc',
      selected: '#ffe6cc',
      focus: '#e25f00',
      focusRing: '#ffc999',
    },
    state: {
      info: '#ad4700',
      infoLight: '#fff1e1',
    },
  },
  dark: {
    background: {
      app: '#0e0b1a',
      surface: '#16122a',
      surfaceAlt: '#211b38',
      elevated: '#1b1630',
      input: '#211b38',
    },
    foreground: {
      onAccent: '#1f0e00',
    },
    border: {
      default: '#3a3152',
      subtle: '#2a2340',
      strong: '#5d5180',
    },
    accent: {
      primary: ORANGE,
      primaryHover: '#ff9f45',
      primaryActive: '#e25f00',
      primaryLight: '#3a2415',
      // Dark text on orange, as the site's buttons (--button-text).
      primaryForeground: '#1f0e00',
    },
    interactive: {
      hover: '#2a2340',
      active: '#3a3152',
      selected: '#3a2415',
      focus: '#ff9f45',
      focusRing: '#7a3a00',
    },
    state: {
      info: '#ff9f45',
      infoLight: '#3a2415',
    },
    scrollbar: {
      track: '#16122a',
      thumb: '#3a3152',
      thumbHover: '#5d5180',
    },
  },
};

/** The site's current mode: <html data-theme="light"> or, by default, dark. */
export function siteThemePreference(
  root: HTMLElement = document.documentElement
): ThemePreference {
  return root.dataset.theme === 'light' ? 'light' : 'dark';
}

import type { ColorTheme } from '../types';

export const COLOR_THEMES: { id: ColorTheme; label: string }[] = [
  { id: 'cursor-dark', label: 'Cursor Dark' },
  { id: 'cursor-light', label: 'Cursor Light' },
];

export function normalizeColorTheme(value: unknown): ColorTheme {
  return value === 'cursor-light' ? 'cursor-light' : 'cursor-dark';
}

export function applyColorTheme(theme: ColorTheme) {
  document.documentElement.dataset.colorTheme = theme;
  const background = getComputedStyle(document.documentElement).getPropertyValue('--titlebar-background').trim();
  if (background) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
}

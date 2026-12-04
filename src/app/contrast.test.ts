import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

function token(name: string): string {
  const match = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!match?.[1]) throw new Error(`Token --color-${name} not found`);
  return match[1];
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('design token contrast (WCAG AA, 4.5:1 for text)', () => {
  const pairs: Array<[string, string, string]> = [
    ['ink', 'silver', 'body text on window chrome'],
    ['ink', 'silver-light', 'body text on window body'],
    ['ink', 'paper', 'body text on panels'],
    ['ink-soft', 'silver-light', 'secondary text on window body'],
    ['ink-soft', 'paper', 'secondary text on panels'],
    ['ink', 'bondi', 'text on Bondi Blue (title bar, primary button)'],
    ['ink', 'grape', 'text on Grape Purple (title bar end)'],
    ['paper', 'navy', 'desktop shortcut labels'],
  ];
  for (const [fg, bg, label] of pairs) {
    it(`${label}: ${fg} on ${bg}`, () => {
      expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('error text color on window body', () => {
    expect(contrast('#8a1c1c', token('silver-light'))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the brand colors from the design brief', () => {
    expect(token('bondi').toLowerCase()).toBe('#69bec8');
    expect(token('grape').toLowerCase()).toBe('#a58cda');
  });
});

/** Number of user-visible Unicode code points (an emoji counts as one). */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** True when the value fits the limit after code-point counting. */
export function fitsCodePointLimit(value: string, limit: number): boolean {
  return codePointLength(value) <= limit;
}

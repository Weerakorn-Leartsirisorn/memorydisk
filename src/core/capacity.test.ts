// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { assertCapacity, checkCapacity, isWithinCapacity } from './capacity';
import { MAX_DISK_BYTES } from './constants';
import { CapacityExceededError } from './errors';

describe('exact capacity guard', () => {
  it('accepts 1,474,559 bytes', () => {
    expect(checkCapacity(1_474_559)).toEqual({
      ok: true,
      value: { actualBytes: 1_474_559, maxBytes: MAX_DISK_BYTES },
    });
  });

  it('accepts exactly 1,474,560 bytes', () => {
    expect(checkCapacity(1_474_560)).toEqual({
      ok: true,
      value: { actualBytes: 1_474_560, maxBytes: MAX_DISK_BYTES },
    });
  });

  it('rejects 1,474,561 bytes with exact details', () => {
    const result = checkCapacity(1_474_561);
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error).toBeInstanceOf(CapacityExceededError);
    expect(result.error.code).toBe('capacity-exceeded');
    expect(result.error.actualBytes).toBe(1_474_561);
    expect(result.error.maxBytes).toBe(MAX_DISK_BYTES);
    expect(result.error.overBy).toBe(1);
  });

  it('has matching throwing and non-throwing forms', () => {
    expect(assertCapacity(MAX_DISK_BYTES).actualBytes).toBe(MAX_DISK_BYTES);
    expect(() => assertCapacity(MAX_DISK_BYTES + 1)).toThrow(CapacityExceededError);
  });

  it('accepts an integer exactly when it is at or below the cap', () => {
    fc.assert(
      fc.property(fc.integer(), (bytes) => {
        expect(isWithinCapacity(bytes)).toBe(bytes <= MAX_DISK_BYTES);
        expect(checkCapacity(bytes).ok).toBe(bytes <= MAX_DISK_BYTES);
      }),
      { seed: 0x5eed, numRuns: 200 },
    );
  });
});

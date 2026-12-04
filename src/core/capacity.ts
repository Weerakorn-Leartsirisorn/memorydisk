import { MAX_DISK_BYTES } from './constants';
import { CapacityExceededError, type Result } from './errors';

export interface CapacityOk {
  readonly actualBytes: number;
  readonly maxBytes: number;
}

export type CapacityResult = Result<CapacityOk, CapacityExceededError>;

/** The exact byte guard: the cap is inclusive. */
export function isWithinCapacity(actualBytes: number): boolean {
  return actualBytes <= MAX_DISK_BYTES;
}

/** Returns a typed failure with actualBytes/maxBytes/overBy above the cap. */
export function checkCapacity(actualBytes: number): CapacityResult {
  if (isWithinCapacity(actualBytes)) {
    return { ok: true, value: { actualBytes, maxBytes: MAX_DISK_BYTES } };
  }
  return { ok: false, error: new CapacityExceededError(actualBytes) };
}

/** Throwing form for callers that prefer exceptions. */
export function assertCapacity(actualBytes: number): CapacityOk {
  const result = checkCapacity(actualBytes);
  if (!result.ok) throw result.error;
  return result.value;
}

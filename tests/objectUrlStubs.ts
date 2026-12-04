import { vi } from 'vitest';

/**
 * Deterministic URL.createObjectURL/revokeObjectURL stubs for jsdom.
 * Call restore() in afterEach so real browser behavior is untouched.
 */
export function installObjectUrlStubs() {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  let nextId = 0;

  const create = vi.fn((_blob: Blob) => {
    nextId += 1;
    return `blob:memorydisk-test-${nextId}`;
  });
  const revoke = vi.fn((_url: string) => undefined);

  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: create,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revoke,
  });

  return {
    create,
    revoke,
    restore() {
      if (originalCreate === undefined) {
        Reflect.deleteProperty(URL, 'createObjectURL');
      } else {
        Object.defineProperty(URL, 'createObjectURL', originalCreate);
      }
      if (originalRevoke === undefined) {
        Reflect.deleteProperty(URL, 'revokeObjectURL');
      } else {
        Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      }
    },
  };
}

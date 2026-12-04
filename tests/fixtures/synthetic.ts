import type { WriterInput } from '../../src/core/writer';
import { TINY_WEBP_BYTES } from './webp';

/** Non-sensitive, synthetic disk metadata used by core tests. */
export const SYNTHETIC_DISK = {
  id: 'disk-001',
  title: 'Summer 2026',
  description: 'A summer worth remembering.',
  color: '#A58CDA',
  createdAt: '2026-11-30T00:00:00.000Z',
  story: '# Our summer\n\nWe walked along the beach at sunrise.',
} as const;

export function syntheticInput(overrides: Partial<WriterInput> = {}): WriterInput {
  return {
    ...SYNTHETIC_DISK,
    images: [
      {
        id: 'memory-001',
        bytes: TINY_WEBP_BYTES,
        caption: 'Our first day at the beach.',
        pinned: true,
      },
      {
        id: 'memory-002',
        bytes: TINY_WEBP_BYTES,
        caption: 'The walk home.',
      },
    ],
    ...overrides,
  };
}

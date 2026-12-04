import { describe, expect, it } from 'vitest';
import { MAX_DISK_BYTES } from './constants';
import { createDiskDraft, formatByteCount, validateTitle } from './disk';

describe('MAX_DISK_BYTES', () => {
  it('equals exactly 1,474,560 bytes', () => {
    expect(MAX_DISK_BYTES).toBe(1474560);
    expect(MAX_DISK_BYTES).toBe(1440 * 1024);
  });

  it('formats with thousands separators', () => {
    expect(formatByteCount(MAX_DISK_BYTES)).toBe('1,474,560');
  });
});

describe('validateTitle', () => {
  it('rejects empty and whitespace-only titles', () => {
    expect(validateTitle('')).toEqual({ ok: false, error: 'empty' });
    expect(validateTitle('   ')).toEqual({ ok: false, error: 'empty' });
  });

  it('accepts 1 and 80 characters', () => {
    expect(validateTitle('a')).toEqual({ ok: true, value: 'a' });
    expect(validateTitle('a'.repeat(80)).ok).toBe(true);
  });

  it('rejects 81 characters', () => {
    expect(validateTitle('a'.repeat(81))).toEqual({ ok: false, error: 'too-long' });
  });

  it('counts an emoji as one character and trims whitespace', () => {
    expect(validateTitle('😀'.repeat(80)).ok).toBe(true);
    expect(validateTitle('😀'.repeat(81)).ok).toBe(false);
    expect(validateTitle('  Summer  ')).toEqual({ ok: true, value: 'Summer' });
  });
});

describe('createDiskDraft', () => {
  it('assigns the provided id, color and ISO date', () => {
    const result = createDiskDraft(' Trip ', '#A58CDA', {
      id: 'disk-1',
      now: new Date('2026-10-31T12:00:00Z'),
    });
    expect(result).toEqual({
      ok: true,
      draft: {
        id: 'disk-1',
        title: 'Trip',
        color: '#A58CDA',
        createdAt: '2026-10-31T12:00:00.000Z',
        description: '',
        story: '',
        memories: [],
      },
    });
  });

  it('does not create a draft for an invalid title', () => {
    expect(createDiskDraft('', '#A58CDA', { id: 'x', now: new Date() })).toEqual({
      ok: false,
      error: 'empty',
    });
  });
});

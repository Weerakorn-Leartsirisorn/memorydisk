import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../src/core/reader';

/**
 * Minimal hand-rolled ZIP builder for malformed-archive tests. Unlike JSZip
 * it can emit duplicate names, unsafe paths and lying headers.
 * Node-only (uses node:zlib).
 */
export interface RawEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly method?: 0 | 8;
  readonly flags?: number;
  readonly crc?: number;
  /** Declared uncompressed size written to both headers. */
  readonly declaredSize?: number;
  readonly madeBy?: number;
  readonly externalAttributes?: number;
}

const encoder = new TextEncoder();

function u16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

export function buildRawZip(entries: readonly RawEntry[]): Uint8Array {
  const parts: number[] = [];
  const central: number[] = [];

  for (const entry of entries) {
    const method = entry.method ?? 0;
    const name = Array.from(encoder.encode(entry.name));
    const stored =
      method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : new Uint8Array(entry.data);
    const crc = entry.crc ?? crc32(entry.data);
    const declaredSize = entry.declaredSize ?? entry.data.byteLength;
    const flags = entry.flags ?? 0;
    const offset = parts.length;

    parts.push(
      ...u32(0x04034b50),
      ...u16(20),
      ...u16(flags),
      ...u16(method),
      ...u16(0),
      ...u16(0x21),
      ...u32(crc),
      ...u32(stored.byteLength),
      ...u32(declaredSize),
      ...u16(name.length),
      ...u16(0),
      ...name,
    );
    for (const byte of stored) parts.push(byte);

    central.push(
      ...u32(0x02014b50),
      ...u16(entry.madeBy ?? 20),
      ...u16(20),
      ...u16(flags),
      ...u16(method),
      ...u16(0),
      ...u16(0x21),
      ...u32(crc),
      ...u32(stored.byteLength),
      ...u32(declaredSize),
      ...u16(name.length),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(entry.externalAttributes ?? 0),
      ...u32(offset),
      ...name,
    );
  }

  const cdOffset = parts.length;
  parts.push(...central);
  parts.push(
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(central.length),
    ...u32(cdOffset),
    ...u16(0),
  );
  return Uint8Array.from(parts);
}

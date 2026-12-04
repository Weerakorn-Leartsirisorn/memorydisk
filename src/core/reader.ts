import {
  IMAGE_DIRECTORY,
  MANIFEST_FILENAME,
  MAX_ARCHIVE_ENTRIES,
  MAX_DISK_BYTES,
  MAX_IMAGE_EDGE_PX,
  MAX_IMPORT_EXPANDED_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  SAFE_IMAGE_PATH_PATTERN,
  STORY_FILENAME,
} from './constants';
import {
  InvalidFileError,
  InvalidImageError,
  InvalidManifestError,
  MemoryDiskError,
  issue,
  type Result,
} from './errors';
import { parseManifestJson, validateStory, type ManifestV1 } from './manifest';
import { validateWebp } from './webp';
import { readWebpDimensions } from './webpDimensions';

/**
 * Safe reader for v1 MemoryDisk archives. It parses the ZIP container itself
 * (central directory first, then local headers) so every limit is enforced
 * before any entry is inflated, and inflation is bounded by counters instead
 * of trusting declared sizes.
 */

export interface ReadImage {
  readonly id: string;
  readonly path: string;
  readonly caption: string;
  readonly pinned: boolean;
  readonly bytes: Uint8Array;
  readonly byteSize: number;
  readonly width: number;
  readonly height: number;
}

export interface ReadMemoryDiskValue {
  readonly manifest: ManifestV1;
  /** Plain text. Never interpret as markup. */
  readonly story: string;
  /** Display order is manifest order. */
  readonly images: readonly ReadImage[];
  /** Size of the archive that was read. */
  readonly archiveByteSize: number;
}

export type ReadMemoryDiskResult = Result<ReadMemoryDiskValue, MemoryDiskError>;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const EOCD_BYTES = 22;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const IMAGES_DIRECTORY_ENTRY = `${IMAGE_DIRECTORY}/`;

/** Flag bits: 0 encrypted, 4 enhanced deflate, 5 patched, 6 strong encryption, 13 masked headers. */
const UNSUPPORTED_FLAGS = 0x0001 | 0x0010 | 0x0020 | 0x0040 | 0x2000;
const FLAG_DATA_DESCRIPTOR = 0x0008;

function reject(reason: string, message: string): never {
  throw new InvalidFileError(reason, message);
}

// ---------------------------------------------------------------- CRC-32

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = (CRC_TABLE[(crc ^ (bytes[index] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------- ZIP structure

interface ZipEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  readonly isDirectory: boolean;
}

interface LocatedEntry extends ZipEntry {
  readonly dataStart: number;
  readonly dataEnd: number;
}

function findEndOfCentralDirectory(view: DataView): number {
  const length = view.byteLength;
  if (length < EOCD_BYTES) reject('not-a-zip', 'The file is too small to be a MemoryDisk archive.');

  const lowest = Math.max(0, length - EOCD_BYTES - 0xffff);
  for (let offset = length - EOCD_BYTES; offset >= lowest; offset -= 1) {
    if (view.getUint32(offset, true) !== SIG_EOCD) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + EOCD_BYTES + commentLength === length) return offset;
  }
  return reject('not-a-zip', 'The file is not a ZIP archive or is truncated.');
}

function checkEntryName(name: string): void {
  if (name.length === 0) reject('unsafe-path', 'The archive contains an entry with no name.');
  if (name.includes('\\')) reject('unsafe-path', 'The archive contains a path with a backslash.');
  if (name.startsWith('/')) reject('unsafe-path', 'The archive contains an absolute path.');
  if (/^[A-Za-z]:/.test(name)) reject('unsafe-path', 'The archive contains a drive-letter path.');

  const segments = name.split('/');
  if (segments[segments.length - 1] === '') segments.pop();
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      reject('unsafe-path', 'The archive contains a path that tries to leave its folder.');
    }
  }
}

function readCentralDirectory(view: DataView, bytes: Uint8Array): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(view);

  if (eocd >= 20 && view.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR) {
    reject('unsupported-zip64', 'ZIP64 archives are not supported.');
  }

  const diskNumber = view.getUint16(eocd + 4, true);
  const cdDisk = view.getUint16(eocd + 6, true);
  const entriesOnDisk = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);

  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    reject('unsupported-multidisk', 'Multi-part ZIP archives are not supported.');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    reject('unsupported-zip64', 'ZIP64 archives are not supported.');
  }
  if (totalEntries === 0) reject('empty-archive', 'The archive contains no files.');
  if (totalEntries > MAX_ARCHIVE_ENTRIES) {
    reject('too-many-entries', `The archive has more than ${MAX_ARCHIVE_ENTRIES} entries.`);
  }
  if (cdOffset + cdSize !== eocd) {
    reject('corrupt-zip', 'The ZIP central directory is inconsistent or truncated.');
  }

  const entries: ZipEntry[] = [];
  let cursor = cdOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + CENTRAL_HEADER_BYTES > eocd || view.getUint32(cursor, true) !== SIG_CENTRAL) {
      reject('corrupt-zip', 'The ZIP central directory is damaged.');
    }

    const madeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const startDisk = view.getUint16(cursor + 34, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const next = cursor + CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
    if (next > eocd) reject('corrupt-zip', 'The ZIP central directory is truncated.');

    if ((flags & UNSUPPORTED_FLAGS) !== 0) {
      reject('encrypted', 'Encrypted or specially packed ZIP entries are not supported.');
    }
    if (method !== 0 && method !== 8) {
      reject('unsupported-compression', 'The archive uses an unsupported compression method.');
    }
    if (startDisk !== 0) {
      reject('unsupported-multidisk', 'Multi-part ZIP archives are not supported.');
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      reject('unsupported-zip64', 'ZIP64 archives are not supported.');
    }

    // Unix-made entries carry the file type in the high 16 bits of the attributes.
    if (madeBy >> 8 === 3) {
      const fileType = (externalAttributes >>> 16) & 0o170000;
      if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
        reject('unexpected-entry', 'The archive contains a link or special file.');
      }
    }

    // Names must be printable ASCII. This also rules out NUL and control characters.
    const nameBytes = bytes.subarray(
      cursor + CENTRAL_HEADER_BYTES,
      cursor + CENTRAL_HEADER_BYTES + nameLength,
    );
    let name = '';
    for (const code of nameBytes) {
      if (code < 0x20 || code > 0x7e) {
        reject('unsafe-path', 'The archive contains a path with unsupported characters.');
      }
      name += String.fromCharCode(code);
    }
    checkEntryName(name);

    entries.push({
      name,
      flags,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
      isDirectory: name.endsWith('/'),
    });
    cursor = next;
  }

  if (cursor !== eocd) reject('corrupt-zip', 'The ZIP central directory has extra data.');
  return entries;
}

function validateEntryNames(entries: readonly ZipEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = entry.name.toLowerCase();
    if (seen.has(key)) reject('duplicate-entry', 'The archive contains duplicate entries.');
    seen.add(key);

    if (entry.isDirectory) {
      if (entry.name !== IMAGES_DIRECTORY_ENTRY) {
        reject('unexpected-entry', 'The archive contains an unexpected folder.');
      }
      if (entry.uncompressedSize !== 0 || entry.compressedSize > 2) {
        reject('unexpected-entry', 'The archive folder entry is not empty.');
      }
      continue;
    }

    const allowed =
      entry.name === MANIFEST_FILENAME ||
      entry.name === STORY_FILENAME ||
      SAFE_IMAGE_PATH_PATTERN.test(entry.name);
    if (!allowed) reject('unexpected-entry', 'The archive contains an unexpected file.');
  }
}

function validateDeclaredSizes(entries: readonly ZipEntry[]): void {
  let declaredTotal = 0;
  let declaredText = 0;

  for (const entry of entries) {
    if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) {
      reject('size-mismatch', 'A stored ZIP entry has inconsistent sizes.');
    }
    const isText = entry.name === MANIFEST_FILENAME || entry.name === STORY_FILENAME;
    const perEntryLimit = isText ? MAX_TOTAL_TEXT_BYTES : MAX_DISK_BYTES;
    if (entry.uncompressedSize > perEntryLimit) {
      reject('entry-too-large', 'An entry in the archive is larger than the format allows.');
    }
    declaredTotal += entry.uncompressedSize;
    if (isText) declaredText += entry.uncompressedSize;
  }

  if (declaredTotal > MAX_IMPORT_EXPANDED_BYTES) {
    reject('expanded-too-large', 'The archive would expand to more than the format allows.');
  }
  if (declaredText > MAX_TOTAL_TEXT_BYTES) {
    reject('text-too-large', 'The archive text is larger than the format allows.');
  }
}

function locateEntries(view: DataView, bytes: Uint8Array, entries: readonly ZipEntry[]): LocatedEntry[] {
  const cdOffset = view.getUint32(findEndOfCentralDirectory(view) + 16, true);
  const located: LocatedEntry[] = [];

  for (const entry of entries) {
    const offset = entry.localOffset;
    if (offset + LOCAL_HEADER_BYTES > cdOffset || view.getUint32(offset, true) !== SIG_LOCAL) {
      reject('corrupt-zip', 'A ZIP local header is missing or damaged.');
    }

    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const uncompressedSize = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);

    const nameStart = offset + LOCAL_HEADER_BYTES;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      reject('truncated', 'The ZIP archive is truncated.');
    }

    let localName = '';
    for (const code of bytes.subarray(nameStart, nameStart + nameLength)) {
      localName += String.fromCharCode(code);
    }
    if (localName !== entry.name || method !== entry.method || (flags & UNSUPPORTED_FLAGS) !== 0) {
      reject('header-mismatch', 'A ZIP local header does not match the central directory.');
    }
    if (
      (flags & FLAG_DATA_DESCRIPTOR) === 0 &&
      (crc !== entry.crc ||
        compressedSize !== entry.compressedSize ||
        uncompressedSize !== entry.uncompressedSize)
    ) {
      reject('header-mismatch', 'A ZIP local header does not match the central directory.');
    }

    located.push({ ...entry, dataStart, dataEnd });
  }

  // Overlapping entry data is a classic way to build zip bombs.
  const byOffset = [...located].sort((a, b) => a.localOffset - b.localOffset);
  for (let index = 1; index < byOffset.length; index += 1) {
    const previous = byOffset[index - 1];
    const current = byOffset[index];
    if (previous !== undefined && current !== undefined && previous.dataEnd > current.localOffset) {
      reject('overlapping-entries', 'ZIP entries overlap each other.');
    }
  }
  return located;
}

// -------------------------------------------------------------- extraction

/** Inflates raw DEFLATE data, aborting as soon as output exceeds `limit`. */
async function inflateBounded(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    reject('unsupported-compression', 'This browser cannot decompress ZIP entries.');
  }

  const source = new Blob([data.slice()]).stream();
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        reject(
          'size-limit',
          'An entry expands to more than its declared size (possible decompression bomb).',
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof MemoryDiskError) throw error;
    return reject('corrupt-data', 'A compressed entry is corrupt or truncated.');
  }

  const output = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    output.set(chunk, position);
    position += chunk.byteLength;
  }
  return output;
}

class ExpansionBudget {
  private remaining = MAX_IMPORT_EXPANDED_BYTES;

  async extract(bytes: Uint8Array, entry: LocatedEntry): Promise<Uint8Array> {
    const stored = bytes.subarray(entry.dataStart, entry.dataEnd);
    const limit = Math.min(entry.uncompressedSize, this.remaining);
    let output: Uint8Array;

    if (entry.method === 0) {
      output = stored.slice();
    } else {
      output = await inflateBounded(stored, limit);
    }

    if (output.byteLength > this.remaining) {
      reject('expanded-too-large', 'The archive expands to more than the format allows.');
    }
    this.remaining -= output.byteLength;

    if (output.byteLength !== entry.uncompressedSize) {
      reject('size-mismatch', 'An entry does not match its declared size.');
    }
    if (crc32(output) !== entry.crc) {
      reject('crc-mismatch', 'An entry failed its CRC-32 integrity check.');
    }
    return output;
  }
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decodeText(bytes: Uint8Array, what: string): string {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return reject('invalid-utf8', `${what} is not valid UTF-8 text.`);
  }
}

// ------------------------------------------------------------- public API

/**
 * Reads and strictly validates a v1 archive. Nothing is returned unless the
 * container, manifest, story and every image passed validation.
 */
export async function readMemoryDisk(input: Uint8Array): Promise<ReadMemoryDiskResult> {
  try {
    return { ok: true, value: await readOrThrow(input) };
  } catch (error) {
    if (error instanceof MemoryDiskError) return { ok: false, error };
    return {
      ok: false,
      error: new InvalidFileError('unreadable', 'The archive could not be read safely.'),
    };
  }
}

async function readOrThrow(bytes: Uint8Array): Promise<ReadMemoryDiskValue> {
  if (bytes.byteLength > MAX_DISK_BYTES) {
    reject(
      'too-large',
      `The file is larger than the ${MAX_DISK_BYTES}-byte MemoryDisk limit.`,
    );
  }
  if (bytes.byteLength === 0) reject('empty-file', 'The file is empty.');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = readCentralDirectory(view, bytes);
  validateEntryNames(entries);
  validateDeclaredSizes(entries);
  const located = locateEntries(view, bytes, entries);
  const byName = new Map(located.map((entry) => [entry.name, entry]));

  const budget = new ExpansionBudget();

  const manifestEntry = byName.get(MANIFEST_FILENAME);
  const storyEntry = byName.get(STORY_FILENAME);
  if (manifestEntry === undefined) reject('missing-entry', 'The archive has no manifest.json.');
  if (storyEntry === undefined) reject('missing-entry', 'The archive has no story.md.');

  const manifestBytes = await budget.extract(bytes, manifestEntry);
  const manifestResult = parseManifestJson(decodeText(manifestBytes, 'The manifest'));
  if (!manifestResult.ok) throw manifestResult.error;
  const manifest = manifestResult.value;

  const storyBytes = await budget.extract(bytes, storyEntry);
  if (manifestBytes.byteLength + storyBytes.byteLength > MAX_TOTAL_TEXT_BYTES) {
    reject('text-too-large', 'The archive text is larger than the format allows.');
  }
  const story = decodeText(storyBytes, 'The story');
  const storyResult = validateStory(story);
  if (!storyResult.ok) throw storyResult.error;

  // Every file in the archive must be referenced, and every reference must exist.
  const referenced = new Set<string>([MANIFEST_FILENAME, STORY_FILENAME]);
  for (const memory of manifest.memories) referenced.add(memory.path);
  for (const entry of located) {
    if (!entry.isDirectory && !referenced.has(entry.name)) {
      reject('unexpected-entry', 'The archive contains a file the manifest does not reference.');
    }
  }
  for (const memory of manifest.memories) {
    if (!byName.has(memory.path)) {
      throw new InvalidManifestError(
        [issue(memory.id, 'missing-image', 'A manifest image is missing from the archive.')],
        'A manifest image is missing from the archive.',
      );
    }
  }

  const images: ReadImage[] = [];
  for (const [index, memory] of manifest.memories.entries()) {
    const entry = byName.get(memory.path);
    if (entry === undefined) continue;

    const imageBytes = await budget.extract(bytes, entry);
    if (imageBytes.byteLength !== memory.byteSize) {
      reject('size-mismatch', 'An image does not match the size recorded in the manifest.');
    }

    const webp = validateWebp(imageBytes);
    if (!webp.ok) throw new InvalidImageError(index, webp.reason);

    const dimensions = readWebpDimensions(imageBytes, webp.value);
    if (dimensions === null) throw new InvalidImageError(index, 'bad-dimensions');
    if (dimensions.width > MAX_IMAGE_EDGE_PX || dimensions.height > MAX_IMAGE_EDGE_PX) {
      reject('image-too-large', `An image is larger than ${MAX_IMAGE_EDGE_PX} pixels on a side.`);
    }

    images.push({
      id: memory.id,
      path: memory.path,
      caption: memory.caption,
      pinned: memory.pinned === true,
      bytes: imageBytes,
      byteSize: imageBytes.byteLength,
      width: dimensions.width,
      height: dimensions.height,
    });
  }

  return { manifest, story, images, archiveByteSize: bytes.byteLength };
}

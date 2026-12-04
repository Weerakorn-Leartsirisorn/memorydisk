import { describe, expect, it } from 'vitest';
import { IMAGE_FIXTURE_HEADERS, imageFixture } from '../../tests/fixtures/images';
import { decodeImageFile, detectImageSignature } from './imageDecoder';

async function headerOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, 16).arrayBuffer());
}

describe('image signatures and adapter preflight', () => {
  it('recognizes the synthetic JPEG, PNG, and WebP fixtures', async () => {
    const jpeg = imageFixture('jpeg');
    const png = imageFixture('png');
    const webp = imageFixture('webp');

    expect(detectImageSignature(await headerOf(jpeg))).toBe('jpeg');
    expect(detectImageSignature(await headerOf(png))).toBe('png');
    expect(detectImageSignature(await headerOf(webp))).toBe('webp');
  });

  it('rejects GIF signatures and unknown bytes', () => {
    expect(detectImageSignature(IMAGE_FIXTURE_HEADERS.gif)).toBeNull();
    expect(detectImageSignature(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it('rejects unsupported bytes before attempting a browser decode', async () => {
    const gifBytes = new File([new Uint8Array(IMAGE_FIXTURE_HEADERS.gif)], 'fake.jpg', {
      type: 'image/jpeg',
    });
    await expect(decodeImageFile(gifBytes)).rejects.toThrow(/not a supported JPEG, PNG, or WebP/);
  });

  it('rejects a file whose declared type is GIF even if its name looks supported', async () => {
    const gif = new File([new Uint8Array(IMAGE_FIXTURE_HEADERS.gif)], 'photo.jpg', {
      type: 'image/gif',
    });
    await expect(decodeImageFile(gif)).rejects.toThrow(/Only JPEG, PNG, and WebP/);
  });
});

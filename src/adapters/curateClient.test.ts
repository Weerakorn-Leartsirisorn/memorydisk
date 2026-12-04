import { describe, expect, it, vi } from 'vitest';
import { TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import { buildCurationRequest } from '../core/curation';
import { CURATE_ENDPOINT, fetchCurationStatus, requestCuration } from './curateClient';

/** Transport is a local fetch stub (TEST FIXTURE ONLY); no network is used. */

const request = buildCurationRequest(
  [{ thumbId: 'img-01', memoryId: 'memory-a', caption: '', bytes: TINY_WEBP_BYTES, width: 1, height: 1 }],
  { title: 'Summer', description: '' },
  true,
);

function reply(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

const SUGGESTIONS = {
  selection: [{ id: 'img-01', keep: true, reason: 'Nice.' }],
  similarGroups: [],
  captions: [],
  story: 'Story.',
};

describe('curate client', () => {
  it('probes status with a data-free body', async () => {
    const fetchImpl = reply(200, { ok: true, kind: 'status', enabled: false });
    const result = await fetchCurationStatus({ fetchImpl });
    expect(result).toEqual({ ok: true, value: { enabled: false } });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!;
    expect(url).toBe(CURATE_ENDPOINT);
    expect(init?.body).toBe('{"kind":"status"}');
  });

  it('treats a host without the function as disabled', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>', { status: 404 })) as unknown as typeof fetch;
    const result = await fetchCurationStatus({ fetchImpl });
    expect(result.ok === false && result.error.kind).toBe('disabled');
  });

  it('returns validated suggestions', async () => {
    const fetchImpl = reply(200, { ok: true, kind: 'suggestions', model: 'm', suggestions: SUGGESTIONS });
    const result = await requestCuration(request, { fetchImpl });
    expect(result.ok && result.value.suggestions.story).toBe('Story.');
  });

  it('rejects suggestions with ids that were not sent', async () => {
    const fetchImpl = reply(200, {
      ok: true,
      kind: 'suggestions',
      model: 'm',
      suggestions: { ...SUGGESTIONS, captions: [{ id: 'img-02', caption: 'x' }] },
    });
    const result = await requestCuration(request, { fetchImpl });
    expect(result.ok === false && result.error.kind).toBe('invalid-ai-response');
  });

  it('surfaces typed server errors including retry-after', async () => {
    const fetchImpl = reply(429, {
      ok: false,
      error: { kind: 'rate-limited', message: 'Too many.', retryAfterSeconds: 30 },
    });
    const result = await requestCuration(request, { fetchImpl });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'rate-limited', message: 'Too many.', retryAfterSeconds: 30 },
    });
  });

  it('distinguishes network failure, user cancel and client timeout', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect((await requestCuration(request, { fetchImpl: failing })).ok).toBe(false);
    const network = await requestCuration(request, { fetchImpl: failing });
    expect(network.ok === false && network.error.kind).toBe('network');

    const hanging = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ) as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = requestCuration(request, { fetchImpl: hanging, signal: controller.signal });
    controller.abort();
    const canceled = await pending;
    expect(canceled.ok === false && canceled.error.kind).toBe('canceled');

    const timedOut = await requestCuration(request, { fetchImpl: hanging, timeoutMs: 10 });
    expect(timedOut.ok === false && timedOut.error.kind).toBe('client-timeout');
  });
});

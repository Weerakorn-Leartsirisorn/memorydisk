// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  createCurateHandler,
  createRateLimiter,
  DEFAULT_OPENROUTER_MODEL,
  OPENROUTER_ENDPOINT,
  parseRetryAfter,
  type CurateDependencies,
  type CurateLogEntry,
} from '../../api/curate';
import { AI_REQUEST_MAX_BYTES, bytesToBase64 } from '../../src/core/curation';
import { TINY_WEBP_BYTES } from '../fixtures/webp';

/**
 * Server handler tests. The upstream OpenRouter API is replaced with a
 * local fetch stub (TEST FIXTURE ONLY); no real network call is made.
 */

const KEY = 'sk-or-test-secret-key';
const TINY_B64 = bytesToBase64(TINY_WEBP_BYTES);
const SECRET_NOTE = 'Private note about grandma';

function body(extra: Record<string, unknown> = {}) {
  return {
    kind: 'curate',
    version: 1,
    language: 'en',
    title: 'Summer',
    notes: SECRET_NOTE,
    images: [
      { id: 'img-01', mimeType: 'image/webp', width: 1, height: 1, dataBase64: TINY_B64, caption: 'Beach' },
      { id: 'img-02', mimeType: 'image/webp', width: 1, height: 1, dataBase64: TINY_B64 },
    ],
    ...extra,
  };
}

const VALID_SUGGESTIONS = {
  selection: [
    { id: 'img-01', keep: true, reason: 'Clear.' },
    { id: 'img-02', keep: false, reason: 'Duplicate.' },
  ],
  similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Same scene.' }],
  captions: [{ id: 'img-01', caption: 'Beach day.' }],
  story: 'A day at the beach.',
};

function upstreamOk(content: unknown, extra: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      model: 'google/gemini-3.1-flash-lite-20260507',
      choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }],
      ...extra,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function setup(
  upstream: (url: string, init: RequestInit) => Promise<Response> = async () => upstreamOk(VALID_SUGGESTIONS),
  overrides: Partial<CurateDependencies> = {},
) {
  const logs: CurateLogEntry[] = [];
  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    upstream(String(input), init ?? {}),
  );
  const consoleSpies = [
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
    vi.spyOn(console, 'info').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
  ];
  const handler = createCurateHandler({
    env: () => ({ OPENROUTER_API_KEY: KEY }),
    fetch: fetchStub as unknown as typeof fetch,
    log: (entry) => logs.push(entry),
    now: () => 1_000_000,
    ...overrides,
  });
  return { handler, fetchStub, logs, consoleSpies };
}

function post(payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://memorydisk.example/api/curate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

async function json(response: Response): Promise<any> {
  return response.json();
}

describe('/api/curate handler', () => {
  it('reports disabled without a key and never calls upstream', async () => {
    const { handler, fetchStub } = setup(undefined, { env: () => ({}) });
    const status = await handler(post({ kind: 'status' }));
    expect(await json(status)).toEqual({ ok: true, kind: 'status', enabled: false });
    const response = await handler(post(body()));
    expect(response.status).toBe(503);
    expect((await json(response)).error.kind).toBe('disabled');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('reports enabled status with a key without calling upstream', async () => {
    const { handler, fetchStub } = setup();
    expect(await json(await handler(post({ kind: 'status' })))).toEqual({
      ok: true,
      kind: 'status',
      enabled: true,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('rejects wrong method, content type, origin, body size and invalid schema', async () => {
    const { handler, fetchStub } = setup();
    const get = await handler(new Request('https://memorydisk.example/api/curate'));
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect((await json(get)).error.kind).toBe('method-not-allowed');

    const text = await handler(post(body(), { 'content-type': 'text/plain' }));
    expect(text.status).toBe(415);

    const cross = await handler(post(body(), { origin: 'https://evil.example' }));
    expect(cross.status).toBe(403);
    expect((await json(cross)).error.kind).toBe('forbidden-origin');

    const sameOrigin = await handler(post({ kind: 'status' }, { origin: 'https://memorydisk.example' }));
    expect(sameOrigin.status).toBe(200);

    const huge = await handler(post('x'.repeat(AI_REQUEST_MAX_BYTES + 10)));
    expect(huge.status).toBe(413);
    expect((await json(huge)).error.kind).toBe('payload-too-large');

    expect((await handler(post('{not json'))).status).toBe(400);
    expect((await handler(post(body({ extra: true })))).status).toBe(400);
    const badImage = body({
      images: [{ id: 'img-01', mimeType: 'image/webp', width: 9, height: 9, dataBase64: TINY_B64 }],
    });
    const badImageResponse = await handler(post(badImage));
    expect(badImageResponse.status).toBe(400);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends strict privacy provider settings and structured output to OpenRouter', async () => {
    const { handler, fetchStub } = setup();
    const response = await handler(post(body()));
    expect(response.status).toBe(200);
    const result = await json(response);
    expect(result.ok).toBe(true);
    expect(result.model).toBe('google/gemini-3.1-flash-lite-20260507');
    expect(result.suggestions.selection).toHaveLength(2);

    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0]!;
    expect(String(url)).toBe(OPENROUTER_ENDPOINT);
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const sent = JSON.parse(String(init!.body));
    expect(sent.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(sent.provider).toEqual({ data_collection: 'deny', zdr: true, require_parameters: true });
    expect(sent.response_format.type).toBe('json_schema');
    expect(sent.response_format.json_schema.strict).toBe(true);
    expect(sent.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(sent.messages[0].content).toMatch(/Do not invent people, names, dates, locations or events/);
    expect(sent.messages[0].content).toMatch(/Only reference the image IDs/);
    const imageParts = sent.messages[1].content.filter((part: { type: string }) => part.type === 'image_url');
    expect(imageParts).toHaveLength(2);
  });

  it('uses OPENROUTER_MODEL when configured', async () => {
    const { handler, fetchStub } = setup(undefined, {
      env: () => ({ OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: 'google/gemini-3.5-flash-lite' }),
    });
    await handler(post(body()));
    expect(JSON.parse(String(fetchStub.mock.calls[0]![1]!.body)).model).toBe('google/gemini-3.5-flash-lite');
  });

  it('maps a missing compatible private provider to a typed error without weakening settings', async () => {
    const { handler, fetchStub } = setup(async () =>
      new Response(JSON.stringify({ error: { code: 404, message: 'No endpoints found matching your data policy' } }), {
        status: 404,
      }),
    );
    const response = await handler(post(body()));
    expect(response.status).toBe(502);
    expect((await json(response)).error.kind).toBe('no-compatible-provider');
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it('maps 429 with retry-after, 402, 5xx, network failure and timeout', async () => {
    const limited = setup(async () => new Response('{}', { status: 429, headers: { 'retry-after': '17' } }));
    const r429 = await limited.handler(post(body()));
    expect(r429.status).toBe(429);
    expect(r429.headers.get('retry-after')).toBe('17');
    expect((await json(r429)).error).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 17 });

    const credits = setup(async () => new Response('{}', { status: 402 }));
    expect((await json(await credits.handler(post(body())))).error.kind).toBe('quota-exceeded');

    const outage = setup(async () => new Response('bad gateway', { status: 503 }));
    const r503 = await outage.handler(post(body()));
    expect(r503.status).toBe(502);
    expect((await json(r503)).error.kind).toBe('upstream-error');

    const network = setup(async () => {
      throw new TypeError('fetch failed');
    });
    expect((await json(await network.handler(post(body())))).error.kind).toBe('upstream-error');

    const slow = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      { upstreamTimeoutMs: 20 },
    );
    const timeout = await slow.handler(post(body()));
    expect(timeout.status).toBe(504);
    expect((await json(timeout)).error.kind).toBe('timeout');
  });

  it('rejects invalid model JSON, unknown ids and truncated output', async () => {
    for (const upstream of [
      upstreamOk('not json at all'),
      upstreamOk({ ...VALID_SUGGESTIONS, captions: [{ id: 'img-99', caption: 'x' }] }),
      upstreamOk({ ...VALID_SUGGESTIONS, extra: 'field' }),
      new Response(JSON.stringify({ choices: [{ message: { content: '{"selection":' }, finish_reason: 'length' }] })),
    ]) {
      const { handler } = setup(async () => upstream);
      const response = await handler(post(body()));
      expect(response.status).toBe(502);
      expect((await json(response)).error.kind).toBe('invalid-ai-response');
    }
  });

  it('rate limits per client (best-effort, in memory)', async () => {
    const { handler, fetchStub } = setup(undefined, {
      rateLimiter: createRateLimiter({ windowMs: 60_000, maxPerKey: 2, maxGlobal: 100 }),
    });
    expect((await handler(post(body()))).status).toBe(200);
    expect((await handler(post(body()))).status).toBe(200);
    const third = await handler(post(body()));
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
    const other = await handler(post(body(), { 'x-forwarded-for': '198.51.100.9' }));
    expect(other.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(3);
  });

  it('logs only status codes and error kinds, never content or secrets', async () => {
    const { handler, logs, consoleSpies } = setup(async () => upstreamOk({ ...VALID_SUGGESTIONS, story: 'MODEL-OUTPUT-SECRET' }));
    await handler(post(body()));
    await handler(post(body({ extra: 1 })));
    const failing = setup(async () => new Response(JSON.stringify({ error: { message: SECRET_NOTE } }), { status: 500 }));
    await failing.handler(post(body()));
    const all = [...logs, ...failing.logs];
    for (const entry of all) expect(Object.keys(entry).sort()).toEqual(['kind', 'status']);
    const text = JSON.stringify(all);
    for (const secret of [KEY, SECRET_NOTE, TINY_B64, 'MODEL-OUTPUT-SECRET', 'Beach']) {
      expect(text).not.toContain(secret);
    }
    for (const spy of [...consoleSpies, ...failing.consoleSpies]) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('default logger prints only status and kind', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const handler = createCurateHandler({ env: () => ({}) });
    await handler(post(body()));
    expect(info).toHaveBeenCalledWith('[curate] status=503 kind=disabled');
    info.mockRestore();
  });

  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('5', 0)).toBe(5);
    expect(parseRetryAfter(new Date(60_000).toUTCString(), 0)).toBe(60);
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    expect(parseRetryAfter('soon', 0)).toBeUndefined();
  });
});

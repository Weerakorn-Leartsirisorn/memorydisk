import {
  CurationErrorBodySchema,
  CurationStatusBodySchema,
  CurationSuccessBodySchema,
  parseCurationSuggestions,
  type CurationErrorKind,
  type CurationRequest,
  type CurationSuggestions,
} from '../core/curation';

/**
 * Browser client for the server-only /api/curate endpoint. It never talks to
 * the AI provider directly and holds no secrets. Every response is validated
 * again here; model output is checked against the ids of this request.
 */

export const CURATE_ENDPOINT = '/api/curate';
export const CLIENT_TIMEOUT_MS = 45_000;

export type CurationClientErrorKind =
  | CurationErrorKind
  | 'network'
  | 'canceled'
  | 'client-timeout'
  | 'invalid-server-response';

export interface CurationClientError {
  readonly kind: CurationClientErrorKind;
  readonly message: string;
  readonly retryAfterSeconds?: number;
}

export type CurationClientResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: CurationClientError };

export interface CurationClientOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface CurationSuccess {
  readonly model: string;
  readonly suggestions: CurationSuggestions;
}

const CLIENT_MESSAGES: Record<'network' | 'canceled' | 'client-timeout' | 'invalid-server-response', string> = {
  network: 'The AI service could not be reached. Continue manually or try again.',
  canceled: 'The AI request was canceled. Nothing was applied.',
  'client-timeout': 'The AI request took too long and was stopped. Continue manually or try again.',
  'invalid-server-response': 'The server returned an unexpected response. Nothing was applied.',
};

function clientError(
  kind: keyof typeof CLIENT_MESSAGES,
): { readonly ok: false; readonly error: CurationClientError } {
  return { ok: false, error: { kind, message: CLIENT_MESSAGES[kind] } };
}

async function postJson(
  body: unknown,
  options: CurationClientOptions,
): Promise<CurationClientResult<{ status: number; json: unknown }>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? CLIENT_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (options.signal?.aborted === true) controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(CURATE_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'same-origin',
    });
    let json: unknown = null;
    try {
      json = (await response.json()) as unknown;
    } catch {
      json = null;
    }
    return { ok: true, value: { status: response.status, json } };
  } catch {
    if (timedOut) return clientError('client-timeout');
    if (options.signal?.aborted === true) return clientError('canceled');
    return clientError('network');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

function asServerError(json: unknown): CurationClientError | null {
  const parsed = CurationErrorBodySchema.safeParse(json);
  if (!parsed.success) return null;
  return parsed.data.error;
}

function fallbackForStatus(status: number): CurationClientError {
  // Hosts without the function (e.g. static preview) answer 404/405 with HTML.
  if (status === 404) {
    return { kind: 'disabled', message: 'AI suggestions are not available on this host. Continue manually.' };
  }
  return { kind: 'invalid-server-response', message: CLIENT_MESSAGES['invalid-server-response'] };
}

/** Data-free probe: sends only {"kind":"status"}; no images or text. */
export async function fetchCurationStatus(
  options: CurationClientOptions = {},
): Promise<CurationClientResult<{ enabled: boolean }>> {
  const result = await postJson({ kind: 'status' }, options);
  if (!result.ok) return result;
  const status = CurationStatusBodySchema.safeParse(result.value.json);
  if (status.success) return { ok: true, value: { enabled: status.data.enabled } };
  const error = asServerError(result.value.json);
  return { ok: false, error: error ?? fallbackForStatus(result.value.status) };
}

/** Sends the exact approved request and validates the reply. */
export async function requestCuration(
  request: CurationRequest,
  options: CurationClientOptions = {},
): Promise<CurationClientResult<CurationSuccess>> {
  const result = await postJson(request, options);
  if (!result.ok) return result;
  const error = asServerError(result.value.json);
  if (error !== null) return { ok: false, error };
  const success = CurationSuccessBodySchema.safeParse(result.value.json);
  if (!success.success || result.value.status !== 200) {
    return { ok: false, error: fallbackForStatus(result.value.status) };
  }
  const suggestions = parseCurationSuggestions(
    success.data.suggestions,
    request.images.map((image) => image.id),
  );
  if (!suggestions.ok) {
    return { ok: false, error: { kind: 'invalid-ai-response', message: suggestions.message } };
  }
  return { ok: true, value: { model: success.data.model, suggestions: suggestions.value } };
}

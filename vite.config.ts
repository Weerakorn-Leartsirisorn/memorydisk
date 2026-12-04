import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { createCurateHandler } from './api/curate.js';
import { AI_REQUEST_MAX_BYTES } from './src/core/curation.js';

/**
 * Dev-only bridge so `npm run dev` serves POST /api/curate with the same
 * server handler Vercel uses. Server env (OPENROUTER_*) is read from the
 * process or an untracked .env file and never reaches the client bundle:
 * only VITE_-prefixed variables are exposed to client code, and none are used.
 */
function curateDevApi(): Plugin {
  return {
    name: 'memorydisk-curate-dev-api',
    apply: 'serve',
    configureServer(server) {
      const fileEnv = loadEnv(server.config.mode, process.cwd(), 'OPENROUTER_');
      const handler = createCurateHandler({
        env: () => ({
          OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? fileEnv.OPENROUTER_API_KEY,
          OPENROUTER_MODEL: process.env.OPENROUTER_MODEL ?? fileEnv.OPENROUTER_MODEL,
        }),
      });
      server.middlewares.use('/api/curate', (req: IncomingMessage, res: ServerResponse) => {
        void bridge(req, res, handler);
      });
    },
  };
}

async function bridge(
  req: IncomingMessage,
  res: ServerResponse,
  handler: (request: Request) => Promise<Response>,
): Promise<void> {
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      total += chunk.byteLength;
      // Keep at most cap + 1 bytes so the handler can still answer 413.
      if (total <= AI_REQUEST_MAX_BYTES + 1) chunks.push(chunk);
    }
    const headers = new Headers();
    for (const name of ['content-type', 'origin']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    headers.set('x-forwarded-for', req.socket.remoteAddress ?? 'local');
    const method = req.method ?? 'GET';
    const body = method === 'GET' || method === 'HEAD' ? undefined : new Uint8Array(Buffer.concat(chunks));
    const request = new Request(`http://${req.headers.host ?? 'localhost'}/api/curate`, {
      method,
      headers,
      body,
    });
    const response = await handler(request);
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: { kind: 'upstream-error', message: 'Dev API bridge failed.' } }));
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), curateDevApi()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    css: false,
  },
});

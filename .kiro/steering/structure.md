---
inclusion: always
---
# Project organization

- `src/app/`: shell, routing or workflow state.
- `src/features/disk/`, `importer/`, `curator/`, `writer/`, `viewer/`: feature UI.
- `src/components/`: accessible shared controls and retro chrome.
- `src/core/`: pure format, schema, budget, compression orchestration and archive functions; no React imports.
- `src/adapters/`: browser image encoder, local database, AI client.
- `src/store/`: Zustand UI/workflow state; do not store binary blobs as JSON.
- `api/curate.ts`: server-only OpenRouter adapter and endpoint (Vercel function; served in `npm run dev` by a Vite dev middleware). Shared request/response schemas live in `src/core/curation.ts`.
- `tests/`: integration, fixtures and e2e; synthetic or properly licensed samples only.
- `.kiro/specs/memorydisk-mvp/`: requirements, design, tasks.

Keep types and constants in core; dependency direction UI -> application -> core, adapters implement interfaces. Use readable names, pure helpers and typed error results. Include `.env.example` with variable names only, and README with setup, format, privacy and demo steps.

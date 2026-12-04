---
inclusion: always
---
# Engineering constraints

Proposed stack: React, TypeScript strict, Vite, Tailwind, Framer Motion (only when needed), Zustand, Dexie/IndexedDB, Canvas/WebP, JSZip for writing ZIP, Zod, Vitest, fast-check, Playwright. Vercel static frontend and optional serverless `/api/curate` endpoint with an OpenRouter adapter (native fetch, no SDK; default model `google/gemini-3.1-flash-lite`, override with server env `OPENROUTER_MODEL`; provider routing pinned to `data_collection: "deny"`, `zdr: true`, `require_parameters: true` and never relaxed as a fallback). Use compatible package versions and a lockfile. Keep provider model configurable; no key in VITE_ variables or client code. No AI service dependency in disk engine.

Exact cap: MAX_DISK_BYTES = 1_474_560. Actual final Blob.size including ZIP headers, metadata and story is authoritative. Never export an oversized blob; no silent omission or excessive degradation. Reserve estimated space during planning but measure final output. Export uses valid ZIP with `.memorydisk` extension and v1 manifest. Images encoded separately; use STORE for already compressed images. No original image upload without separate consent (MVP sends only selected thumbnails and permitted notes). Strip EXIF by re-encoding. No sensitive data in logs. Keep AI output untrusted, validated, editable and non-executable. Apply endpoint payload, timeout, rate and spending limits before public deployment; disable AI when unavailable.

Treat archives as untrusted. Import cap before reading. Preflight ZIP directory: reject encryption, ZIP64, unsupported methods, traversal, duplicate or unexpected entries, excessive counts or declared expanded sizes. Use bounded streaming decompression (e.g. fflate) with output limits rather than relying only on ZIP metadata or JSZip full inflation. Reject malformed entries; validate image bytes and dimensions before rendering; render story as plain text or sanitized markdown. No remote URLs from imported files. Commit only after validation succeeds. No API calls for viewing/importing a disk.

Tests: exact byte boundary, archive round-trip, malformed ZIP/schema, over-budget refusal, AI failure, consent, original preservation, mobile and keyboard navigation. No fabricated progress, test results or AI output. Never gitignore `.kiro`.

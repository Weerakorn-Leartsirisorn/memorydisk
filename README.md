# MemoryDisk

**Make memories worth saving.**

MemoryDisk turns a photo collection into a small, portable `.memorydisk` file with a hard size limit of exactly **1,474,560 bytes**, the real capacity of a 3.5-inch floppy disk. You choose which memories fit, write them to a virtual disk, and keep or share a single file that opens again with no account and no AI.

Built for **Kiroween 2026, Resurrection category**: the 1.44 MB floppy disk, resurrected as a memory capsule. It is not a FAT12 disk image, a cloud drive or an OS emulator. The point is deliberate selection, not unlimited storage.

Live demo: `[DEPLOYED URL - owner to fill]`

## Screenshots

All screenshots use synthetic images only.

| Library | Create | Import |
| --- | --- | --- |
| ![Library, desktop](docs/screenshots/desktop-1-library-empty.png) | ![Create disk, desktop](docs/screenshots/desktop-2-create.png) | ![Import, desktop](docs/screenshots/desktop-3-import.png) |

| Writer (running) | Writer (ready) | Viewer |
| --- | --- | --- |
| ![Writer running, desktop](docs/screenshots/desktop-5-writer-running.png) | ![Writer ready, desktop](docs/screenshots/desktop-6-writer-ready.png) | ![Viewer, desktop](docs/screenshots/desktop-9-viewer.png) |

| AI consent preview | AI review | Mobile library |
| --- | --- | --- |
| ![AI consent, desktop](docs/screenshots/desktop-11-ai-consent.png) | ![AI review, desktop](docs/screenshots/desktop-12-ai-review.png) | ![Library, mobile](docs/screenshots/mobile-8-library-with-disk.png) |

More captures (tablet, mobile and every workflow step) are in [`docs/screenshots`](docs/screenshots).

## Problem and motivation

Phones hold thousands of photos that nobody revisits. A floppy disk forces a different habit: pick the few memories that matter, write a short story, and seal them. A strict, honest byte budget makes that choice tangible.

## Features

- Create a named, colored disk with notes. No login.
- Import JPEG, PNG or WebP files locally. Up to 50 images, 20 MiB each, 100 MiB total, 24 megapixels per image. Invalid files are reported without discarding valid ones. Originals are never modified.
- Select, reorder, caption and pin photos. Pinned photos are never dropped automatically.
- Adaptive WebP compression with a bounded quality and size ladder. Every pass is packaged and the real ZIP `Blob.size` is measured. Exports over the cap are refused.
- Library stored in IndexedDB, plus `.memorydisk` export and import.
- Viewer for photos and story, with safe rendering (no imported HTML).
- Optional AI curation with an explicit consent preview and human review. The manual path always works.
- Keyboard navigation, responsive layouts (checked at 375, 768 and 1280 px), reduced-motion support. Sound is not included.

## The 1,474,560-byte limit

`1.44 MB` is the historical label on the floppy. The real capacity is 80 tracks x 2 sides x 18 sectors x 512 bytes = **1,474,560 bytes** (1.40625 MiB). MemoryDisk enforces that exact number (`MAX_DISK_BYTES` in `src/core/constants.ts`) against the final archive `Blob.size`, including ZIP overhead, manifest and story. Draft sizes are labeled as estimates. The UI shows exact bytes and the percentage used. Boundary tests cover 1,474,559, 1,474,560 and 1,474,561 bytes.

## Architecture

```
Browser UI (React) -> workflow store (zustand) -> pure core (src/core) -> adapters (src/adapters)
                                                      |                   canvas WebP encoder, JSZip,
                                                      |                   IndexedDB, bounded ZIP reader
                                                      +-> optional, consented POST /api/curate (Vercel function)
                                                              -> OpenRouter
```

- `src/core`: constants, manifest schema (Zod), writer, reader, importer, compression ladder, AI request and response schemas. No React, no network, no secrets.
- `src/adapters`: browser APIs (image decoding, WebP encoding, downloads, IndexedDB library, AI client).
- `src/features`, `src/components`, `src/app`: screens and UI shell.
- `api/curate.ts`: the only server code. It uses a Web-standard `fetch` handler. `npm run dev` serves the same handler through a Vite dev middleware.

## `.memorydisk` v1 file format

A `.memorydisk` file is a ZIP archive that contains exactly:

```
manifest.json
story.md
images/001.webp, images/002.webp, ...
```

`manifest.json` (strict schema in `src/core/manifest.ts`, unknown fields rejected):

```json
{
  "formatVersion": 1,
  "id": "disk-001",
  "title": "Summer 2026",
  "description": "A summer worth remembering.",
  "color": "#A58CDA",
  "capacityBytes": 1474560,
  "createdAt": "2026-11-30T00:00:00Z",
  "storyPath": "story.md",
  "memories": [
    { "id": "001", "path": "images/001.webp", "caption": "Our first day at the beach.", "byteSize": 82450 }
  ]
}
```

- `memories[]` order is display order. Optional `pinned: boolean` per memory.
- Limits: title 1 to 80 characters, description 1000, caption 500, story 8000. Manifest plus story must fit in 128 KiB of UTF-8. Images are WebP with a longest edge of at most 1280 px. Ids and paths are generated and match strict patterns.
- Import is defensive: rejects files over the cap, more than 53 entries, path traversal, duplicate entries, encryption, ZIP64, multi-disk and unsupported compression. Extraction is bounded (4 MiB total expanded, per-entry counters, CRC check) and the manifest and image signatures are validated before anything is saved or shown.
- Archives are **not encrypted**. Anyone who has the file can read it.

## AI consent and privacy

AI is optional and disabled unless the server has a key. Manual selection, captions, story and writing never depend on it.

- Nothing is sent until you prepare a request and approve it in a consent preview that shows exactly what will be sent. Declining makes no network request.
- At most 20 selected photos are sent as WebP thumbnails re-encoded in your browser (at most 512 px and 80 KiB each, metadata stripped) under ids `img-01` to `img-20`, plus title, notes and captions. You can untick "Include text". Originals, file names, your story and unselected photos are never sent.
- The server calls OpenRouter with `provider: { data_collection: "deny", zdr: true, require_parameters: true }` and never relaxes it. If no provider qualifies, you get a clear error and stay in manual mode. Providers still process the request under their own terms.
- The server stores nothing and logs only status codes and error kinds.
- Suggestions can be wrong. Responses are strictly validated against the ids sent, nothing is applied automatically, you accept, edit or reject each item, pinned photos are protected, and your notes are never overwritten.
- Abuse limits: JSON POST only, 3 MiB body cap, same-origin check, 30 s upstream timeout. The in-memory rate limit (5 per IP, 60 per instance per 10 minutes) is best-effort because serverless instances do not share memory. Set a credit limit on the OpenRouter key as the real spending cap.

## Local development

Requires Node.js `^20.19.0 || >=22.12.0` and npm.

```
npm install
npm run dev          # Vite dev server, includes /api/curate
npm run typecheck    # tsc --noEmit (strict)
npm test             # vitest run (unit, property and integration)
npm run test:e2e     # Playwright, Chromium
npm run build        # typecheck, then production build into dist/
npm run preview      # static preview (AI shows as unavailable)
```

### Environment variables

Server-only. Copy `.env.example` to `.env` (untracked). Never use a `VITE_` prefix.

| Name | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | Enables AI. When empty or missing, AI is disabled. |
| `OPENROUTER_MODEL` | Optional. Defaults to `google/gemini-3.1-flash-lite`. |

### Deploying to Vercel

The project is a Vite app with one function in `api/`; Vercel's Vite preset needs no `vercel.json`. Set the two variables above in the project's environment settings only if you want AI enabled, and set a credit limit on the OpenRouter key first.

## Test results

Verified on 2026-12-05:

| Check | Result |
| --- | --- |
| `npm run typecheck` | clean |
| `npm test` | 23 files, 224 tests passed |
| `npm run test:e2e` | 18 passed (Chromium, 43 s) |
| `npm run build` | succeeds; JS 513.62 kB (153.16 kB gzip), CSS 19.97 kB |

A live OpenRouter smoke test with synthetic images passed against `google/gemini-3.1-flash-lite` during development. Automated tests use mocked AI responses that are labeled as fixtures, not model output. A production smoke test of the deployed URL is not yet recorded.

Synthetic test images live in `tests/fixtures` and are generated for this project (MIT, same as the code).

## How Kiro was used

The project was built spec-first in Kiro. Everything is committed in [`.kiro`](.kiro):

- `.kiro/steering/product.md`, `structure.md`, `tech.md`: always-on product, layout and technology rules (scope, the exact byte cap, privacy, no FAT12 claims).
- `.kiro/specs/memorydisk-mvp/requirements.md` (R1 to R6), `design.md` (data model, writing algorithm, import security, AI contract) and `tasks.md` (eight ordered tasks).
- Tasks were executed one at a time with their verification steps. Property-based tests (fast-check) cover the byte-size invariant, order preservation, oversized-archive refusal and writer-to-reader round-trips.

## Known limitations

- Browser storage is best-effort and can be cleared. Export a `.memorydisk` file as backup. MemoryDisk makes no claim of archival permanence.
- Compression quality is not guaranteed. Preview the result before saving. If a selection cannot fit, you are asked to remove items; nothing is dropped silently.
- WebP encoding relies on browser support. E2E tests run in Chromium only.
- The AI rate limit is per serverless instance. The main bundle is a single 514 kB chunk (not split).
- Archives are unencrypted. The hosted app is not promised to work offline; an exported file opens without any network-dependent AI.

## License

[MIT](LICENSE), copyright 2026 Weerakorn Leartsirisorn.

# MemoryDisk — Kiro starter specification

Kiroween 2026 / Resurrection. Retro Desktop + Y2K Nostalgia.
This is a specification pack, not an implemented application or a Kiro-generated project.

## Start
1. Extract this archive into an empty project directory (or merge carefully into your existing repo). Keep `.kiro` at the workspace root.
2. Open the directory in Kiro IDE. Inspect the steering and feature spec. If the UI does not recognize the imported spec, create a feature spec and ask Kiro to use the supplied files as input rather than discarding them.
3. Paste `START-HERE.md` into Kiro chat and begin task 1 only.
4. Run each task's tests before moving on. Commit `.kiro` with the source; never commit credentials or personal photos.

Docs: https://kiro.dev/docs/specs/ and https://kiro.dev/docs/steering/

## Development setup (added in Task 1)
Requires Node.js `^20.19.0 || >=22.12.0` and npm.

```
npm install        # install dependencies (lockfile: package-lock.json)
npm run dev        # start the Vite dev server
npm run typecheck  # tsc --noEmit (strict)
npm test           # vitest run (jsdom + Testing Library)
npm run build      # typecheck, then production build into dist/
npm run preview    # serve the production build locally
```

Current state: UI shell only (library empty state, create-disk form producing a session-only draft, and placeholder screens for later workflow steps). Importing, writing, the `.memorydisk` format, persistence, the viewer and AI curation are not implemented yet.

Capacity is exactly 1,474,560 bytes (`MAX_DISK_BYTES` in `src/core/constants.ts`). "1.44 MB" is the historical floppy label. Browser storage is best-effort, so export a disk file for backup.

### Optional AI suggestions (OpenRouter)

AI review is optional. Manual selection, captions, story and writing always work without it, and AI is disabled unless the server has a key.

Setup:

1. Copy `.env.example` to `.env` (untracked) and set `OPENROUTER_API_KEY`. `OPENROUTER_MODEL` defaults to `google/gemini-3.1-flash-lite`.
2. `npm run dev` serves `POST /api/curate` locally through a Vite dev middleware that runs the same handler as the Vercel function in `api/curate.ts`. `vercel dev` also works. `npm run preview` serves only static files, so AI shows as unavailable there.
3. On Vercel, set the same variables in the project's environment settings. Set a credit limit on the OpenRouter key; that is the real spending cap.

The key is read only on the server. Never put it in a `VITE_` variable or client code.

Privacy:

- Nothing is sent until you prepare a request, review the consent preview and select "Send to AI". If you choose "Don't send", no network request is made.
- The preview shows exactly what is sent: up to 20 selected images as WebP thumbnails re-encoded on your device (at most 512 px and 80 KiB each, with EXIF and other metadata removed), identified as `img-01`..`img-20`, plus the title, notes (description) and captions. You can untick "Include text" to send no text. Original files, file names, your story and unselected photos are never sent.
- The server forwards the request to OpenRouter with `provider: { data_collection: "deny", zdr: true, require_parameters: true }`. These settings are never relaxed as a fallback. If no provider meets them, you get a "no compatible private provider" error and stay in manual mode. Providers still process the request under their own terms.
- The server does not store requests. Logs contain only status codes and error kinds, never images, text, prompts, model output or secrets.

AI caveats:

- Suggestions can be wrong. The prompt tells the model not to invent people, names, dates, locations or events and to reference only the image ids it was given. Responses are strictly validated; invalid output is rejected and nothing is applied.
- Nothing is applied automatically. You accept, edit or reject each suggestion, then apply. Pinned photos are always kept. Accepting a removal only unticks the photo, and the photo stays in the draft. Your notes are never changed, and an accepted story is appended after your own story.
- Limits: POST with JSON only, 3 MiB body cap, same-origin check, 30 s upstream timeout and 45 s client timeout with cancel. The in-memory rate limit (5 requests per IP and 60 per instance per 10 minutes) is best-effort, because serverless instances do not share memory.
- Automated tests use mocked AI responses that are labeled as test fixtures. They are not real model output.

### License
`LICENSE` is the MIT text with a placeholder copyright line (`[YEAR] [COPYRIGHT HOLDER ...]`). The owner must confirm the holder and year before publication.

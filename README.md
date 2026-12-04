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

AI configuration uses server-only variables listed in `.env.example` (`GEMINI_API_KEY`, `GEMINI_MODEL`). Do not commit real values or expose them through `VITE_` variables.

### License
`LICENSE` is the MIT text with a placeholder copyright line (`[YEAR] [COPYRIGHT HOLDER ...]`). The owner must confirm the holder and year before publication.

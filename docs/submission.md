# MemoryDisk: Devpost submission draft

Facts here come from the repository and from verification runs on 2026-12-05 (machine date). Placeholders in `[BRACKETS]` must be filled by the owner. Nothing in this file claims that deployment, a video or the Devpost submission is done.

## Links (owner to fill)

- Deployed URL: `[DEPLOYED URL - owner to fill]`
- Public repository: https://github.com/Weerakorn-Leartsirisorn/memorydisk (from git remote; confirm it is public)
- Demo video: `[VIDEO URL - owner to fill]`
- Category: Resurrection

## Title and tagline

**MemoryDisk**: Make memories worth saving.

## Inspiration

The 3.5-inch floppy held 1,474,560 bytes. That limit forced people to choose what to keep. Modern photo libraries have no such pressure, so most photos are never looked at again. MemoryDisk brings the floppy back as a memory capsule: a small, honest byte budget that makes you pick the moments that matter.

## What it does

- Create a named, colored disk, import local photos and write notes and a short story.
- Select, reorder, caption and pin photos. Pinned photos are never dropped automatically.
- Write the disk: photos are re-encoded as WebP through a bounded quality and size ladder. Each pass is packaged into a ZIP and the real `Blob.size` is measured. An archive over 1,474,560 bytes cannot be saved or exported.
- Save to the browser library (IndexedDB) and export a portable `.memorydisk` file. Import it again and view the photos and story. No account, no AI needed.
- Optional AI curation (OpenRouter): a consent preview shows exactly which thumbnails and text would be sent. Suggestions for keeping, captions and a story are validated and applied only after the user accepts them. If AI is off or fails, the manual path is unchanged.

## How we built it

React, TypeScript (strict), Vite, Tailwind, Zustand, Zod and JSZip. A pure core (`src/core`) holds the format, writer, reader, importer and compression ladder. Browser adapters handle canvas WebP encoding, IndexedDB and downloads. A single Vercel function (`api/curate.ts`) calls OpenRouter with provider routing pinned to no data collection and zero data retention. The archive reader is defensive: bounded decompression, CRC checks, strict schema and path validation. The `.memorydisk` v1 format is documented in the README.

## Challenges we ran into

- Making the limit exact. The cap applies to the final archive including ZIP headers, manifest and story, so the writer measures the real Blob after every compression pass instead of trusting estimates.
- Treating imported archives as untrusted (traversal, duplicates, oversized or lying ZIP metadata) without a heavy dependency.
- Keeping AI useful but safe: strict JSON schemas, ids constrained to those sent, no automatic changes, and a serverless endpoint whose in-memory rate limit is only best-effort.
- Keeping the retro look readable, responsive and keyboard accessible.

## Accomplishments we're proud of

- Exact 1,474,560-byte enforcement with boundary tests at 1,474,559, 1,474,560 and 1,474,561 bytes.
- Verified results: typecheck clean, 224 unit/property/integration tests passing across 23 files, 18 Chromium E2E tests passing, production build succeeding.
- A live OpenRouter smoke test with synthetic images passed (`google/gemini-3.1-flash-lite`) during development.
- Honest AI: nothing is simulated, consent is explicit, and manual mode is never blocked.

## What we learned

Spec-first work paid off most on the boundaries: the byte budget, the import security rules and the AI contract were decided in `design.md` before any code existed, and tests could target them directly. A hard limit also turns out to be a good product feature, not only a constraint.

## What's next

- Optional sound (off by default) and richer disk artwork.
- Code-split the 514 kB main bundle.
- A shared rate limiter for the AI endpoint.
- Firefox and Safari end-to-end coverage.
- Optional encryption of exported disks.

## How Kiro was used

- **Steering** (`.kiro/steering/product.md`, `structure.md`, `tech.md`, always included): product scope, the exact byte cap, privacy and security rules, and the rule that `.kiro` is never gitignored.
- **Specs** (`.kiro/specs/memorydisk-mvp/`): `requirements.md` (R1 to R6), `design.md` (data model, writing algorithm, import security, AI contract) and `tasks.md` (eight ordered tasks).
- **Task workflow**: tasks 1 to 7 were implemented one at a time, each with its verification step, from scaffold through core format, importer, compression, reader and viewer, AI, and polish. Task 8 (this submission work) is in progress.
- **Property-based testing** with fast-check for the size invariant, order preservation and archive round-trips.
- Evidence: the `.kiro` directory and the commit history in the public repository.

## Technologies used

React 19, TypeScript, Vite, Tailwind CSS, Zustand, Zod, JSZip, IndexedDB, Canvas WebP, Vercel (static site and a Node function), OpenRouter (optional), Vitest, fast-check, Playwright, Kiro.

## Demo video script (under 3 minutes)

Use only synthetic images (`tests/fixtures/synthetic-*`). Rehearse to about 2:30.

| Time | On screen | Narration |
| --- | --- | --- |
| 0:00 | Library, empty state | "The 1.44 MB floppy really held 1,474,560 bytes. MemoryDisk brings that limit back as a memory capsule." |
| 0:15 | Create disk: title, color, notes | "Create a disk. No account." |
| 0:30 | Import synthetic photos, pin one, add a caption | "Import photos locally. Originals are never touched. Pinned photos are never dropped." |
| 0:55 | Writer: run | "Writing is real work. Each pass encodes WebP, packages the ZIP and measures the actual file size." |
| 1:15 | Writer result: byte meter | "Exact bytes against 1,474,560, with percentage used. Anything over the limit is refused." |
| 1:35 | Save, export the `.memorydisk` file | "Save to the library and export one portable file." |
| 1:50 | Import the exported file, open in viewer | "Import it again. Photos, captions and story come back, validated, without any AI." |
| 2:10 | Optional: AI consent preview, then decline or send and review | "AI is optional. First you see exactly what would be sent. Nothing leaves your device until you approve, and you review every suggestion." Show this only if AI is enabled on the deployed site. |
| 2:35 | Library with the disk | "MemoryDisk: make memories worth saving." |

If AI is not enabled on the deployed site, skip the 2:10 segment and say AI is disabled there. Do not show mocked output as real.

## Rules check (Kiroween 2026)

**Time-critical:** the official deadline is **December 5, 2026, 05:00 AM Thailand time (= December 4, 2026, 2:00 PM PST)**. The owner verified this and confirmed the submission period has **not** ended. The earlier reading of "December 4, 2026, 2:00 pm PT" from the rules page, https://kiroween.devpost.com/rules, is the same instant. The remaining steps (Vercel deploy, video recording, Devpost submission) are owner-handled and must be finished before that time.

Other facts from the official rules page (as shown in search results):

- Submission Period starts October 30, 2026 (9:00 am PT). Registration Period runs October 13, 2026 to December 4, 2026 (2:00 pm PT).
- The landing page, https://kiroween.devpost.com/, says only new projects started during the Submission Period are eligible. The first commit in this repository is dated 2026-12-04, which is inside the period.
- Resurrection is a category with a $5,000 prize. Bonus prizes include Best Demo, a blog post and a social post that starts with `#KiroweenHackathon26`.

### Requirements confirmed by the official rules, with status for this repo

| Requirement | Status |
| --- | --- |
| Public GitHub repository | Owner TODO (unverified): push and confirm it is public. Remote is listed under Links. |
| Open-source license | LICENSE file present (MIT). Owner to confirm the copyright holder name. |
| `.kiro` directory at the repository root, not gitignored | `.kiro` is tracked at the repository root. Owner to confirm it appears on the pushed public repo. |
| Functional application URL | Owner TODO (unverified): `[DEPLOYED URL]` is not deployed yet. |
| Public YouTube demo video under three minutes | Owner TODO (unverified): `[VIDEO URL]` is not recorded or uploaded yet. Script is above. |
| Project description | Drafted in this file. |
| Kiro usage write-up | Drafted in this file ("How Kiro was used"). |
| Devpost submission | Owner TODO (unverified). |

Still to confirm on the rules page: required Devpost form fields, team and eligibility rules.

## Submission checklist (owner)

Deadline: December 5, 2026, 05:00 AM Thailand time (December 4, 2026, 2:00 PM PST). Not yet passed.

- [ ] Push the working tree to the public GitHub repository (README, `docs/`, `.kiro`, LICENSE) and confirm it is public.
- [ ] Confirm the LICENSE copyright holder and year.
- [ ] Deploy on Vercel from the public repo and open the production URL in a clean browser profile. Fill `[DEPLOYED URL]`.
- [ ] Set a credit limit on the OpenRouter key before enabling `OPENROUTER_API_KEY` on Vercel; otherwise leave AI disabled.
- [ ] Record the demo video (under three minutes) and upload it publicly to YouTube. Fill `[VIDEO URL]`.
- [ ] Fill in the Devpost form using this file and submit before the deadline.

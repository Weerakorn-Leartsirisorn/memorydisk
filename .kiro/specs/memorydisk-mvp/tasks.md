# Implementation plan

Execute in order; do not mark complete without evidence. Tasks reference requirements R1–R6. Cut optional motion/sound before cutting core quality.

- [x] 1. Scaffold workspace and UI shell (R1, R6)
  - Initialize Vite React TypeScript, compatible dependencies, scripts, strict typing, gitignore (not `.kiro`), `.env.example`, MIT license with owner/year confirmed by user before publication. Create accessible responsive desktop shell with design tokens, library empty state, basic workflow navigation. No fake disk data unless explicitly labeled demo.
  - Verify dev server, typecheck, unit test smoke and production build.
- [x] 2. Implement core format and exact byte guard (R4, R5)
  - Add constants, strict v1 manifest schema, writer using JSZip, final Blob size assertion, typed errors and synthetic fixtures.
  - Unit/property tests for 1,474,559 / 1,474,560 / 1,474,561 bytes, UTF-8 overhead, actual archive size and schema rejection.
- [x] 3. Implement local importer and draft editing (R1, R2)
  - File validation, previews, limits, manual selection, pin/order/caption, cleanup and cancellation. No mutation of originals.
  - Test invalid file and mixed batch, selected/pinned preservation, keyboard controls.
- [x] 4. Implement compression engine and writer UI (R4)
  - Browser encoder, bounded quality ladder, packaging each pass, real stage feedback, preview, explicit over-budget error, export guard.
  - Test actual image encode and archive output, cancellation, large input and over-budget refusal. Manual selection -> download must work now.
- [x] 5. Implement safe archive reader, library persistence and viewer (R1, R5)
  - Bounded ZIP extraction, strict validation, atomic IndexedDB save, safe story/images, import/export, collision handling and storage failure.
  - Test round-trip using actual exported file, malicious paths, duplicate entries, decompression limits, invalid schema, reload and offline viewer while app loaded.
- [x] 6. Implement optional AI adapter and consent/review (R3)
  - Server-only OpenRouter adapter, strict request/response, consent preview, editable recommendations/story, timeout and abuse limits, manual fallback. Disable public AI until key and protection configured.
  - Test consent/no-network path, invalid AI response, pinned selection, outage fallback; run real smoke test with approved non-sensitive data if key available.
- [x] 7. Polish and verify (R6)
  - Retro/Y2K disk artwork, responsive shell, writer transitions, actual byte meter, keyboard and reduced motion. Add optional sound only if time remains. Run full unit/property/integration/e2e tests, typecheck and build; document actual results.
- [-] 8. Deploy and prepare hackathon submission (R6)
  - Configure Vercel, smoke test public URL in clean browser, demo dataset with license, README setup/privacy/file format/AI caveats, capture Kiro usage evidence, keep `.kiro` in public repo, record concise demo showing real byte limit and round-trip. Confirm current official rules and deadline before submission. No credentials/personal photos in repository.

Suggested critical path: 1–5 before AI; 6 once core works; 7–8 with enough time reserved for submission. If AI cannot be enabled, disclose it rather than simulating output.

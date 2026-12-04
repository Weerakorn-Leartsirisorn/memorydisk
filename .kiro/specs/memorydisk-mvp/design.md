# Design — MemoryDisk MVP

## Architecture
Browser UI -> workflow/store -> pure disk core -> image/ZIP/storage adapters. Optional consented request -> serverless /api/curate -> configurable Gemini provider. No cloud storage of user images in MVP; provider may process/retain requests according to its terms, disclosed before consent. IndexedDB stores final archive Blob and library metadata; draft assets can be session-only. Warn before abandoning draft. Reopen parses archive, not AI. Public demo must remain functional without AI key.

## Data model
DiskDraft: id, title, description, color, createdAt, story, ordered MemoryItem[]; MemoryItem: id, original File, preview URL, caption, pinned, selected. Revoke preview URLs. SavedDisk: local id, manifest summary, archive Blob, byteSize. ManifestV1: formatVersion=1, id, title, description, color, capacityBytes=1474560, createdAt (ISO), storyPath='story.md', memories[] (id, path, caption, byteSize, optional pinned). Array order is display order. Use generated safe IDs/paths, no user-controlled paths. Example:
```json
{"formatVersion":1,"id":"disk-001","title":"Summer 2026","description":"A summer worth remembering.","color":"#A58CDA","capacityBytes":1474560,"createdAt":"2026-11-30T00:00:00Z","storyPath":"story.md","memories":[{"id":"001","path":"images/001.webp","caption":"Our first day at the beach.","byteSize":82450}]}
```
ZIP contains exactly manifest.json, story.md and referenced images under images/. Optional explicit images/ directory entry only. UTF-8 text. No external media, HTML, executable or original file paths. Text limits: title 80, description 1000, captions 500 each, story 8000 characters and total uncompressed text 128 KiB; reject invalid inputs. Use WebP, verify output MIME (fail clearly if unsupported). v1 is not FAT12. Not encrypted: warn that anyone with file can read it. Local storage can be cleared; export for backup.

## Writing algorithm
1. Validate draft and approved selection. Start with longest edge <=1280 px, WebP quality 0.80 (never upscale). Browser encodes sequentially to bound memory; preserve aspect ratio. Work from originals at each pass.
2. Build manifest from actual image bytes, encode UTF-8 story, ZIP with STORE for WebP. Optionally DEFLATE text. Measure final Blob.size. Initial estimate reserves 32 KiB, but actual archive size always wins.
3. If over cap, try quality ladder 0.70, 0.60, 0.50 then edge ladder 960, 720, 480 with quality 0.50, never upscale. Re-encode and repackage per pass. Limit to seven candidates. Do not claim perceptual quality is guaranteed; preview result before final save. Do not remove any selected image automatically. If still over, return over-budget result and suggest manual removal/edit.
4. If size <= cap, run format validation and persist atomically; offer download. Display actual original bytes vs final bytes, selected count, quality/resolution settings and actual saved archive capacity. Cancel checks between operations. No simulated progress; show pass/stage where completion percentage unknown.

## Import security
Reject file > cap before parsing; preflight central directory and local header consistency, reject encryption/ZIP64/multidisk/unsupported compression, traversal, duplicates and >53 entries. Reject text totals >128 KiB and declared aggregate uncompressed >4 MiB. Use bounded streaming inflater for methods 0/8 with per-entry and total output counters; abort immediately at limit, verify CRC and size. Validate strict schema, references, path pattern and actual bytes, image signature/dimensions (max 1280 edge for v1) before decode. Do not render imported markup as HTML. Store only after all checks; use unique local library ID on collision. Keep safe import small; if unsupported archive feature, return error instead of guessing.

## AI contract
Request: approved thumbnails (id, encoded WebP, optional approved caption), optional approved context, preferred language. Response: suggestedIds[], reasons[{id, reason}], captions[{id, caption}], storyDraft. Validate unique known IDs, bounded strings and arrays; ignore unsupported fields or reject invalid response; treat all as suggestions. No automatic deselection. Pinned items remain selected. Server caps request to 3 MiB, thumbnail counts/sizes, validates input, handles timeouts and provider errors, rate limits and budget. Model configured via server env (GEMINI_API_KEY, GEMINI_MODEL). Do not deploy open uncapped endpoint; enable AI only once abuse controls configured. Use a real provider response for AI demonstration and explicitly label any test fixture. No secrets in browser or logs.

## UI flow
Desktop/library -> Create disk -> Import/reorder -> Optional AI review -> Writer/preview -> Save/export -> Viewer. Taskbar, classic dialog borders, translucent disk shells, Bondi Blue/Grape Purple; mobile uses one screen at a time. Accessible controls, status announcements, reduced motion. Boot animation optional/skippable. Writer stages: validating, encoding pass N, packaging, verifying, ready/error. Sound off. Keep screen count manageable.

## Verification
Unit: byte cap exact boundary and text UTF-8; ladder bounded; no mutation. Property-based: accepted size <= cap, no pinned item loss, successful format round-trip for generated valid manifests. Integration: actual ZIP output/reopen, invalid/malicious imports, quota/error handling, cancellation, no API request without consent. E2E: create/import/approve manual/write/export/reimport/view and mobile keyboard; AI mocked only in automated tests plus a real provider smoke test when configured. Include genuine measured demo numbers and record test commands/results.

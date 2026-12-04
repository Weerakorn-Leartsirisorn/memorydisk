# Requirements — MemoryDisk MVP

## R1 — Create and manage disks
As a user, I want a named, colored disk with notes so I can organize memories.
1. When a user creates a disk with valid title (1–80 characters), the system shall assign a unique ID, date and selected shell color.
2. When saved locally, the disk shall be available after reload if browser storage persists; if storage fails the app shall report it and offer export where possible.
3. When the user opens the library, the system shall display saved disks, actual saved archive size and empty state.

## R2 — Import memories
1. When supported JPEG, PNG or WebP files are selected or dropped, the system shall validate decoding, file sizes and pixel limits, show previews and retain user notes.
2. The system shall allow up to 50 source images, 20 MiB each, 100 MiB aggregate and 24 megapixels per image; invalid files shall be reported without losing valid files. Enforce image dimensions before full decode where practical.
3. The system shall allow selection, removal from draft, ordering, captions and pinning. It shall never modify or delete original files. Pinned items cannot be omitted automatically.

## R3 — Optional AI curation
1. Before any external AI request, the system shall disclose precisely which thumbnails and text will be sent and require explicit approval for that request.
2. On consent, the system shall send at most 20 selected re-encoded thumbnails (max 512px longest side, 80 KiB each) and allowed text with stable IDs, to a server-only AI adapter (OpenRouter, restricted to providers with no data collection and zero data retention).
3. The system shall validate proposed selections, reasons, captions and story against input IDs and schema. Users shall approve or edit proposals; AI shall not invent factual details, overwrite notes or omit pinned items.
4. If consent is refused, API fails, quota is exceeded or AI is disabled, the system shall offer manual selection and editing without blocking writing. No fake AI success.

## R4 — Write to disk
1. When a user requests writing, the system shall encode approved images, package metadata and story, measure actual ZIP Blob.size and display actual processing stages.
2. The system shall not permit saving/exporting an archive larger than 1,474,560 bytes, including every byte of archive overhead.
3. If the archive cannot fit with allowed quality and dimensions, the system shall ask the user to remove items or revise notes, preserving pinned items unless the user explicitly unpins/removes them. Never silently discard an approved image.
4. Cancellation/failure shall leave prior saved archive intact and originals unchanged. Only a validated complete archive replaces it.

## R5 — Portable format and viewer
1. When a valid archive is exported, the system shall provide a `.memorydisk` file without an account.
2. When a valid v1 archive is imported, the system shall validate it before saving or displaying it, then restore title, notes, order, captions, images and story without AI calls.
3. Invalid, malicious, oversized or unsupported archives shall be rejected with a readable reason, without changing the existing library.
4. The viewer shall display stored photos and story using safe rendering, permit export and return to library. Exported archives shall reopen without network-dependent AI; offline reload of the hosted app itself is not promised.

## R6 — Experience and quality
1. The system shall support keyboard navigation, responsive layouts and reduced motion; sound is optional and off by default.
2. The system shall show exact bytes and percentage of 1,474,560; 1.44 MB is the historical label. Draft estimates shall be labeled as estimates.
3. Public demo shall use non-sensitive licensed or synthetic data, have no required login, and support a manual path if AI is unavailable. README shall describe limits, privacy, format and setup. Public repo shall include license and `.kiro`.

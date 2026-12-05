---
name: memory-load-check
description: Review PRs and diffs for unbounded memory loading, concurrency explosions, oversized payload materialization, and missing pagination or byte caps. Use when reviewing cleanup jobs, background jobs, data imports/exports, file parsing, API fan-out, workflow execution payloads, large arrays/files, or any change that reads many rows, files, responses, logs, or external API pages into process memory.
---

# Memory Load Check

Prove each changed path has explicit bounds on rows held, bytes held, concurrency (promises, queries, HTTP calls, storage operations, jobs), and pages/batches/retries/retained intermediates. A bound that rests on current production size or "probably small" data is a finding.

## Sim helpers to prefer

- `apps/sim/lib/cleanup/batch-delete.ts`: `chunkedBatchDelete` (bounded SELECT → side effect → DELETE loop), `batchDeleteByWorkspaceAndTimestamp`, `selectRowsByIdChunks` (chunks an id set under an overall cap). `chunkArray` (`@sim/utils/helpers`) only after the source itself is bounded.
- `apps/sim/lib/core/utils/stream-limits.ts`: `assertContentLengthWithinLimit`, `readResponseToBufferWithLimit`, `readResponseTextWithLimit`, `readStreamToBufferWithLimit`, `PayloadSizeLimitError`.
- `apps/sim/lib/billing/cleanup-dispatcher.ts`: keyset-page workspaces (`id > afterId ORDER BY id LIMIT N`), dispatch concrete chunks rather than one giant scope, prefer queue concurrency keys, run inline fallback chunks sequentially.
- File parsing (`lib/internal/file/parser.ts`, `lib/uploads/utils/fetch-external-url.server.ts`): cap download and parsed output separately, keep partial results when a later item exceeds the cap.
- Large workflow values: durable refs/manifests, materialized only behind an explicit byte budget.

## KB connector downloads

Apply the size pattern in `apps/sim/connectors/utils.ts` by risk, not by connector name: connectors that download user-controlled file bytes (storage services, any `download_url` such as Zoom transcripts) must use it; API/structured-data connectors and platform-capped native documents use pagination bounds instead.

- Stream via `readBodyWithLimit(resp, CONNECTOR_MAX_FILE_BYTES)`, never raw `response.text()`/`arrayBuffer()`.
- Skip oversize at listing (`stubOrSkipBySize`) and again at fetch (`markSkipped`), since listing sizes can be missing or under-reported. Never drop or truncate silently: a skipped file stays visible as a failed row with `skippedReason`.
- Connectors that already budget the body (google-docs, google-sheets, notion) keep their approach; don't add a cap to every `response.json()`.
- Litmus: can a user make one fetch arbitrarily large with nothing upstream stopping it? Yes: use the pattern. Borderline, a self-hosted endpoint with no platform cap (Obsidian): bound it when its content is genuinely unbounded.

## Review workflow

1. List every changed source: queries, storage lists/downloads, external pagination, file reads and responses, workflow logs/snapshots/payloads, queues, crons, background jobs.
2. Write down each source's maximum cardinality and bytes. Not enforced in code means unbounded.
3. Trace accumulation: arrays from `select`/`findMany`/`Promise.all`/`flatMap`, maps or sets over a platform-wide scope, `Buffer.concat`/`arrayBuffer`/`text`/`JSON.parse`, promise queues or job payloads built before dispatch.
4. Concurrency separately from memory: no `Promise.all(items.map(...))` over an unbounded set; align concurrency with the DB pool, provider limits and queue semantics.
5. SQL: every bulk query has `LIMIT`; large pagination is keyset, not deep `OFFSET`; `IN (...)` lists are chunked; rows selected before a delete have per-batch and per-run caps.
6. Bytes: check `Content-Length`, stream with cumulative accounting, cap both input and expanded output, reject or reference oversized values before serializing.
7. Failure: exceeding a cap stops before loading more; partial work survives where the contract expects it; retries don't duplicate huge state; cleanup jobs make progress across runs instead of widening one run.

Red flags beyond those: fetching all pages before processing, checking size only after materializing, chunking only after loading everything, one queue job per row with no batching or concurrency key, unbounded per-row error/result accumulation.

Fixes should come with a test proving the cap stops work early and that partial results or progress are preserved.

## Findings format

Lead with concrete findings ordered by risk (**P1 title** (`path`) + what scales with what, and the bounded alternative), then good signals, then residual risk. Say "good to go" only when every changed source has explicit row, byte and concurrency bounds, or boundedness is proven by a stable invariant.

# PromptOrders v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-hostable, open-source service that turns purchase-order emails and files into reviewed, catalogue-matched sales orders, exported as CSV or posted to QuickBooks Online as Estimates.

**Architecture:** One Node process: Hono HTTP API + in-process job runner over a SQLite database (built-in `node:sqlite`) and a `data/` folder for documents. A provider-agnostic AI layer (OpenAI-compatible + Anthropic, plain `fetch`) does classification, extraction and constrained matching; deterministic code does parsing, search, checks and posting. React + Vite UI served by the same process.

**Tech Stack:** Node ≥ 22.13, TypeScript, Hono + @hono/node-server, node:sqlite (FTS5), zod, vitest, React 19 + Vite, imapflow, postal-mime, unpdf (PDF text), @napi-rs/canvas + pdfjs (scan rendering), exceljs, pdf-lib (sample generation), playwright-core (journey test).

**Spec:** `docs/superpowers/specs/2026-12-02-promptorders-v1-design.md`

## Global Constraints

- Licence MIT. Repo `DUYA-LABS/promptorders`, private until every test passes end to end, then public.
- No secrets, tokens or real customer data committed. `.env` git-ignored; `.env.example` documents every variable.
- Sample data entirely fictional (company "Harbor Lane Foodservice Supply (demo)").
- AI may only choose catalogue items from a shortlist the code gives it; any SKU not in the catalogue is rejected.
- Auto-post setting defaults to OFF. Flagged orders never post automatically.
- QuickBooks Online target record: Estimate (default) or Invoice (setting).
- Every post carries an idempotency key; an order can reach `posted` once.
- US defaults: USD, MM/DD/YYYY display, configurable.
- Testing on this laptop: one browser at a time, vitest `--pool=forks --maxWorkers=1`.
- Dev AI: NVIDIA (`https://integrate.api.nvidia.com/v1`), text `mistralai/mistral-large-4-1t-a52b`, vision `nvidia/nemotron-3.5-super-vl-120b-a12b`; key read into `.env` from ~/.openclaw/openclaw.json, never printed.

## Review Focus

1. AI returns malformed JSON, partial fields or an invented SKU → order goes to review with a "could not read" flag; never posted. (Task 7, Task 8 tests)
2. The same email arrives twice (IMAP re-delivery, re-upload, forwarded copy) → second copy marked duplicate, no second order. (Task 5 test)
3. Bad files: 0-byte, > 25 MB, encrypted PDF, wrong extension, unsupported type → document status `failed` with a readable reason; server keeps running. (Task 5/6 tests)
4. Unit mismatch ("2 cs" when the item sells by each; no unit given) → line flagged `unit_mismatch`, not silently converted. (Task 8 test)
5. QuickBooks call times out or token expired mid-post → order `post_failed` with reason; retry reuses the same requestid so QBO cannot create a duplicate. (Task 10 test)

---

### Task 1: Project skeleton, config, database and migrations

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `LICENSE`
- Create: `src/config.ts`, `src/db/index.ts`, `src/db/migrations/001_init.sql`, `src/server.ts`, `src/app.ts`
- Test: `test/config.test.ts`, `test/db.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: NodeJS.ProcessEnv): Config` (zod-validated; fields `port`, `dataDir`, `secretKey` (32-byte hex, required), `ai: {provider: 'openai'|'anthropic', baseUrl, apiKey, textModel, visionModel}`, `imap?: {host, port, user, password, mailbox}`, `qbo?: {clientId, clientSecret, redirectUri, environment: 'sandbox'|'production'}`, `currency`, `maxUploadMb` = 25).
- Produces: `openDb(file: string): DatabaseSync` (applies pending migrations in order, WAL mode, foreign keys on); `createApp(deps: AppDeps): Hono`; `GET /api/health` → `{ok: true}`.
- Schema tables (001_init.sql): `users`, `sessions`, `settings` (key/value), `customers`, `customer_contacts` (email), `catalogue_items` (sku unique, name, description, unit, price_cents, active) + `catalogue_fts` (fts5 on sku, name, description), `customer_aliases` (customer_id, their_code or their_text, sku; unique per customer+key), `documents` (id, source 'upload'|'imap', message_id, sender, sha256 unique, filename, mime, size, path, status 'queued'|'processing'|'done'|'failed'|'duplicate'|'not_order', error), `orders` (id, document_id, customer_id null, po_number, ship_date, ship_to, status 'review'|'approved'|'posting'|'posted'|'post_failed'|'rejected', flags json, idempotency_key unique, external_id, external_url, created_at), `order_lines` (order_id, line_no, raw_text, raw_code, qty, unit, unit_price_cents, sku null, match_source 'sku'|'alias'|'ai'|'manual'|null, candidates json, flags json), `jobs` (type, payload json, status, attempts, run_after, locked_at, last_error), `audit_log` (user_id, action, entity, entity_id, detail json, at), `connector_tokens` (connector, ciphertext, updated_at).

- [ ] **Step 1:** Write `test/config.test.ts`: missing `SECRET_KEY` throws naming the variable; `AI_PROVIDER=openai` with `AI_BASE_URL`, `AI_API_KEY`, `AI_TEXT_MODEL`, `AI_VISION_MODEL` parses; `MAX_UPLOAD_MB` defaults to 25.
- [ ] **Step 2:** Write `test/db.test.ts`: `openDb(':memory:')` creates all tables listed; running it twice on the same file applies migrations once (`schema_migrations` has 1 row); `catalogue_fts` match on `'glove*'` finds an inserted item.
- [ ] **Step 3:** Run `npx vitest run --pool=forks --maxWorkers=1` → both FAIL.
- [ ] **Step 4:** Implement config, db, migrations, app, server (`npm run dev` = tsx watch, `npm start` = node dist). Silence the node:sqlite ExperimentalWarning only for that warning.
- [ ] **Step 5:** Run tests → PASS. `curl localhost:3000/api/health` → `{"ok":true}`.
- [ ] **Step 6:** Commit `feat: project skeleton, config and database`.

### Task 2: Accounts, sessions and audit

**Files:** Create `src/auth/passwords.ts`, `src/auth/sessions.ts`, `src/auth/routes.ts`, `src/auth/middleware.ts`, `src/audit.ts`; Test `test/auth.test.ts`

**Interfaces:**
- Produces: `hashPassword(pw): Promise<string>` / `verifyPassword(pw, hash): Promise<boolean>` (scrypt, N=2^15, per-hash salt); `requireUser(role?: 'owner'|'reviewer')` Hono middleware setting `c.var.user`; `audit(db, userId, action, entity, entityId, detail)`.
- Routes: `GET /api/setup/status` → `{needsOwner}`; `POST /api/setup` (only when no users) creates owner; `POST /api/login`, `POST /api/logout`, `GET /api/me`; `POST /api/users` (owner only) creates reviewer.
- Session: random 32-byte token, stored hashed (sha256) in `sessions`, cookie `po_session` HttpOnly, SameSite=Lax, Secure when not localhost, 14-day expiry. Mutating requests require `Origin` matching host (CSRF).

- [ ] **Step 1:** Tests: setup works once then returns 409; wrong password → 401 with generic message; reviewer cannot `POST /api/users` (403); logout invalidates the cookie; cross-origin POST → 403; 10 failed logins for one username in 15 min → 429.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5:** Commit `feat: accounts, sessions, audit`.

### Task 3: Catalogue and customers (CSV import/export)

**Files:** Create `src/catalogue/csv.ts`, `src/catalogue/repo.ts`, `src/catalogue/routes.ts`, `src/customers/repo.ts`, `src/customers/routes.ts`; Test `test/catalogue.test.ts`

**Interfaces:**
- Produces: `importCatalogueCsv(db, text): {inserted, updated, errors: {row, message}[]}` columns `sku,name,description,unit,price` (price in dollars → cents; unit one of `ea,cs,bx,pk,lb,gal,dz`); `searchCatalogue(db, query, limit=8): CatalogueItem[]` (FTS5 bm25; query sanitised to word prefix terms); `getItemBySku(db, sku)`.
- `importCustomersCsv(db, text)` columns `name,email,ship_to,external_id`; `findCustomerByEmail(db, email)`, `findCustomerByName(db, name)` (case-insensitive, trimmed).
- Routes: `POST /api/catalogue/import`, `GET /api/catalogue?q=`, `POST /api/customers/import`, `GET /api/customers`.

- [ ] **Step 1:** Tests: valid CSV imports 3 rows; re-import updates price not duplicates; row with price `abc` reported as error with row number, others still imported; quoted commas in description handled; search "nitril glov" returns the nitrile gloves item first; FTS special chars (`"`, `*`, `-`) in query don't throw.
- [ ] **Step 2-4:** FAIL → implement (small RFC-4180 parser, no dependency) → PASS. **Step 5:** Commit `feat: catalogue and customer import`.

### Task 4: AI provider layer

**Files:** Create `src/ai/types.ts`, `src/ai/openai.ts`, `src/ai/anthropic.ts`, `src/ai/index.ts`; Test `test/ai.test.ts`

**Interfaces:**
- Produces: `interface AiClient { json<T>(req: {system: string; text?: string; images?: {mime: string; base64: string}[]; schema: z.ZodType<T>; schemaName: string; vision?: boolean}): Promise<T> }`; `createAiClient(cfg.ai, fetchImpl = fetch): AiClient`.
- Behaviour: asks for JSON only (response_format json_object for openai adapter; prefill/instructions for anthropic), strips code fences, parses, validates with zod; on parse/validation failure retries once including the validation error; then throws `AiOutputError`. Timeout 90 s via AbortSignal. HTTP 429/5xx retried twice with back-off (1 s, 4 s). Never logs the key or request bodies.

- [ ] **Step 1:** Tests with fake fetch: valid JSON passes; fenced ```json block passes; invalid then valid → 2 calls, success; invalid twice → `AiOutputError`; 429 then 200 → success; images sent as `image_url` data URLs (openai) / `image` blocks (anthropic); `vision: true` uses `visionModel`.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: provider-agnostic AI client`.

### Task 5: Document intake (upload + IMAP) and storage

**Files:** Create `src/intake/store.ts`, `src/intake/upload.ts`, `src/intake/email.ts`, `src/intake/imap.ts`; Test `test/intake.test.ts`, fixtures `test/fixtures/*.eml`

**Interfaces:**
- Produces: `storeDocument(db, dataDir, {source, filename, mime, bytes, messageId?}): {document, duplicate: boolean}` (sha256 dedupe; `messageId` + filename dedupe; writes `data/docs/<id><ext>`; enqueues `process_document` job unless duplicate).
- `ingestEmail(db, dataDir, rawEml: Uint8Array): Document[]` (postal-mime; each supported attachment = one document; if no supported attachment, the body text becomes a `.txt` document; sender saved in `documents.sender`).
- Accepted types by magic bytes, not extension: PDF, PNG, JPEG, XLSX, CSV/TXT, EML. Limit `maxUploadMb`.
- `startImapPoller(cfg.imap, onEmail, intervalMs=60000)` (imapflow; fetch UNSEEN, ingest, mark Seen + move to `PromptOrders/Processed` if folder exists; reconnect on error with back-off; no-op if not configured).
- Route `POST /api/documents` (multipart, owner/reviewer), `GET /api/documents/:id/file` (auth; `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, CSP sandbox).

- [ ] **Step 1:** Tests: same bytes uploaded twice → second `duplicate: true`, one job; 0-byte → 400 "empty file"; 26 MB → 413; `.pdf` named file containing HTML → 415; EML with 2 PDF attachments → 2 documents with sender set; EML with only body → 1 txt document; path traversal filename `../../x.pdf` stored safely under data/docs.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: document intake via upload and IMAP`.

### Task 6: Document preparation (text and page images)

**Files:** Create `src/prepare/index.ts`, `src/prepare/pdf.ts`, `src/prepare/sheet.ts`; Test `test/prepare.test.ts`

**Interfaces:**
- Produces: `prepareDocument(doc, bytes): Promise<Prepared>` where `Prepared = {text: string; images: {mime, base64}[]; kind: 'pdf_text'|'pdf_scan'|'image'|'sheet'|'text'}`.
- PDF: unpdf text; if < 40 non-space chars per page → render pages (max 5) to PNG at 150 dpi via pdfjs + @napi-rs/canvas, kind `pdf_scan`. Encrypted/corrupt PDF → throws `PrepareError('PDF is password-protected or damaged')`.
- XLSX: first sheet → CSV-like text (exceljs), max 500 rows. Images → passed through (reject > 10 MP after decode).

- [ ] **Step 1:** Tests using generated fixtures: text PDF → `pdf_text` with "PO" in text; image-only PDF → `pdf_scan` with 1 image; xlsx → text containing header row; encrypted PDF → PrepareError.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: document preparation`.

### Task 7: Extraction and customer identification

**Files:** Create `src/pipeline/schema.ts`, `src/pipeline/extract.ts`, `src/pipeline/customer.ts`, `src/pipeline/prompts.ts`; Test `test/extract.test.ts`

**Interfaces:**
- Produces: `ExtractedOrder` zod schema `{isOrder: boolean; orders: {poNumber?: string; customerName?: string; shipDate?: string /*YYYY-MM-DD*/; shipTo?: string; notes?: string; lines: {rawText: string; customerCode?: string; sku?: string; quantity: number; unit?: string; unitPrice?: number}[]}[]}`.
- `extractOrders(ai, prepared, ctx: {today: string; sender?: string}): Promise<ExtractedOrder>` (uses vision when `prepared.images.length`). Prompt states: copy codes exactly, never guess prices, relative dates resolved against `today`, quantities as numbers.
- `identifyCustomer(db, {sender, customerName, shipTo}): {customerId: number|null; source: 'email'|'name'|null}`.

- [ ] **Step 1:** Tests with fake AI: non-order → `isOrder:false`; 2 orders in one email returned as 2; negative or zero quantity rejected by schema → AiOutputError path; date "2026-13-40" rejected; sender `buyer@bistro.test` matches customer contact; unknown sender + exact name matches; neither → null.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: order extraction and customer matching`.

### Task 8: Line matching, checks and decision

**Files:** Create `src/pipeline/match.ts`, `src/pipeline/checks.ts`, `src/pipeline/process.ts`; Test `test/match.test.ts`, `test/checks.test.ts`, `test/process.test.ts`

**Interfaces:**
- Produces: `matchLine(db, ai, customerId, line): Promise<{sku: string|null; source: 'sku'|'alias'|'ai'|null; candidates: string[]}>` — order: exact SKU (case/space-insensitive) → alias by customer code → alias by normalised text → FTS shortlist (8) → AI `chooseMatch` returns one of the shortlist SKUs or `null`; anything else → null.
- `checkOrder(db, order, lines, customerId): Flag[]` where `Flag = {code: 'unknown_customer'|'unknown_product'|'price_mismatch'|'unit_mismatch'|'unusual_quantity'|'missing_ship_to'|'missing_ship_date'|'duplicate_po'|'unreadable'; line?: number; message: string}`. price_mismatch when |doc price − catalogue| > 1% ; unusual_quantity when qty > 3× that customer's max for the SKU in posted/approved history (only with ≥ 3 prior orders) or > 1000; unit_mismatch when given unit ≠ item unit (aliases: case/cs, each/ea, box/bx …).
- `processDocument(deps, documentId): Promise<void>` — prepare → extract → per order: identify customer, match lines, save order + lines, flags; status `review`; if no flags and setting `auto_post=true` → enqueue `post_order`. Errors → document `failed` with message; AiOutputError → order created with `unreadable` flag when possible.
- `recordCorrection(db, userId, lineId, sku)` saves alias (customer code or normalised raw text) + audit.

- [ ] **Step 1:** Tests: SKU "hlf-1001 " matches HLF-1001; alias learned from a correction is used on the next order (source 'alias', no AI call); AI returning a SKU outside the shortlist → null + unknown_product; price 10.00 vs catalogue 9.50 → price_mismatch; "2 cs" on an `ea` item → unit_mismatch; same PO number + customer as an existing order → duplicate_po; clean order + auto_post on → post job enqueued; clean order + auto_post off → stays review; flagged + auto_post on → no job.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: matching, checks and processing`.

### Task 9: Job runner

**Files:** Create `src/jobs/runner.ts`; Test `test/jobs.test.ts`

**Interfaces:**
- Produces: `enqueue(db, type: 'process_document'|'post_order', payload, runAfter?)`; `startRunner(db, handlers: Record<string, (payload) => Promise<void>>, {concurrency=2, pollMs=1000})` returns `{stop(): Promise<void>}`. Claim with `UPDATE … WHERE status='queued' AND run_after<=now … RETURNING`; failure → attempts+1, back-off 30 s × 2^attempts, max 5 then `dead`; jobs `running` with `locked_at` older than 10 min reset to queued at start.

- [ ] **Step 1:** Tests: job runs once; failing job retried with growing run_after then dead after 5; stale running job recovered at start; stop() waits for in-flight job.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: background job runner`.

### Task 10: Connectors (CSV + QuickBooks Online)

**Files:** Create `src/connectors/types.ts`, `src/connectors/csv.ts`, `src/connectors/qbo.ts`, `src/connectors/crypto.ts`, `src/connectors/routes.ts`, `src/orders/post.ts`; Test `test/connectors.test.ts`, `test/qbo.test.ts`

**Interfaces:**
- Produces: `interface Connector { id: 'csv'|'qbo'; status(): Promise<{connected: boolean; detail?: string}>; syncCatalogue?(): Promise<number>; syncCustomers?(): Promise<number>; postOrder(order, lines, customer, idempotencyKey): Promise<{externalId: string; externalUrl?: string}> }`.
- `encrypt(secretKeyHex, plaintext)` / `decrypt(...)` AES-256-GCM.
- CSV: `postOrder` marks exported; `GET /api/exports/orders.csv?from=&to=` columns `po_number,customer,customer_external_id,ship_date,ship_to,line_no,sku,description,quantity,unit,unit_price` (approved/posted orders).
- QBO: `GET /api/connectors/qbo/connect` (OAuth state cookie), `GET /api/connectors/qbo/callback`; token refresh when < 5 min left; `syncCatalogue` from `Item` (Sku → sku, UnitPrice), `syncCustomers` from `Customer` (PrimaryEmailAddr); `postOrder` creates `Estimate` or `Invoice` (setting `qbo_record`) with `?requestid=<idempotencyKey>`; customer/items must have QBO ids else error "not linked to QuickBooks".
- `postOrderJob(deps, orderId)`: requires status approved (or auto-post clean); sets `posting`, calls connector, `posted` + external ids, or `post_failed` + reason; audit.

- [ ] **Step 1:** Tests: encrypt/decrypt round-trip, tamper → throws; CSV export columns and quoting; QBO post sends requestid equal to idempotency key; retry after timeout reuses the same requestid; 401 → one refresh then retry; refresh failure → post_failed "QuickBooks connection expired — reconnect"; order already posted → no second call.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: CSV and QuickBooks Online connectors`.

### Task 11: Orders API and settings

**Files:** Create `src/orders/routes.ts`, `src/settings/routes.ts`; Test `test/orders-api.test.ts`

**Interfaces:**
- Routes (auth): `GET /api/orders?status=&q=&page=` (25 per page, newest first, counts per status); `GET /api/orders/:id` (order, lines with item details + candidates, flags, document meta); `PATCH /api/orders/:id` (po_number, customer_id, ship_date, ship_to); `PATCH /api/orders/:id/lines/:lineId` (sku, qty, unit, unit_price → recordCorrection when sku changes; flags recomputed); `POST /api/orders/:id/approve` (blocked with 409 while error flags remain unless `{override: true, reason}` from owner), `POST /api/orders/:id/reject`, `POST /api/orders/:id/post` (enqueue), `POST /api/documents/:id/reprocess`; `GET/PUT /api/settings` (owner: `auto_post`, `qbo_record`, `currency`, `connector`); `GET /api/status` (job queue counts, AI configured, IMAP status, connector status).
- [ ] **Step 1:** Tests: approve blocked by unknown_product → 409; correcting the line clears the flag and approve succeeds; reviewer cannot PUT settings; double POST /post creates one job; list filters by status.
- [ ] **Step 2-4:** FAIL → implement → PASS. **Step 5:** Commit `feat: orders API and settings`.

### Task 12: Web interface

**Files:** Create `web/` (Vite React app): `web/src/main.tsx`, `web/src/api.ts`, `web/src/pages/{Setup,Login,Inbox,Review,Catalogue,Customers,Settings}.tsx`, `web/src/components/{DocumentViewer,LineTable,FlagBadge,ProductPicker,Upload}.tsx`, `web/src/styles.css`; Modify `src/app.ts` to serve `web/dist`.

**Interfaces:** consumes Task 2, 3, 5, 10, 11 routes.
- Inbox: status tabs with counts (Needs review, Approved, Posted, Failed), drag-and-drop upload, table (received, customer, PO, lines, flags, status), polling every 5 s while anything is processing.
- Review: two panes ≥ 1024 px (document left: PDF via `<iframe>` of the file URL, images `<img>`, text `<pre>`; order right), stacked below 1024 px; flagged cells highlighted with message; ProductPicker searches catalogue; keyboard: `a` approve, `j/k` next/previous order.
- Settings: AI status (configured/not, model names, no key shown), auto-post toggle, QBO connect button + record type, IMAP status, CSV export.
- Design: restrained, neutral, one accent; system font; accessible focus states; works at 360 px width.
- [ ] **Step 1:** `npm run build` builds web + server without type errors. **Step 2:** Manual smoke in the journey test (Task 14). **Step 3:** Commit `feat: web interface`.

### Task 13: Sample data, demo loader and accuracy benchmark

**Files:** Create `samples/catalogue.csv` (200 items), `samples/customers.csv` (20), `scripts/make-samples.ts` (generates `samples/orders/*` + `samples/expected/*.json`), `scripts/demo.ts`, `scripts/bench.ts`

**Interfaces:**
- 15 orders: 6 text PDFs (3 layouts), 2 scanned-style PDFs (rendered image pages with slight rotation/noise), 1 photo of a handwritten list (handwriting-style font on lined paper via canvas), 3 plain-text emails (.eml, incl. "same as last week plus 2 cs gloves"), 1 xlsx, 1 with a wrong price, 1 duplicate PO. Expected file per order: `{customer, poNumber, lines:[{sku, quantity, unit}], expectedFlags:[...]}`.
- `npm run demo` → resets `data/demo.db`, imports samples, creates owner `demo@example.com`/random password printed once.
- `npm run bench [-- --model X]` → runs the pipeline on every sample with the configured AI; prints per-order and total: line accuracy (sku+qty+unit exact), customer accuracy, expected-flag recall, silent-error count (wrong line with no flag); exits 1 if silent errors > 0.
- [ ] **Step 1:** Generate samples; commit them. **Step 2:** Run bench with NVIDIA models; record results in `docs/benchmark.md`. **Step 3:** Tune prompts until line accuracy ≥ 95% and silent errors = 0, or document the gap honestly. **Step 4:** Commit `feat: sample data, demo and benchmark`.

### Task 14: Packaging, docs and end-to-end verification

**Files:** Create `Dockerfile`, `docker-compose.yml`, `README.md`, `docs/{quickbooks.md,ai-providers.md,email.md,security.md}`, `CONTRIBUTING.md`, `.github/workflows/ci.yml`, `test/e2e/journey.mjs`

- Dockerfile: `node:22-slim`, multi-stage, non-root user, `VOLUME /app/data`, healthcheck on `/api/health`.
- Journey (playwright-core, one headless browser): setup owner → import samples → upload 3 sample orders → wait for review → correct one product → approve → export CSV and verify rows → settings page shows AI configured → 360 px width has no horizontal overflow.
- [ ] **Step 1:** Full unit suite passes. **Step 2:** Journey passes against `npm start`. **Step 3:** Fresh-clone test: clone to scratch dir, follow README only, demo works in ≤ 10 min. **Step 4:** Docker build + run tested on work-vps (no Docker locally). **Step 5:** Independent test pass (agents allowed by Arthur for testing). **Step 6:** Secret scan of full git history. **Step 7:** Create private repo DUYA-LABS/promptorders and push; make public only after Arthur confirms.

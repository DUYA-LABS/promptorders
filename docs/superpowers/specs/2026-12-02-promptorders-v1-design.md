# PromptOrders — first version design

Status: draft v2 for Arthur's approval · 2026-12-02 · open-source project under Duya Labs
Will be copied into the repo as `docs/superpowers/specs/2026-12-02-promptorders-v1-design.md` once the repo exists.

## 1. Intent and why

PromptOrders is a free, **open-source**, self-hostable tool that turns the purchase orders wholesale
distributors receive (PDFs, plain emails, spreadsheets, scans) into sales records in their business
system, with no retyping. Anything uncertain goes to a person on one review screen.

Why (changed 2026-12-02): Arthur decided to build it **for fun and as open source under Duya Labs, not
for money**. Anyone runs it themselves and **brings their own AI API key**. Value to Arthur: a public
showcase of Duya Labs' AI-agent and integration work, and a useful tool for small distributors who can't
afford commercial order-automation products. A hosted or paid version is not planned; nothing in v1
should block one later.

## 2. Goals

1. A forwarded order email or an uploaded file becomes a structured order (customer, PO number, lines,
   quantities, units, prices, ship date, ship-to) within about a minute.
2. Every line is matched to the distributor's own catalogue (SKU → the customer's part numbers, learned
   from corrections → description search). The AI only chooses from the real catalogue.
3. Checks flag problems before anything is posted: unknown product, price differs from catalogue, unusual
   quantity, missing ship-to or date, duplicate PO number, unknown customer.
4. One review screen: original document beside the extracted order, flagged fields highlighted,
   one-click approve, inline correction.
5. Clean orders can post automatically (setting, off by default); flagged ones always wait for a person.
6. Output through connectors: **CSV export** (works with any system) and **QuickBooks Online**.
7. **Bring your own AI key**, any provider: OpenAI-compatible APIs (NVIDIA NIM, OpenAI, OpenRouter, Groq,
   local Ollama) and Anthropic. Model choice in settings/env.
8. **Easy to run**: one Docker command, or `npm start`; works on a laptop.
9. Sample data + an **accuracy benchmark** in the repo: ~15 fictional orders with expected results, so
   anyone can measure a model/prompt change (`npm run bench`).

## 3. Non-goals (v1)

- Billing, subscriptions, hosted SaaS, multi-company hosting.
- NetSuite, Odoo, SAP, QuickBooks Desktop connectors (the connector interface makes them contributions later).
- Gmail/Outlook sign-in connections (v1: IMAP mailbox + upload).
- EDI, voice, WhatsApp orders, mobile app.
- Inventory, pricing management, invoicing, delivery: PromptOrders is not an ERP.

## 4. Anti-goals

- An order posted with a wrong product, quantity or price that nobody was shown. When unsure, ask.
- The AI inventing a SKU, price or customer. Every value is read from the document or taken from the
  distributor's own data, and the UI shows which.
- An order posted twice (retries, duplicate emails, double clicks).
- Secrets in the repo: no API keys, tokens or real customer data ever committed.
- Real company data or real company names in the sample data.

## 5. Constraints

- Solo build on Arthur's laptop (low memory); lean testing (focused unit tests, one journey script,
  the accuracy benchmark).
- Development testing uses Arthur's **NVIDIA API key** (lives in ~/.openclaw/openclaw.json; read into a
  local `.env` that is git-ignored; never printed or committed).
- **QuickBooks Online has no Sales Order record**; orders are created as **Estimates** (default) or
  Invoices. Self-hosters create their own free Intuit developer app; the docs walk through it.
- Customer documents are confidential: stored locally on the self-hoster's machine/server; data only
  leaves to the AI provider *they* chose (or none, with local Ollama). README states this plainly.
- English UI, US formats (USD, MM/DD) by default, configurable.

## 6. Approaches considered

Product shape (decided by Arthur): **B — system-agnostic core + connectors**, over A (QuickBooks-only)
and C (read-only, no posting).

Platform (Claude's call, changed because the project is now self-hosted open source):

| Option | Trade-off | Decision |
|---|---|---|
| Cloudflare Workers + D1 + R2 (SEF stack) | Arthur knows it well; but every self-hoster needs a Cloudflare account and several paid-tier-sensitive services; can't run offline or with local Ollama | Rejected |
| **Node + SQLite + local file storage, one Docker image** | Standard for open-source business tools; runs on a laptop, a VPS or a company server; no accounts needed | **Chosen** |
| Node + Postgres + S3 | Scales further; heavier to run for a small distributor | Later, if contributors need it |

## 7. How it works

### 7.1 Stack
- **Node 22 + TypeScript**, **Hono** API (same framework as SEF), **SQLite** via better-sqlite3 with
  migrations, documents stored on disk (`data/`), background job runner inside the same process with a
  SQLite-backed job table (retries, back-off).
- Frontend: **React + Vite**, built and served by the same server.
- AI layer: one small interface (`extract`, `classify`, `chooseMatch`) with two adapters:
  OpenAI-compatible (covers NVIDIA, OpenAI, OpenRouter, Groq, Ollama) and Anthropic. Structured JSON
  output validated with a schema; invalid output retried once, then sent to review.
- PDFs: text layer extracted in code first; scanned/handwritten pages sent as images to a vision model.
- Spreadsheets/CSV parsed in code; the AI only interprets the columns.
- Licence: **MIT**.

### 7.2 Getting orders in
- **IMAP mailbox polling**: point it at an orders mailbox (Gmail/Outlook app password or any IMAP server);
  processed messages are labelled/moved so they are never read twice.
- **Upload** on the dashboard (PDF, PNG/JPG, XLSX/CSV, EML).
- Duplicate protection by message ID / file hash; same PO number from the same customer is flagged.

### 7.3 Processing pipeline (one job per document)
1. Classify: is this an order?
2. Extract into the order schema, with confidence and source snippet per field.
3. Identify customer: sender address → known contacts → name/address on the document.
4. Match lines: exact SKU → customer alias → catalogue text search (SQLite FTS5) shortlist → AI picks
   from the shortlist only.
5. Check (rules in goal 3), using catalogue prices and the customer's order history.
6. Decide: clean + auto-post on → post; otherwise review.
7. Post through the connector with an idempotency key; store the external record ID.

### 7.4 Review screen
Original document left, order right; flags with reasons; catalogue product picker per line;
approve / reject / post. Corrections are recorded and product corrections saved as customer aliases.

### 7.5 Connectors
Interface: `syncCatalogue()`, `syncCustomers()`, `postOrder(order, idempotencyKey)`, `status()`.
- **CSV**: import catalogue + customers; export approved orders (documented columns).
- **QuickBooks Online**: OAuth 2.0 with the self-hoster's own Intuit app; sync items/customers;
  post Estimate (or Invoice); tokens encrypted at rest with a key from env; refresh + rate limits handled.

### 7.6 Users
One install = one distributor. Users with roles owner / reviewer; first run creates the owner.
Password sign-in (no email provider required to run it); sessions in SQLite; audit trail of
approvals, corrections and postings.

### 7.7 Sample data and demo
Fictional food-service distributor: ~200 items, ~20 customers, ~15 sample orders (clean PDFs, messy
emails, a spreadsheet, a photo of a handwritten list, a wrong price, a duplicate), each with an
expected-result file for the benchmark. `npm run demo` loads it.
Optional public demo instance later (e.g. promptorders.duyalabs.xyz on work-vps) — not in v1.

## 8. Success for v1

- Benchmark: ≥ 95% of lines correct without a human on the sample set with a good vision model, and
  100% of wrong lines flagged.
- Upload/forward → order in review in under 60 seconds.
- A stranger can clone, add their key, run one command and process the sample orders in 10 minutes
  (README tested from scratch).

## 9. Left to the builder

Database schema; prompts and extraction schema; FTS ranking; job retry details; UI layout and design
system; README and docs wording; which NVIDIA models to default to for text and vision.

## 10. Open items (not blocking)

- Public repo: DUYA-LABS/promptorders (public from day one, or private until v1 is ready — Claude's
  suggestion: private until the first working version, then public).
- Intuit developer account for testing the QuickBooks connector (free; Arthur signs up).

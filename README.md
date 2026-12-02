# PromptOrders

**Open-source AI order entry for wholesale distributors.** PromptOrders reads the purchase orders your
customers send (PDFs, scans, phone photos, spreadsheets, plain emails), matches every line to *your*
catalogue, checks it, and puts it in front of a person for one-click approval. Approved orders go to
QuickBooks Online or into a CSV file for any other system. Nobody retypes an order again.

It runs on your own computer or server, and you bring your own AI key (OpenAI, Anthropic, NVIDIA,
OpenRouter, Groq, or a model running locally with Ollama). Your order documents never go anywhere
except the AI provider you choose.

Built by [Duya Labs](https://duyalabs.xyz). MIT licensed.

![A fax, a handwritten list and an informal email become checked orders in PromptOrders](docs/media/promptorders-demo.gif)

*16-second tour ([MP4](docs/media/promptorders-demo.mp4)). Everything shown is the real app running on the
fictional sample distributor in `samples/`.*

| A faxed order, read and matched | A problem that blocks approval |
|---|---|
| ![Review screen: the fax next to the order it became](docs/screenshots/review-fax.png) | ![Gloves ordered in cases although they are sold per box, flagged in red](docs/screenshots/review-problem.png) |
| **A phone photo of a handwritten list** | **The order queue** |
| ![Review screen: a handwritten list next to its matched lines](docs/screenshots/review-handwritten.png) | ![Orders waiting for review, with the problems in each](docs/screenshots/inbox.png) |

<img src="docs/screenshots/phone-review.png" alt="The review screen on a phone" width="260" align="right" />

It works on a phone too: the original document sits above the order, and approving is one tap.

## What it does

1. **Takes orders in** from a mailbox it checks every minute (any IMAP account: Gmail, Outlook,
   your own server) or by drag and drop.
2. **Reads them**: text PDFs directly, scans and photos with a vision model, Excel and CSV as tables,
   informal emails ("4 cases of the 16oz hot cups and lids for them").
3. **Matches each line to your catalogue**: your SKU if the customer wrote it, what this customer
   meant last time, otherwise a catalogue search with the AI choosing *only* from that shortlist.
4. **Checks it**: unknown products or customers, prices that differ from your catalogue, wrong units
   ("3 cases" of gloves you sell by the box), unusual quantities, duplicate PO numbers, missing
   delivery details.
5. **Shows a person** the original document next to the order, problems highlighted, with one button
   to approve.
6. **Sends it** to QuickBooks Online (as an Estimate or Invoice) or to the CSV export.
7. **Learns**: when someone corrects a product, PromptOrders remembers what that customer meant.

## Safety rules it never breaks

- **The AI never invents data.** Products come from your catalogue only; prices come from your
  catalogue, never from a guess.
- **When unsure, it asks.** Anything it is not certain about is flagged for a person. A product the AI
  matched always needs a person to confirm it the first time.
- **Nothing is sent twice.** Every order has its own key, so retries after a timeout cannot create
  duplicates in QuickBooks, and a re-sent email is recognised as a duplicate.
- **Automatic sending is off by default.** When you switch it on, only orders with no problems at all
  go out without a person.

## Quick start

You need Node.js 22.13 or newer.

```bash
git clone https://github.com/DUYA-LABS/promptorders.git
cd promptorders
npm install
cp .env.example .env          # then edit .env (see below)
npm run build
npm run demo                  # optional: loads a fictional distributor with 15 sample orders
npm start
```

Open http://localhost:3000. Without the demo, the first visit asks you to create the owner account.

In `.env`, at minimum set:

```ini
SECRET_KEY=          # generate with: openssl rand -hex 32
AI_PROVIDER=openai   # any OpenAI-compatible API, or "anthropic"
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=sk-...
AI_TEXT_MODEL=<a current OpenAI model id>
AI_VISION_MODEL=<a model id that accepts images>
```

Check your AI settings with `npm run check-ai`. See [docs/ai-providers.md](docs/ai-providers.md) for
NVIDIA, Anthropic, OpenRouter and local Ollama examples.

### With Docker

```bash
cp .env.example .env          # edit it
docker compose up -d --build
docker compose exec promptorders node dist/cli.js demo   # optional demo data
```

Data (database and documents) lives in the `promptorders-data` volume.

## Setting it up for your business

1. **Catalogue**: import a CSV (`sku, name, description, unit, price`) on the Catalogue page, or connect
   QuickBooks in Settings and sync it.
2. **Customers**: import a CSV (`name, email, ship_to`) with the addresses your customers order from,
   or sync from QuickBooks.
3. **Orders in**: set the `IMAP_*` settings to point at your orders mailbox
   ([docs/email.md](docs/email.md)), or upload files by hand.
4. **Orders out**: choose CSV or QuickBooks Online in Settings ([docs/quickbooks.md](docs/quickbooks.md)).
5. **People**: add reviewers in Settings. Owners also manage settings and the catalogue.

## Accuracy

`npm run bench` runs the 15 sample orders through the real pipeline with your AI settings and reports
line accuracy, customer accuracy, flag recall and "silent errors" (wrong lines nobody was warned about).
Current results are in [docs/benchmark.md](docs/benchmark.md).

## How it is built

One Node.js process: a [Hono](https://hono.dev) API, a background job runner and SQLite (built into
Node), plus a React web app. No other services are required.

```
src/
  intake/       email (IMAP) and uploads; detects file types by content; de-duplicates
  prepare/      PDF text, scan rendering, images, spreadsheets
  ai/           one small client for OpenAI-compatible and Anthropic APIs
  pipeline/     extraction, customer identification, catalogue matching, checks
  orders/       review actions, approval, posting
  connectors/   CSV export and QuickBooks Online
  jobs/         retries with back-off, crash recovery
web/            the React interface
samples/        fictional distributor, sample orders and expected results
```

## Development

```bash
npm run dev        # API with reload on http://localhost:3000
npx vite web       # web app with reload on http://localhost:5173 (proxies /api)
npm test           # unit and API tests
npm run typecheck
npm run bench      # accuracy benchmark (uses your AI key)
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Security notes: [docs/security.md](docs/security.md).

## License

MIT © Duya Labs

# Accuracy benchmark

`npm run bench` runs every sample order in `samples/` through the real pipeline with the AI provider
configured in `.env`, then compares the result with the expected answer in `samples/manifest.json`.

It reports:

- **Line accuracy**: lines matched to the right catalogue product with the right quantity.
- **Customer accuracy**: orders assigned to the right customer (and non-orders correctly ignored).
- **Header accuracy**: PO numbers and delivery dates.
- **Flag recall**: problems the sample is designed to trigger (wrong price, wrong unit, duplicate PO,
  unknown customer, vague lines) that were actually flagged.
- **Silent errors**: wrong lines that carry **no** flag, so a person would not be warned. This must be 0;
  the command exits with an error otherwise.

The sample set is small (15 documents, 70 lines) and written for this project, so treat the numbers as
a regression check for prompts and models, not as a promise about every real-world order.

## Results

| Date | Text model | Vision model | Lines | Customers | Header | Flags | Silent errors |
|---|---|---|---|---|---|---|---|
| 2026-12-02 | minimaxai/minimax-m3.1-flash | nvidia/nemotron-3.5-super-vl-120b-a12b | 100% | 100% | 100% | 100% | 0 |

Both models were used through NVIDIA's OpenAI-compatible API (free tier). A run takes several minutes
mainly because the free tier rate-limits requests; PromptOrders waits and retries automatically.

To compare another model, change `AI_TEXT_MODEL` / `AI_VISION_MODEL` (or the provider) in `.env`, run
`npm run bench`, and add a row here.

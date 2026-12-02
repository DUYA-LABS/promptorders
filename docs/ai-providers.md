# AI providers

PromptOrders needs two kinds of model:

- a **text model** for emails, text PDFs and spreadsheets, and for choosing catalogue matches;
- a **vision model** (accepts images) for scanned PDFs and phone photos.

They can be the same model. Set them in `.env` and test with `npm run check-ai`.

## OpenAI-compatible APIs (`AI_PROVIDER=openai`)

Most providers speak the OpenAI chat-completions format. Set `AI_BASE_URL` to the provider's `/v1` URL.

**OpenAI**

```ini
AI_PROVIDER=openai
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=sk-...
AI_TEXT_MODEL=<a current OpenAI model id>
AI_VISION_MODEL=<a model id that accepts images>
```

**NVIDIA** (free tier available at build.nvidia.com; rate-limited, so large batches are slower)

```ini
AI_PROVIDER=openai
AI_BASE_URL=https://integrate.api.nvidia.com/v1
AI_API_KEY=nvapi-...
AI_TEXT_MODEL=minimaxai/minimax-m3.1-flash
AI_VISION_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b
```

**OpenRouter**

```ini
AI_PROVIDER=openai
AI_BASE_URL=https://openrouter.ai/api/v1
AI_API_KEY=sk-or-...
AI_TEXT_MODEL=<any model id from openrouter.ai/models>
AI_VISION_MODEL=<a model id that accepts images>
```

**Ollama (runs on your own machine; no data leaves it)**

```ini
AI_PROVIDER=openai
AI_BASE_URL=http://localhost:11434/v1
AI_API_KEY=
AI_TEXT_MODEL=<a model you pulled with ollama pull>
AI_VISION_MODEL=<a vision model you pulled>
```

Small local models are less accurate. Run `npm run bench` to see how a model does on the samples before
relying on it.

## Anthropic (`AI_PROVIDER=anthropic`)

```ini
AI_PROVIDER=anthropic
AI_BASE_URL=https://api.anthropic.com/v1
AI_API_KEY=sk-ant-...
AI_TEXT_MODEL=<a current Claude model id>
AI_VISION_MODEL=<a current Claude model id>
```

## What is sent to the provider

For each order document: its text, or page images for scans and photos, plus the sender's address and
the email subject. For matching, one order line at a time with up to 8 candidate catalogue items
(SKU, name, description, unit). Nothing else from your database is sent.

## When the provider is down or rate-limited

PromptOrders waits and retries (it follows the provider's `Retry-After`), then puts the document back in
the queue and tries again with growing pauses. After repeated failures the document is marked
"could not be read" with the reason, and you can press **Process again**.

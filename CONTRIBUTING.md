# Contributing

Thanks for helping. A few things keep PromptOrders trustworthy:

1. **Never let a wrong order through silently.** Any change to extraction, matching or checks must keep
   `npm run bench` at **0 silent errors**. Include before/after benchmark numbers in the pull request.
2. **The AI only chooses; it never invents.** Products must come from the catalogue, prices from the
   catalogue.
3. **Tests first.** `npm test` and `npm run typecheck` must pass. Add a test for every bug you fix.
4. **Small changes.** One feature or fix per pull request.
5. **No real customer data** in issues, tests or samples. Use the fictional distributor in `samples/`
   (emails on the `.test` domain). Regenerate it with `npm run samples`.

## Adding a connector

Implement the `Connector` interface in `src/connectors/types.ts` (`status`, `postOrder`, and optionally
`syncCatalogue`/`syncCustomers`), keep provider-specific code inside its own file, and use the order's
`idempotencyKey` so retries cannot create duplicates. See `src/connectors/qbo.ts`.

## Adding an AI provider

If it speaks the OpenAI chat-completions format, it already works: set `AI_BASE_URL`. Otherwise add an
adapter in `src/ai/index.ts` next to the Anthropic one.

import { z } from 'zod';
import type { AiConfig } from '../config.js';

export type AiImage = { mime: string; base64: string };

export type AiRequest<T> = {
  system: string;
  text?: string;
  images?: AiImage[];
  schema: z.ZodType<T>;
  schemaName: string;
  vision?: boolean;
};

export interface AiClient {
  json<T>(req: AiRequest<T>): Promise<T>;
  readonly models: { text: string; vision: string };
}

/** The model answered, but not with valid data for the schema (after one corrective retry). */
export class AiOutputError extends Error {}
/** The provider could not be reached, refused the key, or kept failing. */
export class AiUnavailableError extends Error {}

type Deps = { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

type Msg = { role: 'user' | 'assistant'; text: string; images?: AiImage[] };

export function createAiClient(cfg: AiConfig, deps: Deps = {}): AiClient {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs ?? 180_000;
  let jsonModeSupported = true;

  async function post(url: string, headers: Record<string, string>, payload: unknown): Promise<unknown> {
    const delays = [1000, 4000];
    const rateLimitDelays = [3000, 8000, 20000, 40000];
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        if (attempt < delays.length) {
          await sleep(delays[attempt]!);
          continue;
        }
        throw new AiUnavailableError(`Could not reach the AI provider (${(e as Error).name})`);
      }
      if (res.ok) return res.json();
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      if (res.status === 401 || res.status === 403) throw new AiUnavailableError('The AI provider rejected the API key. Check AI_API_KEY.');
      if (res.status === 400 && /response_format|json_object|json mode/i.test(detail) && jsonModeSupported) {
        jsonModeSupported = false;
        throw new RetryWithoutJsonMode();
      }
      if (res.status === 429 && attempt < rateLimitDelays.length) {
        // Rate limited: wait as long as the provider asks (capped), else back off progressively.
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : rateLimitDelays[attempt]!);
        continue;
      }
      if (res.status >= 500 && attempt < delays.length) {
        await sleep(delays[attempt]!);
        continue;
      }
      throw new AiUnavailableError(`The AI provider returned HTTP ${res.status}: ${detail.replace(cfg.apiKey || '\u0000', '***')}`);
    }
  }

  async function complete(system: string, messages: Msg[], model: string): Promise<string> {
    if (cfg.provider === 'anthropic') {
      const out = (await post(
        `${cfg.baseUrl}/messages`,
        { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
        {
          model,
          max_tokens: 8192,
          temperature: 0,
          system,
          messages: messages.map((m) => ({
            role: m.role,
            content: [
              ...(m.images ?? []).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } })),
              { type: 'text', text: m.text },
            ],
          })),
        },
      )) as { content?: { type: string; text?: string }[] };
      return (out.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    }

    const body = (jsonMode: boolean) => ({
      model,
      temperature: 0,
      max_tokens: 8192,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: system },
        ...messages.map((m) =>
          m.images?.length
            ? {
                role: m.role,
                content: [
                  { type: 'text', text: m.text },
                  ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } })),
                ],
              }
            : { role: m.role, content: m.text },
        ),
      ],
    });
    const headers: Record<string, string> = cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {};
    let out: { choices?: { message?: { content?: string | null } }[] };
    try {
      out = (await post(`${cfg.baseUrl}/chat/completions`, headers, body(jsonModeSupported))) as typeof out;
    } catch (e) {
      if (!(e instanceof RetryWithoutJsonMode)) throw e;
      out = (await post(`${cfg.baseUrl}/chat/completions`, headers, body(false))) as typeof out;
    }
    return out.choices?.[0]?.message?.content ?? '';
  }

  return {
    models: { text: cfg.textModel, vision: cfg.visionModel },
    async json<T>(req: AiRequest<T>): Promise<T> {
      const model = req.vision ? cfg.visionModel : cfg.textModel;
      // Describe the input side: our schemas normalise model output with transforms, which have no JSON Schema form.
      const jsonSchema = JSON.stringify(z.toJSONSchema(req.schema, { io: 'input', unrepresentable: 'any' }));
      const system = `${req.system}\n\nReply with one JSON object only (no prose, no code fences) matching this JSON Schema named ${req.schemaName}:\n${jsonSchema}`;
      const messages: Msg[] = [{ role: 'user', text: req.text ?? '(see the attached images)', images: req.images }];

      let lastProblem = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await complete(system, messages, model);
        const parsed = parseJsonLoose(raw);
        if (parsed.ok) {
          const v = req.schema.safeParse(parsed.value);
          if (v.success) return v.data;
          lastProblem = v.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
        } else lastProblem = 'the reply was not valid JSON';
        messages.push({ role: 'assistant', text: raw.slice(0, 4000) });
        messages.push({ role: 'user', text: `Your reply did not match the schema (${lastProblem}). Reply again with corrected JSON only.` });
      }
      throw new AiOutputError(`The AI reply could not be used: ${lastProblem}`);
    },
  };
}

class RetryWithoutJsonMode extends Error {}

/** Pulls a JSON object out of a model reply that may contain reasoning tags or code fences. */
export function parseJsonLoose(raw: string): { ok: true; value: unknown } | { ok: false } {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end <= start) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(s.slice(start, end + 1)) };
  } catch {
    return { ok: false };
  }
}

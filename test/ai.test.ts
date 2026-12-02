import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { createAiClient, AiOutputError, AiUnavailableError } from '../src/ai/index.js';
import type { AiConfig } from '../src/config.js';

const schema = z.object({ answer: z.number() });
const openaiCfg: AiConfig = { provider: 'openai', baseUrl: 'https://api.test/v1', apiKey: 'sk-test', textModel: 'txt', visionModel: 'vis' };
const anthropicCfg: AiConfig = { ...openaiCfg, provider: 'anthropic', baseUrl: 'https://anthropic.test/v1' };

type Call = { url: string; body: any; headers: Record<string, string> };

function fakeFetch(replies: (string | { status: number; text?: string })[]) {
  const calls: Call[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
    const next = replies.shift();
    if (next === undefined) throw new Error('no more replies');
    if (typeof next === 'object') return new Response(next.text ?? 'err', { status: next.status });
    const isAnthropic = String(url).includes('anthropic');
    const payload = isAnthropic ? { content: [{ type: 'text', text: next }] } : { choices: [{ message: { content: next } }] };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  return { fn: fn as typeof fetch, calls };
}

const noSleep = async () => {};
const ask = { system: 'sys', text: 'hi', schema, schemaName: 'Answer' };

describe('AI client (openai-compatible)', () => {
  it('returns validated JSON', async () => {
    const f = fakeFetch(['{"answer": 42}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json(ask)).toEqual({ answer: 42 });
    expect(f.calls[0]!.url).toBe('https://api.test/v1/chat/completions');
    expect(f.calls[0]!.body.model).toBe('txt');
    expect(f.calls[0]!.headers.authorization).toBe('Bearer sk-test');
  });

  it('accepts fenced JSON and strips reasoning tags', async () => {
    const f = fakeFetch(['<think>hmm {"answer": 1}</think>\n```json\n{"answer": 7}\n```']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json(ask)).toEqual({ answer: 7 });
  });

  it('retries once with the validation error, then succeeds', async () => {
    const f = fakeFetch(['{"answer": "x"}', '{"answer": 3}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json(ask)).toEqual({ answer: 3 });
    expect(f.calls).toHaveLength(2);
    expect(JSON.stringify(f.calls[1]!.body.messages)).toMatch(/did not match/);
  });

  it('throws AiOutputError after two bad answers', async () => {
    const f = fakeFetch(['not json', '{"nope": true}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    await expect(ai.json(ask)).rejects.toBeInstanceOf(AiOutputError);
  });

  it('retries rate limits and server errors', async () => {
    const f = fakeFetch([{ status: 429 }, { status: 503 }, '{"answer": 5}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json(ask)).toEqual({ answer: 5 });
  });

  it('gives up with AiUnavailableError after repeated failures, without leaking the key', async () => {
    const f = fakeFetch([{ status: 500 }, { status: 500 }, { status: 500 }]);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    const err = await ai.json(ask).catch((e) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
    expect(String(err.message)).not.toContain('sk-test');
  });

  it('does not retry a 401 (bad key)', async () => {
    const f = fakeFetch([{ status: 401, text: 'invalid key' }]);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    await expect(ai.json(ask)).rejects.toThrow(/rejected the API key/);
    expect(f.calls).toHaveLength(1);
  });

  it('falls back when the provider rejects response_format', async () => {
    const f = fakeFetch([{ status: 400, text: 'response_format is not supported' }, '{"answer": 9}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json(ask)).toEqual({ answer: 9 });
    expect(f.calls[0]!.body.response_format).toBeDefined();
    expect(f.calls[1]!.body.response_format).toBeUndefined();
  });

  it('sends images to the vision model as data URLs', async () => {
    const f = fakeFetch(['{"answer": 1}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    await ai.json({ ...ask, images: [{ mime: 'image/png', base64: 'AAAA' }], vision: true });
    const content = f.calls[0]!.body.messages[1].content;
    expect(f.calls[0]!.body.model).toBe('vis');
    expect(content).toContainEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
  });
});

describe('AI client (anthropic)', () => {
  it('uses the Messages API with image blocks', async () => {
    const f = fakeFetch(['{"answer": 2}']);
    const ai = createAiClient(anthropicCfg, { fetch: f.fn, sleep: noSleep });
    expect(await ai.json({ ...ask, images: [{ mime: 'image/jpeg', base64: 'BBBB' }], vision: true })).toEqual({ answer: 2 });
    const call = f.calls[0]!;
    expect(call.url).toBe('https://anthropic.test/v1/messages');
    expect(call.headers['x-api-key']).toBe('sk-test');
    expect(call.body.system).toContain('sys');
    expect(call.body.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } });
  });
});

describe('AI client with transforming schemas', () => {
  it('can describe a schema that uses transforms (regression: toJSONSchema threw)', async () => {
    const f = fakeFetch(['{"name": "  x  "}']);
    const ai = createAiClient(openaiCfg, { fetch: f.fn, sleep: noSleep });
    const s = z.object({ name: z.string().transform((v) => v.trim()) });
    expect(await ai.json({ system: 's', text: 't', schema: s, schemaName: 'S' })).toEqual({ name: 'x' });
  });
});

describe('rate limits', () => {
  it('waits as long as Retry-After asks', async () => {
    const waits: number[] = [];
    const calls: number[] = [];
    const fn = (async () => {
      calls.push(1);
      return calls.length === 1
        ? new Response('slow down', { status: 429, headers: { 'retry-after': '7' } })
        : new Response(JSON.stringify({ choices: [{ message: { content: '{"answer": 1}' } }] }), { status: 200 });
    }) as typeof fetch;
    const ai = createAiClient(openaiCfg, { fetch: fn, sleep: async (ms) => void waits.push(ms) });
    expect(await ai.json(ask)).toEqual({ answer: 1 });
    expect(waits).toEqual([7000]);
  });
});

import { z } from 'zod';
import type { Db } from '../db/index.js';
import { AiOutputError, type AiClient } from '../ai/index.js';
import { searchCatalogue, type CatalogueItem } from '../catalogue/repo.js';

export type MatchSource = 'sku' | 'alias' | 'ai';
export type MatchResult = { sku: string | null; source: MatchSource | null; candidates: string[] };
export type LineToMatch = { rawText: string; sku?: string; customerCode?: string; unit?: string };

/** "hlf-1001 " → "HLF1001": codes are compared without case, spaces or punctuation. */
export const normaliseCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** What a customer wrote, reduced to a stable key for remembering what they meant. */
export function normaliseText(s: string): string {
  return s
    .toLowerCase()
    .replace(/^\s*\d+(\.\d+)?\s*(x\s*)?(cs|cases?|ea|each|bx|box(es)?|pk|packs?|bags?|bg|rolls?|rl|dz|dozen|lbs?|kg|oz|gal(lons?)?)?\b\.?/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 200);
}

function itemByCode(db: Db, code: string): CatalogueItem | null {
  const key = normaliseCode(code);
  if (!key) return null;
  const row = db
    .prepare(
      `SELECT * FROM catalogue_items WHERE active = 1 AND
       upper(replace(replace(replace(replace(replace(sku, '-', ''), ' ', ''), '.', ''), '/', ''), '_', '')) = ?`,
    )
    .get(key) as CatalogueItem | undefined;
  return row ? { ...row } : null;
}

function aliasSku(db: Db, customerId: number, kind: 'code' | 'text', value: string): string | null {
  if (!value) return null;
  const row = db.prepare('SELECT sku FROM customer_aliases WHERE customer_id = ? AND kind = ? AND value = ?').get(customerId, kind, value) as
    | { sku: string }
    | undefined;
  // An alias can outlive its catalogue item; only trust it if the item still exists.
  return row && itemByCode(db, row.sku) ? row.sku : null;
}

const ChoiceSchema = z.object({
  sku: z.string().nullable().describe('The SKU of the matching item, copied exactly from the list, or null if none clearly matches'),
});

const CHOOSE_SYSTEM = `You match one line of a customer's purchase order to a supplier's catalogue.
You get the order line and a short list of catalogue items. Choose the single item the customer clearly means.
Pay close attention to size, colour, pack size, flavour and material: if the line says "large" and only "medium" is listed, that is NOT a match.
Units and pack quantities are checked separately: "cases", "cs" and "case" are the same thing, and a line ordered in a different unit can still be the right product.
If no item clearly matches, or two items are equally likely, answer null. A wrong match is much worse than null.`;

export async function matchLine(db: Db, ai: AiClient | null, customerId: number | null, line: LineToMatch): Promise<MatchResult> {
  // 1. The supplier's own SKU, written on the order.
  if (line.sku) {
    const item = itemByCode(db, line.sku);
    if (item) return { sku: item.sku, source: 'sku', candidates: [] };
  }
  // 2. What this customer has meant before (learned from corrections and approvals).
  if (customerId) {
    for (const code of [line.customerCode, line.sku]) {
      const hit = code ? aliasSku(db, customerId, 'code', normaliseCode(code)) : null;
      if (hit) return { sku: hit, source: 'alias', candidates: [] };
    }
    const byText = aliasSku(db, customerId, 'text', normaliseText(line.rawText));
    if (byText) return { sku: byText, source: 'alias', candidates: [] };
  }
  // 3. Search the catalogue, then let the AI pick from that shortlist only.
  const shortlist = searchCatalogue(db, [line.rawText, line.sku, line.customerCode].filter(Boolean).join(' '), 8);
  const candidates = shortlist.map((i) => i.sku);
  if (!shortlist.length || !ai) return { sku: null, source: null, candidates };

  const list = shortlist.map((i) => `- SKU ${i.sku}: ${i.name}${i.description ? ` (${i.description})` : ''}, sold per ${i.unit}`).join('\n');
  try {
    const choice = await ai.json({
      system: CHOOSE_SYSTEM,
      text: `Order line: "${line.rawText}"${line.unit ? ` (unit: ${line.unit})` : ''}\n\nCatalogue items:\n${list}`,
      schema: ChoiceSchema,
      schemaName: 'Choice',
    });
    // The AI may only choose from the list we gave it. Anything else is treated as "no match".
    const picked = choice.sku ? shortlist.find((i) => normaliseCode(i.sku) === normaliseCode(choice.sku!)) : undefined;
    return picked ? { sku: picked.sku, source: 'ai', candidates } : { sku: null, source: null, candidates };
  } catch (e) {
    // An unusable answer means "no match": a person picks the product. An outage is different:
    // it is passed up so the whole document is retried later instead of creating needless review work.
    if (e instanceof AiOutputError) return { sku: null, source: null, candidates };
    throw e;
  }
}

/** Remembers what a customer meant by a line, so the next order matches without asking. */
export function saveAlias(db: Db, customerId: number, line: { raw_code: string | null; raw_text: string }, sku: string): void {
  const upsert = db.prepare(
    `INSERT INTO customer_aliases (customer_id, kind, value, sku) VALUES (?, ?, ?, ?)
     ON CONFLICT (customer_id, kind, value) DO UPDATE SET sku = excluded.sku`,
  );
  if (line.raw_code && normaliseCode(line.raw_code) && !itemByCode(db, line.raw_code)) upsert.run(customerId, 'code', normaliseCode(line.raw_code), sku);
  const text = normaliseText(line.raw_text);
  if (text) upsert.run(customerId, 'text', text, sku);
}

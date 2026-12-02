import { z } from 'zod';
import type { AiClient } from '../ai/index.js';
import type { Prepared } from '../prepare/index.js';

/** Models often write null for "not present" and numbers as strings; normalise both. */
const optText = z
  .string()
  .nullish()
  .transform((v) => (v == null || v.trim() === '' ? undefined : v.trim()));

const num = z.preprocess((v) => (typeof v === 'string' ? Number(v.replace(/[$,\s]/g, '')) : v), z.number().finite());

const isoDate = z
  .string()
  .nullish()
  .transform((v, ctx) => {
    if (v == null || v.trim() === '') return undefined;
    const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const d = m ? new Date(`${v.trim()}T00:00:00Z`) : null;
    if (!m || !d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v.trim()) {
      ctx.addIssue({ code: 'custom', message: 'must be a real date written YYYY-MM-DD' });
      return z.NEVER;
    }
    return v.trim();
  });

export const LineSchema = z.object({
  rawText: z.string().min(1).describe('The line exactly as written, including product description'),
  customerCode: optText.describe("The buyer's own item code, if the line shows one separate from the supplier SKU"),
  sku: optText.describe('The supplier item code / SKU exactly as written, if present'),
  quantity: num.pipe(z.number().positive()).describe('How many were ordered, as a number'),
  unit: optText.describe('Unit as written, e.g. cs, case, ea, box, lb'),
  unitPrice: num.pipe(z.number().nonnegative()).nullish().transform((v) => v ?? undefined).describe('Price per unit if written; never guess'),
});

export const OrderSchema = z.object({
  poNumber: optText.describe('Purchase order number'),
  customerName: optText.describe('The buying business name'),
  shipDate: isoDate.describe('Requested delivery/ship date as YYYY-MM-DD'),
  shipTo: optText.describe('Delivery address'),
  notes: optText.describe('Delivery instructions or other notes'),
  lines: z.array(LineSchema).max(300),
});

export const ExtractedSchema = z.object({
  isOrder: z.boolean().describe('true only if this asks the supplier to deliver goods'),
  orders: z.array(OrderSchema).max(20),
});

export type ExtractedOrder = z.infer<typeof OrderSchema>;
export type ExtractedLine = z.infer<typeof LineSchema>;
export type Extracted = z.infer<typeof ExtractedSchema>;

export const EXTRACT_SYSTEM = `You read purchase orders that wholesale food-service and supply distributors receive from their customers (restaurants, shops, contractors). Orders arrive as PDFs, scans, photos, spreadsheets or plain emails, often informal.

Rules:
- isOrder is false for anything that does not ask for goods to be delivered (newsletters, invoices from others, questions, thank-you notes, out-of-office replies). Then orders is [].
- One document can contain several separate orders (for example different PO numbers or delivery addresses). Return each separately. Otherwise return one order.
- One line per product ordered. Ignore subtotal, tax, shipping and total rows.
- Copy SKUs, item codes and PO numbers exactly as written. Never invent or "correct" a code.
- If the line shows two codes, the supplier's code goes in sku and the buyer's own code in customerCode. If you cannot tell whose code it is, put it in sku.
- quantity is a number. "2 cs" means quantity 2, unit "cs". "a dozen" is 12 only if no unit "dz" is used.
- unitPrice only if a price per unit is written on that line. Never compute or guess prices.
- Resolve relative dates ("next Tuesday", "tomorrow") against today's date given below, as YYYY-MM-DD. If no date is given, leave shipDate empty.
- For text like "same as last week", "the usual" or anything you cannot turn into a specific product and quantity, still output a line with the words in rawText and your best quantity (1 if none), and no sku.
- Leave a field empty rather than guessing.`;

export async function extractOrders(
  ai: AiClient,
  prepared: Prepared,
  ctx: { today: string; sender?: string | null; subject?: string | null },
): Promise<Extracted> {
  const header = [`Today is ${ctx.today}.`, ctx.sender ? `Sender email: ${ctx.sender}` : '', ctx.subject ? `Email subject: ${ctx.subject}` : '']
    .filter(Boolean)
    .join('\n');
  const body =
    prepared.kind === 'sheet'
      ? `The order is a spreadsheet (tab-separated):\n\n${prepared.text}`
      : prepared.images.length
        ? 'The order is in the attached page image(s).'
        : `The order document:\n\n${prepared.text}`;
  return ai.json({
    system: EXTRACT_SYSTEM,
    text: `${header}\n\n${body}`,
    images: prepared.images,
    vision: prepared.images.length > 0,
    schema: ExtractedSchema,
    schemaName: 'ExtractedOrders',
  });
}

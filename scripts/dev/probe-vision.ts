// Dev-only: checks the configured vision model can read a scanned order.
import '../../src/quiet-warnings.js';
import { z } from 'zod';
import { loadConfig } from '../../src/config.js';
import { createAiClient } from '../../src/ai/index.js';
import { prepareDocument } from '../../src/prepare/index.js';
import { scannedPdf } from '../../test/fixtures.js';

process.loadEnvFile();
const cfg = loadConfig(process.env);
if (!cfg.ai) throw new Error('AI not configured');
const ai = createAiClient(cfg.ai);
const prepared = await prepareDocument('application/pdf', await scannedPdf(['PURCHASE ORDER  PO# 5512', 'Ship to: 40 Dock Rd', '4 cs  HLF-2001 paper towel', '10 bx nitrile gloves large']));
const t0 = Date.now();
const out = await ai.json({
  system: 'You extract purchase order lines from images.',
  images: prepared.images,
  vision: true,
  schema: z.object({ poNumber: z.string(), lines: z.array(z.object({ text: z.string(), quantity: z.number(), unit: z.string().optional() })) }),
  schemaName: 'Order',
});
console.log(prepared.kind, Date.now() - t0, 'ms', JSON.stringify(out));

// Dev-only: checks the configured AI provider answers with schema-valid JSON.
import '../../src/quiet-warnings.js';
import { z } from 'zod';
import { loadConfig } from '../../src/config.js';
import { createAiClient } from '../../src/ai/index.js';

process.loadEnvFile();
const cfg = loadConfig(process.env);
if (!cfg.ai) throw new Error('AI not configured');
const ai = createAiClient(cfg.ai);
const t0 = Date.now();
const out = await ai.json({
  system: 'You extract purchase order lines.',
  text: 'Hi team, please send 3 cases of HLF-1001 nitrile gloves and 12 rolls paper towel. PO 7781. Thanks, Dana',
  schema: z.object({ poNumber: z.string(), lines: z.array(z.object({ text: z.string(), quantity: z.number(), unit: z.string().optional() })) }),
  schemaName: 'Order',
});
console.log(Date.now() - t0, 'ms', JSON.stringify(out));

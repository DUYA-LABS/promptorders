import { describe, it, expect } from 'vitest';
import { prepareDocument, PrepareError } from '../src/prepare/index.js';
import { textPdf, scannedPdf, pngWithText, xlsx } from './fixtures.js';

describe('prepareDocument', () => {
  it('reads the text layer of a normal PDF', async () => {
    const bytes = await textPdf(['PURCHASE ORDER', 'PO Number: 7781', 'HLF-1001  Nitrile gloves L  3 cs']);
    const p = await prepareDocument('application/pdf', bytes);
    expect(p.kind).toBe('pdf_text');
    expect(p.text).toContain('PO Number: 7781');
    expect(p.images).toHaveLength(0);
  });

  it('renders a scanned PDF to page images', async () => {
    const p = await prepareDocument('application/pdf', await scannedPdf(['PO 5512', '4 cs paper towels']));
    expect(p.kind).toBe('pdf_scan');
    expect(p.images).toHaveLength(1);
    expect(p.images[0]!.mime).toBe('image/jpeg');
  });

  it('passes images through, shrinking very large ones', async () => {
    const p = await prepareDocument('image/png', pngWithText(['hello'], 4000, 3000));
    expect(p.kind).toBe('image');
    const { width } = await import('@napi-rs/canvas').then(async (m) => m.loadImage(Buffer.from(p.images[0]!.base64, 'base64')));
    expect(width).toBeLessThanOrEqual(2000);
  });

  it('turns a spreadsheet into tab-separated text', async () => {
    const p = await prepareDocument('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await xlsx([['Item', 'Qty'], ['HLF-1001', 3]]));
    expect(p.kind).toBe('sheet');
    expect(p.text).toContain('Item\tQty');
    expect(p.text).toContain('HLF-1001\t3');
  });

  it('keeps plain text as is', async () => {
    const p = await prepareDocument('text/plain', Buffer.from('Send 2 cs gloves'));
    expect(p).toMatchObject({ kind: 'text', text: 'Send 2 cs gloves' });
  });

  it('gives a readable error for a damaged PDF', async () => {
    await expect(prepareDocument('application/pdf', Buffer.from('%PDF-1.4\nthis is not really a pdf'))).rejects.toBeInstanceOf(PrepareError);
  });

  it('gives a readable error for a broken image', async () => {
    await expect(prepareDocument('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).rejects.toBeInstanceOf(PrepareError);
  });
});

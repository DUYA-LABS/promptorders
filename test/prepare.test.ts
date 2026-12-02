import { describe, it, expect } from 'vitest';
import { prepareDocument, PrepareError, safeScale, PAGE_PIXEL_BUDGET } from '../src/prepare/index.js';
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

describe('oversized PDF pages', () => {
  it('renders a page with an enormous declared size within the pixel budget', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const png = await doc.embedPng((await import('./fixtures.js')).pngWithText(['PO 9']));
    const page = doc.addPage([14000, 14000]);
    page.drawImage(png, { x: 0, y: 0, width: 14000, height: 14000 });
    const p = await prepareDocument('application/pdf', await doc.save());
    const { loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(Buffer.from(p.images[0]!.base64, 'base64'));
    expect(img.width * img.height).toBeLessThanOrEqual(4_100_000);
  });
});

describe('safeScale', () => {
  const fakePdf = (w: number, h: number) => ({ getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: w * scale, height: h * scale }) }) });
  it('keeps the normal zoom for ordinary pages', async () => {
    expect(await safeScale(fakePdf(612, 792), 1, 2)).toBe(2);
  });
  it('lowers the zoom so a huge page stays within the pixel budget', async () => {
    const s = await safeScale(fakePdf(14000, 14000), 1, 2);
    expect(14000 * s * 14000 * s).toBeLessThanOrEqual(PAGE_PIXEL_BUDGET + 1);
  });
});

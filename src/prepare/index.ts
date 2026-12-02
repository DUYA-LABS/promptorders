import { getDocumentProxy, extractText, renderPageAsImage } from 'unpdf';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import ExcelJS from 'exceljs';
import type { AiImage } from '../ai/index.js';

export type Prepared = {
  kind: 'pdf_text' | 'pdf_scan' | 'image' | 'sheet' | 'text';
  text: string;
  images: AiImage[];
};

/** The document could not be read; the message is safe to show to the user. */
export class PrepareError extends Error {}

const MAX_PAGES = 5;
const MAX_SIDE = 2000;
const MIN_TEXT_PER_PAGE = 40;
const MAX_SHEET_ROWS = 500;
const MAX_TEXT = 60_000;

const canvasImport = () => import('@napi-rs/canvas');

export async function prepareDocument(mime: string, bytes: Uint8Array): Promise<Prepared> {
  if (mime === 'application/pdf') return preparePdf(bytes);
  if (mime === 'image/png' || mime === 'image/jpeg') return { kind: 'image', text: '', images: [await normaliseImage(bytes)] };
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return prepareSheet(bytes);
  return { kind: 'text', text: new TextDecoder('utf-8').decode(bytes).slice(0, MAX_TEXT), images: [] };
}

async function preparePdf(bytes: Uint8Array): Promise<Prepared> {
  let pdf;
  try {
    // pdf.js takes ownership of the buffer it is given, so pass a copy.
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'PasswordException') throw new PrepareError('The PDF is password-protected. Ask the customer for an unprotected copy.');
    throw new PrepareError('The PDF is damaged and could not be opened.');
  }
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const pages = (text as string[]).slice(0, MAX_PAGES);
    const meaningful = pages.join('').replace(/\s/g, '').length;
    if (meaningful >= MIN_TEXT_PER_PAGE * pages.length) {
      const note = totalPages > MAX_PAGES ? `\n\n[Only the first ${MAX_PAGES} of ${totalPages} pages were read.]` : '';
      return { kind: 'pdf_text', text: pages.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n').slice(0, MAX_TEXT) + note, images: [] };
    }
    // No usable text layer: a scan or a fax. Render pages so a vision model can read them.
    const images: AiImage[] = [];
    for (let p = 1; p <= Math.min(totalPages, MAX_PAGES); p++) {
      const png = await renderPageAsImage(pdf, p, { canvasImport, scale: await safeScale(pdf, p, 2) });
      images.push(await normaliseImage(png));
    }
    return { kind: 'pdf_scan', text: '', images };
  } catch (e) {
    if (e instanceof PrepareError) throw e;
    throw new PrepareError('The PDF could not be read.');
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

/** Decodes an image, shrinks it to at most 2000 px on the long side and re-encodes it as JPEG. */
async function normaliseImage(bytes: Uint8Array): Promise<AiImage> {
  let img;
  try {
    img = await loadImage(Buffer.from(bytes));
  } catch {
    throw new PrepareError('The image is damaged and could not be opened.');
  }
  if (img.width * img.height > 50_000_000) throw new PrepareError('The image is too large to process.');
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { mime: 'image/jpeg', base64: (await canvas.encode('jpeg', 88)).toString('base64') };
}

async function prepareSheet(bytes: Uint8Array): Promise<Prepared> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new PrepareError('The spreadsheet is damaged and could not be opened.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new PrepareError('The spreadsheet has no sheets.');
  const lines: string[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    if (lines.length >= MAX_SHEET_ROWS) return;
    const cells = (row.values as ExcelJS.CellValue[]).slice(1).map(cellText);
    if (cells.some((c) => c !== '')) lines.push(cells.join('\t'));
  });
  return { kind: 'sheet', text: lines.join('\n').slice(0, MAX_TEXT), images: [] };
}

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v && v.result != null) return cellText(v.result as ExcelJS.CellValue);
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return String(v.text);
    return '';
  }
  return String(v).replace(/[\t\r\n]+/g, ' ');
}

/** Most pixels we will draw for one page (about 2000 x 2000). */
export const PAGE_PIXEL_BUDGET = 4_000_000;

/**
 * Zoom for rendering a PDF page, lowered so the image stays within the pixel budget. A PDF can declare
 * an enormous page size; drawing it at a fixed zoom would try to allocate gigabytes.
 */
export async function safeScale(pdf: { getPage(n: number): Promise<{ getViewport(o: { scale: number }): { width: number; height: number } }> }, pageNo: number, wanted: number): Promise<number> {
  const { width, height } = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
  const area = Math.max(1, width * height);
  return Math.min(wanted, Math.sqrt(PAGE_PIXEL_BUDGET / area));
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { PrepareError } from './index.js';

/** Pages shown in the review screen. Orders longer than this are opened in full with "Open in new tab". */
export const MAX_PREVIEW_PAGES = 10;

/**
 * Page images of a PDF for the review screen. Browsers differ a lot in showing PDFs inline (phones often
 * download them instead), so the server renders each page once and keeps it next to the document.
 */
export async function pdfPreview(dataDir: string, documentId: number, pdfPath: string): Promise<{ pages: number }> {
  const dir = join(dataDir, 'previews');
  const meta = join(dir, `${documentId}.json`);
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8')) as { pages: number };

  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(readFileSync(join(dataDir, pdfPath))));
  } catch {
    throw new PrepareError('The PDF could not be opened for preview.');
  }
  try {
    const pages = Math.min(pdf.numPages, MAX_PREVIEW_PAGES);
    mkdirSync(dir, { recursive: true });
    for (let p = 1; p <= pages; p++) {
      const png = await renderPageAsImage(pdf, p, { canvasImport: () => import('@napi-rs/canvas'), scale: 1.5, format: 'jpeg', quality: 0.85 });
      writeFileSync(join(dir, `${documentId}-${p}.jpg`), png);
    }
    writeFileSync(meta, JSON.stringify({ pages }));
    return { pages };
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

export function previewPagePath(dataDir: string, documentId: number, page: number): string | null {
  const file = join(dataDir, 'previews', `${documentId}-${page}.jpg`);
  return existsSync(file) ? file : null;
}

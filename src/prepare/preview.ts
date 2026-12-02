import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { PrepareError, safeScale } from './index.js';

/** Pages shown in the review screen. Orders longer than this are opened in full with "Open in new tab". */
export const MAX_PREVIEW_PAGES = 10;

type Meta = { pages: number } | { error: string };

// One render per document at a time; a second viewer waits for the same result.
const inFlight = new Map<number, Promise<{ pages: number }>>();

/**
 * Page images of a PDF for the review screen. Browsers differ a lot in showing PDFs inline (phones often
 * download them instead), so the server renders each page once and keeps it next to the document.
 * Failures are remembered too, so a bad file is not rendered again on every view.
 */
export function pdfPreview(dataDir: string, documentId: number, pdfPath: string): Promise<{ pages: number }> {
  const metaFile = join(dataDir, 'previews', `${documentId}.json`);
  if (existsSync(metaFile)) {
    const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as Meta;
    return 'error' in meta ? Promise.reject(new PrepareError(meta.error)) : Promise.resolve(meta);
  }
  const running = inFlight.get(documentId);
  if (running) return running;
  const job = render(dataDir, documentId, pdfPath, metaFile).finally(() => inFlight.delete(documentId));
  inFlight.set(documentId, job);
  return job;
}

async function render(dataDir: string, documentId: number, pdfPath: string, metaFile: string): Promise<{ pages: number }> {
  const dir = join(dataDir, 'previews');
  mkdirSync(dir, { recursive: true });
  const remember = (meta: Meta) => writeFileSync(metaFile, JSON.stringify(meta));
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(readFileSync(join(dataDir, pdfPath))));
  } catch {
    remember({ error: 'The PDF could not be opened for preview.' });
    throw new PrepareError('The PDF could not be opened for preview.');
  }
  try {
    const pages = Math.min(pdf.numPages, MAX_PREVIEW_PAGES);
    for (let p = 1; p <= pages; p++) {
      const scale = await safeScale(pdf, p, 1.5);
      const jpg = await renderPageAsImage(pdf, p, { canvasImport: () => import('@napi-rs/canvas'), scale, format: 'jpeg', quality: 0.85 });
      writeFileSync(join(dir, `${documentId}-${p}.jpg`), jpg);
    }
    remember({ pages });
    return { pages };
  } catch (e) {
    remember({ error: 'The PDF pages could not be drawn for preview.' });
    throw e instanceof PrepareError ? e : new PrepareError('The PDF pages could not be drawn for preview.');
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

export function previewPagePath(dataDir: string, documentId: number, page: number): string | null {
  const file = join(dataDir, 'previews', `${documentId}-${page}.jpg`);
  return existsSync(file) ? file : null;
}

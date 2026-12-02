import { renderPageAsImage, getDocumentProxy } from 'unpdf';
import { readFileSync, writeFileSync } from 'node:fs';
const [file, out] = process.argv.slice(2) as [string, string];
const pdf = await getDocumentProxy(new Uint8Array(readFileSync(file)));
writeFileSync(out, await renderPageAsImage(pdf, 1, { canvasImport: () => import('@napi-rs/canvas'), scale: 1 }));

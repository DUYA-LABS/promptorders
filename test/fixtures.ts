import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import ExcelJS from 'exceljs';

export async function textPdf(lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  lines.forEach((l, i) => page.drawText(l, { x: 50, y: 740 - i * 18, size: 11, font }));
  return doc.save();
}

export function pngWithText(lines: string[], width = 1000, height = 700): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#111';
  ctx.font = '28px sans-serif';
  lines.forEach((l, i) => ctx.fillText(l, 40, 60 + i * 40));
  return canvas.toBuffer('image/png');
}

/** A PDF whose page is only a picture, like a scanned or faxed order. */
export async function scannedPdf(lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(pngWithText(lines));
  const page = doc.addPage([612, 792]);
  page.drawImage(png, { x: 20, y: 300, width: 572, height: 400 });
  return doc.save();
}

export async function xlsx(rows: (string | number)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Order');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

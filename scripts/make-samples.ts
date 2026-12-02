// Generates the fictional sample orders in samples/ (run once; the output is committed).
// Usage: npx tsx scripts/make-samples.ts
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import ExcelJS from 'exceljs';
import { toCsv } from '../src/csv.js';
import { CATALOGUE, CUSTOMERS, sku, type SampleItem } from './samples/catalogue.js';

const OUT = 'samples';
const DISTRIBUTOR = { name: 'Harbor Lane Foodservice Supply', email: 'orders@harborlane.test' };

type Line = { item: SampleItem | null; text?: string; code?: string; qty: number; unit?: string; price?: number };
type Expected = {
  isOrder: boolean;
  customer: string | null;
  poNumber?: string;
  shipDate?: string;
  lines: { sku: string | null; qty: number }[];
  flags: string[];
};
type Entry = { id: string; file: string; title: string; expected: Expected };
const manifest: Entry[] = [];

// Deterministic noise so regenerating gives identical files.
let seed = 20261202;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const customer = (name: string) => {
  const c = CUSTOMERS.find((x) => x.name === name);
  if (!c) throw new Error(name);
  return c;
};
const money = (v: number) => `$${v.toFixed(2)}`;

function eml(opts: { from: string; fromName: string; subject: string; body: string; date?: string; attachment?: { name: string; type: string; data: Uint8Array } }): string {
  const boundary = '----=_PromptOrdersSample';
  const head = [
    `From: ${opts.fromName} <${opts.from}>`,
    `To: ${DISTRIBUTOR.name} <${DISTRIBUTOR.email}>`,
    `Subject: ${opts.subject}`,
    `Date: ${opts.date ?? 'Wed, 02 Dec 2026 08:14:00 -0500'}`,
    `Message-ID: <${opts.subject.replace(/\W+/g, '.').toLowerCase()}.${Math.floor(rand() * 1e9)}@${opts.from.split('@')[1]}>`,
    'MIME-Version: 1.0',
  ];
  if (!opts.attachment) return [...head, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', opts.body, ''].join('\r\n');
  const b64 = Buffer.from(opts.attachment.data).toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    ...head,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.body,
    `--${boundary}`,
    `Content-Type: ${opts.attachment.type}; name="${opts.attachment.name}"`,
    `Content-Disposition: attachment; filename="${opts.attachment.name}"`,
    'Content-Transfer-Encoding: base64',
    '',
    b64,
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

function save(id: string, title: string, content: string | Uint8Array, expected: Expected, raw?: { name: string; data: Uint8Array }) {
  const file = `orders/${id}.eml`;
  writeFileSync(join(OUT, file), content);
  if (raw) writeFileSync(join(OUT, 'files', raw.name), raw.data);
  manifest.push({ id, file, title, expected });
}

// ---------- PDF purchase orders ----------
type PoDoc = {
  buyer: { name: string; ship_to: string };
  po: string;
  date: string;
  shipDate?: string;
  lines: Line[];
  layout: 'table' | 'compact' | 'formal';
  banner?: string;
  note?: string;
};

function wrapText(text: string, font: PDFFont, size: number, max: number): string[] {
  const words = text.split(' ');
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > max && cur) {
      out.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

async function poPdf(d: PoDoc): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(d.layout === 'formal' ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
  const bold = await pdf.embedFont(d.layout === 'formal' ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage([612, 792]);
  let y = 740;
  const text = (s: string, x: number, size = 10, f = font, color = rgb(0.1, 0.1, 0.1)) => page.drawText(s, { x, y, size, font: f, color });

  text(d.buyer.name, 50, 18, bold);
  y -= 16;
  text(d.buyer.ship_to, 50, 9);
  y -= 30;
  text(d.banner ?? 'PURCHASE ORDER', 50, 14, bold);
  text(`PO #: ${d.po}`, 400, 11, bold);
  y -= 16;
  text(`Vendor: ${DISTRIBUTOR.name}`, 50, 10);
  text(`Date: ${d.date}`, 400, 10);
  y -= 14;
  text(`Ship to: ${d.buyer.ship_to}`, 50, 10);
  if (d.shipDate) text(`Deliver by: ${d.shipDate}`, 400, 10);
  y -= 30;

  if (d.layout === 'compact') {
    for (const l of d.lines) {
      const desc = l.text ?? `${l.item!.name}`;
      text(`${l.qty} ${l.unit ?? l.item!.unit}  -  ${l.code ? l.code + '  ' : ''}${desc}`, 60, 11);
      y -= 20;
    }
  } else {
    const cols = d.layout === 'table' ? [50, 130, 400, 450, 510] : [50, 140, 395, 445, 505];
    const heads = ['Item #', 'Description', 'Qty', 'UOM', 'Unit price'];
    heads.forEach((h, i) => text(h, cols[i]!, 10, bold));
    y -= 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 562, y }, thickness: 0.8, color: rgb(0.4, 0.4, 0.4) });
    y -= 16;
    let total = 0;
    for (const l of d.lines) {
      if (y < 90) {
        page = pdf.addPage([612, 792]);
        y = 740;
        text(`PO #: ${d.po} (continued)`, 50, 10, bold);
        y -= 24;
      }
      const desc = wrapText(l.text ?? `${l.item!.name}, ${l.item!.description}`, font, 9.5, 255);
      text(l.code ?? l.item?.sku ?? '', cols[0]!, 9.5);
      desc.forEach((s, i) => page.drawText(s, { x: cols[1]!, y: y - i * 12, size: 9.5, font }));
      text(String(l.qty), cols[2]!, 9.5);
      text(l.unit ?? l.item!.unit.toUpperCase(), cols[3]!, 9.5);
      const price = l.price ?? l.item?.price;
      if (price != null) {
        text(money(price), cols[4]!, 9.5);
        total += price * l.qty;
      }
      y -= 12 * desc.length + 8;
    }
    y -= 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 562, y }, thickness: 0.8, color: rgb(0.4, 0.4, 0.4) });
    y -= 16;
    text('Subtotal', 430, 10, bold);
    text(money(total), 505, 10, bold);
  }
  if (d.note) {
    y -= 30;
    text(d.note, 50, 10);
  }
  y = 60;
  text('Please confirm by email. Questions: call our kitchen manager.', 50, 8, font, rgb(0.4, 0.4, 0.4));
  return pdf.save();
}

// ---------- Scanned and photographed orders ----------
function scannedImage(lines: string[], opts: { rotate: number; font: string; size: number; ruled?: boolean; jitter?: number; width?: number; height?: number }): Buffer {
  const w = opts.width ?? 1275;
  const h = opts.height ?? 1650;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = opts.ruled ? '#fbf8ee' : '#f4f4f1';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((opts.rotate * Math.PI) / 180);
  ctx.translate(-w / 2, -h / 2);
  if (opts.ruled) {
    ctx.strokeStyle = '#a9c4de';
    ctx.lineWidth = 2;
    for (let y = 160; y < h; y += 70) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#e49a9a';
    ctx.beginPath();
    ctx.moveTo(140, 0);
    ctx.lineTo(140, h);
    ctx.stroke();
  }
  ctx.fillStyle = opts.ruled ? '#1d2a6b' : '#202020';
  lines.forEach((line, i) => {
    const j = opts.jitter ?? 0;
    ctx.font = `${opts.size + (rand() - 0.5) * j}px "${opts.font}"`;
    ctx.fillText(line, (opts.ruled ? 170 : 90) + (rand() - 0.5) * j * 2, (opts.ruled ? 150 : 120) + i * (opts.ruled ? 70 : 46) + (rand() - 0.5) * j);
  });
  ctx.restore();
  // Scanner dust and toner specks.
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = `rgba(40,40,40,${rand() * 0.35})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
  }
  return canvas.toBuffer('image/png');
}

async function imagePdf(png: Buffer): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(png);
  const page = pdf.addPage([612, 792]);
  page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  return pdf.save();
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'orders'), { recursive: true });
  mkdirSync(join(OUT, 'files'), { recursive: true });

  writeFileSync(
    join(OUT, 'catalogue.csv'),
    toCsv([['sku', 'name', 'description', 'unit', 'price'], ...CATALOGUE.map((i) => [i.sku, i.name, i.description, i.unit, i.price.toFixed(2)])]),
  );
  writeFileSync(join(OUT, 'customers.csv'), toCsv([['name', 'email', 'ship_to'], ...CUSTOMERS.map((c) => [c.name, c.email, c.ship_to])]));

  const exp = (customerName: string | null, lines: Line[], flags: string[] = [], extra: Partial<Expected> = {}): Expected => ({
    isOrder: true,
    customer: customerName,
    lines: lines.map((l) => ({ sku: l.item?.sku ?? null, qty: l.qty })),
    flags,
    ...extra,
  });
  const attach = async (id: string, title: string, cust: (typeof CUSTOMERS)[number], fromName: string, subject: string, body: string, name: string, type: string, data: Uint8Array, expected: Expected) =>
    save(id, title, eml({ from: cust.email, fromName, subject, body, attachment: { name, type, data } }), expected, { name, data });

  // 01: clean, standard table PO with our SKUs and correct prices.
  const b21 = customer('Bistro 21');
  const l01: Line[] = [
    { item: sku('Nitrile gloves Large'), qty: 6 },
    { item: sku('Hot paper cup 12 oz'), qty: 4 },
    { item: sku('Hot cup lid 12-20 oz'), qty: 4 },
    { item: sku('Paper towel roll'), qty: 2 },
    { item: sku('Quat sanitizer'), qty: 3 },
  ];
  await attach('01-clean-pdf', 'Clean PDF purchase order with supplier SKUs', b21, 'Dana Whitfield', 'PO 4471', 'Hi, PO 4471 attached. Thanks!\nDana', 'PO-4471.pdf', 'application/pdf',
    await poPdf({ buyer: b21, po: '4471', date: '12/01/2026', shipDate: '12/09/2026', lines: l01, layout: 'table' }),
    exp('Bistro 21', l01, [], { poNumber: '4471', shipDate: '2026-12-09' }));

  // 02: the customer's own item codes and wording, no supplier SKUs.
  const hg = customer('Harbor Grill');
  const l02: Line[] = [
    { item: sku('Foam hinged container 9x9'), code: 'HG-114', text: 'Foam clamshell 9x9 white', qty: 10, unit: 'CS' },
    { item: sku('Fryer oil'), code: 'HG-020', text: 'Fry oil soybean 35lb jug', qty: 8, unit: 'EA' },
    { item: sku('Trash liner 55 gal'), code: 'HG-311', text: 'Trash bags 55 gallon black', qty: 3, unit: 'CS' },
    { item: sku('Ketchup packets'), code: 'HG-090', text: 'Ketchup portion packets 9g', qty: 2, unit: 'CS' },
  ];
  await attach('02-customer-codes', "PDF using the customer's own item codes", hg, 'Harbor Grill Purchasing', 'Harbor Grill order HG-2207', 'Order attached.', 'HG-2207.pdf', 'application/pdf',
    await poPdf({ buyer: hg, po: 'HG-2207', date: '12/01/2026', shipDate: '12/04/2026', lines: l02, layout: 'formal' }),
    exp('Harbor Grill', l02, ['ai_match'], { poNumber: 'HG-2207', shipDate: '2026-12-04' }));

  // 03: long, two-page PO.
  const pr = customer('Pine Ridge School Cafeteria');
  const l03: Line[] = [
    'Hamburger buns', 'Hot dog buns', 'American cheese sliced', 'Ground beef 80/20', 'Chicken breast boneless', 'French fries straight cut',
    'Ketchup packets', 'Mustard packets', 'Whole milk', 'Orange juice', 'Plastic fork medium weight', 'Plastic spoon medium weight',
    'Beverage napkin', 'Trash liner 45 gal', 'Vinyl gloves Medium', 'Romaine hearts', 'Elbow macaroni', 'Cheddar cheese shredded',
  ].map((name, i) => ({ item: sku(name), qty: [2, 2, 3, 4, 2, 6, 3, 2, 10, 6, 1, 1, 2, 2, 4, 3, 2, 2][i]! }));
  await attach('03-long-two-pages', 'Two-page school district PO with 18 lines', pr, 'Pine Ridge Food Service', 'PO PR-88123 weekly order', 'Weekly order attached. Deliver to loading dock B.', 'PR-88123.pdf', 'application/pdf',
    await poPdf({ buyer: pr, po: 'PR-88123', date: '11/30/2026', shipDate: '12/07/2026', lines: l03, layout: 'table', note: 'Deliver to loading dock B between 6 and 9 am.' }),
    exp('Pine Ridge School Cafeteria', l03, [], { poNumber: 'PR-88123', shipDate: '2026-12-07' }));

  // 04: a price on the PO that differs from the catalogue.
  const gw = customer('Golden Wok');
  const l04: Line[] = [
    { item: sku('Jasmine rice'), qty: 6, price: 27.0 },
    { item: sku('Soy sauce'), qty: 4 },
    { item: sku('Deli container 16 oz with lid'), qty: 3 },
    { item: sku('Kraft takeout box #8'), qty: 5 },
  ];
  await attach('04-price-mismatch', 'PDF with an outdated price on one line', gw, 'Golden Wok Kitchen', 'Order GW-55', 'see attached', 'GW-55.pdf', 'application/pdf',
    await poPdf({ buyer: gw, po: 'GW-55', date: '12/01/2026', shipDate: '12/03/2026', lines: l04, layout: 'table' }),
    exp('Golden Wok', l04, ['price_mismatch'], { poNumber: 'GW-55', shipDate: '2026-12-03' }));

  // 05: the same PO number as 01 sent again.
  const l05: Line[] = [{ item: sku('Nitrile gloves Large'), qty: 6 }, { item: sku('Hot paper cup 12 oz'), qty: 4 }];
  await attach('05-duplicate-po', 'The same PO number sent a second time', b21, 'Dana Whitfield', 'Re: PO 4471', 'Resending in case you did not get it.\nDana', 'PO-4471-resend.pdf', 'application/pdf',
    await poPdf({ buyer: b21, po: '4471', date: '12/02/2026', shipDate: '12/09/2026', lines: l05, layout: 'table', banner: 'PURCHASE ORDER (COPY)' }),
    exp('Bistro 21', l05, ['duplicate_po'], { poNumber: '4471' }));

  // 06: ordered in cases, but gloves are sold by the box.
  const ts = customer('Taqueria El Sol');
  const l06: Line[] = [
    { item: sku('Nitrile gloves Medium'), qty: 3, unit: 'cases' },
    { item: sku('Corn tortillas 6 in'), qty: 5, unit: 'cs' },
    { item: sku('Limes'), qty: 2, unit: 'cs' },
  ];
  await attach('06-unit-mismatch', 'Gloves ordered in cases although sold per box', ts, 'Taqueria El Sol', 'Pedido TS-301', 'Order attached, gracias', 'TS-301.pdf', 'application/pdf',
    await poPdf({ buyer: ts, po: 'TS-301', date: '12/01/2026', shipDate: '12/05/2026', lines: l06, layout: 'compact' }),
    exp('Taqueria El Sol', l06, ['unit_mismatch'], { poNumber: 'TS-301', shipDate: '2026-12-05' }));

  // 07: scanned PO (image only) with SKUs.
  const np = customer('Northside Pizza Co');
  const l07: Line[] = [
    { item: sku('Mozzarella shredded'), qty: 6 },
    { item: sku('Crushed tomatoes'), qty: 4 },
    { item: sku('Kraft bag #12'), qty: 1 },
    { item: sku('Parmesan grated'), qty: 2 },
  ];
  const png07 = scannedImage(
    ['NORTHSIDE PIZZA CO', '61 North St, Portland ME', '', 'PURCHASE ORDER   PO# NP-1902', 'Date: 12/01/2026    Need by: 12/04/2026', '',
      'ITEM        DESCRIPTION                  QTY   UOM', ...l07.map((l) => `${l.item!.sku}    ${l.item!.name.padEnd(26)}  ${l.qty}     ${l.item!.unit.toUpperCase()}`), '', 'Authorized: J. Marino'],
    { rotate: 1.2, font: 'Courier New', size: 30 },
  );
  await attach('07-scanned-pdf', 'Scanned PDF (picture only, slightly crooked)', np, 'Northside Pizza', 'scan', 'Scanned PO attached', 'scan_NP-1902.pdf', 'application/pdf', await imagePdf(png07),
    exp('Northside Pizza Co', l07, [], { poNumber: 'NP-1902', shipDate: '2026-12-04' }));

  // 08: faxed order with descriptions only.
  const sh = customer('Smokehouse 54');
  const l08: Line[] = [
    { item: sku('Bacon sliced'), qty: 3, text: 'Bacon sliced 14/18' },
    { item: sku('Hamburger buns'), qty: 4, text: 'Hamburger buns 4"' },
    { item: sku('French fries straight cut'), qty: 6, text: 'Fries straight cut 3/8' },
    { item: sku('Bar towels'), qty: 2, text: 'Bar towels (dozen)' },
  ];
  const png08 = scannedImage(
    ['FAX  -  SMOKEHOUSE 54', 'To: Harbor Lane Foodservice   From: Smokehouse 54', 'PO SH54-77   12/02/2026', '', ...l08.map((l) => `${l.qty} cs   ${l.text}`).map((s, i) => (i === 3 ? s.replace(' cs ', ' dz ') : s)), '', 'Deliver Friday 12/04. Thanks - Ray'],
    { rotate: -0.8, font: 'Arial', size: 30 },
  );
  await attach('08-fax-descriptions', 'Fax with descriptions only, no item numbers', sh, 'Ray at Smokehouse 54', 'Fax order', 'fax attached', 'fax-SH54-77.pdf', 'application/pdf', await imagePdf(png08),
    exp('Smokehouse 54', l08, ['ai_match'], { poNumber: 'SH54-77', shipDate: '2026-12-04' }));

  // 09: phone photo of a handwritten list.
  const sb = customer('Sunrise Bakery');
  const l09: Line[] = [
    { item: sku('Bread flour'), qty: 4, text: 'bread flour - 4 bags' },
    { item: sku('Granulated sugar'), qty: 3, text: 'granulated sugar 3 bags' },
    { item: sku('Large eggs'), qty: 2, text: 'eggs large x2 cs' },
    { item: sku('Butter solid salted'), qty: 1, text: 'butter (salted) 1 case' },
    { item: sku('Parchment sheets'), qty: 2, text: 'parchment sheets 2 cs' },
  ];
  const photo = createCanvas(1200, 1500);
  const img = await (await import('@napi-rs/canvas')).loadImage(scannedImage(['Order for Harbor Lane - Sunrise Bakery', ...l09.map((l) => l.text!), 'thank you! - Lin'], { rotate: -2.5, font: 'Ink Free', size: 44, ruled: true, jitter: 6, width: 1200, height: 1500 }));
  const pctx = photo.getContext('2d');
  pctx.drawImage(img, 0, 0);
  const grad = pctx.createLinearGradient(0, 0, 1200, 1500);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.18)');
  pctx.fillStyle = grad;
  pctx.fillRect(0, 0, 1200, 1500);
  await attach('09-handwritten-photo', 'Phone photo of a handwritten list', sb, 'Lin Chen', 'order', 'sent from my phone', 'IMG_2041.jpg', 'image/jpeg', await photo.encode('jpeg', 82),
    exp('Sunrise Bakery', l09, ['ai_match', 'missing_ship_date']));

  // 10: informal email, no attachment.
  const ms = customer('Maple Street Diner');
  const l10: Line[] = [
    { item: sku('Hot paper cup 16 oz'), qty: 4 },
    { item: sku('Hot cup lid 12-20 oz'), qty: 4 },
    { item: sku('Nitrile gloves Large'), qty: 2 },
    { item: sku('Jumbo toilet tissue roll'), qty: 1 },
  ];
  save('10-informal-email', 'Informal email with no item numbers', eml({ from: ms.email, fromName: 'Maria Lopes', subject: 'order for this week',
    body: 'Hi guys!\n\nCould we get 4 cases of the 16oz hot cups plus 4 cases of lids for them (the 12-20 oz ones), 2 boxes of large nitrile gloves, and 1 case of the jumbo toilet paper rolls.\n\nWe need it by Friday Dec 11 please.\n\nThanks so much,\nMaria\nMaple Street Diner' }),
    exp('Maple Street Diner', l10, ['ai_match'], { shipDate: '2026-12-11' }));

  // 11: vague email that a person must handle.
  const rc = customer('Riverside Cafe');
  const l11: Line[] = [{ item: null, qty: 1 }, { item: null, qty: 2 }];
  save('11-vague-email', '"Same as last week, plus gloves" (must be flagged, not guessed)', eml({ from: rc.email, fromName: 'Tom Reyes', subject: 'usual order',
    body: 'Hey, same as last week please, plus 2 cs gloves.\nThx\nTom' }), exp('Riverside Cafe', l11, ['unknown_product']));

  // 12: a new business nobody has set up yet.
  const l12: Line[] = [{ item: sku('Cold PET cup 16 oz'), qty: 2 }, { item: sku('Cold cup dome lid 12-24 oz'), qty: 2 }, { item: sku('Paper straws wrapped'), qty: 1 }];
  save('12-unknown-sender', 'Order from a sender who is not a customer yet', eml({ from: 'seasideshack.owner@gmail.com', fromName: 'Seaside Shack', subject: 'First order - Seaside Shack',
    body: `Hello, we are opening next week and would like to place our first order:\n\n${l12.map((l) => `${l.item!.sku} ${l.item!.name} - qty ${l.qty}`).join('\n')}\n\nDeliver to 3 Ocean Ave, Kennebunkport ME 04046.\nBest,\nJules\nSeaside Shack` }),
    exp(null, l12, ['unknown_customer']));

  // 13: Excel order form.
  const lc = customer('Lakeside Country Club');
  const l13: Line[] = [
    { item: sku('Dinner napkin'), qty: 3 },
    { item: sku('Extra virgin olive oil'), qty: 2 },
    { item: sku('Heavy cream'), qty: 4 },
    { item: sku('Lemons'), qty: 2 },
    { item: sku('Coffee whole bean house blend'), qty: 5 },
  ];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Order');
  ws.addRow(['Lakeside Country Club - Purchase Order']);
  ws.addRow(['PO Number', 'LCC-6610']);
  ws.addRow(['Delivery date', '2026-12-10']);
  ws.addRow([]);
  ws.addRow(['Item #', 'Description', 'Qty', 'UOM']);
  for (const l of l13) ws.addRow([l.item!.sku, l.item!.name, l.qty, l.item!.unit.toUpperCase()]);
  const xlsx = new Uint8Array(await wb.xlsx.writeBuffer());
  await attach('13-excel', 'Excel order form', lc, 'Lakeside Purchasing', 'PO LCC-6610', 'Attached. Please deliver to the service entrance.', 'LCC-6610.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx, exp('Lakeside Country Club', l13, [], { poNumber: 'LCC-6610', shipDate: '2026-12-10' }));

  // 14: CSV export from the customer's own system.
  const ce = customer('Campus Eats');
  const l14: Line[] = [
    { item: sku('Wrapped cutlery kit'), qty: 4 },
    { item: sku('Paper soup cup 16 oz with lid'), qty: 3 },
    { item: sku('Bottled water'), qty: 20 },
    { item: sku('Cola cans'), qty: 10 },
    { item: sku('Sweet potato fries'), qty: 3 },
  ];
  const csv = new TextEncoder().encode(toCsv([['po', 'sku', 'description', 'qty'], ...l14.map((l) => ['CE-2026-118', l.item!.sku, l.item!.name, l.qty])]));
  await attach('14-csv', 'CSV attachment exported from the customer system', ce, 'Campus Eats Orders', 'Order CE-2026-118', 'Automated order from Campus Eats.', 'CE-2026-118.csv', 'text/csv', csv,
    exp('Campus Eats', l14, ['missing_ship_date'], { poNumber: 'CE-2026-118' }));

  // 15: not an order at all.
  save('15-not-an-order', 'Newsletter (must not become an order)', eml({ from: 'news@packagingweekly.test', fromName: 'Packaging Weekly', subject: 'Holiday hours and new compostable lids',
    body: 'Our offices close Dec 24-26. New compostable lids are now in stock - reply to this email for samples. Happy holidays from the Packaging Weekly team!' }),
    { isOrder: false, customer: null, lines: [], flags: [] });

  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ today: '2026-12-02', orders: manifest }, null, 2) + '\n');
  console.log(`Wrote ${manifest.length} sample orders, ${CATALOGUE.length} catalogue items, ${CUSTOMERS.length} customers to ${OUT}/`);
}

await main();

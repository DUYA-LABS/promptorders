/** Small RFC 4180 CSV reader: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0]!.trim() === ''));
}

/**
 * Writes CSV. Cells starting with = + - @ are prefixed with ' so a spreadsheet never runs them as
 * formulas (order data comes from outside senders, so it must be treated as untrusted).
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((r) =>
      r
        .map((v) => {
          let s = v == null ? '' : String(v);
          if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
          return /[",\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .map((line) => line + '\r\n')
    .join('');
}

/** Turns CSV text into objects keyed by lower-cased header; throws if required headers are missing. */
export function csvRecords(text: string, required: string[]): { line: number; record: Record<string, string> }[] {
  const rows = parseCsv(text);
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const missing = required.filter((r) => !header.includes(r));
  if (missing.length) throw new Error(`CSV is missing column(s): ${missing.join(', ')}. Expected: ${required.join(', ')}`);
  return rows.slice(1).map((r, i) => ({
    line: i + 2,
    record: Object.fromEntries(header.map((h, j) => [h, (r[j] ?? '').trim()])),
  }));
}

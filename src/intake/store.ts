import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tx, type Db } from '../db/index.js';
import { enqueue } from '../jobs/queue.js';

export class UploadRejected extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    message: string,
  ) {
    super(message);
  }
}

export type DocumentRow = {
  id: number;
  source: 'upload' | 'imap';
  message_id: string | null;
  sender: string | null;
  subject: string | null;
  sha256: string;
  filename: string;
  mime: string;
  size: number;
  path: string;
  status: string;
  duplicate_of: number | null;
  error: string | null;
  created_at: string;
};

export type DetectedType = { mime: string; ext: string };

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

function looksLikeText(b: Uint8Array): boolean {
  const sample = b.subarray(0, 8192);
  if (sample.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample.length < b.length ? sample.subarray(0, sample.lastIndexOf(10) + 1 || sample.length) : sample);
    return true;
  } catch {
    // Old Windows exports are often Latin-1: accept if almost every byte is printable.
    const printable = sample.filter((c) => c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127)).length;
    return printable / sample.length > 0.97;
  }
}

/** Decides what a file really is from its bytes. The sender-supplied name is only a hint for text files. */
export function detectType(bytes: Uint8Array, filename: string): DetectedType {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return { mime: 'application/pdf', ext: '.pdf' };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return { mime: 'image/png', ext: '.png' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: '.jpg' };
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 64_000))).toString('latin1');
    if (head.includes('xl/')) return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: '.xlsx' };
    throw new UploadRejected(415, 'This ZIP file is not an Excel workbook (.xlsx)');
  }
  if (looksLikeText(bytes)) {
    const head = Buffer.from(bytes.subarray(0, 2048)).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml') || head.startsWith('<svg')) {
      throw new UploadRejected(415, 'Web pages and XML files are not accepted. Send the order as PDF, image, spreadsheet, CSV or email.');
    }
    const ext = filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
    if (ext === '.pdf' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.xlsx') {
      throw new UploadRejected(415, `The file is named ${ext} but its contents are plain text`);
    }
    if (ext === '.eml' || /^(received|from|return-path|delivered-to|message-id|mime-version):/m.test(head.slice(0, 1000))) {
      return { mime: 'message/rfc822', ext: '.eml' };
    }
    if (ext === '.csv') return { mime: 'text/csv', ext: '.csv' };
    return { mime: 'text/plain', ext: '.txt' };
  }
  throw new UploadRejected(415, 'Unsupported file type. Send the order as PDF, PNG, JPG, XLSX, CSV, TXT or EML.');
}

/** Keeps a readable, harmless display name: no folders, no control characters, bounded length. */
export function safeFilename(name: string): string {
  const base = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  return (base || 'document').slice(0, 150);
}

export type StoreInput = {
  source: 'upload' | 'imap';
  filename: string;
  bytes: Uint8Array;
  messageId?: string | null;
  sender?: string | null;
  subject?: string | null;
  uploadedBy?: number | null;
  /** Already-detected type, e.g. for an email body we turned into text ourselves. */
  type?: DetectedType;
};

export function storeDocument(db: Db, dataDir: string, input: StoreInput): { document: DocumentRow; duplicate: boolean } {
  if (input.bytes.length === 0) throw new UploadRejected(400, 'The file is empty');
  const type = input.type ?? detectType(input.bytes, input.filename);
  const sha = createHash('sha256').update(input.bytes).digest('hex');
  const filename = safeFilename(input.filename);

  // The same email delivered twice is always a duplicate. The same file arriving again later is not:
  // customers re-send identical standing orders, so only a copy within a few days counts as a repeat
  // (and the duplicate-PO check still catches a real repeat after that).
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
  const original =
    (db
      .prepare("SELECT * FROM documents WHERE sha256 = ? AND status NOT IN ('duplicate', 'failed') AND created_at > ? ORDER BY id LIMIT 1")
      .get(sha, since) as DocumentRow | undefined) ??
    (input.messageId
      ? (db
          .prepare("SELECT * FROM documents WHERE message_id = ? AND filename = ? AND status != 'duplicate' ORDER BY id LIMIT 1")
          .get(input.messageId, filename) as DocumentRow | undefined)
      : undefined);

  const insert = db.prepare(
    `INSERT INTO documents (source, message_id, sender, subject, sha256, filename, mime, size, path, status, duplicate_of, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  if (original) {
    const r = insert.run(input.source, input.messageId ?? null, input.sender ?? null, input.subject ?? null, sha, filename, type.mime,
      input.bytes.length, original.path, 'duplicate', original.id, input.uploadedBy ?? null);
    return { document: getDocument(db, Number(r.lastInsertRowid))!, duplicate: true };
  }

  const docsDir = join(dataDir, 'docs');
  mkdirSync(docsDir, { recursive: true });
  // The stored path is our own id-based name; the sender's filename is display-only.
  db.exec('BEGIN IMMEDIATE');
  let id: number;
  try {
    const r = insert.run(input.source, input.messageId ?? null, input.sender ?? null, input.subject ?? null, sha, filename, type.mime,
      input.bytes.length, '', 'queued', null, input.uploadedBy ?? null);
    id = Number(r.lastInsertRowid);
    const rel = `docs/${id}${type.ext}`;
    writeFileSync(join(dataDir, rel), input.bytes);
    db.prepare('UPDATE documents SET path = ? WHERE id = ?').run(rel, id);
    enqueue(db, 'process_document', { documentId: id });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { document: getDocument(db, id)!, duplicate: false };
}

export const DUPLICATE_WINDOW_MS = 3 * 86_400_000;

/**
 * Keeps an email we cannot use (no readable attachment or text) as a failed document, so a person sees
 * it on the Orders page with the reason instead of it being retried silently forever.
 */
export function storeRejectedEmail(db: Db, dataDir: string, raw: Uint8Array, reason: string): DocumentRow {
  const text = Buffer.from(raw.subarray(0, 64_000)).toString('latin1');
  const header = (name: string) => text.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi'))?.[1]?.trim().slice(0, 300) ?? null;
  const from = header('From');
  const sender = from?.match(/<([^>]+)>/)?.[1] ?? from;
  return tx(db, () => {
    const r = db
      .prepare(
        `INSERT INTO documents (source, message_id, sender, subject, sha256, filename, mime, size, path, status, error)
         VALUES ('imap', ?, ?, ?, ?, 'email.eml', 'message/rfc822', ?, '', 'failed', ?)`,
      )
      .run(header('Message-ID'), sender?.toLowerCase() ?? null, header('Subject'), createHash('sha256').update(raw).digest('hex'), raw.length, reason);
    const id = Number(r.lastInsertRowid);
    mkdirSync(join(dataDir, 'docs'), { recursive: true });
    writeFileSync(join(dataDir, `docs/${id}.eml`), raw);
    db.prepare('UPDATE documents SET path = ? WHERE id = ?').run(`docs/${id}.eml`, id);
    return getDocument(db, id)!;
  });
}

export function getDocument(db: Db, id: number): DocumentRow | null {
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocumentRow | undefined;
  return row ? { ...row } : null;
}

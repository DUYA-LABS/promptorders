import PostalMime from 'postal-mime';
import type { Db } from '../db/index.js';
import { storeDocument, storeRejectedEmail, UploadRejected, detectType, type DocumentRow } from './store.js';

const SUPPORTED = new Set(['application/pdf', 'image/png', 'image/jpeg', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv']);

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Splits an email into documents: one per order-like attachment (PDF, image, spreadsheet, CSV);
 * if there is none, the email text itself becomes the document. Signatures, calendar invites and
 * other attachments are ignored.
 */
export async function ingestEmail(
  db: Db,
  dataDir: string,
  raw: Uint8Array,
  source: 'imap' | 'upload' = 'imap',
  uploadedBy: number | null = null,
  /** Keep an unusable email as a failed document (mailbox intake) instead of refusing it (uploads). */
  opts: { keepUnusable?: boolean } = {},
): Promise<{ document: DocumentRow; duplicate: boolean }[]> {
  const email = await PostalMime.parse(raw);
  const sender = email.from?.address?.toLowerCase() ?? null;
  const subject = email.subject?.slice(0, 300) ?? null;
  const messageId = email.messageId ?? null;
  const results: { document: DocumentRow; duplicate: boolean }[] = [];

  for (const att of email.attachments) {
    const bytes = typeof att.content === 'string' ? Buffer.from(att.content) : new Uint8Array(att.content);
    if (bytes.length === 0) continue;
    let type;
    try {
      type = detectType(bytes, att.filename ?? '');
    } catch (e) {
      if (e instanceof UploadRejected) continue;
      throw e;
    }
    if (!SUPPORTED.has(type.mime)) continue;
    results.push(storeDocument(db, dataDir, { source, filename: att.filename ?? `attachment${type.ext}`, bytes, messageId, sender, subject, uploadedBy, type }));
  }

  if (results.length === 0) {
    const text = (email.text?.trim() || htmlToText(email.html ?? '')).slice(0, 50_000);
    if (!text) {
      const reason = 'The email has no text and no attachment PromptOrders can read (PDF, image, Excel or CSV)';
      if (opts.keepUnusable) return [{ document: storeRejectedEmail(db, dataDir, raw, reason, { sender, subject, messageId }), duplicate: false }];
      throw new UploadRejected(400, reason);
    }
    const body = `From: ${email.from?.address ?? ''}\nSubject: ${subject ?? ''}\nDate: ${email.date ?? ''}\n\n${text}`;
    results.push(
      storeDocument(db, dataDir, {
        source,
        filename: 'email.txt',
        bytes: Buffer.from(body, 'utf8'),
        messageId,
        sender,
        subject,
        uploadedBy,
        type: { mime: 'text/plain', ext: '.txt' },
      }),
    );
  }
  return results;
}

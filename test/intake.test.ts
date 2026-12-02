import { describe, it, expect } from 'vitest';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '../src/db/index.js';
import { storeDocument, detectType, UploadRejected } from '../src/intake/store.js';
import { ingestEmail } from '../src/intake/email.js';
import { pollOnce, type ImapLike } from '../src/intake/imap.js';
import { testApp, testConfig, withOwner } from './helpers.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const tmp = () => mkdtempSync(join(tmpdir(), 'po-intake-'));
const jobs = (db: ReturnType<typeof openDb>) => (db.prepare('select count(*) n from jobs').get() as { n: number }).n;

function eml(opts: { from: string; subject: string; body: string; attachments?: { name: string; type: string; data: Buffer }[]; id?: string }) {
  const boundary = 'XYZ';
  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${opts.body}\r\n`,
    ...(opts.attachments ?? []).map(
      (a) =>
        `--${boundary}\r\nContent-Type: ${a.type}; name="${a.name}"\r\nContent-Disposition: attachment; filename="${a.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${a.data.toString('base64')}\r\n`,
    ),
  ];
  return Buffer.from(
    `From: ${opts.from}\r\nTo: orders@dist.test\r\nSubject: ${opts.subject}\r\nMessage-ID: <${opts.id ?? 'm1'}@x.test>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${parts.join('')}--${boundary}--\r\n`,
  );
}

describe('detectType', () => {
  it('detects by content, not by name', () => {
    expect(detectType(PDF, 'x.bin')).toMatchObject({ mime: 'application/pdf', ext: '.pdf' });
    expect(detectType(PNG, 'x.pdf')).toMatchObject({ mime: 'image/png' });
    expect(detectType(Buffer.from('sku,qty\nA,1\n'), 'order.csv')).toMatchObject({ mime: 'text/csv' });
  });

  it('rejects HTML pretending to be a PDF, and unknown binaries', () => {
    expect(() => detectType(Buffer.from('<!doctype html><script>1</script>'), 'po.pdf')).toThrow(UploadRejected);
    expect(() => detectType(Buffer.from([0, 1, 2, 3, 4, 5]), 'x.dat')).toThrow(UploadRejected);
  });
});

describe('storeDocument', () => {
  it('stores once and marks an identical second copy as duplicate without a second job', () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const a = storeDocument(db, dir, { source: 'upload', filename: 'po.pdf', bytes: PDF });
    const b = storeDocument(db, dir, { source: 'upload', filename: 'copy.pdf', bytes: PDF });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    expect(b.document.duplicate_of).toBe(a.document.id);
    expect(jobs(db)).toBe(1);
  });

  it('never uses the sender-supplied filename as a path', () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const { document } = storeDocument(db, dir, { source: 'upload', filename: '../../evil.pdf', bytes: PDF });
    expect(resolve(dir, document.path).startsWith(resolve(dir))).toBe(true);
    expect(existsSync(join(dir, document.path))).toBe(true);
    expect(document.filename).toBe('evil.pdf');
  });

  it('rejects empty files', () => {
    const db = openDb(':memory:');
    expect(() => storeDocument(db, tmp(), { source: 'upload', filename: 'e.pdf', bytes: Buffer.alloc(0) })).toThrow(/empty/);
  });
});

describe('ingestEmail', () => {
  it('turns each supported attachment into a document and keeps the sender', async () => {
    const db = openDb(':memory:');
    const docs = await ingestEmail(db, tmp(), eml({
      from: 'Dana <dana@bistro21.test>', subject: 'PO 7781', body: 'see attached',
      attachments: [{ name: 'a.pdf', type: 'application/pdf', data: PDF }, { name: 'b.png', type: 'image/png', data: PNG }, { name: 'sig.vcf', type: 'text/vcard', data: Buffer.from('BEGIN:VCARD') }],
    }));
    expect(docs.map((d) => d.document.filename)).toEqual(['a.pdf', 'b.png']);
    expect(docs[0]!.document.sender).toBe('dana@bistro21.test');
    expect(docs[0]!.document.subject).toBe('PO 7781');
  });

  it('uses the email body when there is no attachment', async () => {
    const db = openDb(':memory:');
    const docs = await ingestEmail(db, tmp(), eml({ from: 'chef@x.test', subject: 'order', body: 'Send 2 cs HLF-1001 please' }));
    expect(docs).toHaveLength(1);
    expect(docs[0]!.document.mime).toBe('text/plain');
  });

  it('ignores the same email delivered twice', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const raw = eml({ from: 'chef@x.test', subject: 'order', body: 'Send 2 cs HLF-1001 please', id: 'same' });
    await ingestEmail(db, dir, raw);
    const second = await ingestEmail(db, dir, raw);
    expect(second.every((d) => d.duplicate)).toBe(true);
    expect(jobs(db)).toBe(1);
  });
});

/** A fake mailbox that, like a real IMAP server, deadlocks if a command is sent while a fetch is open. */
function fakeMailbox(messages: { uid: number; source: Buffer }[]) {
  const seen: number[] = [];
  let fetching = false;
  const client: ImapLike = {
    async search() { return messages.map((m) => m.uid); },
    async fetchAll(uids) {
      fetching = true;
      await new Promise((r) => setTimeout(r, 5));
      fetching = false;
      return messages.filter((m) => uids.includes(m.uid));
    },
    async markSeen(uid) {
      if (fetching) throw new Error('IMAP command sent during a fetch (would deadlock)');
      seen.push(uid);
    },
  };
  return { client, seen };
}

describe('IMAP polling', () => {
  it('reads every unseen message and marks each seen, never during the fetch', async () => {
    const db = openDb(':memory:');
    const box = fakeMailbox([1, 2, 3].map((uid) => ({ uid, source: eml({ from: 'chef@x.test', subject: `o${uid}`, body: `Send ${uid} cs HLF-1`, id: `m${uid}` }) })));
    expect(await pollOnce(db, tmp(), box.client)).toBe(3);
    expect(box.seen).toEqual([1, 2, 3]);
    expect((db.prepare("select count(*) n from documents where status='queued'").get() as { n: number }).n).toBe(3);
  });

  it('keeps an unusable email as a failed document a person can see, and stops retrying it', async () => {
    const db = openDb(':memory:');
    const box = fakeMailbox([{ uid: 9, source: eml({ from: 'Bo <bo@x.test>', subject: 'see doc', body: '', attachments: [{ name: 'po.docx', type: 'application/octet-stream', data: Buffer.from([0, 1, 2]) }] }) }]);
    await pollOnce(db, tmp(), box.client);
    expect(box.seen).toEqual([9]);
    expect(db.prepare("select status, sender, subject, error from documents").get()).toMatchObject({ status: 'failed', sender: 'bo@x.test', subject: 'see doc', error: expect.stringMatching(/no text/) });
  });

  it('leaves a message unseen when storing it fails unexpectedly', async () => {
    const db = openDb(':memory:');
    const box = fakeMailbox([{ uid: 12, source: eml({ from: 'chef@x.test', subject: 'o', body: 'Send 1 cs' }) }]);
    await pollOnce(db, '\u0000bad-dir', box.client).catch(() => {});
    expect(box.seen).toEqual([]);
  });
});

describe('re-sent files', () => {
  it('reads an identical file again when it arrives days later (standing orders)', () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const first = storeDocument(db, dir, { source: 'upload', filename: 'weekly.pdf', bytes: PDF });
    db.prepare('update documents set created_at = ? where id = ?').run(new Date(Date.now() - 4 * 86_400_000).toISOString(), first.document.id);
    expect(storeDocument(db, dir, { source: 'upload', filename: 'weekly.pdf', bytes: PDF }).duplicate).toBe(false);
  });
});

describe('upload API', () => {
  async function upload(t: Awaited<ReturnType<typeof withOwner>>, name: string, data: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(data)]), name);
    return t.app.request('/api/documents', { method: 'POST', body: form, headers: { cookie: t.getCookie() } });
  }

  it('accepts a PDF and refuses oversize, empty and fake files', async () => {
    const dir = tmp();
    const t = await withOwner(testApp({ config: testConfig({ dataDir: dir, maxUploadMb: 1 }) }));
    expect((await upload(t, 'po.pdf', PDF)).status).toBe(201);
    expect((await upload(t, 'big.pdf', Buffer.concat([PDF, Buffer.alloc(1_200_000)]))).status).toBe(413);
    expect((await upload(t, 'empty.pdf', Buffer.alloc(0))).status).toBe(400);
    expect((await upload(t, 'fake.pdf', Buffer.from('<html>hi</html>'))).status).toBe(415);
    expect(readdirSync(join(dir, 'docs'))).toHaveLength(1);
  });

  it('requires sign-in to upload or read files', async () => {
    const t = testApp();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(PDF)]), 'po.pdf');
    expect((await t.app.request('/api/documents', { method: 'POST', body: form })).status).toBe(401);
    expect((await t.app.request('/api/documents/1/file')).status).toBe(401);
  });

  it('serves a stored file back with safe headers', async () => {
    const t = await withOwner(testApp({ config: testConfig({ dataDir: tmp() }) }));
    const res = await upload(t, 'po.pdf', PDF);
    const { documents } = await res.json();
    const file = await t.app.request(`/api/documents/${documents[0].id}/file`, { headers: { cookie: t.getCookie() } });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('mailbox safety', () => {
  it('sets a repeatedly failing message aside after 3 tries so it cannot block the mailbox', async () => {
    const db = openDb(':memory:');
    const failures = new Map<number, number>();
    const box = fakeMailbox([{ uid: 5, source: Buffer.from('From: x@y.test\r\n\r\nhello') }]);
    const brokenDir = '\u0000bad-dir';
    for (let i = 0; i < 2; i++) await pollOnce(db, brokenDir, box.client, failures);
    expect(box.seen).toEqual([]);
    await pollOnce(db, brokenDir, box.client, failures).catch(() => {});
    expect(box.seen).toEqual([5]);
  });

  it('takes the sender of an unusable email from the real parser, not from a display name', async () => {
    const db = openDb(':memory:');
    const raw = Buffer.from('From: "boss <dana@bistro21.test>" <attacker@evil.test>\r\nSubject: hi\r\nMessage-ID: <z@evil.test>\r\nContent-Type: text/plain\r\n\r\n');
    const box = fakeMailbox([{ uid: 6, source: raw }]);
    await pollOnce(db, tmp(), box.client);
    expect(db.prepare('select sender, status from documents').get()).toMatchObject({ sender: 'attacker@evil.test', status: 'failed' });
  });
});

describe('PDF page previews', () => {
  it('renders pages to images once and serves them to signed-in users', async () => {
    const dir = tmp();
    const t = await withOwner(testApp({ config: testConfig({ dataDir: dir }) }));
    const { textPdf } = await import('./fixtures.js');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await textPdf(['PO 1', 'HLF-1001 x 2']))]), 'po.pdf');
    const up = await (await t.app.request('/api/documents', { method: 'POST', body: form, headers: { cookie: t.getCookie() } })).json();
    const id = up.documents[0].id;
    const preview = await t.app.request(`/api/documents/${id}/preview`, { headers: { cookie: t.getCookie() } });
    expect(await preview.json()).toEqual({ pages: 1 });
    const page = await t.app.request(`/api/documents/${id}/pages/1`, { headers: { cookie: t.getCookie() } });
    expect(page.headers.get('content-type')).toBe('image/jpeg');
    expect((await t.app.request(`/api/documents/${id}/pages/1`)).status).toBe(401);
    expect((await t.app.request(`/api/documents/${id}/pages/2`, { headers: { cookie: t.getCookie() } })).status).toBe(404);
  });
});

import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEnv } from '../app.js';
import { requireUser } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { HttpError, idParam } from '../http.js';
import { detectType, getDocument, storeDocument, UploadRejected } from './store.js';
import { ingestEmail } from './email.js';
import { pdfPreview, previewPagePath } from '../prepare/preview.js';
import { PrepareError } from '../prepare/index.js';

export const intakeRoutes = new Hono<AppEnv>();

const MB = 1024 * 1024;

intakeRoutes.post(
  '/documents',
  requireUser(),
  async (c, next) =>
    bodyLimit({
      // Multipart framing adds a little; the per-file check below enforces the exact limit.
      maxSize: c.var.deps.config.maxUploadMb * MB + 64 * 1024,
      onError: () => {
        throw new HttpError(413, `Files must be ${c.var.deps.config.maxUploadMb} MB or smaller`);
      },
    })(c, next),
  async (c) => {
    const { db, config } = c.var.deps;
    const form = await c.req.parseBody({ all: true });
    const files = ([] as unknown[]).concat(form.file ?? []).filter((f): f is File => f instanceof File);
    if (!files.length) throw new HttpError(400, 'Attach a file in the "file" field');

    const out = [];
    for (const f of files) {
      if (f.size > config.maxUploadMb * MB) throw new HttpError(413, `Files must be ${config.maxUploadMb} MB or smaller`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      try {
        if (bytes.length === 0) throw new UploadRejected(400, 'The file is empty');
        const type = detectType(bytes, f.name);
        const stored =
          type.mime === 'message/rfc822'
            ? await ingestEmail(db, config.dataDir, bytes, 'upload', c.var.user.id)
            : [storeDocument(db, config.dataDir, { source: 'upload', filename: f.name, bytes, type, uploadedBy: c.var.user.id })];
        for (const s of stored) {
          audit(db, c.var.user.id, 'document.upload', 'document', s.document.id, { filename: s.document.filename, duplicate: s.duplicate });
          out.push({ id: s.document.id, filename: s.document.filename, status: s.document.status, duplicate: s.duplicate });
        }
      } catch (e) {
        if (e instanceof UploadRejected) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    return c.json({ documents: out }, 201);
  },
);

intakeRoutes.get('/documents/:id/file', requireUser(), (c) => {
  const { db, config } = c.var.deps;
  const doc = getDocument(db, idParam(c.req.param('id')));
  if (!doc || !doc.path) throw new HttpError(404, 'Not found');
  const bytes = readFileSync(join(config.dataDir, doc.path));
  const isText = doc.mime.startsWith('text/') || doc.mime === 'message/rfc822';
  return c.body(bytes, 200, {
    'content-type': isText ? 'text/plain; charset=utf-8' : doc.mime,
    'content-disposition': `inline; filename="${doc.filename.replace(/[^\w.\- ]/g, '_')}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
    // Text and images cannot run scripts; PDFs are shown by the browser's own viewer.
    ...(doc.mime === 'application/pdf' ? {} : { 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
  });
});

intakeRoutes.get('/documents/:id/preview', requireUser(), async (c) => {
  const { db, config } = c.var.deps;
  const doc = getDocument(db, idParam(c.req.param('id')));
  if (!doc || !doc.path) throw new HttpError(404, 'Not found');
  if (doc.mime !== 'application/pdf') throw new HttpError(400, 'Only PDFs have page previews');
  try {
    return c.json(await pdfPreview(config.dataDir, doc.duplicate_of ?? doc.id, doc.path));
  } catch (e) {
    if (e instanceof PrepareError) throw new HttpError(422, e.message);
    throw e;
  }
});

intakeRoutes.get('/documents/:id/pages/:page', requireUser(), (c) => {
  const { db, config } = c.var.deps;
  const doc = getDocument(db, idParam(c.req.param('id')));
  const page = Number(c.req.param('page'));
  if (!doc || !Number.isInteger(page) || page < 1) throw new HttpError(404, 'Not found');
  const file = previewPagePath(config.dataDir, doc.duplicate_of ?? doc.id, page);
  if (!file) throw new HttpError(404, 'Not found');
  return c.body(readFileSync(file), 200, {
    'content-type': 'image/jpeg',
    'cache-control': 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
  });
});

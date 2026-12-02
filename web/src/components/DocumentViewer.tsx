import { useEffect, useState } from 'react';

type Doc = { id: number; filename: string; mime: string; sender: string | null; subject: string | null };

/** Shows the original document next to the order so every value can be checked against it. */
export function DocumentViewer({ doc }: { doc: Doc }) {
  const url = `/api/documents/${doc.id}/file`;
  const [text, setText] = useState<string | null>(null);
  const isText = doc.mime.startsWith('text/') || doc.mime === 'message/rfc822';
  const isSheet = doc.mime.includes('spreadsheet');

  // PDFs are shown as page images rendered by the server: phones often cannot show a PDF inline.
  const isPdf = doc.mime === 'application/pdf';
  const [pages, setPages] = useState<number | 'failed' | null>(null);
  useEffect(() => {
    if (!isPdf) return;
    let live = true;
    fetch(`/api/documents/${doc.id}/preview`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<{ pages: number }>) : Promise.reject(new Error())))
      .then((p) => live && setPages(p.pages))
      .catch(() => live && setPages('failed'));
    return () => {
      live = false;
    };
  }, [doc.id, isPdf]);

  useEffect(() => {
    if (!isText) return;
    let live = true;
    fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then((t) => live && setText(t))
      .catch(() => live && setText('Could not load the document.'));
    return () => {
      live = false;
    };
  }, [url, isText]);

  return (
    <section className="viewer" aria-label="Original document">
      <div className="viewer-head">
        <div className="truncate">
          <strong>{doc.subject ?? doc.filename}</strong>
          {doc.sender && <div className="muted small truncate">From {doc.sender}</div>}
        </div>
        <a href={url} target="_blank" rel="noreferrer" className="small">Open in new tab</a>
      </div>
      <div className="viewer-body">
        {isPdf && pages === null && <p className="viewer-note muted">Loading pages…</p>}
        {isPdf && typeof pages === 'number' &&
          Array.from({ length: pages }, (_, i) => (
            <img key={i} className="page" src={`/api/documents/${doc.id}/pages/${i + 1}`} alt={`Page ${i + 1} of ${doc.filename}`} loading={i === 0 ? 'eager' : 'lazy'} />
          ))}
        {isPdf && pages === 'failed' && <iframe src={url} title={`Original document: ${doc.filename}`} />}
        {doc.mime.startsWith('image/') && <img src={url} alt={`Original document: ${doc.filename}`} />}
        {isText && <pre>{text ?? 'Loading…'}</pre>}
        {isSheet && (
          <div className="viewer-note">
            <p>Spreadsheets can't be previewed here.</p>
            <a className="button" href={url} download={doc.filename}>Download {doc.filename}</a>
          </div>
        )}
      </div>
    </section>
  );
}

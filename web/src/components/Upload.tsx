import { useRef, useState } from 'react';
import { api, ApiError } from '../api';

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.xlsx,.csv,.txt,.eml';

/** Drag-and-drop or pick files; each file is sent on its own so one bad file does not block the rest. */
export function Upload({ onUploaded }: { onUploaded: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [messages, setMessages] = useState<{ name: string; ok: boolean; text: string }[]>([]);
  const [busy, setBusy] = useState(false);

  async function send(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setBusy(true);
    const results: typeof messages = [];
    for (const file of list) {
      const form = new FormData();
      form.append('file', file);
      try {
        const r = await api<{ documents: { duplicate: boolean }[] }>('POST', '/documents', form);
        const dup = r.documents.every((d) => d.duplicate);
        results.push({ name: file.name, ok: true, text: dup ? 'already received earlier, skipped' : 'received, reading now' });
      } catch (e) {
        results.push({ name: file.name, ok: false, text: e instanceof ApiError ? e.message : 'upload failed' });
      }
    }
    setMessages(results);
    setBusy(false);
    onUploaded();
    if (input.current) input.current.value = '';
  }

  return (
    <div className="upload-wrap">
      <div
        className={`dropzone${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void send(e.dataTransfer.files);
        }}
      >
        <p>
          <strong>Drop order files here</strong> or{' '}
          <button type="button" className="link" onClick={() => input.current?.click()} disabled={busy}>
            choose files
          </button>
        </p>
        <p className="muted small">PDF, scan or photo, Excel, CSV, text or a saved email (.eml)</p>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => e.target.files && void send(e.target.files)} />
      </div>
      {busy && <p className="muted small" role="status">Uploading…</p>}
      {messages.length > 0 && (
        <ul className="upload-results" aria-live="polite">
          {messages.map((m, i) => (
            <li key={i} className={m.ok ? 'ok-text' : 'error'}>
              {m.name}: {m.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

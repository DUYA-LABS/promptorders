import { useState } from 'react';
import { api, ApiError } from '../api';

type Result = { inserted: number; updated: number; errors: { row: number; message: string }[] };

/** Reads a CSV file in the browser and sends its text; shows exactly which rows were skipped and why. */
export function CsvImport({ path, columns, onDone }: { path: string; columns: string; onDone: () => void }) {
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const csv = await file.text();
      setResult(await api<Result>('POST', path, { csv }));
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="csv-import">
      <label className="button">
        {busy ? 'Importing…' : 'Import CSV'}
        <input type="file" accept=".csv,text/csv" hidden disabled={busy} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
      </label>
      <span className="muted small">Columns: {columns}</span>
      {error && <p className="error" role="alert">{error}</p>}
      {result && (
        <div role="status" className="small">
          <p className="ok-text">
            {result.inserted} added, {result.updated} updated{result.errors.length ? `, ${result.errors.length} skipped` : ''}.
          </p>
          {result.errors.length > 0 && (
            <ul className="error">
              {result.errors.slice(0, 20).map((e) => (
                <li key={e.row}>Row {e.row}: {e.message}</li>
              ))}
              {result.errors.length > 20 && <li>…and {result.errors.length - 20} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

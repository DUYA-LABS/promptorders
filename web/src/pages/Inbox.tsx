import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useApi, shortDate, timeAgo } from '../hooks';
import { Link, navigate, useLocation } from '../router';
import { Upload } from '../components/Upload';
import { Empty, Notice, ProblemCount, StatusBadge } from '../components/ui';
import type { DocumentRow, OrderList, OrderStatus } from '../types';

const TABS: { key: string; label: string; statuses: OrderStatus[] }[] = [
  { key: 'review', label: 'Needs review', statuses: ['review'] },
  { key: 'failed', label: 'Send failed', statuses: ['post_failed'] },
  { key: 'sending', label: 'Approved', statuses: ['approved', 'posting'] },
  { key: 'sent', label: 'Sent', statuses: ['posted'] },
  { key: 'rejected', label: 'Rejected', statuses: ['rejected'] },
];

export function Inbox() {
  const { query } = useLocation();
  const tab = TABS.find((t) => t.key === query.get('tab')) ?? TABS[0]!;
  const q = query.get('q') ?? '';
  const page = Math.max(1, Number(query.get('page')) || 1);
  // Poll quickly only while a document is being read or an order is being sent; otherwise occasionally.
  const [pollMs, setPollMs] = useState(20000);
  const docs = useApi<{ documents: DocumentRow[] }>('/documents', { pollMs });
  const list = useApi<OrderList>(`/orders?status=${tab.statuses.join(',')}&page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`, { pollMs });
  const busy = docs.data?.documents.some((d) => d.status === 'queued' || d.status === 'processing') ?? false;
  const sending = (list.data?.counts.approved ?? 0) + (list.data?.counts.posting ?? 0) > 0;
  useEffect(() => setPollMs(busy || sending ? 4000 : 20000), [busy, sending]);

  const reloadAll = () => {
    void docs.reload();
    void list.reload();
  };

  const counts = list.data?.counts ?? {};
  const countFor = (statuses: OrderStatus[]) => statuses.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const setQuery = (params: Record<string, string>) => {
    const next = new URLSearchParams({ tab: tab.key, ...params });
    for (const [k, v] of [...next]) if (!v) next.delete(k);
    navigate(`/?${next}`, { replace: true });
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Orders</h1>
        <DownloadNew pollMs={pollMs} />
      </div>

      <Upload onUploaded={reloadAll} />
      <DocumentActivity docs={docs.data?.documents ?? []} onChange={reloadAll} />

      <div className="tabs" role="tablist" aria-label="Order status">
        {TABS.map((t) => {
          const n = countFor(t.statuses);
          return (
            <Link key={t.key} href={`/?tab=${t.key}`} role="tab" aria-selected={t.key === tab.key} className={t.key === tab.key ? 'active' : ''}>
              {t.label}
              {n > 0 && <span className={`count${t.key === 'failed' ? ' count-error' : ''}`}>{n}</span>}
            </Link>
          );
        })}
      </div>

      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ q: String(new FormData(e.currentTarget).get('q') ?? '') });
        }}
      >
        <input name="q" type="search" placeholder="Search PO number or customer" defaultValue={q} aria-label="Search orders" />
        <button>Search</button>
      </form>

      {list.error && <Notice kind="error">{list.error}</Notice>}
      {list.data && list.data.orders.length === 0 && (
        <Empty title={q ? 'No orders match your search' : tab.key === 'review' ? 'Nothing waiting for review' : 'No orders here yet'}>
          {tab.key === 'review' && !q && 'New orders appear here as soon as they are read. Drop a file above to try it.'}
        </Empty>
      )}
      {list.data && list.data.orders.length > 0 && (
        <>
          <table className="orders">
            <thead>
              <tr>
                <th scope="col">Received</th>
                <th scope="col">Customer</th>
                <th scope="col">PO</th>
                <th scope="col">Deliver by</th>
                <th scope="col" className="num">Lines</th>
                <th scope="col">Problems</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.orders.map((o) => (
                <tr key={o.id} onClick={() => navigate(`/orders/${o.id}`)}>
                  <td data-label="Received">{timeAgo(o.created_at)}</td>
                  <td data-label="Customer">
                    <Link href={`/orders/${o.id}`} onClick={(e) => e.stopPropagation()}>
                      {o.customer ?? <em className="muted">Unknown customer</em>}
                    </Link>
                    <div className="muted small truncate">{o.sender ?? o.filename}</div>
                  </td>
                  <td data-label="PO">{o.po_number ?? '—'}</td>
                  <td data-label="Deliver by">{shortDate(o.ship_date) || '—'}</td>
                  <td data-label="Lines" className="num">{o.line_count}</td>
                  <td data-label="Problems">
                    {o.status === 'post_failed' ? <span className="error small">{o.post_error}</span> : <ProblemCount errors={o.errors} warnings={o.warnings} />}
                  </td>
                  <td data-label="Status"><StatusBadge status={o.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.data.total > list.data.pageSize && (
            <div className="pager">
              <button disabled={page <= 1} onClick={() => setQuery({ q, page: String(page - 1) })}>Previous</button>
              <span className="muted">
                Page {page} of {Math.ceil(list.data.total / list.data.pageSize)}
              </span>
              <button disabled={page * list.data.pageSize >= list.data.total} onClick={() => setQuery({ q, page: String(page + 1) })}>Next</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function DocumentActivity({ docs, onChange }: { docs: DocumentRow[]; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const reading = docs.filter((d) => d.status === 'queued' || d.status === 'processing');
  const failed = docs.filter((d) => d.status === 'failed');
  const notOrders = docs.filter((d) => d.status === 'not_order').slice(0, 5);
  const duplicates = docs.filter((d) => d.status === 'duplicate').slice(0, 5);
  if (!reading.length && !failed.length && !notOrders.length && !duplicates.length) return null;

  const reprocess = async (id: number) => {
    setError(null);
    try {
      await api('POST', `/documents/${id}/reprocess`);
      onChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start again');
    }
  };

  return (
    <section className="activity" aria-label="Documents being read">
      {reading.length > 0 && (
        <p className="reading" role="status">
          <span className="spinner" aria-hidden="true" /> Reading {reading.length} document{reading.length > 1 ? 's' : ''}:{' '}
          {reading.map((d) => d.filename).join(', ')}
          {reading.some((d) => d.error) && <span className="muted small"> ({reading.find((d) => d.error)?.error})</span>}
        </p>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {failed.map((d) => (
        <div key={d.id} className="doc-row doc-failed">
          <div>
            <strong>{d.filename}</strong> could not be read. <span className="muted">{d.error}</span>
          </div>
          <div className="row-actions">
            <a href={`/api/documents/${d.id}/file`} target="_blank" rel="noreferrer">Open</a>
            <button onClick={() => void reprocess(d.id)}>Process again</button>
          </div>
        </div>
      ))}
      {notOrders.length > 0 && (
        <details className="not-orders">
          <summary>{notOrders.length} recent message{notOrders.length > 1 ? 's were' : ' was'} not an order</summary>
          {notOrders.map((d) => (
            <div key={d.id} className="doc-row">
              <div>
                <strong>{d.subject ?? d.filename}</strong> <span className="muted small">{d.sender}</span>
              </div>
              <div className="row-actions">
                <a href={`/api/documents/${d.id}/file`} target="_blank" rel="noreferrer">Open</a>
                <button onClick={() => void reprocess(d.id)}>Read again</button>
              </div>
            </div>
          ))}
        </details>
      )}
      {duplicates.length > 0 && (
        <details className="not-orders">
          <summary>{duplicates.length} recent file{duplicates.length > 1 ? 's were' : ' was'} skipped as already received</summary>
          {duplicates.map((d) => (
            <div key={d.id} className="doc-row">
              <div>
                <strong>{d.subject ?? d.filename}</strong> <span className="muted small">{d.sender}</span>
              </div>
              <div className="row-actions">
                <a href={`/api/documents/${d.id}/file`} target="_blank" rel="noreferrer">Open</a>
                <button onClick={() => void reprocess(d.id)}>Read anyway</button>
              </div>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}

/** Downloads the orders approved since the last download, so a daily import never takes an order twice. */
function DownloadNew({ pollMs }: { pollMs: number }) {
  const pending = useApi<{ count: number }>('/exports/pending', { pollMs });
  const [error, setError] = useState<string | null>(null);
  const n = pending.data?.count ?? 0;
  async function download() {
    setError(null);
    try {
      const res = await fetch('/api/exports/new', { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) throw new Error('Download failed');
      const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'promptorders.csv';
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      void pending.reload();
    } catch {
      setError('Could not download. Try again.');
    }
  }
  return (
    <div className="row-actions">
      {error && <span className="error small">{error}</span>}
      <button onClick={() => void download()} disabled={n === 0} title="Approved orders not downloaded before">
        Download new orders{n > 0 ? ` (${n})` : ''}
      </button>
    </div>
  );
}

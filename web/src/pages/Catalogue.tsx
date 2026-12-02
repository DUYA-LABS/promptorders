import { useState } from 'react';
import { useApi, money } from '../hooks';
import { useSession } from '../session';
import { CsvImport } from '../components/CsvImport';
import { Empty, Notice } from '../components/ui';
import type { Item } from '../types';

export function Catalogue() {
  const { user } = useSession();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const path = q.trim().length >= 2 ? `/catalogue?q=${encodeURIComponent(q.trim())}` : `/catalogue?page=${page}`;
  const data = useApi<{ items: Item[]; total: number | null }>(path);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Catalogue</h1>
        {data.data?.total != null && <span className="muted">{data.data.total} products</span>}
      </div>
      {user?.role === 'owner' && <CsvImport path="/catalogue/import" columns="sku, name, description, unit, price, external_id (optional)" onDone={() => void data.reload()} />}
      <input className="filter" type="search" placeholder="Search SKU, name or description" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search the catalogue" />
      {data.error && <Notice kind="error">{data.error}</Notice>}
      {data.data && data.data.items.length === 0 && (
        <Empty title={q ? 'No products match' : 'The catalogue is empty'}>
          {!q && 'Import your product list as CSV, or connect QuickBooks in Settings and sync it.'}
        </Empty>
      )}
      {data.data && data.data.items.length > 0 && (
        <table className="plain">
          <thead>
            <tr>
              <th scope="col">SKU</th>
              <th scope="col">Name</th>
              <th scope="col">Unit</th>
              <th scope="col" className="num">Price</th>
              <th scope="col">Linked</th>
            </tr>
          </thead>
          <tbody>
            {data.data.items.map((i) => (
              <tr key={i.id}>
                <td data-label="SKU" className="sku">{i.sku}</td>
                <td data-label="Name">{i.name}{i.description && <div className="muted small">{i.description}</div>}</td>
                <td data-label="Unit">{i.unit}</td>
                <td data-label="Price" className="num">{money(i.price_cents)}</td>
                <td data-label="Linked">{i.external_id ? 'QuickBooks' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.data?.total != null && data.data.total > 50 && (
        <div className="pager">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="muted">Page {page} of {Math.ceil(data.data.total / 50)}</span>
          <button disabled={page * 50 >= data.data.total} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

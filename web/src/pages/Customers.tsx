import { useState } from 'react';
import { useApi } from '../hooks';
import { useSession } from '../session';
import { CsvImport } from '../components/CsvImport';
import { Empty, Notice } from '../components/ui';
import type { Customer } from '../types';

export function Customers() {
  const { user } = useSession();
  const data = useApi<{ customers: Customer[] }>('/customers');
  const [q, setQ] = useState('');
  const list = (data.data?.customers ?? []).filter((c) => !q || `${c.name} ${c.emails ?? ''}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Customers</h1>
        {data.data && <span className="muted">{data.data.customers.length} customers</span>}
      </div>
      <p className="muted">PromptOrders recognises who sent an order by these email addresses, then by the business name on the order.</p>
      {user?.role === 'owner' && <CsvImport path="/customers/import" columns="name, email (several separated by ;), ship_to, external_id (optional)" onDone={() => void data.reload()} />}
      <input className="filter" type="search" placeholder="Filter by name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter customers" />
      {data.error && <Notice kind="error">{data.error}</Notice>}
      {data.data && list.length === 0 && <Empty title={q ? 'No customers match' : 'No customers yet'}>{!q && 'Import them as CSV, or sync from QuickBooks in Settings.'}</Empty>}
      {list.length > 0 && (
        <table className="plain">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Order emails</th>
              <th scope="col">Deliver to</th>
              <th scope="col">Linked</th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td data-label="Name">{c.name}</td>
                <td data-label="Order emails" className="small">{c.emails || <span className="muted">none</span>}</td>
                <td data-label="Deliver to" className="small">{c.ship_to ?? '—'}</td>
                <td data-label="Linked">{c.external_id ? 'QuickBooks' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

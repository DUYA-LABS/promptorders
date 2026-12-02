import { useEffect, useState } from 'react';
import { api, ApiError, get } from '../api';
import { useApi, money, shortDate, longDate } from '../hooks';
import { Link, navigate } from '../router';
import { useSession } from '../session';
import { DocumentViewer } from '../components/DocumentViewer';
import { ProductPicker } from '../components/ProductPicker';
import { FlagList, Notice, StatusBadge } from '../components/ui';
import type { Customer, Line, OrderDetail, OrderList } from '../types';

const EDITABLE = new Set(['review', 'post_failed']);
// Problems an owner may knowingly accept; missing products or customers can never be skipped.
const OVERRIDABLE = new Set(['unit_mismatch', 'duplicate_po', 'price_mismatch']);

export function Review({ id }: { id: number }) {
  const { user } = useSession();
  const detail = useApi<OrderDetail>(`/orders/${id}`, { pollMs: false });
  const customers = useApi<{ customers: Customer[] }>('/customers');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const d = detail.data;

  // While sending, check back until it finishes.
  const sending = d?.order.status === 'approved' || d?.order.status === 'posting';
  useEffect(() => {
    if (!sending) return;
    const t = window.setInterval(() => void detail.reload(), 3000);
    return () => window.clearInterval(t);
  }, [sending, detail.reload]);

  async function run(fn: () => Promise<OrderDetail | unknown>) {
    setSaving(true);
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'order' in r) detail.setData(r as OrderDetail);
      else await detail.reload();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the change');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function goNext() {
    const list = await get<OrderList>('/orders?status=review').catch(() => null);
    const next = list?.orders.find((o) => o.id !== id);
    navigate(next ? `/orders/${next.id}` : '/?tab=review');
  }

  if (detail.error && !d) return <div className="page"><Notice kind="error">{detail.error}</Notice><Link href="/">Back to orders</Link></div>;
  if (!d) return <div className="page" aria-busy="true"><p className="muted">Loading order…</p></div>;

  const { order, lines } = d;
  // After a send with an unknown outcome the order may already exist in the business system: no edits.
  const editable = EDITABLE.has(order.status) && !(order.status === 'post_failed' && order.post_uncertain);
  const all = [...order.flags, ...lines.flatMap((l) => l.flags)];
  const errors = all.filter((f) => f.severity === 'error');
  const warnings = all.filter((f) => f.severity === 'warning');
  const canOverride = user?.role === 'owner' && errors.length > 0 && errors.every((f) => OVERRIDABLE.has(f.code));
  const total = lines.reduce((sum, l) => sum + (l.item ? Math.round(l.item.price_cents * l.qty) : 0), 0);

  const patchOrder = (body: Record<string, unknown>) => run(() => api<OrderDetail>('PATCH', `/orders/${id}`, body));
  const patchLine = (line: Line, body: Record<string, unknown>) => run(() => api<OrderDetail>('PATCH', `/orders/${id}/lines/${line.id}`, body));

  return (
    <div className="review">
      <div className="review-head">
        <Link href="/" className="small">← Orders</Link>
        <h1>
          Order {order.po_number ? `PO ${order.po_number}` : `#${order.id}`} <StatusBadge status={order.status} />
        </h1>
      </div>

      <div className="review-grid">
        {d.document && <DocumentViewer doc={d.document} />}

        <section className="order-pane" aria-label="Order details">
          {error && <Notice kind="error">{error}</Notice>}
          {order.status === 'post_failed' && order.post_error && (
            <Notice kind="error">
              Sending failed: {order.post_error}
              <br />
              {order.post_uncertain
                ? 'It may still have reached your business system, so it cannot be changed. Check there, then send again (it will not create a second copy) or reject it.'
                : 'Changing anything sends it back for approval.'}
            </Notice>
          )}
          {order.status === 'posted' && (
            <Notice kind="success">
              Sent{order.external_url ? <> · <a href={order.external_url} target="_blank" rel="noreferrer">Open in QuickBooks</a></> : ' · included in the CSV download'}
            </Notice>
          )}
          {sending && <Notice>Sending to your business system…</Notice>}

          <div className="fields">
            <label>
              Customer
              <select
                value={order.customer_id ?? ''}
                disabled={!editable || saving}
                onChange={(e) => void patchOrder({ customerId: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">{order.customer_name_raw ? `Unknown: "${order.customer_name_raw}"` : 'Choose customer'}</option>
                {customers.data?.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label>
              PO number
              <input defaultValue={order.po_number ?? ''} key={`po-${order.po_number}`} disabled={!editable} onBlur={(e) => e.target.value !== (order.po_number ?? '') && void patchOrder({ poNumber: e.target.value || null })} />
            </label>
            <label>
              Deliver by
              <input type="date" defaultValue={order.ship_date ?? ''} key={`sd-${order.ship_date}`} disabled={!editable} onBlur={(e) => e.target.value !== (order.ship_date ?? '') && void patchOrder({ shipDate: e.target.value || null })} />
              {/* The date box follows the computer's regional format (04/12 can mean April or December), so
                  the date is also written out in words. */}
              {order.ship_date && <small className="muted">{longDate(order.ship_date)}</small>}
            </label>
            <label className="wide">
              Deliver to
              <textarea
                rows={2}
                defaultValue={order.ship_to ?? ''}
                key={`st-${order.ship_to}`}
                placeholder={d.customer?.ship_to ? `Customer default: ${d.customer.ship_to}` : ''}
                disabled={!editable}
                onBlur={(e) => e.target.value !== (order.ship_to ?? '') && void patchOrder({ shipTo: e.target.value || null })}
              />
            </label>
          </div>
          {order.notes && <p className="muted small">Note on order: {order.notes}</p>}

          <FlagList flags={order.flags} />

          <div className="lines">
            {lines.map((l) => (
              <LineCard key={l.id} line={l} editable={editable && !saving} onPatch={(b) => patchLine(l, b)} onDelete={() => run(() => api('DELETE', `/orders/${id}/lines/${l.id}`))} />
            ))}
            {lines.length === 0 && <p className="muted">No lines yet. Add the products from the document.</p>}
          </div>
          {editable && <AddLine onAdd={(sku, qty) => run(() => api<OrderDetail>('POST', `/orders/${id}/lines`, { sku, qty }))} />}

          <div className="total">
            <span>Total at catalogue prices</span>
            <strong>{money(total)}</strong>
          </div>

          {(editable || order.status === 'post_failed') && (
            <div className="actions">
              <div className="actions-summary" aria-live="polite">
                {errors.length > 0 ? (
                  <span className="error">{errors.length} problem{errors.length > 1 ? 's' : ''} to fix before approving</span>
                ) : warnings.length > 0 ? (
                  <span className="warn-text">{warnings.length} thing{warnings.length > 1 ? 's' : ''} to check</span>
                ) : (
                  <span className="ok-text">Ready to approve</span>
                )}
              </div>
              {order.status === 'post_failed' ? (
                <button className="primary" disabled={saving} onClick={() => void run(() => api('POST', `/orders/${id}/post`))}>Try sending again</button>
              ) : (
                <button
                  className="primary"
                  disabled={saving || errors.length > 0}
                  onClick={async () => {
                    if (await run(() => api<OrderDetail>('POST', `/orders/${id}/approve`, {}))) await goNext();
                  }}
                >
                  Approve and send
                </button>
              )}
              {canOverride && order.status === 'review' && !overriding && (
                <button onClick={() => setOverriding(true)}>Approve anyway…</button>
              )}
              {(order.status === 'review' || order.status === 'post_failed') && (
                <button
                  className="danger-quiet"
                  disabled={saving}
                  onClick={async () => {
                    if (await run(() => api<OrderDetail>('POST', `/orders/${id}/reject`, {}))) await goNext();
                  }}
                >
                  Reject
                </button>
              )}
            </div>
          )}
          {overriding && (
            <form
              className="override"
              onSubmit={async (e) => {
                e.preventDefault();
                const reason = String(new FormData(e.currentTarget).get('reason') ?? '');
                if (await run(() => api<OrderDetail>('POST', `/orders/${id}/approve`, { override: { reason } }))) await goNext();
              }}
            >
              <label>
                Why is it fine to approve with these problems? This is recorded.
                <input name="reason" required minLength={3} maxLength={500} placeholder="e.g. Customer confirmed by phone" />
              </label>
              <div className="row-actions">
                <button className="primary" disabled={saving}>Approve with reason</button>
                <button type="button" onClick={() => setOverriding(false)}>Cancel</button>
              </div>
            </form>
          )}
          <p className="muted small">Received {shortDate(order.created_at)}</p>
        </section>
      </div>
    </div>
  );
}

function LineCard({ line, editable, onPatch, onDelete }: { line: Line; editable: boolean; onPatch: (b: Record<string, unknown>) => void; onDelete: () => void }) {
  const hasError = line.flags.some((f) => f.severity === 'error');
  return (
    <article className={`line${hasError ? ' line-error' : line.flags.length ? ' line-warning' : ''}`} aria-label={`Line ${line.line_no}`}>
      <div className="line-written">
        <span className="muted small">Line {line.line_no} as written</span>
        <q>{line.raw_text}</q>
        {line.match_source && (
          <span className="muted small match-src">
            {line.match_source === 'sku' ? 'matched by SKU' : line.match_source === 'alias' ? 'matched from earlier orders' : line.match_source === 'ai' ? 'suggested by AI' : 'chosen by a person'}
          </span>
        )}
      </div>
      <div className="line-body">
        <ProductPicker current={line.item} suggestions={line.candidateItems} disabled={!editable} onPick={(sku) => onPatch({ sku })} />
        <label className="qty">
          Qty
          <input
            type="number"
            min="0.001"
            step="any"
            defaultValue={line.qty}
            key={`q-${line.qty}`}
            disabled={!editable}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (v > 0 && v !== line.qty) onPatch({ qty: v });
            }}
          />
        </label>
        <label className="unit">
          Unit
          <input
            defaultValue={line.unit ?? line.item?.unit ?? ''}
            key={`u-${line.unit}`}
            disabled={!editable}
            onBlur={(e) => e.target.value !== (line.unit ?? line.item?.unit ?? '') && onPatch({ unit: e.target.value || null })}
          />
        </label>
        <div className="price">
          <span className="muted small">Price</span>
          <span>{line.item ? money(line.item.price_cents) : '—'}</span>
          {line.unit_price_cents != null && line.item && line.unit_price_cents !== line.item.price_cents && (
            <span className="muted small">order says {money(line.unit_price_cents)}</span>
          )}
        </div>
        {editable && (
          <button className="link small remove" onClick={onDelete} aria-label={`Remove line ${line.line_no}`}>
            Remove
          </button>
        )}
      </div>
      <FlagList flags={line.flags} />
    </article>
  );
}

function AddLine({ onAdd }: { onAdd: (sku: string, qty: number) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [sku, setSku] = useState<string | null>(null);
  if (!open) return <button className="link" onClick={() => setOpen(true)}>+ Add a line</button>;
  return (
    <form
      className="add-line"
      onSubmit={async (e) => {
        e.preventDefault();
        const qty = Number(new FormData(e.currentTarget).get('qty'));
        if (sku && qty > 0 && (await onAdd(sku, qty))) {
          setOpen(false);
          setSku(null);
        }
      }}
    >
      <ProductPicker current={null} suggestions={[]} onPick={setSku} />
      {sku && <span className="sku">{sku}</span>}
      <label className="qty">Qty<input name="qty" type="number" min="0.001" step="any" defaultValue={1} required /></label>
      <button className="primary" disabled={!sku}>Add</button>
      <button type="button" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

import type { Flag, OrderStatus } from '../types';

const STATUS_LABEL: Record<OrderStatus, string> = {
  review: 'Needs review',
  approved: 'Approved',
  posting: 'Sending',
  posted: 'Sent',
  post_failed: 'Send failed',
  rejected: 'Rejected',
};

export const statusLabel = (s: OrderStatus) => STATUS_LABEL[s];

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function ProblemCount({ errors, warnings }: { errors: number; warnings: number }) {
  if (!errors && !warnings) return <span className="ok-text">Clean</span>;
  return (
    <span className="problems">
      {errors > 0 && <span className="pill pill-error">{errors} to fix</span>}
      {warnings > 0 && <span className="pill pill-warning">{warnings} to check</span>}
    </span>
  );
}

export function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <ul className="flags">
      {flags.map((f, i) => (
        <li key={i} className={`flag flag-${f.severity}`}>
          <span className="flag-dot" aria-hidden="true" />
          <span>
            <span className="sr-only">{f.severity === 'error' ? 'Must fix: ' : 'Check: '}</span>
            {f.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'success' | 'warning'; children: React.ReactNode }) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

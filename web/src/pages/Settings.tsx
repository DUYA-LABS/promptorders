import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useApi, timeAgo } from '../hooks';
import { useLocation } from '../router';
import { useSession } from '../session';
import { Notice } from '../components/ui';
import type { Settings as SettingsT, Status, User } from '../types';

export function Settings() {
  const { user } = useSession();
  const { query } = useLocation();
  const status = useApi<Status>('/status');
  const settings = useApi<SettingsT>('/settings');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = user?.role === 'owner';
  const qboResult = query.get('qbo');

  async function act(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'success', text: success });
      await Promise.all([status.reload(), settings.reload()]);
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  }

  const save = (patch: Partial<SettingsT>) => act(() => api('PUT', '/settings', patch), 'Saved');
  const s = status.data;
  const cfg = settings.data;

  return (
    <div className="page narrow">
      <h1>Settings</h1>
      {qboResult === 'connected' && <Notice kind="success">QuickBooks is connected. Sync your products and customers below.</Notice>}
      {qboResult === 'error' && <Notice kind="error">QuickBooks did not connect ({query.get('reason') ?? 'unknown reason'}). Try again.</Notice>}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {!owner && <Notice>Only the owner can change settings.</Notice>}

      <section className="card">
        <h2>AI</h2>
        {s?.ai.configured ? (
          <dl className="kv">
            <dt>Provider</dt><dd>{s.ai.provider} · {s.ai.baseUrl}</dd>
            <dt>Text model</dt><dd>{s.ai.textModel}</dd>
            <dt>Vision model</dt><dd>{s.ai.visionModel}</dd>
          </dl>
        ) : (
          <Notice kind="warning">No AI provider is set up. Add AI_PROVIDER, AI_API_KEY and the model names to your .env file and restart. See docs/ai-providers.md.</Notice>
        )}
      </section>

      <section className="card">
        <h2>Email</h2>
        {s?.imap.configured ? (
          <p>
            Checking the orders mailbox every minute.{' '}
            {s.imap.lastPollAt && <span className="muted">Last checked {timeAgo(s.imap.lastPollAt)}, {s.imap.processed ?? 0} received since start.</span>}
            {s.imap.lastError && <span className="error"> Last error: {s.imap.lastError}</span>}
          </p>
        ) : (
          <p className="muted">Not set up. Orders can still be uploaded on the Orders page. To read a mailbox, set the IMAP_ variables in .env (see docs/email.md).</p>
        )}
      </section>

      <section className="card">
        <h2>Where approved orders go</h2>
        {cfg && (
          <fieldset disabled={!owner || busy} className="radios">
            <legend className="sr-only">Destination</legend>
            <label><input type="radio" name="connector" checked={cfg.connector === 'csv'} onChange={() => void save({ connector: 'csv' })} /> CSV download (works with any system)</label>
            <label>
              <input type="radio" name="connector" checked={cfg.connector === 'qbo'} disabled={!s?.qbo.connected} onChange={() => void save({ connector: 'qbo' })} /> QuickBooks Online
              {!s?.qbo.connected && <span className="muted small"> (connect first)</span>}
            </label>
          </fieldset>
        )}
        <h3>QuickBooks Online</h3>
        {!s?.qbo.configured ? (
          <p className="muted">Not configured. Create a free Intuit developer app and add QBO_CLIENT_ID, QBO_CLIENT_SECRET and QBO_REDIRECT_URI to .env (see docs/quickbooks.md).</p>
        ) : s.qbo.connected ? (
          <>
            <p>Connected: {s.qbo.detail}</p>
            {owner && (
              <div className="row-actions">
                <button disabled={busy} onClick={() => void act(() => api('POST', '/connectors/qbo/sync'), 'Products and customers synced from QuickBooks')}>Sync products and customers</button>
                <button className="danger-quiet" disabled={busy} onClick={() => void act(() => api('POST', '/connectors/qbo/disconnect'), 'QuickBooks disconnected')}>Disconnect</button>
              </div>
            )}
            {cfg && (
              <label className="inline">
                Create orders in QuickBooks as
                <select disabled={!owner || busy} value={cfg.qboRecord} onChange={(e) => void save({ qboRecord: e.target.value as SettingsT['qboRecord'] })}>
                  <option value="estimate">Estimates (recommended)</option>
                  <option value="invoice">Invoices</option>
                </select>
              </label>
            )}
          </>
        ) : (
          owner && <a className="button primary" href="/api/connectors/qbo/connect">Connect QuickBooks ({s.qbo.environment})</a>
        )}
      </section>

      <section className="card">
        <h2>Automatic sending</h2>
        {cfg && (
          <label className="toggle">
            <input type="checkbox" checked={cfg.autoPost} disabled={!owner || busy} onChange={(e) => void save({ autoPost: e.target.checked })} />
            <span>
              Send orders with no problems at all without waiting for a person.
              <span className="muted small block">Orders with anything to fix or check always wait for review. A product the AI matched always needs a person the first time.</span>
            </span>
          </label>
        )}
      </section>

      <section className="card">
        <h2>Export</h2>
        <ExportForm />
      </section>

      {owner && <Users />}
      <ChangePassword />
    </div>
  );
}

function ChangePassword() {
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/me/password', { current: f.get('current'), next: f.get('next') });
      setMsg({ kind: 'success', text: 'Password changed. Other devices were signed out.' });
      form.reset();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not change the password' });
    }
  };
  return (
    <section className="card">
      <h2>Your password</h2>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={submit}>
        <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
        <label>New password<input name="next" type="password" required minLength={10} autoComplete="new-password" /></label>
        <button>Change password</button>
      </form>
    </section>
  );
}

function ExportForm() {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // Send exact times for the start of the chosen local days, so "Dec 2" means Dec 2 where the user is.
  const localStart = (d: string) => new Date(`${d}T00:00:00`).toISOString();
  const href = `/api/exports/orders.csv?${new URLSearchParams({ ...(from ? { from: localStart(from) } : {}), ...(to ? { to: localStart(to) } : {}) })}`;
  return (
    <div className="export">
      <label>From<input type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>Before<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <a className="button" href={href} download>Download again for these dates</a>
      <p className="muted small block">For your daily import use "Download new orders" on the Orders page: it never includes an order twice.</p>
    </div>
  );
}

function Users() {
  const users = useApi<User[]>('/users');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/users', { name: f.get('name'), email: f.get('email'), password: f.get('password'), role: f.get('role') });
      setMsg({ kind: 'success', text: 'User added. Give them their password in person or by phone.' });
      form.reset();
      void users.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not add the user' });
    }
  };
  return (
    <section className="card">
      <h2>People</h2>
      <ul className="people">
        {users.data?.map((u) => (
          <Person key={u.id} person={u} onChange={(text, kind) => { setMsg({ kind, text }); void users.reload(); }} />
        ))}
      </ul>
      <h3>Add a person</h3>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={add}>
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Temporary password<input name="password" type="password" minLength={10} required autoComplete="new-password" /></label>
        <label>Role
          <select name="role" defaultValue="reviewer">
            <option value="reviewer">Reviewer (reviews orders)</option>
            <option value="owner">Owner (also changes settings)</option>
          </select>
        </label>
        <button className="primary">Add person</button>
      </form>
    </section>
  );
}

function Person({ person, onChange }: { person: User; onChange: (text: string, kind: 'success' | 'error') => void }) {
  const { user } = useSession();
  const [resetting, setResetting] = useState(false);
  const self = user?.id === person.id;
  const change = async (body: Record<string, unknown>, done: string) => {
    try {
      await api('PATCH', `/users/${person.id}`, body);
      onChange(done, 'success');
    } catch (e) {
      onChange(e instanceof ApiError ? e.message : 'Could not change this person', 'error');
    }
  };
  return (
    <li className="person">
      <div>
        <strong>{person.name}</strong> <span className="muted">{person.email} · {person.role}{person.disabled_at ? ' · access off' : ''}{self ? ' · you' : ''}</span>
      </div>
      {!self && (
        <div className="row-actions">
          <button className="link small" onClick={() => void change({ role: person.role === 'owner' ? 'reviewer' : 'owner' }, 'Role changed')}>
            Make {person.role === 'owner' ? 'reviewer' : 'owner'}
          </button>
          <button className="link small" onClick={() => void change({ disabled: !person.disabled_at }, person.disabled_at ? 'Access turned back on' : 'Access turned off and signed out')}>
            {person.disabled_at ? 'Turn access on' : 'Turn access off'}
          </button>
          {!resetting && <button className="link small" onClick={() => setResetting(true)}>Set new password</button>}
        </div>
      )}
      {resetting && (
        <form
          className="row-actions"
          onSubmit={(e) => {
            e.preventDefault();
            const pw = String(new FormData(e.currentTarget).get('pw') ?? '');
            void change({ password: pw }, 'Password set. Give it to them in person or by phone.').then(() => setResetting(false));
          }}
        >
          <input name="pw" type="password" minLength={10} required placeholder="New password (10+ characters)" autoComplete="new-password" aria-label={`New password for ${person.name}`} />
          <button className="primary">Save</button>
          <button type="button" onClick={() => setResetting(false)}>Cancel</button>
        </form>
      )}
    </li>
  );
}

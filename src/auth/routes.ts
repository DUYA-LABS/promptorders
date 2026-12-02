import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { tx } from '../db/index.js';
import { audit } from '../audit.js';
import { body, HttpError } from '../http.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { createSession, deleteSession, hashToken, SESSION_COOKIE, SESSION_DAYS } from './sessions.js';
import { requireUser } from './middleware.js';

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().min(10, 'Password must be at least 10 characters').max(200);
const name = z.string().trim().min(1).max(100);

const MAX_FAILED = 10;
const WINDOW_MS = 15 * 60_000;

// Checked against when the email is unknown, so "no such user" takes as long as "wrong password".
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword('placeholder-password-for-timing'));

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/setup/status', (c) => {
  const n = c.var.deps.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  return c.json({ needsOwner: n.n === 0 });
});

authRoutes.post('/setup', async (c) => {
  const { db } = c.var.deps;
  const input = await body(c, z.object({ email, name, password }));
  const hash = await hashPassword(input.password);
  // Count and insert in one transaction so two simultaneous setups cannot both create an owner.
  const id = tx(db, () => {
    const n = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
    if (n.n > 0) throw new HttpError(409, 'Setup is already complete');
    const r = db.prepare("INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, 'owner')").run(input.email, input.name, hash);
    return Number(r.lastInsertRowid);
  });
  audit(db, id, 'user.setup', 'user', id);
  startSession(c, id);
  return c.json({ id }, 201);
});

authRoutes.post('/login', async (c) => {
  const { db } = c.var.deps;
  const input = await body(c, z.object({ email, password: z.string().max(200) }));
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const failed = db.prepare('SELECT count(*) AS n FROM login_attempts WHERE email = ? AND at > ?').get(input.email, since) as { n: number };
  if (failed.n >= MAX_FAILED) throw new HttpError(429, 'Too many failed sign-in attempts. Try again in 15 minutes.');

  const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(input.email) as
    | { id: number; password_hash: string }
    | undefined;
  const ok = await verifyPassword(input.password, user?.password_hash ?? (await getDummyHash()));
  if (!user || !ok) {
    db.prepare('INSERT INTO login_attempts (email) VALUES (?)').run(input.email);
    throw new HttpError(401, 'Email or password is incorrect');
  }
  db.prepare('DELETE FROM login_attempts WHERE email = ?').run(input.email);
  audit(db, user.id, 'user.login', 'user', user.id);
  startSession(c, user.id);
  return c.json({ ok: true });
});

authRoutes.post('/logout', (c) => {
  deleteSession(c.var.deps.db, getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

authRoutes.get('/me', requireUser(), (c) => c.json(c.var.user));

authRoutes.post('/me/password', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const input = await body(c, z.object({ current: z.string().max(200), next: password }));
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(c.var.user.id) as { password_hash: string };
  if (!(await verifyPassword(input.current, row.password_hash))) throw new HttpError(400, 'Your current password is not correct');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(input.next), c.var.user.id);
  // Sign out every other session for this account; keep the one making the change.
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(c.var.user.id, hashToken(getCookie(c, SESSION_COOKIE) ?? ''));
  audit(db, c.var.user.id, 'user.password_change', 'user', c.var.user.id);
  return c.json({ ok: true });
});

authRoutes.get('/users', requireUser('owner'), (c) =>
  c.json(c.var.deps.db.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY id').all()),
);

authRoutes.post('/users', requireUser('owner'), async (c) => {
  const { db } = c.var.deps;
  const input = await body(c, z.object({ email, name, password, role: z.enum(['owner', 'reviewer']) }));
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(input.email)) throw new HttpError(409, 'A user with that email already exists');
  const r = db
    .prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(input.email, input.name, await hashPassword(input.password), input.role);
  const id = Number(r.lastInsertRowid);
  audit(db, c.var.user.id, 'user.create', 'user', id, { email: input.email, role: input.role });
  return c.json({ id }, 201);
});

function startSession(c: Context<AppEnv>, userId: number): void {
  const token = createSession(c.var.deps.db, userId);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
    secure: c.var.deps.config.publicUrl?.startsWith('https:') ?? false,
  });
}

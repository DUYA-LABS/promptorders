# Security notes

PromptOrders is meant to run inside a business, reachable by its staff. Things it does, and things you
should do.

## What it does

- **Accounts**: passwords hashed with scrypt; sessions are random tokens stored hashed, in HttpOnly,
  SameSite=Lax cookies (Secure when `PUBLIC_URL` is https). After 10 failed sign-ins for an email from one
  network address (an IPv6 /64 counts as one), or 30 from anywhere, sign-in for that email pauses for 15
  minutes, except in a browser that signed in to that account before, so a stranger cannot lock you out. Behind a reverse proxy all visitors share the proxy address, so the 10-attempt limit applies to
  everyone together. Changing your password signs out your other sessions; owners can turn a person's access
  off, change roles and set new passwords, and each change signs that person out.
- **Roles**: owners change settings, the catalogue, customers and people; reviewers review orders.
  Checked on the server for every request.
- **Cross-site requests**: write requests from another site are refused.
- **Documents**: file types are decided from the file contents, not the name; web pages and scripts are
  refused. Files are stored under generated names. They are served only to signed-in users, with headers
  that stop the browser running anything inside them.
- **CSV**: exported cells that start with `=`, `+`, `-` or `@` are escaped so a spreadsheet cannot run them.
- **Secrets**: the AI key is never shown in the interface or logs; QuickBooks tokens are encrypted with
  AES-256-GCM using `SECRET_KEY`.
- **Audit log**: sign-ins, uploads, corrections, approvals (with override reasons), rejections, sends and
  settings changes are recorded in the `audit_log` table.

## What you should do

- Put PromptOrders behind HTTPS (a reverse proxy such as Caddy or nginx) if anyone reaches it over a
  network, and set `PUBLIC_URL=https://...`.
- Keep `.env` private and back up the data folder (`data/` or the Docker volume). It holds your orders,
  customers and catalogue.
- Use a dedicated orders mailbox with an app password.
- Choose an AI provider whose data terms you accept; order documents are sent to it (see
  [ai-providers.md](ai-providers.md)), or use a local model.

## Reporting a vulnerability

Please email security reports to arthur@duyalabs.xyz rather than opening a public issue.

## Behind a reverse proxy

Set `TRUST_PROXY=true` only when your own reverse proxy (nginx, Caddy, Traefik) sits in front. Sign-in limits then use the client address your proxy adds to `X-Forwarded-For` (the last entry, which a client cannot forge). Without it, every visitor shares the proxy's address: limits still stop guessing, and browsers that signed in before are never locked out, but a stranger's failed attempts can pause sign-in from new browsers for 15 minutes.

Requests are only answered for `localhost`, IP addresses, the `PUBLIC_URL` host and names in `ALLOWED_HOSTS`. This blocks DNS-rebinding attacks, where a website points its own domain at your server to reach it from your browser.

## First run

Until the owner account exists, creating it from anywhere other than the computer the app runs on (including through Docker or a reverse proxy) needs a one-time setup code printed in the log at startup (`docker compose logs`). Nobody who merely reaches a fresh install can claim it.

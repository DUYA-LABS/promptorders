import { z } from 'zod';

export type AiConfig = {
  provider: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  textModel: string;
  visionModel: string;
};

export type Config = {
  port: number;
  dataDir: string;
  secretKey: string;
  publicUrl: string | null;
  /** Host names (besides localhost and IP addresses) requests may be addressed to. */
  allowedHosts: string[];
  /** Behind your own reverse proxy: read the client address from X-Forwarded-For. */
  trustProxy: boolean;
  currency: string;
  maxUploadMb: number;
  ai: AiConfig | null;
  imap: { host: string; port: number; user: string; password: string; mailbox: string; secure: boolean } | null;
  qbo: { clientId: string; clientSecret: string; redirectUri: string; environment: 'sandbox' | 'production' } | null;
};

const opt = z.string().trim().min(1).optional();

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATA_DIR: z.string().default('./data'),
  SECRET_KEY: z
    .string({ error: 'SECRET_KEY is required (64 hex characters; generate with: openssl rand -hex 32)' })
    .regex(/^[0-9a-fA-F]{64}$/, 'SECRET_KEY must be 64 hex characters (generate with: openssl rand -hex 32)'),
  PUBLIC_URL: z.url({ error: 'PUBLIC_URL must be a full address like https://app.example.com' }).optional(),
  ALLOWED_HOSTS: opt,
  TRUST_PROXY: z.enum(['true', 'false', '1', '0']).default('false'),
  CURRENCY: z.string().length(3).default('USD'),
  MAX_UPLOAD_MB: z.coerce.number().positive().max(200).default(25),
  AI_PROVIDER: z.enum(['openai', 'anthropic']).optional(),
  AI_BASE_URL: opt,
  AI_API_KEY: opt,
  AI_TEXT_MODEL: opt,
  AI_VISION_MODEL: opt,
  IMAP_HOST: opt,
  IMAP_PORT: z.coerce.number().int().positive().default(993),
  IMAP_USER: opt,
  IMAP_PASSWORD: opt,
  IMAP_MAILBOX: z.string().default('INBOX'),
  IMAP_SECURE: z.enum(['true', 'false']).default('true'),
  QBO_CLIENT_ID: opt,
  QBO_CLIENT_SECRET: opt,
  QBO_REDIRECT_URI: opt,
  QBO_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
});

const DEFAULT_BASE: Record<AiConfig['provider'], string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

export function loadConfig(env: Record<string, string | undefined>): Config {
  // Blank lines copied from .env.example mean "not set", not "set to empty".
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  const e = parsed.data;

  let ai: AiConfig | null = null;
  if (e.AI_PROVIDER) {
    // AI_API_KEY stays optional: a local server such as Ollama needs none.
    if (!e.AI_TEXT_MODEL) throw new Error('Invalid configuration: AI_TEXT_MODEL is required when AI_PROVIDER is set');
    ai = {
      provider: e.AI_PROVIDER,
      baseUrl: (e.AI_BASE_URL ?? DEFAULT_BASE[e.AI_PROVIDER]).replace(/\/+$/, ''),
      apiKey: e.AI_API_KEY ?? '',
      textModel: e.AI_TEXT_MODEL,
      visionModel: e.AI_VISION_MODEL ?? e.AI_TEXT_MODEL,
    };
  }

  const imap =
    e.IMAP_HOST && e.IMAP_USER && e.IMAP_PASSWORD
      ? { host: e.IMAP_HOST, port: e.IMAP_PORT, user: e.IMAP_USER, password: e.IMAP_PASSWORD, mailbox: e.IMAP_MAILBOX, secure: e.IMAP_SECURE === 'true' }
      : null;

  const qbo =
    e.QBO_CLIENT_ID && e.QBO_CLIENT_SECRET && e.QBO_REDIRECT_URI
      ? { clientId: e.QBO_CLIENT_ID, clientSecret: e.QBO_CLIENT_SECRET, redirectUri: e.QBO_REDIRECT_URI, environment: e.QBO_ENVIRONMENT }
      : null;

  return {
    port: e.PORT,
    dataDir: e.DATA_DIR,
    secretKey: e.SECRET_KEY.toLowerCase(),
    publicUrl: e.PUBLIC_URL ?? null,
    trustProxy: e.TRUST_PROXY === 'true' || e.TRUST_PROXY === '1',
    allowedHosts: [...(e.ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean), ...(e.PUBLIC_URL ? [new URL(e.PUBLIC_URL).hostname] : [])],
    currency: e.CURRENCY.toUpperCase(),
    maxUploadMb: e.MAX_UPLOAD_MB,
    ai,
    imap,
    qbo,
  };
}

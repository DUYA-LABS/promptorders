import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

const base = {
  SECRET_KEY: 'a'.repeat(64),
  AI_PROVIDER: 'openai',
  AI_BASE_URL: 'https://integrate.api.nvidia.com/v1',
  AI_API_KEY: 'k',
  AI_TEXT_MODEL: 'text-model',
  AI_VISION_MODEL: 'vision-model',
};

describe('loadConfig', () => {
  it('throws naming SECRET_KEY when it is missing', () => {
    const { SECRET_KEY, ...rest } = base;
    expect(() => loadConfig(rest)).toThrow(/SECRET_KEY/);
  });

  it('parses an openai-compatible AI provider', () => {
    const c = loadConfig(base);
    expect(c.ai).toMatchObject({ provider: 'openai', textModel: 'text-model', visionModel: 'vision-model' });
    expect(c.port).toBe(3000);
  });

  it('defaults MAX_UPLOAD_MB to 25 and currency to USD', () => {
    const c = loadConfig(base);
    expect(c.maxUploadMb).toBe(25);
    expect(c.currency).toBe('USD');
  });

  it('allows running without AI configured (ai = null)', () => {
    const c = loadConfig({ SECRET_KEY: 'b'.repeat(64) });
    expect(c.ai).toBeNull();
  });

  it('rejects a SECRET_KEY that is not 64 hex characters', () => {
    expect(() => loadConfig({ ...base, SECRET_KEY: 'short' })).toThrow(/SECRET_KEY/);
  });

  it('parses IMAP and QuickBooks when present', () => {
    const c = loadConfig({
      ...base,
      IMAP_HOST: 'imap.example.com', IMAP_USER: 'u', IMAP_PASSWORD: 'p',
      QBO_CLIENT_ID: 'id', QBO_CLIENT_SECRET: 's', QBO_REDIRECT_URI: 'http://localhost:3000/api/connectors/qbo/callback',
    });
    expect(c.imap).toMatchObject({ host: 'imap.example.com', port: 993, mailbox: 'INBOX' });
    expect(c.qbo).toMatchObject({ environment: 'sandbox' });
  });

  it('treats empty values (as left in .env.example) as not set', () => {
    const c = loadConfig({ ...base, IMAP_HOST: '', IMAP_USER: '', QBO_CLIENT_ID: '', PUBLIC_URL: '' });
    expect(c.imap).toBeNull();
    expect(c.qbo).toBeNull();
    expect(c.publicUrl).toBeNull();
  });
});

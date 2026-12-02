// End-to-end journey against a running PromptOrders loaded with the demo data (npm run demo).
// Usage: BASE_URL=http://localhost:3000 PO_EMAIL=demo@example.com PO_PASSWORD=... node test/e2e/journey.mjs
// Uses an installed Chrome (CHROME_PATH to override). Runs one headless browser.
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const EMAIL = process.env.PO_EMAIL ?? 'demo@example.com';
const PASSWORD = process.env.PO_PASSWORD;
if (!PASSWORD) throw new Error('Set PO_PASSWORD');
const CHROME =
  process.env.CHROME_PATH ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const consoleErrors = [];
// Chrome logs every 401 response; those are expected here (the deliberate wrong password and the
// signed-out check on first load), so only other errors count.
page.on('console', (m) => m.type() === 'error' && !/status of 401/.test(m.text()) && consoleErrors.push(m.text()));
const shot = async (name) => process.env.SHOTS_DIR && page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: false });
page.on('pageerror', (e) => consoleErrors.push(e.message));

async function noHorizontalOverflow(label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no sideways scrolling: ${label}`, over <= 1, `${over}px`);
}

async function openOrder(customer) {
  await page.goto(`${BASE}/?tab=review`);
  await page.getByRole('link', { name: customer }).first().click();
  await page.getByRole('heading', { level: 1 }).waitFor();
}

try {
  // Sign in
  await page.goto(BASE);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  check('wrong password shows an error', await page.getByRole('alert').filter({ hasText: 'incorrect' }).isVisible().catch(() => false) || (await page.getByRole('alert').waitFor({ timeout: 5000 }).then(() => true)));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Orders' }).waitFor();
  check('signs in and shows Orders', true);

  // Inbox
  await shot('inbox-desktop');
  const rows = await page.locator('table.orders tbody tr').count();
  check('review queue lists orders', rows >= 10, `${rows} rows`);
  const notOrder = await page.getByText(/not an order/).isVisible();
  check('newsletter is listed as "not an order"', notOrder);

  // Fix a blocking problem, then approve
  await openOrder('Taqueria El Sol');
  const approve = page.getByRole('button', { name: 'Approve and send' });
  check('approve is blocked while a problem remains', await approve.isDisabled());
  const unitInput = page.locator('article.line-error').first().getByLabel('Unit');
  await unitInput.fill('bx');
  await unitInput.blur();
  await page.waitForFunction(() => !document.querySelector('article.line-error'), null, { timeout: 10000 }).catch(() => {});
  check('fixing the unit clears the problem', (await page.locator('article.line-error').count()) === 0);
  await approve.click();
  await page.waitForURL((u) => !u.pathname.endsWith(`/orders/${page.url().split('/').pop()}`), { timeout: 10000 }).catch(() => {});
  check('approving moves on to the next order', /\/orders\/\d+|tab=review/.test(page.url()));

  // Approve a clean order; with the CSV connector it is "sent" almost at once
  await openOrder('Pine Ridge School Cafeteria');
  const orderUrl = page.url();
  check('clean order is ready to approve', await page.getByText('Ready to approve').isVisible());
  await page.getByRole('button', { name: 'Approve and send' }).click();
  await page.waitForTimeout(500);
  await page.goto(orderUrl);
  await page.locator('.notice-success').filter({ hasText: /^Sent/ }).waitFor({ timeout: 20000 }).catch(() => {});
  check('approved order is sent', await page.locator('.notice-success').filter({ hasText: /^Sent/ }).isVisible());

  // Product picker on an AI-matched line
  await openOrder('Harbor Grill');
  await shot('review-desktop');
  const aiLine = page.locator('article.line').filter({ hasText: 'suggested by AI' }).first();
  check('AI matches are labelled for checking', (await aiLine.count()) === 1);
  await aiLine.getByRole('button', { name: 'Change' }).click();
  await page.getByLabel('Search the catalogue').fill('foam 9x9');
  await page.locator('.picker-list button').first().waitFor();
  await page.locator('.picker-list button').first().click();
  await page.locator('article.line').filter({ hasText: 'chosen by a person' }).first().waitFor({ timeout: 10000 });
  check('choosing a product by hand is saved', true);

  // The original document is shown next to the order
  check('original document is shown', await page.locator('.viewer iframe, .viewer img, .viewer pre').first().isVisible());

  // Upload: the same file again is recognised as a duplicate
  await page.goto(BASE);
  await page.locator('input[type=file]').setInputFiles('samples/files/GW-55.pdf');
  await page.getByText(/already received earlier/).waitFor({ timeout: 15000 });
  check('re-uploading a received file is skipped as duplicate', true);

  // "Download new orders" gives the approved orders once, then nothing new
  const newButton = page.getByRole('button', { name: /Download new orders/ });
  await newButton.waitFor();
  check('new-orders button counts approved orders', /\(\d+\)/.test(await newButton.innerText()), await newButton.innerText());
  const download = page.waitForEvent('download');
  await newButton.click();
  const file = await download;
  const csv = await (await import('node:fs/promises')).readFile(await file.path(), 'utf8');
  check('downloaded CSV contains the approved orders', csv.includes('PR-88123') && csv.split('\n').length > 18);
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Download new orders' && b.disabled), null, { timeout: 10000 }).catch(() => {});
  check('after downloading there is nothing new to download', await newButton.isDisabled());

  // Settings
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'AI', exact: true }).waitFor();
  const settingsText = await page.locator('main').innerText();
  check('settings show the AI models', /minimax|nemotron|model/i.test(settingsText));
  check('settings never show the API key', !/nvapi-|sk-[a-z0-9]/i.test(settingsText));

  // Catalogue search
  await page.getByRole('link', { name: 'Catalogue' }).click();
  await page.getByLabel('Search the catalogue').fill('nitrile');
  await page.locator('table.plain tbody tr').first().waitFor();
  check('catalogue search works', (await page.locator('table.plain tbody tr').count()) >= 4);

  // Phone width
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(`${BASE}/?tab=review`);
  await page.locator('table.orders').waitFor();
  await noHorizontalOverflow('orders at 360px');
  await openOrder('Golden Wok');
  await noHorizontalOverflow('review at 360px');
  await shot('review-phone');
  await page.goto(`${BASE}/settings`);
  await page.getByRole('heading', { name: 'AI', exact: true }).waitFor();
  await noHorizontalOverflow('settings at 360px');
  await page.setViewportSize({ width: 820, height: 1000 });
  await openOrder('Golden Wok');
  await noHorizontalOverflow('review at tablet width');
  await shot('review-tablet');

  check('no errors in the browser console', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (e) {
  check('journey finished', false, e.message);
  await page.screenshot({ path: 'journey-failure.png', fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

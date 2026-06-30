const { chromium } = require('playwright');
const fs = require('fs');

const STATE_FILE     = 'C:\\toteat_scraper\\session_state.json';
const OUTPUT_FILE    = 'C:\\toteat_scraper\\api_calls.json';
const OUTPUT_TEXT    = 'C:\\toteat_scraper\\api_calls.txt';

const captured = [];

function isRelevant(url) {
  return url.includes('toteat.com') || url.includes('analytics') || url.includes('metabase');
}

(async () => {
  const browser = await chromium.launch({ headless: false, args: ['--start-maximized'] });
  const context  = await browser.newContext({
    viewport: null,
    storageState: fs.existsSync(STATE_FILE) ? STATE_FILE : undefined,
  });
  const page = await context.newPage();

  // ── Capture every request ──────────────────────────────────────────────────
  page.on('request', req => {
    const url = req.url();
    if (!isRelevant(url)) return;
    captured.push({
      type: 'REQUEST',
      method: req.method(),
      url,
      headers: req.headers(),
      postData: req.postData() || null,
    });
    if (url.includes('/api/') || url.includes('query') || url.includes('dashboard')) {
      console.log(`→ ${req.method()} ${url.slice(0, 120)}`);
    }
  });

  // ── Capture every response ─────────────────────────────────────────────────
  page.on('response', async res => {
    const url  = res.url();
    const status = res.status();
    if (!isRelevant(url)) return;
    let body = null;
    try {
      const ct = res.headers()['content-type'] || '';
      if (ct.includes('json') && url.includes('/api/')) {
        body = await res.json().catch(() => null);
      }
    } catch (e) {}
    captured.push({
      type: 'RESPONSE',
      status,
      url,
      headers: res.headers(),
      body: body ? JSON.stringify(body).slice(0, 2000) : null,
    });
    if (url.includes('/api/') || url.includes('query') || url.includes('dashboard')) {
      console.log(`← ${status} ${url.slice(0, 120)}`);
      if (body) console.log(`   body preview: ${JSON.stringify(body).slice(0, 200)}`);
    }
  });

  // ── Navigate and wait for data ─────────────────────────────────────────────
  console.log('Loading Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  console.log('\nNavigating to /reportes/sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 });

  console.log('Waiting 20s for all network traffic to settle...');
  await page.waitForTimeout(20000);

  // ── Save results ───────────────────────────────────────────────────────────
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(captured, null, 2), 'utf8');

  // Build human-readable text summary
  const apiCalls = captured.filter(c =>
    c.type === 'REQUEST' && (
      c.url.includes('/api/') ||
      c.url.includes('query') ||
      c.url.includes('dashboard') ||
      c.url.includes('card') ||
      c.url.includes('metabase') ||
      c.url.includes('analytics')
    )
  );

  let text = '=== API CALLS CAPTURED ===\n\n';
  const seen = new Set();
  for (const c of apiCalls) {
    const key = `${c.method} ${c.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    text += `${c.method} ${c.url}\n`;
    const relevantHeaders = Object.entries(c.headers || {})
      .filter(([k]) => ['authorization','cookie','x-metabase-session','content-type','x-api-key'].includes(k.toLowerCase()))
      .map(([k, v]) => `  ${k}: ${v.slice(0, 100)}`).join('\n');
    if (relevantHeaders) text += relevantHeaders + '\n';
    if (c.postData) text += `  body: ${c.postData.slice(0, 300)}\n`;
    text += '\n';
  }

  // Also list all analytics/toteat unique URLs
  text += '\n=== ALL UNIQUE TOTEAT/ANALYTICS URLS ===\n\n';
  const allUrls = new Set(captured.filter(c => c.type === 'REQUEST').map(c => `${c.method} ${c.url}`));
  for (const u of allUrls) text += u + '\n';

  fs.writeFileSync(OUTPUT_TEXT, text, 'utf8');
  console.log(`\nCaptured ${captured.length} events → ${OUTPUT_FILE}`);
  console.log(`API summary → ${OUTPUT_TEXT}`);
  console.log(`\nAPI calls found: ${apiCalls.length}`);

  await page.waitForTimeout(3000);
  await browser.close();
})();

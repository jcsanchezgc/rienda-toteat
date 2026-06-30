const { chromium } = require('playwright');
const fs = require('fs');

const STATE_FILE = 'C:\\toteat_scraper\\session_state.json';
const OUT = 'C:\\toteat_scraper\\api_details.json';

const captured = { cookies: [], chartRequests: [], guestToken: null, dashboardInfo: null };

(async () => {
  const browser = await chromium.launch({ headless: false, args: ['--start-maximized'] });
  const context  = await browser.newContext({
    viewport: null,
    storageState: fs.existsSync(STATE_FILE) ? STATE_FILE : undefined,
  });
  const page = await context.newPage();

  // ── Intercept ALL requests via route() to capture POST bodies ─────────────
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url  = req.url();

    if (url.includes('analytics.toteat.com') || url.includes('api.toteat.com')) {
      const method   = req.method();
      const headers  = req.headers();
      const postData = req.postData();           // works in route handler

      const entry = { method, url, headers, postData };

      if (url.includes('/chart/data') && method === 'POST') {
        console.log(`\n>>> POST chart/data`);
        console.log('  body:', postData ? postData.slice(0, 500) : '(null)');
        captured.chartRequests.push(entry);
      } else if (url.includes('guest_token') || url.includes('dashboard_id')) {
        console.log(`\n>>> ${method} ${url}`);
        captured.guestToken = entry;
      } else {
        // capture auth headers for first analytics call
        if (url.includes('/api/v1/') && !captured.cookies.length) {
          const authHeaders = Object.entries(headers)
            .filter(([k]) => ['authorization','cookie','x-guest-token','x-metabase','x-superset'].some(h => k.toLowerCase().includes(h)))
            .map(([k,v]) => ({ [k]: v.slice(0, 200) }));
          if (authHeaders.length) {
            console.log(`\n>>> AUTH HEADERS for ${url}:`);
            authHeaders.forEach(h => console.log(' ', JSON.stringify(h)));
            captured.cookies.push(...authHeaders);
          }
        }
      }

      // Try to capture response body too
      let resp;
      try {
        resp = await route.fetch();
      } catch (e) {
        await route.continue();
        return;
      }

      // For chart/data responses, parse JSON
      if (url.includes('/chart/data') && method === 'POST') {
        try {
          const body = await resp.json();
          const preview = JSON.stringify(body).slice(0, 1000);
          console.log('  response preview:', preview);
          entry.responsePreview = preview;
          // Look for restaurant in response
          if (preview.includes('Gaucha') || preview.includes('Rienda') || preview.includes('Republica')) {
            console.log('  *** RESTAURANT FOUND IN RESPONSE ***');
            entry.hasRestaurant = true;
          }
        } catch (e) {}
      }

      // For dashboard info
      if (url.includes('/api/v1/dashboard/41') && !url.includes('chart') && method === 'GET') {
        try {
          const body = await resp.json();
          captured.dashboardInfo = body;
          console.log('\n>>> DASHBOARD INFO:', JSON.stringify(body).slice(0, 1000));
        } catch (e) {}
      }

      await route.fulfill({ response: resp });
      return;
    }

    await route.continue();
  });

  // ── Navigate ───────────────────────────────────────────────────────────────
  console.log('Loading Toteat...');
  await page.goto('https://res8.toteat.com', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  console.log('\nNavigating to /reportes/sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 });

  console.log('\nWaiting 25s for all analytics requests to fire...');
  await page.waitForTimeout(25000);

  // ── Grab analytics.toteat.com cookies from the browser context ────────────
  const allCookies = await context.cookies(['https://analytics.toteat.com', 'https://res8.toteat.com', 'https://api.toteat.com']);
  console.log('\n=== COOKIES ===');
  allCookies.forEach(c => console.log(`  ${c.domain} | ${c.name} = ${c.value.slice(0,60)}`));
  captured.allCookies = allCookies;

  // ── Grab localStorage from analytics iframe ────────────────────────────────
  const analyticsStorage = await page.evaluate(() => {
    const iframes = Array.from(document.querySelectorAll('iframe'));
    return { iframeCount: iframes.length, iframeSrcs: iframes.map(f => f.src) };
  });
  console.log('\n=== IFRAMES ===', JSON.stringify(analyticsStorage));

  // Also try to get localStorage from the analytics frame
  for (const f of page.frames()) {
    if (f.url().includes('analytics.toteat.com')) {
      try {
        const storage = await f.evaluate(() => {
          const items = {};
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            items[k] = localStorage.getItem(k).slice(0, 200);
          }
          return items;
        });
        console.log('\n=== ANALYTICS LOCALSTORAGE ===');
        Object.entries(storage).forEach(([k,v]) => console.log(`  ${k}: ${v.slice(0,100)}`));
        captured.analyticsLocalStorage = storage;
      } catch (e) {
        console.log('Could not read analytics localStorage:', e.message.slice(0,60));
      }
    }
  }

  // ── Save ──────────────────────────────────────────────────────────────────
  fs.writeFileSync(OUT, JSON.stringify(captured, null, 2), 'utf8');
  console.log(`\n=== SUMMARY ===`);
  console.log(`Chart requests captured: ${captured.chartRequests.length}`);
  console.log(`Cookies captured: ${allCookies.length}`);
  console.log(`Dashboard info: ${captured.dashboardInfo ? 'YES' : 'NO'}`);
  console.log(`Saved to: ${OUT}`);

  await page.waitForTimeout(3000);
  await browser.close();
})();

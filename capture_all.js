const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/final';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  let newBearer = null;
  const allApiData = {};

  // Capturar bearer y respuestas
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('api.toteat.com/analytics/dashboard_id') && !newBearer) {
      const auth = req.headers()['authorization'] || req.headers()['Authorization'] || '';
      if (auth) {
        newBearer = auth;
        console.log('Bearer renovado!', auth.substring(0, 50));
        fs.writeFileSync(OUT + '/bearer_token_new.txt', auth);
      }
    }
  });

  page.on('response', async (response) => {
    const url = response.url();
    if (!url.includes('analytics.toteat.com')) return;
    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json().catch(() => null);
      if (!json) return;
      const shortUrl = url.replace('https://analytics.toteat.com','');
      if (!allApiData[shortUrl]) allApiData[shortUrl] = [];
      allApiData[shortUrl].push({ timestamp: Date.now(), data: json });
      process.stdout.write('.');
    } catch(e) {}
  });

  // Navegar a home primero para forzar re-auth
  console.log('Navegando a home...');
  await page.goto('https://res8.toteat.com/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(()=>{});
  await page.waitForTimeout(3000);

  // Luego a sales
  console.log('\nNavegando a sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(()=>{});
  await page.waitForTimeout(20000);
  console.log('\nEsperando carga...');

  const urlsCaptured = Object.keys(allApiData);
  console.log('\nURLs capturadas:', urlsCaptured.length);
  urlsCaptured.forEach(u => {
    const responses = allApiData[u];
    const totalItems = responses.reduce((sum, r) => {
      const result = r.data && r.data.result && r.data.result[0];
      const d = result && result.data;
      return sum + (Array.isArray(d) ? d.length : 0);
    }, 0);
    console.log('  ' + u.substring(0,70) + ' [' + responses.length + ' responses, ' + totalItems + ' items]');
  });

  // Guardar todo
  fs.writeFileSync(OUT + '/all_analytics_data.json', JSON.stringify(allApiData, null, 2));
  console.log('\nGuardado en:', OUT + '/all_analytics_data.json');

  await browser.close();
})();

const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  let supersetToken = null;
  const analyticsRequests = [];

  // Interceptar TODOS los requests incluyendo los de iframes
  // Playwright captura requests de todos los frames en la pagina
  page.on('request', (request) => {
    const url = request.url();
    if (!url.includes('analytics.toteat.com')) return;
    const headers = request.headers();
    const auth = headers['authorization'] || headers['Authorization'] || '';
    const cookie = headers['cookie'] || headers['Cookie'] || '';
    if (auth && !supersetToken) {
      supersetToken = auth;
      console.log('SUPERSET TOKEN:', auth.substring(0, 80));
    }
    analyticsRequests.push({
      url: url.replace('https://analytics.toteat.com','').substring(0,80),
      method: request.method(),
      hasAuth: !!auth,
      authPreview: auth.substring(0, 50),
      cookieLen: cookie.length
    });
  });

  // Navegar a la pagina de ventas para triggear el iframe de Superset
  console.log('Navegando a sales...');
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(()=>{});
  await page.waitForTimeout(12000); // Esperar que cargue el iframe

  console.log('\nRequests a analytics.toteat.com:');
  const unique = [...new Map(analyticsRequests.map(r => [r.url, r])).values()];
  unique.forEach(r => {
    console.log(`  [${r.method}] ${r.url} | auth=${r.hasAuth} | authPreview=${r.authPreview.substring(0,40)}`);
  });

  if (supersetToken) {
    fs.writeFileSync('C:/toteat_scraper/output/superset_token.txt', supersetToken);
    console.log('\nSuperset token guardado!');
  } else {
    console.log('\nNo se encontro token de Superset en los headers');
    // Intentar obtenerlo del localStorage/sessionStorage del iframe
    const iframeTokens = await page.evaluate(() => {
      const keys = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k.includes('token') || k.includes('auth') || k.includes('jwt')) {
          keys.push({ key: k, value: sessionStorage.getItem(k).substring(0, 100) });
        }
      }
      return keys;
    });
    console.log('SessionStorage tokens:', JSON.stringify(iframeTokens));
  }

  await browser.close();
})();

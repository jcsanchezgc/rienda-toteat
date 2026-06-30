const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const r = https.get(url, { headers }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, headers: res.headers, data: null, raw: d.substring(0,500) }); }
      });
    });
    r.on('error', reject);
    r.setTimeout(20000, () => { r.destroy(); reject(new Error('Timeout')); });
  });
}

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  // Navegar a sales y esperar que cargue el iframe
  await page.goto('https://res8.toteat.com/#/reportes/sales', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(()=>{});
  await page.waitForTimeout(10000);

  // Obtener cookies de analytics.toteat.com desde el contexto del browser
  const cookies = await context.cookies(['https://analytics.toteat.com']);
  console.log('Cookies de analytics.toteat.com:');
  cookies.forEach(c => {
    console.log('  ' + c.name + '=' + c.value.substring(0,80) + (c.value.length > 80 ? '...' : '') + ' (len=' + c.value.length + ')');
  });

  // Intentar obtener cookies del iframe directamente
  const frames = page.frames();
  console.log('\nFrames:', frames.length);
  for (const frame of frames) {
    const frameUrl = frame.url();
    if (frameUrl.includes('analytics')) {
      console.log('Analytics frame:', frameUrl.substring(0, 80));
      try {
        const frameStorage = await frame.evaluate(() => {
          const result = {};
          try {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              result['ls_' + k] = localStorage.getItem(k).substring(0, 100);
            }
          } catch(e) {}
          try {
            for (let i = 0; i < sessionStorage.length; i++) {
              const k = sessionStorage.key(i);
              result['ss_' + k] = sessionStorage.getItem(k).substring(0, 100);
            }
          } catch(e) {}
          return result;
        });
        console.log('Frame storage keys:', Object.keys(frameStorage).join(', '));
      } catch(e) {
        console.log('Frame storage error:', e.message);
      }
    }
  }

  const ANALYTICS_COOKIE = cookies.map(c => c.name + '=' + c.value).join('; ');

  // Probar con solo las cookies (sin Authorization header)
  const testHeaders = {
    'Cookie': ANALYTICS_COOKIE,
    'Accept': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };

  // Probar endpoint de user/me para verificar auth
  console.log('\nProbando autenticacion con cookies...');
  const meRes = await httpsGet('https://analytics.toteat.com/api/v1/me/', testHeaders).catch(e => ({status:0, data:null, raw:e.message}));
  console.log('GET /me/ - Status:', meRes.status, '| Response:', JSON.stringify(meRes.data || meRes.raw).substring(0,200));

  // Probar el endpoint de CSRF
  const csrfRes = await httpsGet('https://analytics.toteat.com/api/v1/security/csrf_token/', testHeaders).catch(e => ({status:0, data:null, raw:e.message}));
  console.log('CSRF token - Status:', csrfRes.status, '| Response:', JSON.stringify(csrfRes.data || csrfRes.raw).substring(0,200));

  // Probar con session cookie + X-CSRFToken
  const csrfCookie = cookies.find(c => c.name === 'csrftoken');
  if (csrfCookie) {
    const headersWithCsrf = Object.assign({}, testHeaders, { 'X-CSRFToken': csrfCookie.value });
    const chartRes = await httpsGet('https://analytics.toteat.com/api/v1/chart/676/data/', headersWithCsrf).catch(e => ({status:0, data:null, raw:e.message}));
    console.log('\nChart 676 with CSRF - Status:', chartRes.status, '| Response:', JSON.stringify(chartRes.data || chartRes.raw).substring(0,200));
  }

  // Guardar todas las cookies para uso posterior
  fs.writeFileSync('C:/toteat_scraper/output/analytics_cookies_full.json', JSON.stringify(cookies, null, 2));
  console.log('\nCookies guardadas!');

  await browser.close();
})();

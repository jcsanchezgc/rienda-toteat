/**
 * Extrae cookies del browser y llama directamente a las APIs de Toteat/Superset
 */
const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');
const path = require('path');

const OUT = 'C:\\toteat_scraper\\output';
fs.mkdirSync(path.join(OUT, 'api'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });

const MODULE_TYPES = ['sales', 'products', 'payments', 'discounts', 'cashclose', 'stock', 'staff'];

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch(e) { resolve({ status: res.statusCode, data: data }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

function httpsPost(url, headers, body) {
  return new Promise((resolve, reject) => {
    const bodyStr = JSON.stringify(body);
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch(e) { resolve({ status: res.statusCode, data: data }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(bodyStr);
    req.end();
  });
}

function cookieHeader(cookies) {
  return cookies.map(c => `${c.name}=${c.value}`).join('; ');
}

(async () => {
  console.log('Conectando a Chrome via CDP...');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
  } catch(e) {
    console.error('No se pudo conectar:', e.message);
    process.exit(1);
  }
  console.log('Conectado!');

  const context = browser.contexts()[0];

  // Obtener cookies de Toteat
  const allCookies = await context.cookies(['https://res8.toteat.com', 'https://api.toteat.com', 'https://analytics.toteat.com']);
  console.log(`Cookies encontradas: ${allCookies.length}`);
  allCookies.forEach(c => console.log(`  ${c.domain}: ${c.name}=${c.value.substring(0,20)}...`));

  // También extraer tokens desde el localStorage/sessionStorage
  const tabs = context.pages();
  let page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];

  let storageData = {};
  try {
    storageData = await page.evaluate(() => {
      const ls = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        try { ls[key] = localStorage.getItem(key); } catch(e) {}
      }
      return ls;
    });
    console.log('\nLocalStorage keys:', Object.keys(storageData).join(', '));
  } catch(e) { console.log('localStorage error:', e.message); }

  // Guardar cookies y storage para referencia
  fs.writeFileSync(path.join(OUT, 'cookies.json'), JSON.stringify(allCookies, null, 2));
  fs.writeFileSync(path.join(OUT, 'storage.json'), JSON.stringify(storageData, null, 2));

  const mainCookies = cookieHeader(allCookies.filter(c => c.domain.includes('toteat.com')));

  // Headers base para requests a res8
  const baseHeaders = {
    'Cookie': mainCookies,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120',
    'Accept': 'application/json',
    'Referer': 'https://res8.toteat.com/',
  };

  console.log('\n=== Obteniendo Dashboard IDs para cada módulo ===');
  const dashboardInfo = {};

  for (const mod of MODULE_TYPES) {
    try {
      const url = `https://api.toteat.com/analytics/dashboard_id/?type=${mod}`;
      console.log(`\n[${mod}] GET ${url}`);
      const res = await httpsGet(url, baseHeaders);
      console.log(`  Status: ${res.status}`);
      if (res.status === 200 && res.data) {
        dashboardInfo[mod] = res.data;
        console.log(`  Dashboard ID: ${res.data.dashboard_id}`);
        console.log(`  URI: ${res.data.superset_uri}`);
        fs.writeFileSync(path.join(OUT, 'api', `${mod}_dashboard_id.json`), JSON.stringify(res.data, null, 2));
      } else {
        console.log(`  Respuesta: ${JSON.stringify(res.data).substring(0, 100)}`);
      }
    } catch(e) {
      console.log(`  Error: ${e.message}`);
    }
  }

  // Para cada módulo con dashboard, obtener login y datos
  for (const mod of MODULE_TYPES) {
    const info = dashboardInfo[mod];
    if (!info || !info.dashboard_id) {
      console.log(`\n[${mod}] Sin dashboard_id, saltando...`);
      continue;
    }

    console.log(`\n=== Módulo: ${mod} (dashboard ${info.dashboard_id}) ===`);

    // Login a Superset para este módulo
    let supersetCookies = '';
    try {
      const loginUrl = `https://api.toteat.com/analytics/login/?type=${mod}`;
      const loginRes = await httpsGet(loginUrl, baseHeaders);
      console.log(`  Login status: ${loginRes.status}`);

      if (loginRes.status === 200 && loginRes.data && loginRes.data.results) {
        // El login puede establecer cookies - necesitamos capturarlas del browser
        console.log(`  Login OK`);
      }
    } catch(e) {
      console.log(`  Login error: ${e.message}`);
    }

    // Cookies de analytics.toteat.com
    const analyticsCookies = await context.cookies(['https://analytics.toteat.com']);
    const analyticsCookieHeader = cookieHeader(analyticsCookies);

    const analyticsHeaders = {
      'Cookie': analyticsCookieHeader,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120',
      'Accept': 'application/json',
      'Referer': `https://analytics.toteat.com/superset/dashboard/${info.dashboard_id}/`,
      'X-CSRFToken': analyticsCookies.find(c => c.name === 'csrftoken')?.value || '',
    };

    // Obtener charts del dashboard
    try {
      const chartsUrl = `https://analytics.toteat.com/api/v1/dashboard/${info.dashboard_id}/charts`;
      console.log(`  GET charts: ${chartsUrl}`);
      const chartsRes = await httpsGet(chartsUrl, analyticsHeaders);
      console.log(`  Charts status: ${chartsRes.status} | count: ${chartsRes.data?.count}`);

      if (chartsRes.status === 200 && chartsRes.data) {
        fs.writeFileSync(path.join(OUT, 'api', `${mod}_charts.json`), JSON.stringify(chartsRes.data, null, 2));

        // Obtener datos de cada chart
        const charts = chartsRes.data.result || [];
        const chartData = [];

        for (const chart of charts.slice(0, 20)) { // Primeros 20
          try {
            const chartDataUrl = `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/?force=false`;
            const cdRes = await httpsGet(chartDataUrl, analyticsHeaders);
            if (cdRes.status === 200) {
              chartData.push({
                chart_id: chart.id,
                chart_name: chart.slice_name,
                viz_type: chart.viz_type,
                data: cdRes.data
              });
              console.log(`    Chart ${chart.id} (${chart.slice_name}): ${cdRes.status}`);
            }
          } catch(e) {}
        }

        if (chartData.length > 0) {
          fs.writeFileSync(path.join(OUT, 'api', `${mod}_chart_data.json`), JSON.stringify(chartData, null, 2));
          console.log(`  Chart data guardada: ${chartData.length} charts`);
        }
      }
    } catch(e) {
      console.log(`  Charts error: ${e.message}`);
    }
  }

  // Navegar a cada página y tomar screenshot
  console.log('\n=== Tomando screenshots ===');
  for (const mod of MODULE_TYPES) {
    const url = `https://res8.toteat.com/#/reportes/${mod}`;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(10000); // Esperar 10s para cargar
      try {
        await page.screenshot({
          path: path.join(OUT, 'screenshots', `${mod}.png`),
          fullPage: false,
          timeout: 20000,
          animations: 'disabled'
        });
        console.log(`  [${mod}] Screenshot OK`);
      } catch(e) {
        console.log(`  [${mod}] Screenshot error: ${e.message.split('\n')[0]}`);
      }
    } catch(e) {
      console.log(`  [${mod}] Nav error: ${e.message.split('\n')[0]}`);
    }
  }

  await browser.close();
  console.log('\nCompletado! Archivos en:', OUT);
})();

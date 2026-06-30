/**
 * Captura API data de cada módulo de Toteat
 * Espera más tiempo y fuerza reload para cada página
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = 'C:\\toteat_scraper\\output';
fs.mkdirSync(path.join(OUT, 'api'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });

// Solo los módulos que aún no tienen datos
const MODULES = [
  { url: 'https://res8.toteat.com/#/reportes/products',  module: 'products',  name: 'Mix de Productos'       },
  { url: 'https://res8.toteat.com/#/reportes/payments',  module: 'payments',  name: 'Medios de Pago'         },
  { url: 'https://res8.toteat.com/#/reportes/discounts', module: 'discounts', name: 'Descuentos/Anulaciones' },
  { url: 'https://res8.toteat.com/#/reportes/cashclose', module: 'cashclose', name: 'Cierres de Caja'        },
  { url: 'https://res8.toteat.com/#/reportes/stock',     module: 'stock',     name: 'Stock/Bodega'           },
  { url: 'https://res8.toteat.com/#/reportes/staff',     module: 'staff',     name: 'Productividad Equipo'   },
];

function save(filePath, content) {
  fs.writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8');
}

async function scrapePage(page, { url, module, name }) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`[${module}] ${name}`);

  const apiData = [];

  const onResponse = async (response) => {
    const rUrl = response.url();
    if (!rUrl.includes('toteat.com')) return;
    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json();
      apiData.push({ url: rUrl, status: response.status(), data: json });
      const short = rUrl.replace('https://analytics.toteat.com','').replace('https://api.toteat.com','').substring(0, 65);
      console.log(`  API [${response.status()}] ${short}`);
    } catch(e) {}
  };

  page.on('response', onResponse);

  try {
    // Forzar navegacion y esperar carga completa
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    try { await page.waitForLoadState('networkidle', { timeout: 25000 }); } catch(e) {}
    console.log('  Esperando 8s para que cargue el dashboard...');
    await page.waitForTimeout(8000);

    // Scroll y esperar más
    await page.evaluate('window.scrollTo(0, 500)').catch(()=>{});
    await page.waitForTimeout(3000);
    await page.evaluate('window.scrollTo(0, 0)').catch(()=>{});
    await page.waitForTimeout(2000);
    try { await page.waitForLoadState('networkidle', { timeout: 10000 }); } catch(e) {}
    await page.waitForTimeout(3000);

    console.log(`  API responses capturadas: ${apiData.length}`);

    // Guardar si hay datos
    if (apiData.length > 0) {
      save(path.join(OUT, 'api', `${module}_api.json`), apiData);
    } else {
      console.log('  ADVERTENCIA: Sin datos de API - el dashboard no cargo');
    }

    // Screenshot
    try {
      await page.screenshot({
        path: path.join(OUT, 'screenshots', `${module}.png`),
        fullPage: false,
        timeout: 15000,
        animations: 'disabled'
      });
      console.log('  Screenshot OK');
    } catch(e) {
      console.log(`  Screenshot error: ${e.message.split('\n')[0]}`);
    }

    page.off('response', onResponse);
    return { module, name, apiCount: apiData.length, success: true };

  } catch(err) {
    page.off('response', onResponse);
    console.log(`  ERROR: ${err.message.split('\n')[0]}`);
    return { module, name, error: err.message.split('\n')[0], success: false };
  }
}

(async () => {
  console.log('Conectando a Chrome via CDP...');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
    console.log('Conectado!');
  } catch(e) {
    console.error('No se pudo conectar:', e.message);
    process.exit(1);
  }

  const context = browser.contexts()[0];
  const tabs = context.pages();
  let page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];
  if (!page) page = await context.newPage();

  console.log(`URL actual: ${page.url()}`);

  const results = [];
  for (const mod of MODULES) {
    const r = await scrapePage(page, mod);
    results.push(r);
  }

  console.log('\n=== RESUMEN ===');
  for (const r of results) {
    console.log(`${r.module}: ${r.success ? 'OK api='+r.apiCount : 'ERROR: '+r.error}`);
  }

  await browser.close();
})();

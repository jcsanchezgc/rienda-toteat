/**
 * Toteat Scraper v4
 * Captura datos reales de la API de analytics + HTML + texto
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = 'C:\\toteat_scraper\\output';
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'api'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'text'), { recursive: true });

const MODULES = [
  { url: 'https://res8.toteat.com/#/reportes/sales',     module: 'sales',     name: 'Ventas Avanzado'        },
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

  // Handler de respuestas API - captura ANTES de navegar
  const onResponse = async (response) => {
    const respUrl = response.url();
    if (!respUrl.includes('toteat.com')) return;
    try {
      const ct = (response.headers()['content-type'] || '');
      if (!ct.includes('json')) return;
      const json = await response.json();
      apiData.push({
        url: respUrl,
        status: response.status(),
        data: json
      });
      const shortUrl = respUrl.replace('https://analytics.toteat.com', '').replace('https://api.toteat.com', '').substring(0, 70);
      console.log(`  API [${response.status()}] ${shortUrl}`);
    } catch (e) { /* silencio */ }
  };

  page.on('response', onResponse);

  try {
    // Navegar
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
      console.log(`  goto error: ${e.message.split('\n')[0]}`);
    }

    // Esperar carga
    try { await page.waitForLoadState('networkidle', { timeout: 20000 }); } catch (e) {}
    await page.waitForTimeout(5000);

    // Scroll para cargar mas
    try {
      await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
      await page.waitForTimeout(2000);
      await page.evaluate('window.scrollTo(0, 0)');
      await page.waitForTimeout(1000);
    } catch (e) {}

    // Esperar un poco mas por cualquier carga lazy
    try { await page.waitForLoadState('networkidle', { timeout: 10000 }); } catch (e) {}
    await page.waitForTimeout(3000);

    // Extraer texto (todo el DOM incluyendo ocultos)
    let allText = '';
    try {
      allText = await page.evaluate(function() {
        function getText(el) {
          if (!el) return '';
          if (el.nodeType === 3) return (el.textContent || '').trim();
          if (el.nodeType !== 1) return '';
          var tag = (el.tagName || '').toLowerCase();
          if (tag === 'script' || tag === 'style' || tag === 'noscript') return '';
          var parts = [];
          var children = el.childNodes;
          if (children) {
            for (var i = 0; i < children.length; i++) {
              var t = getText(children[i]);
              if (t) parts.push(t);
            }
          }
          return parts.join(' ');
        }
        return getText(document.body);
      });
    } catch (e) {
      console.log(`  evaluate error: ${e.message.split('\n')[0]}`);
    }

    console.log(`  Texto extraido: ${allText.length} chars`);

    // Extraer tablas como texto plano
    let tableText = '';
    try {
      tableText = await page.evaluate(function() {
        var result = '';
        var tables = document.querySelectorAll('table');
        for (var t = 0; t < tables.length; t++) {
          result += '\n=== TABLA ' + (t+1) + ' ===\n';
          var rows = tables[t].querySelectorAll('tr');
          for (var r = 0; r < rows.length; r++) {
            var cells = rows[r].querySelectorAll('td, th');
            var row = [];
            for (var c = 0; c < cells.length; c++) {
              row.push((cells[c].textContent || '').trim().replace(/\s+/g, ' '));
            }
            if (row.join('').trim()) result += row.join(' | ') + '\n';
          }
        }
        return result;
      });
    } catch (e) {}

    // Guardar texto
    save(path.join(OUT, 'text', `${module}_text.txt`), allText);
    if (tableText) save(path.join(OUT, 'text', `${module}_tables.txt`), tableText);

    // Guardar datos API
    if (apiData.length > 0) {
      save(path.join(OUT, 'api', `${module}_api.json`), apiData);
      console.log(`  API responses: ${apiData.length}`);
    }

    // Screenshot - intentar varias estrategias
    const ssFile = path.join(OUT, 'screenshots', `${module}.png`);
    let screenshotOk = false;
    try {
      await page.screenshot({ path: ssFile, fullPage: false, timeout: 15000, animations: 'disabled' });
      screenshotOk = true;
      console.log(`  Screenshot OK`);
    } catch (e) {
      console.log(`  Screenshot fallback...`);
      try {
        // Intentar con el elemento de contenido principal
        const el = await page.$('#app-content, md-content, .reports-content, main, .container-fluid');
        if (el) {
          await el.screenshot({ path: ssFile, timeout: 10000 });
          screenshotOk = true;
          console.log(`  Screenshot (elemento) OK`);
        }
      } catch (e2) {
        console.log(`  Screenshot error: ${e2.message.split('\n')[0]}`);
      }
    }

    page.off('response', onResponse);
    return { module, name, textLength: allText.length, apiCount: apiData.length, screenshotOk, success: true };

  } catch (err) {
    page.off('response', onResponse);
    console.log(`  ERROR FATAL: ${err.message.split('\n')[0]}`);
    return { module, name, error: err.message.split('\n')[0], success: false };
  }
}

(async () => {
  console.log('Conectando a Chrome via CDP en localhost:9222...');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://localhost:9222');
  } catch (err) {
    console.error('ERROR: No se pudo conectar. ¿Está Chrome abierto con --remote-debugging-port=9222?');
    console.error(err.message);
    process.exit(1);
  }
  console.log('Conectado!');

  const contexts = browser.contexts();
  if (!contexts || contexts.length === 0) {
    console.error('No hay contextos en el browser');
    process.exit(1);
  }
  const context = contexts[0];
  const tabs = context.pages();
  console.log(`Tabs abiertos: ${tabs.length}`);

  let page = tabs.find(p => (p.url() || '').includes('toteat.com'));
  if (!page && tabs.length > 0) page = tabs[0];
  if (!page) page = await context.newPage();

  const curUrl = page.url() || '';
  console.log(`URL actual: ${curUrl}`);

  if (curUrl.includes('login')) {
    console.log('No autenticado. Por favor inicia sesion en el Chrome abierto y vuelve a ejecutar.');
    await browser.close();
    process.exit(1);
  }

  const summary = { timestamp: new Date().toISOString(), results: [] };

  for (const mod of MODULES) {
    const r = await scrapePage(page, mod);
    summary.results.push(r);
  }

  save(path.join(OUT, 'summary.json'), summary);

  console.log('\n' + '='.repeat(60));
  console.log('RESUMEN FINAL:');
  for (const r of summary.results) {
    if (r.success) {
      console.log(`  ✓ ${r.module}: texto=${r.textLength}c | api=${r.apiCount} | ss=${r.screenshotOk}`);
    } else {
      console.log(`  ✗ ${r.module}: ${r.error}`);
    }
  }
  console.log(`\nArchivos en: ${OUT}`);

  await browser.close();
  console.log('Completado!');
})();

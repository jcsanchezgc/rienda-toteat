const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output';
const BEARER = fs.readFileSync('C:/toteat_scraper/output/bearer_token.txt','utf8').trim();

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const r = https.get(url, { headers }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0,500) }); }
      });
    });
    r.on('error', reject);
    r.setTimeout(20000, () => { r.destroy(); reject(new Error('Timeout')); });
  });
}

const BASE_PARAMS = {
  sologae: 'true',
  xid: '4938568429207552',
  xil: '1',
  xir: '1571311360660881',
  xlang: 'es-ES',
  xtot1: BEARER.replace('Bearer ', ''),
  xtot4: 'a4b850b157edb2da1461b27d85a42fdc',
  xtpt: '0'
};

(async () => {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const context = browser.contexts()[0];
  const tabs = context.pages();
  const page = tabs.find(p => (p.url()||'').includes('toteat.com')) || tabs[0];
  const allCookies = await context.cookies(['https://api.toteat.com']);
  const COOKIE = allCookies.map(c => `${c.name}=${c.value}`).join('; ');

  const headers = {
    'Authorization': BEARER,
    'Accept': 'application/json, text/plain, */*',
    'Cookie': COOKIE,
    'Referer': 'https://res8.toteat.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };

  // Probar diferentes valores de xil para encontrar datos
  console.log('=== Probando xil values ===');
  for (let xil = 0; xil <= 5; xil++) {
    const params = Object.assign({}, BASE_PARAMS, { xmod: '5500', xil: String(xil) });
    const url = 'https://api.toteat.com/resto/cierresprocesados?' + new URLSearchParams(params).toString();
    const r = await httpsGet(url, headers).catch(e => ({status:0, data:null, raw:e.message}));
    const items = r.data && r.data.data ? r.data.data.length : 0;
    console.log('xil=' + xil + ': status=' + r.status + ' items=' + items + ' msg=' + JSON.stringify(r.data && r.data.msg));
    if (items > 0) {
      console.log('  DATOS! preview:', JSON.stringify(r.data.data[0]).substring(0, 200));
      fs.writeFileSync(OUT + '/api/cierres_xil' + xil + '.json', JSON.stringify(r.data, null, 2));
    }
  }

  // Probar otros modulos
  console.log('\n=== Probando otros modulos con xil=1 ===');
  const modulos = [5504, 5507, 5502, 5509, 5501, 55102];
  for (const xmod of modulos) {
    const params = Object.assign({}, BASE_PARAMS, { xmod: String(xmod) });
    const url = 'https://api.toteat.com/resto/cierresprocesados?' + new URLSearchParams(params).toString();
    const r = await httpsGet(url, headers).catch(e => ({status:0, data:null, raw:e.message}));
    const items = r.data && r.data.data ? r.data.data.length : 0;
    console.log('xmod=' + xmod + ': status=' + r.status + ' items=' + items + ' raw:' + (r.raw || '').substring(0,100));
    if (items > 0) {
      fs.writeFileSync(OUT + '/api/mod' + xmod + '_data.json', JSON.stringify(r.data, null, 2));
    }
  }

  // Interaccion UI: Abrir Consolidado Ventas y capturar API calls
  console.log('\n=== UI: Consolidado Ventas con seleccion de periodo ===');
  await page.goto('https://res8.toteat.com/#/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(()=>{});
  await page.waitForTimeout(2000);

  // Abrir consolidado
  await page.evaluate(function() {
    var el = document.querySelector('[ng-click*="abreOpcion(5504"]');
    if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForTimeout(2000);

  // Ver opciones del select
  const selectInfo = await page.evaluate(function() {
    var snap = document.getElementById('snapContainer');
    var selects = snap ? snap.querySelectorAll('select') : [];
    return Array.from(selects).map(function(s) {
      return {
        ngModel: s.getAttribute('ng-model'),
        value: s.value,
        options: Array.from(s.options).map(function(o) { return { v: o.value, t: o.text.trim() }; })
      };
    });
  });
  console.log('Selects:', JSON.stringify(selectInfo, null, 2));

  // Capturar API calls mientras cambia el select
  const captured = [];
  const capHandler = async function(response) {
    const url = response.url();
    if (!url.includes('toteat.com')) return;
    try {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const json = await response.json().catch(function() { return null; });
      if (json) captured.push({ url: url.replace('https://api.toteat.com','').substring(0,100), data: json });
    } catch(e) {}
  };
  page.on('response', capHandler);

  // Seleccionar primer periodo disponible
  if (selectInfo.length > 0 && selectInfo[0].options.length > 0) {
    const firstOpt = selectInfo[0].options[0];
    console.log('Seleccionando:', firstOpt.t, '=', firstOpt.v);

    await page.evaluate(function(val) {
      var snap = document.getElementById('snapContainer');
      var select = snap ? snap.querySelector('select') : null;
      if (select) {
        select.value = val;
        var evt = new Event('change', { bubbles: true });
        select.dispatchEvent(evt);
        try { angular.element(select).triggerHandler('change'); } catch(e) {}
      }
      var btn = snap ? snap.querySelector('[ng-click*="generaReporte"]') : null;
      if (btn) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, firstOpt.v);

    await page.waitForTimeout(8000);
  }

  page.off('response', capHandler);
  console.log('Captured API calls:', captured.length);
  captured.forEach(function(c) {
    console.log(' ', c.url.substring(0,70), '| items:', c.data && c.data.data ? c.data.data.length : JSON.stringify(c.data).substring(0,50));
    if (c.data && c.data.data && c.data.data.length > 0) {
      console.log('  First item:', JSON.stringify(c.data.data[0]).substring(0, 200));
      fs.writeFileSync(OUT + '/api/consolidado_captured.json', JSON.stringify(captured, null, 2));
    }
  });

  await browser.close();
  console.log('\nFin!');
})();

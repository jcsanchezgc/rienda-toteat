/**
 * extract_and_fetch.js
 * 1. Extrae el bearer token de Toteat desde localStorage/sessionStorage
 * 2. Llama a api.toteat.com/analytics/login para obtener token de Superset
 * 3. Descarga los charts clave de analytics.toteat.com
 */
const { chromium } = require('playwright');
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });

function httpsRequest(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const options = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers,
    };
    const req = https.request(options, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0, 500) }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('Timeout')); });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

const CHARTS = [
  { id: 676, name: 'ventas_por_dia',        label: 'Detalle de Ventas por Dia'      },
  { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'                },
  { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector'       },
  { id: 732, name: 'ventas_por_local',       label: 'Detalle de Ventas por Local'    },
  { id: 866, name: 'venta_delivery',         label: 'Venta Delivery vs Restaurant'   },
  { id: 675, name: 'ticket_sector',          label: 'Ticket Promedio por Sector'     },
  { id: 737, name: 'ytd',                    label: 'YTD'                            },
  { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'                },
  { id: 696, name: 'resumen_sector_local',   label: 'Resumen por Sector y Local'     },
  { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'           },
  { id: 827, name: 'venta_sector_hora',      label: 'Venta por Sector y Hora'        },
  { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'                 },
  { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'         },
  { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'                  },
];

(async () => {
  console.log('Conectando a Chrome...');
  const browser = await chromium.connectOverCDP('http://localhost:9222');

  // Buscar la tab de Toteat en TODOS los contextos
  let page = null;
  for (const ctx of browser.contexts()) {
    for (const p of ctx.pages()) {
      const u = p.url() || '';
      console.log('  Tab:', u.substring(0, 80));
      if (u.includes('toteat.com') || u.includes('res8')) {
        page = p;
      }
    }
  }
  if (!page) {
    console.log('No encontré tab de Toteat. Usando la primera disponible.');
    page = browser.contexts()[0].pages()[0];
  }
  console.log('Tab seleccionada:', (page.url() || '').substring(0, 80));

  // 1. Extraer token de Toteat desde localStorage / sessionStorage
  console.log('\n--- Extrayendo token de Toteat ---');
  const storageData = await page.evaluate(() => {
    const result = {};
    // localStorage
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      result['ls:' + k] = localStorage.getItem(k);
    }
    // sessionStorage
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      result['ss:' + k] = sessionStorage.getItem(k);
    }
    return result;
  });

  // Buscar token en claves conocidas
  let toteatToken = null;
  const tokenKeys = ['ls:token', 'ls:access_token', 'ls:bearer', 'ss:token', 'ss:access_token'];
  for (const k of tokenKeys) {
    if (storageData[k]) { toteatToken = storageData[k]; console.log('Token en', k); break; }
  }
  // Búsqueda amplia
  if (!toteatToken) {
    for (const [k, v] of Object.entries(storageData)) {
      if (v && typeof v === 'string' && v.startsWith('eyJ') && v.length > 100) {
        toteatToken = v; console.log('Token JWT encontrado en:', k); break;
      }
      if (v && typeof v === 'string') {
        try {
          const parsed = JSON.parse(v);
          const candidates = [parsed.token, parsed.access_token, parsed.bearer, parsed.jwt,
                              parsed.data?.token, parsed.data?.access_token];
          for (const c of candidates) {
            if (c && typeof c === 'string' && c.startsWith('eyJ')) {
              toteatToken = c; console.log('Token en objeto JSON en:', k); break;
            }
          }
          if (toteatToken) break;
        } catch(e) {}
      }
    }
  }

  // Intentar extraer de cookies
  if (!toteatToken) {
    const cookies = await context.cookies(['https://res8.toteat.com', 'https://api.toteat.com']);
    console.log('Cookies Toteat:', cookies.map(c => c.name).join(', '));
    for (const c of cookies) {
      if (c.value && c.value.startsWith('eyJ') && c.value.length > 100) {
        toteatToken = c.value; console.log('Token en cookie:', c.name); break;
      }
    }
  }

  if (!toteatToken) {
    // Intentar obtener el token desde el endpoint de Toteat usando una llamada desde la página
    console.log('Intentando obtener token ejecutando fetch desde la página...');
    const tokenFromPage = await page.evaluate(async () => {
      // Intentar interceptar el próximo request del localStorage
      const keys = Object.keys(localStorage);
      console.log('LS keys:', keys.join(','));

      // Intentar leer user data
      for (const k of keys) {
        try {
          const v = localStorage.getItem(k);
          if (v && v.includes('"token"')) {
            const p = JSON.parse(v);
            if (p.token) return 'Bearer ' + p.token;
          }
        } catch(e) {}
      }
      return null;
    });
    if (tokenFromPage) { toteatToken = tokenFromPage; console.log('Token desde evaluate!'); }
  }

  if (!toteatToken) {
    // Imprimir todas las claves para diagnóstico
    console.log('\nClaves en storage:');
    for (const [k, v] of Object.entries(storageData)) {
      const preview = typeof v === 'string' ? v.substring(0, 80) : String(v).substring(0, 80);
      console.log(' ', k, '=', preview);
    }
    console.log('\nNo se pudo extraer el token. Cerrando.');
    await browser.close();
    return;
  }

  // Asegurar formato "Bearer xxx"
  if (!toteatToken.startsWith('Bearer ')) toteatToken = 'Bearer ' + toteatToken;
  console.log('Token:', toteatToken.substring(0, 60) + '...');
  fs.writeFileSync('C:/toteat_scraper/output/final/bearer_token_new.txt', toteatToken);

  // 2. Obtener token de Superset via Toteat API
  console.log('\n--- Obteniendo token de Superset ---');
  const loginRes = await httpsRequest('GET', 'https://api.toteat.com/analytics/login/?type=sales', {
    'Authorization': toteatToken,
    'Accept': 'application/json',
    'User-Agent': 'Mozilla/5.0',
  });
  console.log('analytics/login status:', loginRes.status);

  if (loginRes.status !== 200 || !loginRes.data?.results?.token) {
    console.log('Error:', JSON.stringify(loginRes.data || loginRes.raw).substring(0, 300));
    await browser.close();
    return;
  }

  const guestToken = loginRes.data.results.token;
  console.log('Guest token OK:', guestToken.substring(0, 40) + '...');

  // 3. Obtener session de Superset con el guest token
  console.log('\n--- Autenticando en Superset ---');
  const authRes = await httpsRequest('POST', 'https://analytics.toteat.com/api/v1/security/guest_token/', {
    'Authorization': 'Bearer ' + guestToken,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0',
  }, { resources: [{ type: 'dashboard', id: '190bf31e-57c3-48f0-b607-c18b0fbfbcc9' }], rls: [], user: {} });

  console.log('guest_token status:', authRes.status);

  // Intentar acceso directo con el token de Toteat en el header
  // Superset a veces acepta el guest token directamente como Bearer
  const supersetBearer = 'Bearer ' + guestToken;

  // 4. Verificar acceso
  console.log('\n--- Verificando acceso a Superset ---');
  const meRes = await httpsRequest('GET', 'https://analytics.toteat.com/api/v1/me/', {
    'Authorization': supersetBearer,
    'Accept': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0',
  });
  console.log('/me/ status:', meRes.status, '| user:', meRes.data?.result?.username || meRes.raw?.substring(0,100));

  if (meRes.status !== 200) {
    // Intentar sin Bearer - solo con cookie de sesión de analytics
    console.log('Intentando con cookies de analytics...');
    const analyticsCookies = await context.cookies(['https://analytics.toteat.com']);
    const cookieStr = analyticsCookies.map(c => `${c.name}=${c.value}`).join('; ');
    console.log('Analytics cookies:', analyticsCookies.map(c=>c.name).join(', '));

    const meRes2 = await httpsRequest('GET', 'https://analytics.toteat.com/api/v1/me/', {
      'Cookie': cookieStr,
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0',
    });
    console.log('/me/ con cookies - status:', meRes2.status, '| user:', meRes2.data?.result?.username || meRes2.raw?.substring(0,100));
  }

  // 5. Descargar charts
  console.log('\n--- Descargando charts ---');
  const results = {};
  let ok = 0, fail = 0;

  for (const chart of CHARTS) {
    const url = `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/?force=false`;
    const r = await httpsRequest('GET', url, {
      'Authorization': supersetBearer,
      'Accept': 'application/json',
      'Referer': 'https://analytics.toteat.com/',
      'User-Agent': 'Mozilla/5.0',
    }).catch(e => ({ status: 0, data: null, raw: e.message }));

    if (r.status === 200 && r.data?.result?.[0]) {
      const res = r.data.result[0];
      const rows = Array.isArray(res.data) ? res.data.length : '?';
      const cols = (res.colnames || []).join(', ');
      console.log(`  [OK] ${chart.label} — ${rows} filas | cols: ${cols.substring(0,60)}`);
      if (Array.isArray(res.data) && res.data.length > 0) {
        console.log(`       Ejemplo: ${JSON.stringify(res.data[0]).substring(0,120)}`);
      }
      results[chart.name] = { id: chart.id, label: chart.label, rows, cols: res.colnames || [], data: res.data };
      fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(r.data, null, 2));
      ok++;
    } else {
      console.log(`  [FAIL ${r.status}] ${chart.label} — ${(r.raw || JSON.stringify(r.data)).substring(0,80)}`);
      fail++;
    }
  }

  console.log(`\n=== Resultado: ${ok} OK, ${fail} fallidos ===`);

  if (ok > 0) {
    fs.writeFileSync('C:/toteat_scraper/output/charts/summary.json', JSON.stringify(results, null, 2));
    console.log('Datos guardados en C:/toteat_scraper/output/charts/');
  }

  await browser.close();
  console.log('Listo!');
})();

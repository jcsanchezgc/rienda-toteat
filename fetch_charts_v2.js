/**
 * fetch_charts_v2.js
 * Usa el token capturado para llamar a Superset con POST y el query_context correcto
 */
const https = require('https');
const fs = require('fs');

const OUT = 'C:/toteat_scraper/output/charts';
fs.mkdirSync(OUT, { recursive: true });

const TOKEN_FILE = 'C:/toteat_scraper/output/final/bearer_token_new.txt';

const CHARTS = [
  { id: 676, name: 'ventas_por_dia',        label: 'Detalle de Ventas por Dia'    },
  { id: 679, name: 'venta_por_turno',        label: 'Venta por Turno'              },
  { id: 682, name: 'participacion_sector',   label: 'Participacion por Sector'     },
  { id: 732, name: 'ventas_por_local',       label: 'Detalle de Ventas por Local'  },
  { id: 866, name: 'venta_delivery',         label: 'Venta Delivery vs Restaurant' },
  { id: 675, name: 'ticket_sector',          label: 'Ticket Promedio por Sector'   },
  { id: 737, name: 'ytd',                    label: 'YTD'                          },
  { id: 758, name: 'semana_anterior',        label: 'Semana Anterior'              },
  { id: 696, name: 'resumen_sector_local',   label: 'Resumen por Sector y Local'   },
  { id: 698, name: 'comensales_turno',       label: 'Comensales por Turno'         },
  { id: 827, name: 'venta_sector_hora',      label: 'Venta por Sector y Hora'      },
  { id: 697, name: 'mesas_hora',             label: 'Mesas por Hora'               },
  { id: 727, name: 'participacion_delivery', label: 'Participacion Delivery'       },
  { id: 688, name: 'mesas_dia',              label: 'Mesas por Dia'                },
];

function request(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: { ...headers, ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}) },
    };
    const req = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(d) }); }
        catch(e) { resolve({ status: res.statusCode, data: null, raw: d.substring(0, 500) }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('Timeout')); });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

(async () => {
  // Leer token guardado
  let supersetToken;
  try {
    // El archivo bearer_token_new.txt tiene el token de Toteat
    // Necesitamos el de Superset — lo obtenemos vía api.toteat.com/analytics/login
    const toteatBearer = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    console.log('Token Toteat:', toteatBearer.substring(0, 60) + '...');

    // Obtener token de Superset
    console.log('\nObteniendo token de Superset...');
    const loginRes = await request('GET', 'https://api.toteat.com/analytics/login/?type=sales', {
      'Authorization': toteatBearer,
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0',
    });
    console.log('Login status:', loginRes.status);
    if (loginRes.status !== 200 || !loginRes.data?.results?.token) {
      console.log('Error:', JSON.stringify(loginRes.data || loginRes.raw).substring(0, 200));
      return;
    }
    supersetToken = loginRes.data.results.token;
    console.log('Superset guest token OK:', supersetToken.substring(0, 40) + '...');
  } catch(e) {
    console.log('Error leyendo token:', e.message);
    return;
  }

  const supersetHeaders = {
    'Authorization': 'Bearer ' + supersetToken,
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Referer': 'https://analytics.toteat.com/',
    'User-Agent': 'Mozilla/5.0',
  };

  // Verificar acceso
  console.log('\nVerificando acceso a Superset...');
  const meRes = await request('GET', 'https://analytics.toteat.com/api/v1/me/', supersetHeaders);
  console.log('/me/ status:', meRes.status, '| user:', meRes.data?.result?.username || JSON.stringify(meRes.data || meRes.raw).substring(0, 100));

  // Obtener lista de dashboards para verificar acceso
  const dashRes = await request('GET', 'https://analytics.toteat.com/api/v1/dashboard/?q=(page_size:5)', supersetHeaders);
  console.log('Dashboards status:', dashRes.status);
  if (dashRes.data?.result) {
    dashRes.data.result.forEach(d => console.log(`  [${d.id}] ${d.dashboard_title}`));
  }

  // Para cada chart: obtener metadatos → extraer query_context → hacer POST con datos
  console.log('\n=== Descargando charts ===');
  const results = {};

  for (const chart of CHARTS) {
    console.log(`\n[${chart.id}] ${chart.label}`);

    // 1. Obtener metadatos del chart (incluye query_context)
    const metaRes = await request('GET', `https://analytics.toteat.com/api/v1/chart/${chart.id}`, supersetHeaders)
      .catch(e => ({ status: 0, data: null, raw: e.message }));

    if (metaRes.status !== 200) {
      console.log(`  Meta error ${metaRes.status}: ${JSON.stringify(metaRes.data || metaRes.raw).substring(0,100)}`);
      continue;
    }

    const chartMeta = metaRes.data?.result;
    if (!chartMeta) { console.log('  Sin metadatos'); continue; }

    console.log(`  Tipo: ${chartMeta.viz_type} | Datasource: ${chartMeta.datasource_id}/${chartMeta.datasource_type}`);

    // 2. Preparar query_context desde los metadatos
    let queryContext = null;
    if (chartMeta.query_context) {
      try { queryContext = JSON.parse(chartMeta.query_context); } catch(e) {}
    }

    // Si no hay query_context, construir uno básico
    if (!queryContext && chartMeta.datasource_id) {
      queryContext = {
        datasource: { id: chartMeta.datasource_id, type: chartMeta.datasource_type || 'table' },
        force: false,
        queries: [{
          time_range: 'Last month',
          granularity: 'day',
          filters: [],
          extras: { time_grain_sqla: 'P1D', having: '', where: '' },
          applied_time_extras: {},
          columns: [],
          metrics: [],
          annotation_layers: [],
          row_limit: 10000,
          series_limit: 0,
          order_desc: true,
          url_params: {},
          custom_params: {},
          custom_form_data: {},
        }],
        result_format: 'json',
        result_type: 'full',
      };
    }

    if (!queryContext) { console.log('  Sin query_context'); continue; }

    // 3. Llamar al endpoint de datos
    const dataRes = await request(
      'POST',
      `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/`,
      supersetHeaders,
      queryContext
    ).catch(e => ({ status: 0, data: null, raw: e.message }));

    if (dataRes.status === 200 && dataRes.data?.result?.[0]) {
      const res = dataRes.data.result[0];
      const rows = Array.isArray(res.data) ? res.data.length : '?';
      const cols = (res.colnames || []).join(', ');
      console.log(`  OK — ${rows} filas | cols: ${cols.substring(0,80)}`);
      if (Array.isArray(res.data) && res.data.length > 0) {
        console.log(`  Ejemplo: ${JSON.stringify(res.data[0]).substring(0, 120)}`);
      }
      results[chart.name] = {
        id: chart.id, label: chart.label,
        rows, cols: res.colnames || [], data: res.data,
      };
      fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(dataRes.data, null, 2));
    } else {
      const errDetail = JSON.stringify(dataRes.data || dataRes.raw).substring(0, 150);
      console.log(`  FAIL ${dataRes.status}: ${errDetail}`);

      // Intentar con el query_context original del chart
      if (queryContext && chartMeta.query_context) {
        const dataRes2 = await request(
          'POST',
          `https://analytics.toteat.com/api/v1/chart/${chart.id}/data/?force=false`,
          supersetHeaders,
          JSON.parse(chartMeta.query_context)
        ).catch(() => ({ status: 0 }));
        if (dataRes2.status === 200 && dataRes2.data?.result?.[0]) {
          const res = dataRes2.data.result[0];
          const rows = Array.isArray(res.data) ? res.data.length : '?';
          console.log(`  OK (retry) — ${rows} filas`);
          results[chart.name] = { id: chart.id, label: chart.label, rows, cols: res.colnames || [], data: res.data };
          fs.writeFileSync(`${OUT}/${chart.name}.json`, JSON.stringify(dataRes2.data, null, 2));
        }
      }
    }
  }

  console.log(`\n=== Resultado: ${Object.keys(results).length}/${CHARTS.length} charts ===`);
  for (const [n, c] of Object.entries(results)) {
    console.log(`  [OK] ${c.label} — ${c.rows} filas`);
  }

  fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({
    timestamp: new Date().toISOString(),
    ok: Object.keys(results).length,
    total: CHARTS.length,
    charts: Object.fromEntries(Object.entries(results).map(([k,v]) => [k, { label: v.label, rows: v.rows, cols: v.cols }])),
  }, null, 2));

  console.log('\nListo!');
})();

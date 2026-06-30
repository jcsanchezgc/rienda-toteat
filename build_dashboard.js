/**
 * build_dashboard.js
 * Lee rienda_charts.json + rienda_comparison.json y genera dashboard.html.
 * Se ejecuta después de scrape_rienda.js.
 */
const fs   = require('fs');
const path = require('path');

const DIR            = 'C:\\toteat_scraper';
const CHARTS_FILE    = `${DIR}\\rienda_charts.json`;
const COMP_FILE      = `${DIR}\\rienda_comparison.json`;
const CONFIG_FILE    = `${DIR}\\rienda_config.json`;
const COSTS_FILE     = `${DIR}\\rienda_product_costs.json`;
const DASHBOARD_FILE = `${DIR}\\dashboard.html`;

if (!fs.existsSync(CHARTS_FILE)) {
  console.error('No se encontró rienda_charts.json — ejecuta actualizar.bat primero');
  process.exit(1);
}

const charts = JSON.parse(fs.readFileSync(CHARTS_FILE, 'utf8'));

if (!charts.length) {
  console.error('rienda_charts.json está vacío — ejecuta actualizar.bat para extraer datos de Toteat');
  process.exit(1);
}

// ── Config y fechas ───────────────────────────────────────────────────────────
let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
const FROM_DATE = config.fromDate || '';
const TO_DATE   = config.toDate   || '';
const numDays   = config.duration || 7;

function fmtDateLabel(from, to) {
  if (!from || !to) return '—';
  const months = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  const f = s => { const d = new Date(s + 'T00:00:00'); return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`; };
  return `${f(from)} → ${f(to)}`;
}
const dateLabel = fmtDateLabel(FROM_DATE, TO_DATE) || '—';
const generado  = new Date().toLocaleDateString('es-CL');

// ── Datos de comparación ──────────────────────────────────────────────────────
let comp = {};
try { comp = JSON.parse(fs.readFileSync(COMP_FILE, 'utf8')); } catch {}

// ── Año anterior (columnas __1 year ago embebidas en charts) ─────────────────
function metric1yago(colname) {
  const c = charts.find(ch =>
    ch.colnames?.includes(colname) &&
    ch.colnames?.includes(colname + '__1 year ago') &&
    ch.status === 'success' && ch.data?.length);
  return c ? (c.data[0][colname + '__1 year ago'] ?? 0) : 0;
}

// ── Extractores de métricas ───────────────────────────────────────────────────
function find(colname) {
  return charts.find(c => c.colnames?.includes(colname) && c.status === 'success' && c.data?.length);
}
function findAll(colname) {
  return charts.filter(c => c.colnames?.includes(colname) && c.status === 'success' && c.data?.length);
}
function metric(colname, key) {
  const c = find(colname);
  return c ? (c.data[0][key] ?? 0) : 0;
}

const ventaBruta    = metric('Venta Bruta',    'Venta Bruta')    || 0;
const ventaNeta     = metric('Venta Neta',     'Venta Neta')     || 0;
const margenNeto    = metric('Margen Neto',    'Margen Neto')    || 0;
const descuento     = metric('Discount',       'Discount')       || 0;
const tax           = metric('Tax',            'Tax')            || 0;
const costoTotal    = metric('Costo Total',    'Costo Total')    || 0;
const ordenes       = metric('Orders',         'Orders')         || 0;
const ticketProm    = metric('Average Ticket', 'Average Ticket') || 0;

// Año anterior
const yoyVB   = metric1yago('Venta Bruta');
const yoyVN   = metric1yago('Venta Neta');
const yoyMN   = metric1yago('Margen Neto');
const yoyOrd  = metric1yago('Orders');
const yoyTkt  = metric1yago('Average Ticket');
const yoyCost = metric1yago('Costo Total');

// Productos vendidos — busca con fromDate o fallback al primero disponible
const cantProductos = (() => {
  const all = findAll('Cantidad de Productos');
  const byDate = FROM_DATE ? all.find(c => c.query?.includes(FROM_DATE)) : null;
  return (byDate || all[0])?.data[0]?.['Cantidad de Productos'] || 0;
})();

const cantExtras = (() => {
  const all = findAll('Cantidad').filter(c => c.query?.includes('is_extra') && c.query?.includes('true'));
  const byDate = FROM_DATE ? all.find(c => c.query?.includes(FROM_DATE)) : null;
  return (byDate || all[0])?.data[0]?.['Cantidad'] || 0;
})();

// Ventas por día
const turnosChart = charts.find(c =>
  c.colnames?.includes('shift_name') && c.colnames?.includes('Venta Neta') &&
  c.colnames?.includes('order_date') && c.status === 'success');
const dayData = turnosChart?.data || [];

// Distribución horaria
const horaChart = find('Hora');
const horaData  = horaChart?.data || [];

// Top productos
const prodChart = charts.find(c =>
  c.colnames?.includes('product_name') && c.colnames?.includes('Venta Neta') &&
  c.colnames?.includes('restaurant_name') && c.status === 'success');
const topProds = (prodChart?.data || [])
  .filter(r => r['Venta Neta'] > 0)
  .sort((a, b) => b['Venta Neta'] - a['Venta Neta'])
  .slice(0, 10);

// Costos por producto (si existen)
let rawCosts = [];
try { rawCosts = JSON.parse(fs.readFileSync(COSTS_FILE, 'utf8')); } catch {}
const costMap = {};
for (const r of rawCosts) {
  if (r.product_name) costMap[r.product_name] = {
    costo: r['Costo Total']              || r['Costo'] || 0,
    vb:    r['Venta Bruta sin Descuentos'] || r['Venta Bruta'] || 0,
    qty:   r['Cantidad'] || 0,
  };
}

const allProds = (prodChart?.data || [])
  .filter(r => r['Venta Neta'] > 0)
  .sort((a, b) => b['Venta Neta'] - a['Venta Neta'])
  .map(r => {
    const c = costMap[r.product_name] || {};
    const vb  = r['Venta Bruta sin Descuentos'] || c.vb || 0;
    const qty = r['Cantidad'] || 0;
    return {
      name:  r.product_name,
      qty,
      vn:    r['Venta Neta'],
      vb,
      costo: c.costo || 0,
      precio: qty > 0 ? Math.round(vb / qty) : 0,
    };
  });

// Categorías base
const catChart = charts.find(c =>
  c.colnames?.includes('category_0') && c.colnames?.includes('Venta Neta') &&
  c.status === 'success' && c.data?.length > 1);
const catData = (catChart?.data || [])
  .filter(r => r['Venta Neta'] > 0)
  .sort((a, b) => b['Venta Neta'] - a['Venta Neta']);

// Subcategorías
const subCatChart = charts.find(c =>
  c.colnames?.includes('category_1') && c.colnames?.includes('Venta Neta') &&
  c.status === 'success' && c.data?.length > 1);
const subCatData = (subCatChart?.data || [])
  .filter(r => r['Venta Neta'] > 0)
  .sort((a, b) => b['Venta Neta'] - a['Venta Neta']);

// Venta neta histórica
const histCharts = findAll('Venta Neta').filter(c => c.query && !c.query.includes('order_product'));
function histVal(keyword) {
  const c = histCharts.find(h => h.query?.includes(keyword));
  return c ? (c.data[0]['Venta Neta'] || 0) : 0;
}
const hist2025    = histVal("'2025-01-01'");
const histQ1      = histVal("'2026-01-01' AS DATE) AND `order_date` < CAST('2026-04-01'");
const histAbril   = histVal("'2026-04-01'");
const histMarzo   = histVal("'2026-03-01'");
const histSemPrev = histCharts.find(h => h.query && !h.query.includes(FROM_DATE) && h.data?.length)?.data[0]?.['Venta Neta'] || 0;

// ── Helpers ───────────────────────────────────────────────────────────────────
const CLP = n => '$' + Math.round(n).toLocaleString('es-CL');
const PCT = (n, d) => d ? (n / d * 100).toFixed(1) + '%' : '—';
const maxOrDefault = (arr, key) => Math.max(...arr.map(r => r[key] || 0), 1);

function sparklineSVG(days) {
  const sorted = [...days].sort((a, b) => a['order_date'] - b['order_date']);
  if (sorted.length < 2) return '';
  const vals = sorted.map(d => d['Venta Neta']);
  const min = Math.min(...vals), max = Math.max(...vals);
  const W = 320, H = 52, P = 6;
  const range = max - min || 1;
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
  const avgY = P + (1 - (avg - min) / range) * (H - P * 2);
  const pts = vals.map((v, i) => {
    const x = P + (i / (vals.length - 1)) * (W - P * 2);
    const y = P + (1 - (v - min) / range) * (H - P * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const maxV = Math.max(...vals), minV = Math.min(...vals);
  const circles = pts.map(([cx, cy], i) => {
    const c = vals[i] === maxV ? '#22c55e' : vals[i] === minV ? '#f59e0b' : '#cbd5e1';
    return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${c}"/>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <line x1="${P}" y1="${avgY.toFixed(1)}" x2="${W-P}" y2="${avgY.toFixed(1)}" stroke="#e2e8f0" stroke-width="1.5" stroke-dasharray="4,3"/>
    <polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="#3b82f6" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${circles}
  </svg>`;
}

function yoyBadge(currentVal, yoyVal, fmtFn) {
  if (!yoyVal) return '';
  const fmt = fmtFn || CLP;
  const pct = (currentVal - yoyVal) / Math.abs(yoyVal) * 100;
  const cls = pct > 0 ? 'up' : pct < 0 ? 'dn' : 'flat';
  const arrow = pct > 0 ? '↑' : pct < 0 ? '↓' : '→';
  const sign  = pct > 0 ? '+' : '';
  return `<div class="kpi-comp"><div class="kpi-comp-row">
    <span class="comp-lbl">Año anterior</span>
    <span class="comp-val">${fmt(yoyVal)} <span class="${cls}">${arrow} ${sign}${pct.toFixed(1)}%</span></span>
  </div></div>`;
}

function bar(pct, color = 'green') {
  return `<div class="bar-track"><div class="bar-fill ${color}" style="width:${Math.min(100, pct).toFixed(1)}%"></div></div>`;
}
function barRow(label, value, pct, color = 'green', valFmt) {
  return `<div class="bar-row">
    <span class="blbl">${label}</span>
    ${bar(pct, color)}
    <span class="bval">${valFmt || CLP(value)}</span>
  </div>`;
}

// ── Comparación ───────────────────────────────────────────────────────────────
function compDelta(current, prev) {
  if (!prev || prev === 0) return '';
  const pct = (current - prev) / Math.abs(prev) * 100;
  if (Math.abs(pct) < 0.05) return `<span class="flat">→ 0.0%</span>`;
  const cls   = pct > 0 ? 'up' : 'dn';
  const arrow = pct > 0 ? '↑' : '↓';
  const sign  = pct > 0 ? '+' : '';
  return `<span class="${cls}">${arrow} ${sign}${pct.toFixed(1)}%</span>`;
}

function compBadges(currentVal, metricKey, fmtFn) {
  const fmt = fmtFn || CLP;
  const rows = [];
  for (const [, period] of Object.entries(comp)) {
    if (!period || period.status !== 'success') continue;
    const pval = period.data?.[metricKey];
    if (pval == null || pval === 0) continue;
    const delta = compDelta(currentVal, pval);
    rows.push(`<div class="kpi-comp-row">
      <span class="comp-lbl">${period.label}</span>
      <span class="comp-val">${fmt(pval)} ${delta}</span>
    </div>`);
  }
  return rows.length ? `<div class="kpi-comp">${rows.join('')}</div>` : '';
}

const fmtOrd = n => Math.round(n).toLocaleString('es-CL');

// ── Day rows ──────────────────────────────────────────────────────────────────
const tsToDate = ts => {
  const d = new Date(ts);
  const dias = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
  return `${dias[d.getUTCDay()]} ${d.getUTCDate()}`;
};
const sortedDays   = [...dayData].sort((a, b) => b['Venta Neta'] - a['Venta Neta']);
const avgDayVenta  = numDays > 0 ? ventaNeta / numDays : ventaNeta;
const bestDay      = sortedDays[0];
const worstDay     = sortedDays[sortedDays.length - 1];

function dayRows() {
  return sortedDays.map(d => {
    const vn   = d['Venta Neta'];
    const ord  = d['Órdenes'];
    const tkt  = d['Ticket Promedio'];
    const diff = avgDayVenta ? ((vn - avgDayVenta) / avgDayVenta * 100) : 0;
    const diffStr = diff >= 0
      ? `<span class="up">+${diff.toFixed(1)}%</span>`
      : `<span class="${diff < -20 ? 'flat' : 'dn'}">${diff.toFixed(1)}%</span>`;
    const isBest  = vn === bestDay?.['Venta Neta'];
    const isWorst = vn === worstDay?.['Venta Neta'];
    const cls = isBest ? 'class="best-row"' : isWorst ? 'class="worst-row"' : '';
    return `<tr ${cls}>
      <td>${tsToDate(d['order_date'])}</td>
      <td class="num">${CLP(vn)}</td>
      <td class="num">${ord ?? '—'}</td>
      <td class="num">${tkt ? CLP(tkt) : '—'}</td>
      <td class="num">${diffStr}</td>
    </tr>`;
  }).join('\n');
}

// ── Hour rows ─────────────────────────────────────────────────────────────────
const maxHour = maxOrDefault(horaData, 'Cantidad');
function hourRows() {
  const sorted = [...horaData].sort((a, b) => {
    const toN = h => parseInt(h) + (h.includes('PM') && !h.includes('12') ? 12 : 0);
    return toN(a['Hora']) - toN(b['Hora']);
  });
  const colors = ['blue','blue','green','green','cyan','cyan','amber','amber','slate','slate','slate'];
  return sorted.map((h, i) => {
    const pct = (h['Cantidad'] / maxHour * 100).toFixed(1);
    return barRow(h['Hora'].trim(), 0, +pct, colors[i] || 'slate', h['Cantidad'] + ' uds');
  }).join('\n');
}

// ── Top products ──────────────────────────────────────────────────────────────
const maxProd   = topProds[0]?.['Venta Neta'] || 1;
const catColors = ['green','green','blue','blue','purple','amber','amber','cyan','cyan','teal'];
function prodRows() {
  return topProds.map((p, i) => {
    const pct  = p['Venta Neta'] / maxProd * 100;
    const name = p['product_name'].length > 22 ? p['product_name'].slice(0, 20) + '…' : p['product_name'];
    return barRow(name, p['Venta Neta'], pct, catColors[i] || 'slate');
  }).join('\n');
}

// ── Categories ────────────────────────────────────────────────────────────────
const maxCat = catData[0]?.['Venta Neta'] || 1;
function catRows() {
  return catData.map((c, i) => {
    const pct = c['Venta Neta'] / maxCat * 100;
    return barRow(c['category_0'], c['Venta Neta'], pct, catColors[i] || 'slate');
  }).join('\n');
}
const maxSub = subCatData[0]?.['Venta Neta'] || 1;
function subCatRows() {
  return subCatData.map((c, i) => {
    const pct = c['Venta Neta'] / maxSub * 100;
    return barRow(c['category_1'], c['Venta Neta'], pct, catColors[i] || 'slate');
  }).join('\n');
}

// ── Historical bars ───────────────────────────────────────────────────────────
const maxHist = Math.max(hist2025, histQ1, histAbril, histMarzo, ventaNeta, 1);
function histRow(label, value, color) {
  if (!value) return '';
  const pct   = value / maxHist * 100;
  const fill  = color ? `style="width:${pct.toFixed(1)}%;background:${color}"` : `style="width:${pct.toFixed(1)}%"`;
  const valStyle = color ? 'style="color:#4ade80"' : '';
  return `<div class="hist-row">
    <span class="hist-period">${label}</span>
    <div class="hist-bar-track"><div class="hist-bar-fill" ${fill}></div></div>
    <span class="hist-val" ${valStyle}>${CLP(value)}</span>
  </div>`;
}

// ── KPI calculations ──────────────────────────────────────────────────────────
const margenPct   = PCT(margenNeto, ventaNeta);
const costoPct    = PCT(costoTotal, ventaNeta);
const ivaPct      = PCT(tax, ventaBruta);
const prdOrden    = ordenes ? (cantProductos / ordenes).toFixed(2) : '—';
const ticketBruto = ordenes ? Math.round(ventaBruta / ordenes) : 0;
const margenNum   = ventaNeta ? (margenNeto / ventaNeta * 100) : 0;

// ── Insights automáticos ──────────────────────────────────────────────────────
const insights = (() => {
  const ins = [];
  if (sortedDays.length >= 2) {
    const best  = sortedDays[0];
    const worst = sortedDays[sortedDays.length - 1];
    const diff  = ((best['Venta Neta'] - worst['Venta Neta']) / worst['Venta Neta'] * 100).toFixed(0);
    ins.push({ icon: '↑', color: '#22c55e', text: `Mejor día: <strong>${tsToDate(best['order_date'])}</strong> con ${CLP(best['Venta Neta'])} (${best['Órdenes']} órdenes)` });
    ins.push({ icon: '↓', color: '#f59e0b', text: `Menor día: <strong>${tsToDate(worst['order_date'])}</strong> con ${CLP(worst['Venta Neta'])} — ${diff}% menos que el mejor día` });
  }
  if (margenNum >= 55)
    ins.push({ icon: '✓', color: '#22c55e', text: `Margen del <strong>${margenNum.toFixed(1)}%</strong> — excelente` });
  else if (margenNum < 45)
    ins.push({ icon: '⚠', color: '#f43f5e', text: `Margen del <strong>${margenNum.toFixed(1)}%</strong> — bajo, revisar costos` });
  else
    ins.push({ icon: '→', color: '#3b82f6', text: `Margen del <strong>${margenNum.toFixed(1)}%</strong> — dentro del rango objetivo` });
  if (topProds.length > 0) {
    const pct = (topProds[0]['Venta Neta'] / ventaNeta * 100).toFixed(1);
    ins.push({ icon: '★', color: '#a855f7', text: `Producto estrella: <strong>${topProds[0].product_name}</strong> — ${pct}% de Venta Neta` });
  }
  if (catData.length > 0) {
    const pct = (catData[0]['Venta Neta'] / ventaNeta * 100).toFixed(0);
    ins.push({ icon: pct > 70 ? '⚠' : '→', color: pct > 70 ? '#f59e0b' : '#06b6d4',
      text: `<strong>${catData[0]['category_0']}</strong> representa el ${pct}% de la venta neta` });
  }
  if (yoyVN > 0) {
    const delta = ((ventaNeta - yoyVN) / yoyVN * 100);
    const sign  = delta >= 0 ? '+' : '';
    ins.push({ icon: delta >= 0 ? '↑' : '↓', color: delta >= 0 ? '#22c55e' : '#f43f5e',
      text: `vs mismo período año anterior: <strong>${sign}${delta.toFixed(1)}%</strong> en Venta Neta (${CLP(yoyVN)} vs ${CLP(ventaNeta)})` });
  }
  return ins;
})();

// ── HTML ──────────────────────────────────────────────────────────────────────
const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Rienda Suelta MUT — Dashboard ${generado}</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Inter',system-ui,-apple-system,sans-serif;background:#f8fafc;color:#1e293b;min-height:100vh}
.app{display:flex;min-height:100vh}

/* ── Sidebar ── */
.sidebar{width:200px;background:#0f2744;flex-shrink:0;display:flex;flex-direction:column;position:sticky;top:0;height:100vh;overflow-y:auto}
.sb-logo{padding:22px 20px 16px;border-bottom:1px solid #1a3558}
.sb-logo h2{font-size:15px;font-weight:700;color:#fff;line-height:1.2;letter-spacing:-.3px}
.sb-logo span{font-size:11px;color:#4a6280;display:block;margin-top:3px}
.sb-nav{padding:8px 0;flex:1}
.sb-section{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#2d4a66;padding:14px 20px 5px;font-weight:600}
.nav-item{display:flex;align-items:center;gap:8px;padding:9px 20px;font-size:13px;color:#7a9bb5;text-decoration:none;transition:background .12s,color .12s}
.nav-item:hover{background:#1a3558;color:#e2e8f0}
.nav-item.active{background:#1e3a5f;color:#fff;font-weight:600}
.nav-item .ni{font-size:13px;flex-shrink:0;opacity:.8}
.sb-footer{padding:14px 20px;font-size:11px;color:#2d4a66;border-top:1px solid #1a3558;line-height:1.7}

/* ── Content ── */
.content{flex:1;padding:28px 32px;min-width:0;overflow-x:hidden}

/* ── Page header ── */
.page-header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px;flex-wrap:wrap;gap:14px}
.ph-left h1{font-size:22px;font-weight:600;color:#0f172a;letter-spacing:-.3px}
.ph-left .ph-sub{font-size:13px;color:#64748b;margin-top:3px}
.ph-left .sparkline-wrap{margin-top:10px;display:flex;align-items:center;gap:8px}
.ph-left .sparkline-legend{font-size:10px;color:#94a3b8}
.ph-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.btn{border-radius:6px;padding:7px 14px;font-size:12px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;border:1px solid;line-height:1}
.btn-green{border-color:#16a34a;color:#16a34a;background:#fff}
.btn-red{border-color:#dc2626;color:#dc2626;background:#fff}
.btn-ghost{border-color:#e2e8f0;color:#64748b;background:#fff}
.btn:hover{filter:brightness(.95)}

/* ── Section titles ── */
section{margin-bottom:28px}
.section-title{font-size:11px;font-weight:600;color:#94a3b8;text-transform:uppercase;letter-spacing:.07em;margin-bottom:14px;padding-bottom:8px;border-bottom:1px solid #e2e8f0}

/* ── Insights ── */
.insights{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:24px}
.insight-pill{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:9px 14px;font-size:12.5px;color:#475569;display:flex;align-items:center;gap:9px;box-shadow:0 1px 2px rgba(0,0,0,.04);flex:1;min-width:230px}
.insight-pill .ii{font-size:14px;flex-shrink:0}

/* ── KPI cards ── */
.kpi-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-bottom:20px}
@media(max-width:1100px){.kpi-grid{grid-template-columns:repeat(2,1fr)}}
@media(max-width:560px){.kpi-grid{grid-template-columns:1fr}}
.kpi-card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
.kpi-icon{width:40px;height:40px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;margin-bottom:14px;flex-shrink:0}
.kpi-icon.blue{background:#eff6ff;color:#3b82f6}
.kpi-icon.green{background:#f0fdf4;color:#16a34a}
.kpi-icon.teal{background:#f0fdfa;color:#14b8a6}
.kpi-icon.purple{background:#faf5ff;color:#8b5cf6}
.kpi-icon.amber{background:#fffbeb;color:#d97706}
.kpi-icon.rose{background:#fff1f2;color:#e11d48}
.kpi-icon.slate{background:#f8fafc;color:#64748b}
.kpi-icon.indigo{background:#eef2ff;color:#6366f1}
.kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b;margin-bottom:8px;font-weight:600}
.kpi-value{font-size:28px;font-weight:700;color:#0f172a;line-height:1;margin-bottom:6px}
.kpi-sub{font-size:12px;color:#94a3b8}
.kpi-comp{margin-top:10px;padding-top:10px;border-top:1px solid #f1f5f9;display:flex;flex-direction:column;gap:4px}
.kpi-comp-row{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#94a3b8}
.comp-val{font-weight:600;display:flex;align-items:center;gap:3px}
.up{color:#16a34a}.dn{color:#ef4444}.flat{color:#94a3b8}
.pos{color:#16a34a}.neg{color:#ef4444}.dim{color:#94a3b8}

/* ── Two-col layout ── */
.two-col{display:grid;grid-template-columns:1fr 1fr;gap:16px}
@media(max-width:900px){.two-col{grid-template-columns:1fr}}

/* ── Card ── */
.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
.card h3{font-size:13px;font-weight:600;color:#1e293b;margin-bottom:14px}

/* ── Detail rows ── */
.detail-row{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px}
.detail-row:last-child{border-bottom:none}
.detail-row .lbl{color:#64748b}
.detail-row .val{font-weight:600;color:#0f172a}

/* ── Tables ── */
.table-wrap{background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08);overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:13px}
thead th{background:#0f2744;color:#fff;padding:10px 14px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;text-align:left}
thead th.num{text-align:right}
tbody td{padding:9px 14px;border-bottom:1px solid #f1f5f9;color:#1e293b}
tbody tr:last-child td{border-bottom:none}
tbody tr:hover td{background:#f8fafc}
.num{text-align:right;font-weight:600}
.best-row td{background:#f0fdf4}
.best-row td:first-child{border-left:3px solid #22c55e;padding-left:11px}
.worst-row td{background:#fffbeb}
.worst-row td:first-child{border-left:3px solid #f59e0b;padding-left:11px}
.table-footer{padding:10px 14px;font-size:11px;color:#94a3b8;border-top:1px solid #f1f5f9}

/* ── Bar charts ── */
.bar-chart{display:flex;flex-direction:column;gap:10px}
.bar-row{display:flex;align-items:center;gap:10px;font-size:12.5px}
.bar-row .blbl{width:170px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0}
.bar-row .bval{width:96px;text-align:right;font-weight:600;color:#0f172a;flex-shrink:0}
.bar-track{flex:1;background:#f1f5f9;border-radius:4px;height:8px;overflow:hidden}
.bar-fill{height:100%;border-radius:4px}
.bar-fill.green{background:#22c55e}
.bar-fill.blue{background:#3b82f6}
.bar-fill.purple{background:#8b5cf6}
.bar-fill.amber{background:#f59e0b}
.bar-fill.cyan{background:#06b6d4}
.bar-fill.teal{background:#14b8a6}
.bar-fill.rose{background:#f43f5e}
.bar-fill.slate{background:#94a3b8}
.bar-fill.indigo{background:#6366f1}

/* ── Hist rows ── */
.hist-row{display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px}
.hist-row:last-child{border-bottom:none}
.hist-period{width:180px;color:#64748b;flex-shrink:0}
.hist-bar-track{flex:1;background:#f1f5f9;border-radius:3px;height:7px}
.hist-bar-fill{height:100%;border-radius:3px;background:#3b82f6}
.hist-val{width:120px;text-align:right;font-weight:600;color:#0f172a}

footer{text-align:center;font-size:11px;color:#94a3b8;margin-top:32px;padding-top:16px;border-top:1px solid #e2e8f0}
@media print{.sidebar{display:none}.content{padding:16px}}

/* ── Panel de fechas ── */
.filter-panel{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:18px 20px;margin-bottom:24px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
.filter-panel h3{font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-bottom:14px}
.filter-presets{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:16px}
.fp-btn{border:1px solid #cbd5e1;background:#fff;color:#0f2744;border-radius:6px;padding:5px 13px;font-size:12px;font-weight:500;cursor:pointer;font-family:inherit}
.fp-btn:hover{background:#f1f5f9}
.filter-dates{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.filter-dates label{display:flex;flex-direction:column;gap:5px;font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.05em}
.filter-dates input[type=date]{border:1px solid #cbd5e1;border-radius:6px;padding:7px 10px;font-size:13px;color:#0f172a;font-family:inherit;background:#fff;cursor:pointer}
.filter-dates input[type=date]:focus{outline:none;border-color:#0f2744}
.filter-info{font-size:12px;color:#94a3b8;margin-top:10px}
.filter-actions{display:flex;align-items:center;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid #f1f5f9;flex-wrap:wrap}
.btn-update{background:#0f2744;color:#fff;border:none;border-radius:7px;padding:9px 20px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit}
.btn-update:hover{background:#1e3a5f}
.btn-update:disabled{background:#94a3b8;cursor:not-allowed}
.server-hint{font-size:11px;color:#94a3b8;margin-top:8px;display:none}

/* ── Products page ── */
#products-view{display:none}
.seg-tabs{display:flex;gap:4px;margin-bottom:24px;background:#fff;border-radius:10px;padding:4px;box-shadow:0 1px 4px rgba(0,0,0,.08);width:fit-content}
.seg-tab{padding:8px 22px;font-size:13px;font-weight:500;border-radius:7px;cursor:pointer;color:#64748b;border:none;background:transparent;font-family:inherit;transition:.12s}
.seg-tab.active{background:#0f2744;color:#fff}
.seg-tab:hover:not(.active){background:#f1f5f9;color:#0f172a}
.seg-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:20px}
.seg-bar-track{flex:1;background:#f1f5f9;border-radius:4px;height:8px;overflow:hidden;min-width:60px}
.seg-bar-fill{height:100%;border-radius:4px;background:#0f2744}

/* ── Panel de progreso ── */
.progress-panel{background:#0f172a;border-radius:10px;padding:16px;margin-top:14px;display:none}
.progress-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.progress-header span{font-size:12px;font-weight:600;color:#e2e8f0}
.progress-log{height:180px;overflow-y:auto;font-family:'Cascadia Code','Consolas',monospace;font-size:11.5px;line-height:1.6}
.log-line{color:#94a3b8;padding:1px 0}
.log-line.success{color:#22c55e;font-weight:600}
.log-line.error{color:#f43f5e}
.log-line.warn{color:#f59e0b}
.log-line.info{color:#60a5fa}
/* ── Auto-update ── */
.auto-panel{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px 20px;margin-bottom:20px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
.auto-panel h3{font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.07em;margin-bottom:12px}
.auto-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.auto-status{font-size:12px;color:#64748b;flex:1;min-width:160px}
.auto-status strong{color:#0f172a}
.auto-status .au-ok{color:#16a34a}
.auto-status .au-err{color:#ef4444}
.auto-status .au-off{color:#94a3b8}
.toggle-wrap{display:flex;align-items:center;gap:8px;font-size:13px;color:#374151;font-weight:500;cursor:pointer}
.toggle{position:relative;display:inline-block;width:40px;height:22px}
.toggle input{opacity:0;width:0;height:0}
.toggle-slider{position:absolute;inset:0;background:#cbd5e1;border-radius:11px;transition:.2s}
.toggle-slider:before{content:'';position:absolute;width:16px;height:16px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}
.toggle input:checked + .toggle-slider{background:#16a34a}
.toggle input:checked + .toggle-slider:before{transform:translateX(18px)}
.interval-wrap{display:flex;align-items:center;gap:6px;font-size:12px;color:#64748b}
.interval-wrap select{border:1px solid #cbd5e1;border-radius:6px;padding:4px 8px;font-size:12px;font-family:inherit;background:#fff;color:#0f172a;cursor:pointer}
.server-hint{font-size:11px;color:#94a3b8;margin-top:8px;display:none}
</style>
</head>
<body>
<div class="app">

<!-- Sidebar -->
<aside class="sidebar">
  <div class="sb-logo">
    <h2>Rienda Suelta</h2>
    <span>MUT</span>
  </div>
  <nav class="sb-nav">
    <div class="sb-section">Reportes</div>
    <a href="#ventas" class="nav-item active" id="nav-ventas" onclick="showMain()"><span class="ni">▦</span> Ventas</a>
    <a href="#financiero" class="nav-item" onclick="showMain()"><span class="ni">≡</span> Financiero</a>
    <a href="#dias" class="nav-item" onclick="showMain()"><span class="ni">▤</span> Por Día</a>
    <a href="#horario" class="nav-item" onclick="showMain()"><span class="ni">◷</span> Por Horario</a>
    <a href="#" class="nav-item" id="nav-productos" onclick="navToProductos(event)"><span class="ni">◉</span> Productos</a>
    <a href="#categorias" class="nav-item" onclick="showMain()"><span class="ni">◐</span> Categorías</a>
    ${(yoyVN || hist2025 || histQ1) ? `<a href="#historico" class="nav-item" onclick="showMain()"><span class="ni">↺</span> Histórico</a>` : ''}
  </nav>
  <div class="sb-footer">
    Toteat Analytics<br>
    ${generado}
  </div>
</aside>

<!-- Content -->
<main class="content">

  <!-- Header -->
  <div class="page-header">
    <div class="ph-left">
      <h1>Dashboard de Ventas</h1>
      <div class="ph-sub">${dateLabel} &nbsp;·&nbsp; ${numDays} días</div>
      ${dayData.length >= 2 ? `<div class="sparkline-wrap">${sparklineSVG(dayData)}<span class="sparkline-legend">tendencia diaria &nbsp;·&nbsp; verde = mejor &nbsp;·&nbsp; naranja = menor</span></div>` : ''}
    </div>
    <div class="ph-actions">
      <button class="btn btn-ghost" onclick="window.print()">⎙ &nbsp;Imprimir</button>
    </div>
  </div>

  <!-- Panel de auto-actualizacion -->
  <div class="auto-panel" id="auto-panel" style="display:none">
    <h3>Actualizacion Automatica</h3>
    <div class="auto-row">
      <div class="auto-status" id="auto-status"><span class="au-off">Conectando con servidor...</span></div>
      <label class="toggle-wrap">
        <label class="toggle"><input type="checkbox" id="auto-toggle" onchange="toggleAuto(this.checked)"><span class="toggle-slider"></span></label>
        Auto-actualizar
      </label>
      <div class="interval-wrap">
        Cada
        <select id="auto-interval" onchange="setInterval_(+this.value)">
          <option value="15">15 min</option>
          <option value="30">30 min</option>
          <option value="60" selected>1 hora</option>
          <option value="120">2 horas</option>
          <option value="240">4 horas</option>
        </select>
      </div>
    </div>
    <div class="server-hint" id="server-hint-auto">Para actualizacion automatica, abre primero <strong>server.bat</strong></div>
  </div>

  <!-- Panel de fechas -->
  <div class="filter-panel">
    <h3>Cambiar periodo de consulta</h3>
    <div class="filter-presets">
      <button class="fp-btn" onclick="setPreset(7)">7 dias</button>
      <button class="fp-btn" onclick="setPreset(14)">14 dias</button>
      <button class="fp-btn" onclick="setPreset(30)" id="btn-30">30 dias</button>
      <button class="fp-btn" onclick="setThisMonth()">Este mes</button>
      <button class="fp-btn" onclick="setPrevMonth()">Mes anterior</button>
      <button class="fp-btn" onclick="setThisYear()">Este ano</button>
    </div>
    <div class="filter-dates">
      <label>Desde <input type="date" id="inp-from" value="${FROM_DATE}" max="${TO_DATE}"></label>
      <label>Hasta <input type="date" id="inp-to"   value="${TO_DATE}"   max="${TO_DATE}"></label>
    </div>
    <div class="filter-info" id="filter-info"></div>
    <div class="filter-actions">
      <button class="btn-update" id="btn-update" onclick="actualizarDashboard()">&#8635; Actualizar Dashboard</button>
    </div>
    <div class="server-hint" id="server-hint">
      Para actualizacion automatica, abre primero <strong>server.bat</strong>
    </div>
    <div class="progress-panel" id="progress-panel">
      <div class="progress-header">
        <span id="progress-title">Actualizando...</span>
      </div>
      <div class="progress-log" id="progress-log"></div>
    </div>
  </div>

  <!-- Vista principal -->
  <div id="main-view">

  <!-- Insights -->
  ${insights.length ? `<div class="insights">${insights.map(i =>
    `<div class="insight-pill"><span class="ii" style="color:${i.color}">${i.icon}</span><span>${i.text}</span></div>`
  ).join('')}</div>` : ''}

  <!-- KPIs principales -->
  <section id="ventas">
    <div class="section-title">KPIs Principales — ${dateLabel}</div>
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-icon blue">$</div>
        <div class="kpi-label">Venta Bruta</div>
        <div class="kpi-value">${CLP(ventaBruta)}</div>
        <div class="kpi-sub">Prom. diario: ${CLP(ventaBruta / numDays)}</div>
        ${compBadges(ventaBruta, 'Venta Bruta')}${yoyBadge(ventaBruta, yoyVB)}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon green">↗</div>
        <div class="kpi-label">Venta Neta</div>
        <div class="kpi-value">${CLP(ventaNeta)}</div>
        <div class="kpi-sub">Prom. diario: ${CLP(ventaNeta / numDays)}</div>
        ${compBadges(ventaNeta, 'Venta Neta')}${yoyBadge(ventaNeta, yoyVN)}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon teal">%</div>
        <div class="kpi-label">Margen Neto</div>
        <div class="kpi-value">${CLP(margenNeto)}</div>
        <div class="kpi-sub">${margenPct} sobre Venta Neta</div>
        ${compBadges(margenNeto, 'Margen Neto')}${yoyBadge(margenNeto, yoyMN)}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon purple">#</div>
        <div class="kpi-label">Órdenes</div>
        <div class="kpi-value">${Math.round(ordenes).toLocaleString('es-CL')}</div>
        <div class="kpi-sub">≈ ${ordenes ? Math.round(ordenes / numDays) : '—'} / día</div>
        ${compBadges(ordenes, 'Ordenes', fmtOrd)}${yoyBadge(ordenes, yoyOrd, fmtOrd)}
      </div>
    </div>
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-icon amber">⌀</div>
        <div class="kpi-label">Ticket Promedio Neto</div>
        <div class="kpi-value">${CLP(ticketProm)}</div>
        <div class="kpi-sub">Bruto: ${CLP(ticketBruto)}</div>
        ${compBadges(ticketProm, 'Ticket Prom')}${yoyBadge(ticketProm, yoyTkt)}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon slate">⊟</div>
        <div class="kpi-label">Costo Total</div>
        <div class="kpi-value">${CLP(costoTotal)}</div>
        <div class="kpi-sub">${costoPct} de Venta Neta</div>
        ${yoyBadge(costoTotal, yoyCost)}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon rose">%</div>
        <div class="kpi-label">IVA</div>
        <div class="kpi-value">${CLP(tax)}</div>
        <div class="kpi-sub">${ivaPct} de Venta Bruta</div>
        ${compBadges(tax, 'Tax')}
      </div>
      <div class="kpi-card">
        <div class="kpi-icon indigo">☰</div>
        <div class="kpi-label">Productos Vendidos</div>
        <div class="kpi-value">${Math.round(cantProductos).toLocaleString('es-CL')}</div>
        <div class="kpi-sub">${prdOrden} por orden</div>
      </div>
    </div>
  </section>

  <!-- Desglose financiero -->
  <section id="financiero">
    <div class="section-title">Desglose Financiero</div>
    <div class="two-col">
      <div class="card">
        <h3>Estado de Resultados</h3>
        <div class="detail-row"><span class="lbl">Venta Bruta</span><span class="val">${CLP(ventaBruta)}</span></div>
        <div class="detail-row"><span class="lbl">− Descuentos</span><span class="val ${descuento > 0 ? 'neg' : 'dim'}">${descuento > 0 ? '−' + CLP(descuento) : '$0'}</span></div>
        <div class="detail-row"><span class="lbl">− IVA</span><span class="val neg">−${CLP(tax)}</span></div>
        <div class="detail-row"><span class="lbl">Venta Neta</span><span class="val pos">${CLP(ventaNeta)}</span></div>
        <div class="detail-row"><span class="lbl">− Costo Productos</span><span class="val neg">−${CLP(costoTotal)}</span></div>
        <div class="detail-row"><span class="lbl">Margen Neto</span><span class="val pos">${CLP(margenNeto)}</span></div>
      </div>
      <div class="card">
        <h3>Ratios</h3>
        <div class="detail-row"><span class="lbl">Margen / Venta Neta</span><span class="val pos">${margenPct}</span></div>
        <div class="detail-row"><span class="lbl">Costo / Venta Neta</span><span class="val">${costoPct}</span></div>
        <div class="detail-row"><span class="lbl">IVA / Venta Bruta</span><span class="val">${ivaPct}</span></div>
        <div class="detail-row"><span class="lbl">Ticket neto / orden</span><span class="val">${CLP(ticketProm)}</span></div>
        <div class="detail-row"><span class="lbl">Ticket bruto / orden</span><span class="val">${CLP(ticketBruto)}</span></div>
        <div class="detail-row"><span class="lbl">Venta neta / día</span><span class="val">${CLP(ventaNeta / numDays)}</span></div>
      </div>
    </div>
  </section>

  <!-- Ventas por día -->
  ${dayData.length ? `
  <section id="dias">
    <div class="section-title">Ventas por Día</div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Día</th>
          <th class="num">Venta Neta</th>
          <th class="num">Órdenes</th>
          <th class="num">Ticket Prom.</th>
          <th class="num">vs Prom.</th>
        </tr></thead>
        <tbody>${dayRows()}</tbody>
      </table>
      <div class="table-footer">Promedio diario: ${CLP(avgDayVenta)} &nbsp;·&nbsp; Verde = mejor día &nbsp;·&nbsp; Naranja = menor día</div>
    </div>
  </section>` : ''}

  <!-- Distribución horaria -->
  ${horaData.length ? `
  <section id="horario">
    <div class="section-title">Distribución Horaria (productos vendidos)</div>
    <div class="card">
      <div class="bar-chart">${hourRows()}</div>
      <p style="font-size:11px;color:#94a3b8;margin-top:12px">Total: ${Math.round(cantProductos).toLocaleString('es-CL')} productos vendidos</p>
    </div>
  </section>` : ''}

  <!-- Top Productos -->
  ${topProds.length ? `
  <section id="productos">
    <div class="section-title">Top Productos y Subcategorías</div>
    <div class="two-col">
      <div class="card">
        <h3>Top Productos por Venta Neta</h3>
        <div class="bar-chart">${prodRows()}</div>
      </div>
      <div class="card">
        <h3>Venta por Subcategoría</h3>
        <div class="bar-chart">${subCatRows()}</div>
      </div>
    </div>
  </section>` : ''}

  <!-- Categorías -->
  ${catData.length ? `
  <section id="categorias">
    <div class="section-title">Venta por Categoría Base</div>
    <div class="card">
      <div class="bar-chart">${catRows()}</div>
    </div>
  </section>` : ''}

  <!-- Histórico -->
  ${(yoyVN || hist2025 || histQ1 || histAbril || histMarzo) ? `
  <section id="historico">
    <div class="section-title">Contexto Histórico — Venta Neta</div>
    <div class="card">
      ${histRow('Año 2025 (completo)', hist2025)}
      ${histRow('Q1 2026 (ene–mar)', histQ1)}
      ${histRow('Marzo 2026', histMarzo)}
      ${histRow('Abril 2026', histAbril)}
      ${yoyVN ? histRow('Mismo período año ant.', yoyVN) : ''}
      ${histRow('Período actual ★', ventaNeta, '#22c55e')}
    </div>
  </section>` : ''}

  </div><!-- /main-view -->

  <!-- Vista de Productos -->
  <div id="products-view">
    <div class="page-header">
      <div class="ph-left">
        <h1>Gestion de Productos</h1>
        <div class="ph-sub">${dateLabel} &nbsp;·&nbsp; ${numDays} dias</div>
      </div>
      <div class="ph-actions">
        <button class="btn btn-ghost" onclick="showMain()">&#8592; Volver al Dashboard</button>
      </div>
    </div>

    <div class="seg-tabs">
      <button class="seg-tab active" data-seg="todos" onclick="showSeg('todos')">Todos</button>
      <button class="seg-tab" data-seg="platos" onclick="showSeg('platos')">Platos</button>
      <button class="seg-tab" data-seg="sandwich" onclick="showSeg('sandwich')">Sandwich</button>
      <button class="seg-tab" data-seg="bebidas" onclick="showSeg('bebidas')">Bebidas</button>
      <button class="seg-tab" data-seg="cervezas" onclick="showSeg('cervezas')">Cervezas</button>
      <button class="seg-tab" data-seg="aperitivo" onclick="showSeg('aperitivo')">Aperitivo</button>
      <button class="seg-tab" data-seg="otros" onclick="showSeg('otros')">Otros</button>
    </div>

    <div class="seg-kpis" id="seg-kpis"></div>

    <div class="table-wrap">
      <table>
        <thead><tr>
          <th style="width:32px">#</th>
          <th>Producto</th>
          <th class="num">Uds.</th>
          <th class="num">Venta Neta</th>
          <th class="num">Precio Prom.</th>
          <th class="num">Margen</th>
          <th class="num">% seg.</th>
          <th style="width:120px">Participacion</th>
        </tr></thead>
        <tbody id="prod-tbody"></tbody>
      </table>
      <div class="table-footer" id="prod-footer"></div>
    </div>
  </div><!-- /products-view -->

  <footer>
    Generado el ${generado} &nbsp;·&nbsp; ${dateLabel} &nbsp;·&nbsp; Fuente: Toteat Analytics &nbsp;·&nbsp; Rienda Suelta MUT
  </footer>

</main>
</div>

<script>
const PAGE_LOAD_TS = Date.now();
const SERVER = 'http://localhost:3000';

function fmtDate(d) { return d.toISOString().slice(0,10); }
function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
}
function fmtRelMin(isoFuture) {
  if (!isoFuture) return '';
  const mins = Math.round((new Date(isoFuture) - Date.now()) / 60000);
  if (mins <= 0) return 'en breve';
  if (mins < 60) return 'en ' + mins + ' min';
  return 'en ' + Math.round(mins / 60) + ' h';
}

// ── Date picker ───────────────────────────────────────────────────────────────
function setPreset(days) {
  const to = new Date(), from = new Date();
  from.setDate(from.getDate() - days);
  document.getElementById('inp-from').value = fmtDate(from);
  document.getElementById('inp-to').value   = fmtDate(to);
  updateInfo();
}
function setThisMonth() {
  const t = new Date();
  document.getElementById('inp-from').value = fmtDate(new Date(t.getFullYear(), t.getMonth(), 1));
  document.getElementById('inp-to').value   = fmtDate(t);
  updateInfo();
}
function setPrevMonth() {
  const last  = new Date(new Date().getFullYear(), new Date().getMonth(), 0);
  const first = new Date(last.getFullYear(), last.getMonth(), 1);
  document.getElementById('inp-from').value = fmtDate(first);
  document.getElementById('inp-to').value   = fmtDate(last);
  updateInfo();
}
function setThisYear() {
  const t = new Date();
  document.getElementById('inp-from').value = t.getFullYear() + '-01-01';
  document.getElementById('inp-to').value   = fmtDate(t);
  updateInfo();
}
function updateInfo() {
  const from = document.getElementById('inp-from').value;
  const to   = document.getElementById('inp-to').value;
  const el   = document.getElementById('filter-info');
  if (!from || !to) { el.textContent = ''; return; }
  if (from > to)    { el.textContent = 'La fecha Desde debe ser anterior a Hasta.'; el.style.color='#ef4444'; return; }
  const days = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  el.textContent = 'Periodo seleccionado: ' + days + ' dias';
  el.style.color = '#94a3b8';
}
document.getElementById('inp-from').addEventListener('change', updateInfo);
document.getElementById('inp-to').addEventListener('change', updateInfo);
updateInfo();

// ── Log helper ────────────────────────────────────────────────────────────────
function addLog(msg, type) {
  const log = document.getElementById('progress-log');
  const div = document.createElement('div');
  div.className = 'log-line' + (type ? ' ' + type : '');
  div.textContent = msg;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

// ── Actualizar manual ─────────────────────────────────────────────────────────
async function actualizarDashboard() {
  const from = document.getElementById('inp-from').value;
  const to   = document.getElementById('inp-to').value;
  if (!from || !to || from > to) { alert('Selecciona un rango valido.'); return; }

  const btn   = document.getElementById('btn-update');
  const panel = document.getElementById('progress-panel');
  const logEl = document.getElementById('progress-log');
  const title = document.getElementById('progress-title');

  btn.disabled      = true;
  btn.textContent   = 'Actualizando...';
  panel.style.display = 'block';
  logEl.innerHTML   = '';
  title.textContent = 'Actualizando...';

  try {
    const resp = await fetch(SERVER + '/actualizar', {
      method:  'POST',
      headers: {'Content-Type': 'application/json'},
      body:    JSON.stringify({ from, to })
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);

    const reader = resp.body.getReader();
    const dec    = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split('\\n\\n');
      buf = parts.pop();
      for (const part of parts) {
        if (!part.startsWith('data: ')) continue;
        try {
          const data = JSON.parse(part.slice(6));
          if (data.msg) addLog(data.msg);
          if (data.done && data.success) {
            title.textContent = 'Listo';
            addLog('Recargando dashboard...', 'success');
            setTimeout(() => location.reload(), 1800);
          }
          if (data.done && data.error) {
            title.textContent = 'Error';
            if (data.errorDetail) addLog(data.errorDetail, 'error');
            else addLog('Error. Revisa el log de la consola del server.bat.', 'error');
            btn.disabled    = false;
            btn.textContent = '↺ Actualizar Dashboard';
          }
        } catch {}
      }
    }
  } catch (e) {
    panel.style.display = 'none';
    document.getElementById('server-hint').style.display = 'block';
    btn.disabled    = false;
    btn.textContent = '↺ Actualizar Dashboard';
  }
}

// ── Auto-update panel ─────────────────────────────────────────────────────────
let _autoEnabled  = false;
let _pollTimer    = null;

async function pingServer() {
  try {
    const r = await fetch(SERVER + '/ping', { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

async function fetchStatus() {
  try {
    const r = await fetch(SERVER + '/status', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function renderAutoStatus(s) {
  const el = document.getElementById('auto-status');
  if (!s) { el.innerHTML = '<span class="au-off">Servidor no disponible — abre server.bat</span>'; return; }

  const upd = s.lastUpdate ? ('Ultima: <strong>' + fmtTime(s.lastUpdate) + '</strong>') : 'Sin actualizaciones aun';
  const next = s.autoEnabled && s.nextUpdate ? (' &nbsp;·&nbsp; Proxima ' + fmtRelMin(s.nextUpdate)) : '';
  const err  = s.lastError   ? (' &nbsp;<span class="au-err">⚠ ' + s.lastError + '</span>') : '';
  const run  = s.running     ? ' &nbsp;<span class="au-ok">Actualizando...</span>' : '';
  el.innerHTML = upd + next + err + run;

  const tog = document.getElementById('auto-toggle');
  if (tog.checked !== s.autoEnabled) {
    tog.checked = s.autoEnabled;
    _autoEnabled = s.autoEnabled;
  }
  const sel = document.getElementById('auto-interval');
  sel.value = String(s.autoInterval || 60);
}

async function toggleAuto(enabled) {
  _autoEnabled = enabled;
  try {
    await fetch(SERVER + '/config', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ enabled })
    });
  } catch {}
}

async function setInterval_(mins) {
  try {
    await fetch(SERVER + '/config', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ interval: mins })
    });
  } catch {}
}

// Poll /status every 30s; reload if data was updated after page load
async function pollStatus() {
  const online = await pingServer();
  const panel  = document.getElementById('auto-panel');
  const hint   = document.getElementById('server-hint-auto');

  if (!online) {
    panel.style.display = 'block';
    hint.style.display  = 'block';
    renderAutoStatus(null);
    return;
  }

  hint.style.display  = 'none';
  panel.style.display = 'block';

  const s = await fetchStatus();
  if (s) {
    renderAutoStatus(s);
    if (s.lastUpdate) {
      const updTs = new Date(s.lastUpdate).getTime();
      if (updTs > PAGE_LOAD_TS + 5000) {
        // Hay datos mas recientes que esta pagina — recargar silenciosamente
        location.reload();
        return;
      }
    }
  }
}

// Arrancar polling
pollStatus();
_pollTimer = setInterval(pollStatus, 30000);

// ── Navegacion por paginas ────────────────────────────────────────────────────
function navToProductos(e) {
  if (e) e.preventDefault();
  document.getElementById('main-view').style.display      = 'none';
  document.getElementById('products-view').style.display  = 'block';
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  document.getElementById('nav-productos').classList.add('active');
  initProductsView();
}

function showMain() {
  document.getElementById('main-view').style.display      = 'block';
  document.getElementById('products-view').style.display  = 'none';
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  document.getElementById('nav-ventas').classList.add('active');
}

// ── Datos y logica de productos ───────────────────────────────────────────────
const TOTAL_VN   = ${ventaNeta};
const ALL_PRODS  = ${JSON.stringify(allProds)};

function categorizeProd(name) {
  const n = name.toUpperCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
  // Aperitivo primero (antes de cervezas, para capturar TACO DE BIRRIA + CERVEZA)
  if (/TXISTORRA|PICADA|CARPACCIO|MEDULA|CHORRILLANA|TXORRILLANA|TACO.DE|PORCION/.test(n)) return 'aperitivo';
  // Sandwich (antes de bebidas, para capturar BARROS LUJO PM + BEBIDA O JUGO)
  if (/BARROS.LUJO|ROAST.BEEF|BRISKET|MECHADA|LA ROYAL|ROYAL PM|LA NUEVA|NUEVA PM|MAGNANI|HAMBURGUES/.test(n)) return 'sandwich';
  // Cervezas
  if (/TOROBAYO|LOA\\s*(PALE|AMBER|ALE|LAGER)|CERVEZA/.test(n)) return 'cervezas';
  // Bebidas (^BEBIDA para no capturar combos que incluyen bebida en el nombre)
  if (/COCA.COLA|PEPSI|SPRITE|FANTA|MINERAL|GINGER|JUGO\\s|INCA.KOLA|LIMON.SODA|COPA.DE.VINO|MALAYITAS/.test(n)) return 'bebidas';
  if (/^BEBIDA/.test(n)) return 'bebidas';
  // Otros: extras, acompañamientos, pan
  if (/A LO POBRE|BACON EXTRA|SALSA EXTRA|^PAN$/.test(n)) return 'otros';
  // Default: platos (carnes, hamburguesas, pollo, pescado, etc.)
  return 'platos';
}

function filteredProds(seg) {
  if (seg === 'todos') return ALL_PRODS;
  return ALL_PRODS.filter(p => categorizeProd(p.name) === seg);
}

function clpFmt(n) { return '$' + Math.round(n).toLocaleString('es-CL'); }

let currentSeg = 'todos';

function showSeg(seg) {
  currentSeg = seg;
  document.querySelectorAll('.seg-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.seg === seg));
  renderProdsTable();
  renderSegKpis();
}

function renderSegKpis() {
  const prods   = filteredProds(currentSeg);
  const totalVN = prods.reduce((s, p) => s + p.vn, 0);
  const totalQty= prods.reduce((s, p) => s + p.qty, 0);
  const pctTotal= TOTAL_VN ? (totalVN / TOTAL_VN * 100).toFixed(1) + '%' : '—';
  const avgUnit = totalQty ? clpFmt(totalVN / totalQty) : '—';
  const el = document.getElementById('seg-kpis');
  el.innerHTML = [
    mkKpi('green', '$', 'Venta Neta', clpFmt(totalVN), pctTotal + ' del total'),
    mkKpi('blue', '#', 'Unidades vendidas', Math.round(totalQty).toLocaleString('es-CL'), prods.length + ' productos'),
    mkKpi('teal', '⌀', 'Precio prom. / unidad', avgUnit, 'venta neta / unidad')
  ].join('');
}

function mkKpi(color, icon, label, value, sub) {
  return '<div class="kpi-card">' +
    '<div class="kpi-icon ' + color + '">' + icon + '</div>' +
    '<div class="kpi-label">' + label + '</div>' +
    '<div class="kpi-value">' + value + '</div>' +
    '<div class="kpi-sub">' + sub + '</div>' +
    '</div>';
}

const HAS_COSTS = ${allProds.some(p => p.costo > 0)};

function renderProdsTable() {
  const prods   = filteredProds(currentSeg);
  const segVN   = prods.reduce((s, p) => s + p.vn, 0);
  const maxVN   = prods[0]?.vn || 1;
  const tbody   = document.getElementById('prod-tbody');
  tbody.innerHTML = prods.map(function(p, i) {
    const pct      = segVN ? (p.vn / segVN * 100).toFixed(1) : '0.0';
    const barPct   = (p.vn / maxVN * 100).toFixed(1);
    const rowCls   = i === 0 ? ' class="best-row"' : '';
    const precio   = p.precio > 0 ? clpFmt(p.precio) : '—';
    let margenCell = '—';
    if (HAS_COSTS && p.costo > 0 && p.vn > 0) {
      const mg    = ((p.vn - p.costo) / p.vn * 100);
      const color = mg >= 60 ? '#16a34a' : mg >= 45 ? '#d97706' : '#dc2626';
      margenCell  = '<span style="font-weight:600;color:' + color + '">' + mg.toFixed(1) + '%</span>';
    }
    return '<tr' + rowCls + '>' +
      '<td style="color:#94a3b8;font-size:11px;text-align:right">' + (i + 1) + '</td>' +
      '<td>' + p.name + '</td>' +
      '<td class="num">' + p.qty.toLocaleString('es-CL') + '</td>' +
      '<td class="num">' + clpFmt(p.vn) + '</td>' +
      '<td class="num">' + precio + '</td>' +
      '<td class="num">' + margenCell + '</td>' +
      '<td class="num">' + pct + '%</td>' +
      '<td><div class="seg-bar-track"><div class="seg-bar-fill" style="width:' + barPct + '%"></div></div></td>' +
      '</tr>';
  }).join('');
  document.getElementById('prod-footer').textContent =
    prods.length + ' productos  ·  Total: ' + clpFmt(segVN);
}

function initProductsView() {
  currentSeg = 'todos';
  document.querySelectorAll('.seg-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.seg === 'todos'));
  renderProdsTable();
  renderSegKpis();
}
</script>
</body>
</html>`;

fs.writeFileSync(DASHBOARD_FILE, html, 'utf8');
console.log(`✓ Dashboard generado: ${DASHBOARD_FILE}`);
console.log(`  KPIs: Venta Neta ${CLP(ventaNeta)} | Órdenes ${Math.round(ordenes)} | Margen ${margenPct}`);
if (Object.keys(comp).length) {
  const periods = Object.values(comp).filter(p => p?.status === 'success').map(p => p.label);
  console.log(`  Comparación: ${periods.join(', ') || 'ninguna'}`);
}

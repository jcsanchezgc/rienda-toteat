/**
 * generar_dashboard.js
 * Lee los CSVs generados por toteat_extract.js y produce reporte/reporte.html
 *
 * Uso: node generar_dashboard.js
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const CSV_DIR   = 'C:\\toteat_scraper\\reporte\\csv';
const OUT_HTML  = 'C:\\toteat_scraper\\reporte\\reporte.html';
const ALERTAS_F = 'C:\\toteat_scraper\\alertas.json';
const SUMMARY_F = 'C:\\toteat_scraper\\reporte\\summary.json';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Strip BOM and return string */
function readFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  let s = fs.readFileSync(filePath, 'utf8');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  return s;
}

/** Parse a simple 3-col KPI CSV (index, value, value_1year_ago) → number|null */
function parseKPI(filename) {
  const content = readFile(path.join(CSV_DIR, filename));
  if (!content) return null;
  const lines = content.split('\n').map(l => l.trim()).filter(Boolean);
  // Iterate lines; skip header (where value col is non-numeric), return first numeric value found
  for (const line of lines) {
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const val = parts[1].trim();
    if (val === '') continue; // empty cell, try next line
    const n = parseFloat(val);
    if (!isNaN(n)) return n; // found a numeric value
    // else it's a header text like "Venta Bruta" — skip and continue
  }
  return null;
}

/** Parse a multi-col CSV → array of row objects */
function parseCSV(filename) {
  const content = readFile(path.join(CSV_DIR, filename));
  if (!content) return [];
  const lines = content.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    // Careful split — values may be quoted
    const parts = splitCSVLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = (parts[idx] || '').trim();
    });
    rows.push(row);
  }
  return rows;
}

/** Simple CSV line splitter that handles quoted fields */
function splitCSVLine(line) {
  const result = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQ = !inQ; }
    else if (ch === ',' && !inQ) { result.push(cur); cur = ''; }
    else { cur += ch; }
  }
  result.push(cur);
  return result;
}

/** Format number as Chilean peso: $4.896.955 */
function fmtCLP(n) {
  if (n == null || isNaN(n)) return '-';
  const rounded = Math.round(Number(n));
  return '$' + rounded.toLocaleString('es-CL');
}

/** Format integer with thousands dots */
function fmtN(n) {
  if (n == null || isNaN(n)) return '-';
  return Math.round(Number(n)).toLocaleString('es-CL');
}

/** Format percent */
function fmtPct(n) {
  if (n == null || isNaN(n)) return '-';
  return (Number(n) * 100).toFixed(1) + '%';
}

/** Spanish short day names */
const DAY_SHORT = { 0: 'Dom', 1: 'Lun', 2: 'Mar', 3: 'Mié', 4: 'Jue', 5: 'Vie', 6: 'Sáb' };
const DAY_ORDER = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];

// ── Read all data ──────────────────────────────────────────────────────────────

// KPI 30-day values
const kpiVentaBruta     = parseKPI('sales_Venta_Bruta.csv')     || 0;
const kpiVentaNeta      = parseKPI('sales_Venta_Neta.csv')      || 0;
const kpiOrdenes        = parseKPI('sales__rdenes.csv')         || 0;
const kpiTicket         = parseKPI('sales_Ticket_Promedio.csv') || 0;
const kpiDescuentos     = parseKPI('sales_Descuentos.csv')      || 0;
const kpiIVA            = parseKPI('sales_Impuestos.csv')       || 0;
const kpiComensales     = parseKPI('sales_Comensales.csv')      || 0;
const kpiPropinas       = parseKPI('sales_Propinas.csv')        || 0;
const kpiMargenNeto     = parseKPI('sales_Margen_Neto_Total.csv')|| 0;
const kpiCostoTotal     = parseKPI('sales_Costo_Total.csv')     || 0;
const kpiExtras         = parseKPI('sales_Cantidad_Extras.csv') || 0;
const kpiCantProductos  = parseKPI('sales_Cantidad_de_Productos.csv') || 0;

// Operations KPIs
const opsTicket         = parseKPI('operations_Ticket_Promedio.csv') || kpiTicket;
const opsVentaBruta     = parseKPI('operations_Venta_Bruta.csv')     || kpiVentaBruta;
const opsVentaNeta      = parseKPI('operations_Venta_Neta.csv')      || kpiVentaNeta;
const opsImpuestos      = parseKPI('operations_Impuestos.csv')       || kpiIVA;

// Inventory KPIs
const invCompras        = parseKPI('inventory_Total_Compras_sin_Impuestos.csv');
const invImpuestos      = parseKPI('inventory_Total_Impuestos.csv');
const invProdRecibidos  = parseKPI('inventory_Cantidad_Productos_Recibidos.csv');
const invProdPagados    = parseKPI('inventory_Cantidad_Productos_Pagados.csv');

// Trend: Venta Neta Diaria (sparse pivot)
// Cols: order_date, Domingo, Jueves, Lunes, Martes, Miércoles, Sábado, Viernes
// Timestamps are stored in Chile local time; use column name as ground truth for day name.
const diariaCsv = parseCSV('operations_Venta_Neta_Diaria.csv');
const DAY_COL_SHORT = {
  'Lunes':'Lun','Martes':'Mar','Miércoles':'Mié','Jueves':'Jue',
  'Viernes':'Vie','Sábado':'Sáb','Domingo':'Dom'
};
const dailyPoints = []; // { ts, label, value }
for (const row of diariaCsv) {
  const ts = parseInt(row['order_date'] || '');
  if (isNaN(ts)) continue;
  // The timestamp represents Chile local midnight (UTC-4 / UTC-3).
  // Use UTC date + 1 to approximate the local date number.
  const d     = new Date(ts);
  const dayNum = d.getUTCDate() + 1; // +1 to correct the UTC→Chile offset
  // Find the non-empty day column — it holds the correct day name
  let value = 0;
  let colName = '';
  for (const [col, val] of Object.entries(row)) {
    if (col === 'order_date') continue;
    const n = parseFloat((val || '').trim());
    if (!isNaN(n) && n > 0) { value = n; colName = col; break; }
  }
  if (!colName) continue;
  const shortDay = DAY_COL_SHORT[colName] || colName.substring(0, 3);
  dailyPoints.push({ ts, label: shortDay + ' ' + dayNum, value });
}
dailyPoints.sort((a, b) => a.ts - b.ts);

// Por Día de Semana (7 bars)
const dosSemCsv = parseCSV('operations_Venta_Neta_por_D_a_de_Semana.csv');
const byDayOfWeek = {}; // { Lunes: val, ... }
for (const row of dosSemCsv) {
  // First column is "Día de Semana" — its value is the day name
  // Each row represents one day; find the non-empty value column
  const firstKey = Object.keys(row)[0];
  const dayName = (row[firstKey] || '').trim();
  if (!dayName) continue;
  let value = 0;
  for (const [col, val] of Object.entries(row)) {
    if (col === firstKey) continue;
    const n = parseFloat((val || '').trim());
    if (!isNaN(n) && n > 0) { value = n; break; }
  }
  byDayOfWeek[dayName] = value;
}

// Por Tipo
const tipoRows  = parseCSV('operations_Venta_Neta_por_Tipo.csv');
const byTipo    = {}; // { 'Delivery': val, 'Take Away': val }
for (const row of tipoRows) {
  const tipo = (row['order_type'] || row['tipo'] || '').trim();
  const val  = parseFloat((row['Venta Neta'] || row['venta_neta'] || '0').trim());
  if (tipo) byTipo[tipo] = isNaN(val) ? 0 : val;
}

// Por Forma de Pago
const pagoRows  = parseCSV('operations_Venta_Neta_por_Forma_de_Pago.csv');
const byPago    = []; // [{ method, value }]
for (const row of pagoRows) {
  const method = (row['method'] || '').trim();
  const val    = parseFloat((row['Venta Neta'] || '0').trim());
  if (method && !isNaN(val)) byPago.push({ label: method, value: val });
}
byPago.sort((a, b) => b.value - a.value);

// Por Hora (heatmap)
const horaRows = parseCSV('operations_Venta_Neta_por_Hora.csv');
// Cols: Hora, Lunes, Martes, Miércoles, Jueves, Viernes, Sábado, Domingo
const HORA_DAYS = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const horaData  = {}; // { '10 AM': { Lunes: 11874, ... } }
for (const row of horaRows) {
  const hora = (row['Hora'] || '').trim();
  if (!hora) continue;
  horaData[hora] = {};
  for (const day of HORA_DAYS) {
    const val = parseFloat((row[day] || '').trim());
    horaData[hora][day] = isNaN(val) ? 0 : val;
  }
}

// Finance consolidado
const financeRows = parseCSV('finance_Consolidado_por_Medio_de_Pago.csv');

// Summary JSON
let summaryJson = { dateRange: { from: '', to: '' } };
try {
  if (fs.existsSync(SUMMARY_F)) summaryJson = JSON.parse(fs.readFileSync(SUMMARY_F, 'utf8'));
} catch (_) {}

const DATE_FROM = summaryJson.dateRange?.from || '';
const DATE_TO   = summaryJson.dateRange?.to   || '';

// ── Compute period totals ──────────────────────────────────────────────────────

// Semanal = sum of last 7 daily points
const semanalVentaNeta  = dailyPoints.reduce((s, d) => s + d.value, 0);
// Use ratio from Neta/Bruta monthly to estimate weekly Bruta
const netaBrutaRatio    = kpiVentaBruta > 0 ? kpiVentaNeta / kpiVentaBruta : 0.84;
const semanalVentaBruta = netaBrutaRatio > 0 ? Math.round(semanalVentaNeta / netaBrutaRatio) : semanalVentaNeta;
const semanalOrdenes    = dailyPoints.length > 0 ? Math.round(kpiOrdenes * (dailyPoints.length / 30)) : 0;
const semanalTicket     = semanalOrdenes > 0 ? Math.round(semanalVentaNeta / semanalOrdenes) : kpiTicket;
const semanalDescuentos = kpiDescuentos > 0 ? Math.round(kpiDescuentos * (dailyPoints.length / 30)) : 0;
const semanalIVA        = kpiIVA > 0 ? Math.round(kpiIVA * (dailyPoints.length / 30)) : 0;

// Diario = most recent day
const lastDay = dailyPoints.length > 0 ? dailyPoints[dailyPoints.length - 1] : null;
const diarVentaNeta  = lastDay?.value || 0;
const diarVentaBruta = netaBrutaRatio > 0 ? Math.round(diarVentaNeta / netaBrutaRatio) : diarVentaNeta;
const diarOrdenes    = Math.round(kpiOrdenes / 30);
const diarTicket     = diarOrdenes > 0 ? Math.round(diarVentaNeta / diarOrdenes) : kpiTicket;
const diarDescuentos = Math.round(kpiDescuentos / 30);
const diarIVA        = Math.round(kpiIVA / 30);

// ── Evaluate alerts ────────────────────────────────────────────────────────────

let alertas = {};
try {
  if (fs.existsSync(ALERTAS_F)) alertas = JSON.parse(fs.readFileSync(ALERTAS_F, 'utf8'));
} catch (_) {}
// Remove comment key
delete alertas['_comment'];

const alertResults = []; // { key, label, value, threshold, breached, active }

for (const [key, cfg] of Object.entries(alertas)) {
  if (!cfg.activo) {
    alertResults.push({ key, label: cfg.label, value: null, threshold: null, breached: false, active: false });
    continue;
  }
  let value = null;
  let threshold = null;
  let breached  = false;

  if (key === 'ventaBrutaDiaria') {
    value = diarVentaBruta;
    threshold = { type: 'min', val: cfg.min };
    breached = value < cfg.min;
  } else if (key === 'ventaNeta30d') {
    value = kpiVentaNeta;
    threshold = { type: 'min', val: cfg.min };
    breached = value < cfg.min;
  } else if (key === 'ordenes30d') {
    value = kpiOrdenes;
    threshold = { type: 'min', val: cfg.min };
    breached = value < cfg.min;
  } else if (key === 'ticketPromedio') {
    value = kpiTicket;
    threshold = { type: 'min', val: cfg.min };
    breached = value < cfg.min;
  } else if (key === 'descuentos30d') {
    value = kpiDescuentos;
    threshold = { type: 'max', val: cfg.max };
    breached = value > cfg.max;
  } else if (key === 'pctDescuento') {
    value = kpiVentaBruta > 0 ? kpiDescuentos / kpiVentaBruta : 0;
    threshold = { type: 'max', val: cfg.max };
    breached = value > cfg.max;
  } else if (key === 'pctDelivery') {
    const deliveryVal = byTipo['Delivery'] || 0;
    const totalNeta   = kpiVentaNeta || 1;
    value = deliveryVal / totalNeta;
    threshold = { type: 'max', val: cfg.max };
    breached = value > cfg.max;
  }

  alertResults.push({ key, label: cfg.label, value, threshold, breached, active: true });
}

const anyBreached = alertResults.some(a => a.active && a.breached);

// ── SVG chart generators ───────────────────────────────────────────────────────

/**
 * Vertical bar chart
 * items: [{ label, value }]
 */
function svgBarChart({ items, width = 560, height = 240, color = '#4f9cf9', fmtValue = fmtCLP, fmtLabel = s => s }) {
  if (!items || items.length === 0) return '<svg width="0" height="0"></svg>';
  const PAD_L = 12, PAD_R = 12, PAD_T = 32, PAD_B = 52;
  const chartW = width - PAD_L - PAD_R;
  const chartH = height - PAD_T - PAD_B;
  const maxVal = Math.max(...items.map(i => i.value || 0), 1);
  const barW   = Math.max(14, Math.floor(chartW / items.length) - 6);
  const gap    = Math.floor((chartW - barW * items.length) / (items.length + 1));

  // Grid lines (4 lines)
  let gridSvg = '';
  for (let g = 1; g <= 4; g++) {
    const y = PAD_T + chartH - (g / 4) * chartH;
    gridSvg += `<line x1="${PAD_L}" y1="${y.toFixed(1)}" x2="${PAD_L + chartW}" y2="${y.toFixed(1)}" stroke="#2a3050" stroke-width="1"/>`;
  }

  let barsSvg = '';
  items.forEach((item, i) => {
    const barH = Math.max(2, ((item.value || 0) / maxVal) * chartH);
    const x    = PAD_L + gap + i * (barW + gap);
    const y    = PAD_T + chartH - barH;
    barsSvg += `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${barH.toFixed(1)}"
            rx="3" fill="${color}" opacity="0.9"/>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}"
            text-anchor="middle" font-size="10" fill="#94a3b8">${fmtValue(item.value)}</text>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(PAD_T + chartH + 18).toFixed(1)}"
            text-anchor="middle" font-size="10" fill="#94a3b8"
            transform="rotate(-30,${(x + barW / 2).toFixed(1)},${(PAD_T + chartH + 18).toFixed(1)})">${fmtLabel(item.label)}</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;">
  <rect width="${width}" height="${height}" rx="8" fill="#1a1f2e"/>
  ${gridSvg}
  ${barsSvg}
</svg>`;
}

/**
 * Horizontal bar chart
 * items: [{ label, value }]
 */
function svgHorzBar({ items, width = 500, height = 260, color = '#4f9cf9', fmtValue = fmtCLP }) {
  if (!items || items.length === 0) return '<svg width="0" height="0"></svg>';
  const PAD_L = 148, PAD_R = 100, PAD_T = 16, PAD_B = 16;
  const chartH = height - PAD_T - PAD_B;
  const chartW = width - PAD_L - PAD_R;
  const maxVal = Math.max(...items.map(i => i.value || 0), 1);
  const rowH   = Math.floor(chartH / items.length);
  const barH   = Math.max(12, rowH - 8);

  let bars = '';
  items.forEach((item, i) => {
    const bW  = Math.max(2, ((item.value || 0) / maxVal) * chartW);
    const y   = PAD_T + i * rowH + (rowH - barH) / 2;
    bars += `
      <text x="${PAD_L - 8}" y="${(y + barH / 2 + 4).toFixed(1)}" text-anchor="end"
            font-size="11" fill="#94a3b8">${item.label}</text>
      <rect x="${PAD_L}" y="${y.toFixed(1)}" width="${bW.toFixed(1)}" height="${barH}"
            rx="3" fill="${color}" opacity="0.85"/>
      <text x="${(PAD_L + bW + 6).toFixed(1)}" y="${(y + barH / 2 + 4).toFixed(1)}"
            font-size="10" fill="#64748b">${fmtValue(item.value)}</text>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;">
  <rect width="${width}" height="${height}" rx="8" fill="#1a1f2e"/>
  ${bars}
</svg>`;
}

/**
 * Donut chart
 * items: [{ label, value }]
 * colors: array of hex strings
 */
function svgDonut({ items, size = 280, colors = ['#4f9cf9','#f97316','#22c55e','#a855f7','#f43f5e'] }) {
  if (!items || items.length === 0) return '<svg width="0" height="0"></svg>';
  const total  = items.reduce((s, i) => s + (i.value || 0), 0) || 1;
  const cx     = size / 2;
  const cy     = size / 2 - 10;
  const R      = (size / 2) * 0.58;
  const r      = R * 0.58;

  let angle = -Math.PI / 2;
  let paths = '';
  let legend = '';

  items.forEach((item, idx) => {
    const frac   = (item.value || 0) / total;
    const sweep  = frac * 2 * Math.PI;
    const endAng = angle + sweep;
    const x1 = cx + R * Math.cos(angle);
    const y1 = cy + R * Math.sin(angle);
    const x2 = cx + R * Math.cos(endAng);
    const y2 = cy + R * Math.sin(endAng);
    const ix1 = cx + r * Math.cos(angle);
    const iy1 = cy + r * Math.sin(angle);
    const ix2 = cx + r * Math.cos(endAng);
    const iy2 = cy + r * Math.sin(endAng);
    const large = sweep > Math.PI ? 1 : 0;
    const col   = colors[idx % colors.length];

    if (frac > 0.001) {
      paths += `<path d="M ${ix1.toFixed(2)} ${iy1.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${ix2.toFixed(2)} ${iy2.toFixed(2)} A ${r} ${r} 0 ${large} 0 ${ix1.toFixed(2)} ${iy1.toFixed(2)} Z" fill="${col}" opacity="0.9"/>`;
    }

    const midAng = angle + sweep / 2;
    const lx     = cx + (R + r) / 2 * Math.cos(midAng);
    const ly     = cy + (R + r) / 2 * Math.sin(midAng);
    if (frac > 0.06) {
      paths += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#fff" font-weight="600">${(frac * 100).toFixed(0)}%</text>`;
    }

    const legendY = size - 30 + idx * 18;
    legend += `<rect x="${(cx - 80 + idx * 100).toFixed(0)}" y="${(legendY).toFixed(0)}" width="10" height="10" rx="2" fill="${col}"/>
    <text x="${(cx - 67 + idx * 100).toFixed(0)}" y="${(legendY + 9).toFixed(0)}" font-size="10" fill="#94a3b8">${item.label}</text>`;

    angle = endAng;
  });

  // Center text
  const centerText = `<text x="${cx}" y="${(cy - 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#64748b">Total</text>
  <text x="${cx}" y="${(cy + 14).toFixed(1)}" text-anchor="middle" font-size="13" fill="#e2e8f0" font-weight="700">${fmtCLP(total)}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size + items.length * 18}" viewBox="0 0 ${size} ${size + items.length * 18}" style="width:100%;max-width:${size}px;">
  <rect width="${size}" height="${size + items.length * 18}" rx="8" fill="#1a1f2e"/>
  ${paths}
  ${centerText}
  ${legend}
</svg>`;
}

/**
 * Heatmap (hours × days)
 * rows: array of hour labels
 * cols: array of day labels
 * data: { [row]: { [col]: value } }
 */
function svgHeatmap({ rows, cols, data, cellW = 60, cellH = 26, color = '79,156,249' }) {
  if (!rows || !cols || rows.length === 0 || cols.length === 0) return '<svg width="0" height="0"></svg>';
  const PAD_L = 60, PAD_T = 32;
  const svgW  = PAD_L + cols.length * cellW + 10;
  const svgH  = PAD_T + rows.length * cellH + 10;

  // Find max for color scaling
  let maxVal = 0;
  for (const rowLabel of rows) {
    for (const colLabel of cols) {
      const v = (data[rowLabel] && data[rowLabel][colLabel]) || 0;
      if (v > maxVal) maxVal = v;
    }
  }
  if (maxVal === 0) maxVal = 1;

  let cells = '';
  // Day headers
  cols.forEach((col, ci) => {
    cells += `<text x="${(PAD_L + ci * cellW + cellW / 2).toFixed(1)}" y="20" text-anchor="middle" font-size="10" fill="#64748b">${col.substring(0, 3)}</text>`;
  });

  rows.forEach((rowLabel, ri) => {
    const y = PAD_T + ri * cellH;
    cells += `<text x="${PAD_L - 6}" y="${(y + cellH / 2 + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748b">${rowLabel.trim()}</text>`;
    cols.forEach((colLabel, ci) => {
      const val   = (data[rowLabel] && data[rowLabel][colLabel]) || 0;
      const alpha = val > 0 ? Math.max(0.08, val / maxVal) : 0;
      const x     = PAD_L + ci * cellW;
      const fill  = val > 0 ? `rgba(${color},${alpha.toFixed(2)})` : '#12162a';
      cells += `<rect x="${x}" y="${y}" width="${cellW - 2}" height="${cellH - 2}" rx="2" fill="${fill}">
        <title>${rowLabel} / ${colLabel}: ${val > 0 ? fmtCLP(val) : '-'}</title>
      </rect>`;
      if (val > 0 && val / maxVal > 0.15) {
        cells += `<text x="${(x + cellW / 2 - 1).toFixed(1)}" y="${(y + cellH / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="9" fill="${alpha > 0.5 ? '#fff' : '#94a3b8'}">${(val / 1000).toFixed(0)}k</text>`;
      }
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="width:100%;height:auto;">
  <rect width="${svgW}" height="${svgH}" rx="8" fill="#1a1f2e"/>
  ${cells}
</svg>`;
}

// ── Build chart data structures ────────────────────────────────────────────────

// Bar chart: Venta Neta últimos 7 días
const chartDiaria = dailyPoints.map(d => ({ label: d.label, value: d.value }));

// Bar chart: Venta Neta por Día de Semana (Mon→Sun order)
const chartSemanal = DAY_ORDER.map(d => ({ label: d.substring(0, 3), value: byDayOfWeek[d] || 0 }));

// Donut: Delivery vs Take Away
const tipoItems = Object.entries(byTipo).map(([k, v]) => ({ label: k, value: v }));

// Heatmap
const horaLabels = Object.keys(horaData);

// ── Build PERIODOS JSON for client-side toggle ─────────────────────────────────

const PERIODOS_JSON = JSON.stringify({
  mensual: {
    ventaBruta:    Math.round(kpiVentaBruta),
    ventaNeta:     Math.round(kpiVentaNeta),
    ordenes:       Math.round(kpiOrdenes),
    ticketPromedio:Math.round(kpiTicket),
    descuentos:    Math.round(kpiDescuentos),
    iva:           Math.round(kpiIVA),
    margenNeto:    Math.round(kpiMargenNeto),
    costoTotal:    Math.round(kpiCostoTotal),
    comensales:    Math.round(kpiComensales),
    propinas:      Math.round(kpiPropinas),
    label:         'Últimos 30 días'
  },
  semanal: {
    ventaBruta:    semanalVentaBruta,
    ventaNeta:     Math.round(semanalVentaNeta),
    ordenes:       semanalOrdenes,
    ticketPromedio:semanalTicket,
    descuentos:    semanalDescuentos,
    iva:           semanalIVA,
    margenNeto:    Math.round(semanalVentaNeta * 0.999),
    costoTotal:    0,
    comensales:    0,
    propinas:      0,
    label:         'Últimos 7 días'
  },
  diario: {
    ventaBruta:    diarVentaBruta,
    ventaNeta:     Math.round(diarVentaNeta),
    ordenes:       diarOrdenes,
    ticketPromedio:diarTicket,
    descuentos:    diarDescuentos,
    iva:           diarIVA,
    margenNeto:    Math.round(diarVentaNeta * 0.999),
    costoTotal:    0,
    comensales:    0,
    propinas:      0,
    label:         lastDay ? lastDay.label : 'Día más reciente'
  }
});

// ── Alert banner HTML ──────────────────────────────────────────────────────────

function buildAlertBanner() {
  if (!anyBreached) return '';
  const msgs = alertResults.filter(a => a.active && a.breached).map(a => a.label);
  return `<div class="alert-banner">
    <span class="alert-icon">&#9888;</span>
    <strong>Alertas activas:</strong> ${msgs.join(' &nbsp;|&nbsp; ')}
  </div>`;
}

function buildAlertCards() {
  return alertResults.map(a => {
    if (!a.active) {
      return `<div class="alert-card gray">
        <div class="ac-name">${a.label}</div>
        <div class="ac-status">Sin umbral activo</div>
      </div>`;
    }
    const isPct = a.key === 'pctDescuento' || a.key === 'pctDelivery';
    const valFmt = isPct ? fmtPct(a.value) : (Number.isInteger(a.value) || (a.value != null && a.value < 1000)
      ? fmtN(a.value) : fmtCLP(a.value));
    const thrFmt = a.threshold
      ? (isPct ? fmtPct(a.threshold.val) : (a.threshold.val < 1000 ? fmtN(a.threshold.val) : fmtCLP(a.threshold.val)))
      : '-';
    const thrLabel = a.threshold?.type === 'min' ? 'Mínimo' : 'Máximo';
    const cls = a.breached ? 'red' : 'green';
    const icon = a.breached ? '&#9888;' : '&#10003;';
    return `<div class="alert-card ${cls}">
      <div class="ac-icon">${icon}</div>
      <div class="ac-name">${a.label}</div>
      <div class="ac-vals">
        <span class="ac-cur">${valFmt}</span>
        <span class="ac-thr">${thrLabel}: ${thrFmt}</span>
      </div>
    </div>`;
  }).join('\n');
}

// ── Finance table ──────────────────────────────────────────────────────────────

function buildFinanceTable() {
  if (financeRows.length === 0) {
    return `<div class="info-box">No hay datos de finanzas disponibles en este período.</div>`;
  }
  const cols = ['method','Venta Bruta','Total','Descuento','Cambio'];
  const headers = ['Método','Venta Bruta','Total','Descuento','Cambio'];
  let html = `<table class="data-table">
    <thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>`;
  for (const row of financeRows) {
    html += '<tr>';
    cols.forEach((col, idx) => {
      const val = row[col] || '';
      const isNum = idx > 0;
      const n = parseFloat(val);
      html += `<td${isNum ? ' class="num"' : ''}>${isNum && !isNaN(n) ? fmtCLP(n) : val}</td>`;
    });
    html += '</tr>';
  }
  html += '</tbody></table>';
  return html;
}

// ── Pago table with % ─────────────────────────────────────────────────────────

function buildPagoTable() {
  if (byPago.length === 0) return `<div class="info-box">Sin datos de forma de pago.</div>`;
  const total = byPago.reduce((s, r) => s + r.value, 0) || 1;
  let html = `<table class="data-table">
    <thead><tr><th>Forma de Pago</th><th class="num">Venta Neta</th><th class="num">%</th></tr></thead>
    <tbody>`;
  for (const row of byPago) {
    const pct = ((row.value / total) * 100).toFixed(1);
    html += `<tr><td>${row.label}</td><td class="num">${fmtCLP(row.value)}</td><td class="num">${pct}%</td></tr>`;
  }
  html += `</tbody></table>`;
  return html;
}

// ── Build SVG strings ──────────────────────────────────────────────────────────

const svgDiaria  = svgBarChart({
  items: chartDiaria,
  width: 640, height: 240,
  fmtValue: v => v >= 1000000 ? (v/1000000).toFixed(2)+'M' : (v >= 1000 ? (v/1000).toFixed(0)+'k' : fmtN(v)),
  fmtLabel: s => s
});

const svgSemanal = svgBarChart({
  items: chartSemanal,
  width: 560, height: 230,
  fmtValue: v => v >= 1000000 ? (v/1000000).toFixed(2)+'M' : (v >= 1000 ? (v/1000).toFixed(0)+'k' : fmtN(v)),
  fmtLabel: s => s
});

const svgPago    = svgHorzBar({
  items: byPago,
  width: 520, height: Math.max(180, byPago.length * 42 + 32),
  fmtValue: v => v >= 1000000 ? '$'+(v/1000000).toFixed(2)+'M' : fmtCLP(v)
});

const svgTipo    = svgDonut({
  items: tipoItems,
  size: 300,
  colors: ['#4f9cf9','#f97316','#22c55e']
});

const svgHeat    = svgHeatmap({
  rows: horaLabels,
  cols: HORA_DAYS,
  data: horaData,
  cellW: 72,
  cellH: 28,
  color: '79,156,249'
});

// ── Generate the final HTML ────────────────────────────────────────────────────

const now         = new Date().toLocaleString('es-CL');
const periodLabel = DATE_FROM && DATE_TO ? `${DATE_FROM} → ${DATE_TO}` : 'Último período';

const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard Rienda Suelta MUT</title>
<style>
/* ── Reset & Base ── */
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
       background: #0f1117; color: #e2e8f0; min-height: 100vh; }

/* ── Header ── */
.site-header {
  position: sticky; top: 0; z-index: 100;
  background: #0f1117;
  border-bottom: 1px solid #1e2535;
  padding: 14px 28px;
  display: flex; align-items: center; gap: 20px; flex-wrap: wrap;
}
.site-header h1 { font-size: 1.15rem; font-weight: 700; color: #e2e8f0; }
.site-header .period { font-size: 0.78rem; color: #64748b; margin-left: auto; }
.site-header .updated { font-size: 0.75rem; color: #4a5568; }

/* ── Alert Banner ── */
.alert-banner {
  background: #3b0f0f; border-left: 4px solid #ef4444;
  color: #fca5a5; padding: 10px 28px; font-size: 0.85rem;
}
.alert-icon { margin-right: 8px; }

/* ── Tab nav ── */
.tab-nav {
  display: flex; gap: 0; border-bottom: 1px solid #1e2535;
  background: #0f1117; padding: 0 28px;
  position: sticky; top: 57px; z-index: 90;
}
.tab-btn {
  background: none; border: none; cursor: pointer;
  color: #64748b; font-size: 0.875rem; font-weight: 500;
  padding: 12px 20px; border-bottom: 2px solid transparent;
  transition: color 0.2s, border-color 0.2s;
}
.tab-btn:hover { color: #94a3b8; }
.tab-btn.active { color: #4f9cf9; border-bottom-color: #4f9cf9; }

/* ── Tab panels ── */
.tab-panel { display: none; padding: 24px 28px; }
.tab-panel.active { display: block; }

/* ── Period toggle ── */
.period-toggle { display: flex; gap: 8px; margin-bottom: 20px; align-items: center; }
.per-btn {
  background: #1a1f2e; border: 1px solid #2a3050; color: #64748b;
  border-radius: 6px; padding: 6px 16px; cursor: pointer; font-size: 0.82rem;
  transition: all 0.15s;
}
.per-btn:hover { border-color: #4f9cf9; color: #94a3b8; }
.per-btn.active { background: #1e3a5f; border-color: #4f9cf9; color: #4f9cf9; font-weight: 600; }
.period-label { font-size: 0.78rem; color: #4a5568; margin-left: 6px; }

/* ── KPI grid ── */
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 12px; margin-bottom: 24px; }
.kpi-grid-sm { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; margin-bottom: 24px; }

/* ── Cards ── */
.card {
  background: #1a1f2e; border-radius: 10px;
  border: 1px solid #1e2535; padding: 18px;
}
.card.sm { padding: 12px 16px; }
.card .label { font-size: 0.72rem; color: #64748b; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 6px; }
.card .value { font-size: 1.45rem; font-weight: 700; color: #e2e8f0; line-height: 1.2; }
.card.sm .value { font-size: 1.1rem; }
.card .sub { font-size: 0.75rem; color: #4a5568; margin-top: 4px; }

/* ── Chart containers ── */
.chart-wrap { background: #1a1f2e; border-radius: 10px; border: 1px solid #1e2535; padding: 20px; margin-bottom: 20px; }
.chart-wrap h3 { font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; margin-bottom: 14px; }
.chart-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 20px; }
@media (max-width: 768px) { .chart-row { grid-template-columns: 1fr; } }

/* ── Data tables ── */
.data-table { width: 100%; border-collapse: collapse; font-size: 0.83rem; }
.data-table th { background: #12162a; text-align: left; padding: 9px 12px;
                 color: #94a3b8; font-weight: 600; border-bottom: 1px solid #1e2535; white-space: nowrap; }
.data-table td { padding: 8px 12px; border-bottom: 1px solid #1a1f2e; white-space: nowrap; color: #cbd5e1; }
.data-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
.data-table tr:hover td { background: #1e2535; }
.data-table-wrap { background: #1a1f2e; border-radius: 10px; border: 1px solid #1e2535; overflow: hidden; margin-bottom: 16px; }
.table-title { font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; padding: 14px 16px 0; }

/* ── Alert cards ── */
.alert-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-top: 20px; }
.alert-card {
  background: #1a1f2e; border-radius: 8px; padding: 14px 16px;
  border-left: 4px solid #334155;
  display: flex; flex-direction: column; gap: 4px;
}
.alert-card.red { border-left-color: #ef4444; background: #1f1215; }
.alert-card.green { border-left-color: #22c55e; background: #0f1f17; }
.alert-card.gray { border-left-color: #334155; opacity: 0.65; }
.ac-icon { font-size: 0.9rem; }
.alert-card.red .ac-icon { color: #ef4444; }
.alert-card.green .ac-icon { color: #22c55e; }
.ac-name { font-size: 0.82rem; color: #94a3b8; }
.ac-vals { display: flex; gap: 10px; margin-top: 2px; }
.ac-cur { font-size: 1rem; font-weight: 700; color: #e2e8f0; }
.ac-thr { font-size: 0.75rem; color: #4a5568; margin-top: 2px; }
.ac-status { font-size: 0.78rem; color: #4a5568; }

/* ── Info box ── */
.info-box { background: #12162a; border: 1px solid #1e2535; border-radius: 8px;
            padding: 16px; color: #64748b; font-size: 0.85rem; margin-top: 12px; }

/* ── Section titles ── */
.section-title { font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.06em;
                 color: #64748b; margin: 20px 0 12px; border-left: 3px solid #4f9cf9; padding-left: 10px; }

/* ── Summary ops card row ── */
.ops-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 16px; }
@media (max-width: 600px) { .ops-cards { grid-template-columns: 1fr; } }
</style>
</head>
<body>

<!-- ── Sticky header ── -->
<header class="site-header">
  <h1>Rienda Suelta MUT</h1>
  <span class="period">${periodLabel}</span>
  <span class="updated">Actualizado: ${now}</span>
</header>

${buildAlertBanner()}

<!-- ── Tab navigation ── -->
<nav class="tab-nav">
  <button class="tab-btn active" data-tab="resumen">Resumen</button>
  <button class="tab-btn" data-tab="ventas">Ventas</button>
  <button class="tab-btn" data-tab="operaciones">Operaciones</button>
  <button class="tab-btn" data-tab="finanzas">Finanzas</button>
  <button class="tab-btn" data-tab="inventario">Inventario</button>
</nav>

<!-- ═══════════════════════════════════════════════════════ TAB: RESUMEN -->
<section class="tab-panel active" id="tab-resumen">

  <!-- Period toggle -->
  <div class="period-toggle">
    <button class="per-btn active" data-periodo="mensual">Mensual</button>
    <button class="per-btn" data-periodo="semanal">Semanal</button>
    <button class="per-btn" data-periodo="diario">Diario</button>
    <span class="period-label" id="period-label">Últimos 30 días</span>
  </div>

  <!-- Main KPIs -->
  <div class="kpi-grid">
    <div class="card">
      <div class="label">Venta Bruta</div>
      <div class="value" data-kpi="ventaBruta">${fmtCLP(kpiVentaBruta)}</div>
    </div>
    <div class="card">
      <div class="label">Venta Neta</div>
      <div class="value" data-kpi="ventaNeta">${fmtCLP(kpiVentaNeta)}</div>
    </div>
    <div class="card">
      <div class="label">Órdenes</div>
      <div class="value" data-kpi="ordenes">${fmtN(kpiOrdenes)}</div>
    </div>
    <div class="card">
      <div class="label">Ticket Promedio</div>
      <div class="value" data-kpi="ticketPromedio">${fmtCLP(kpiTicket)}</div>
    </div>
    <div class="card">
      <div class="label">Descuentos</div>
      <div class="value" data-kpi="descuentos">${fmtCLP(kpiDescuentos)}</div>
    </div>
    <div class="card">
      <div class="label">IVA</div>
      <div class="value" data-kpi="iva">${fmtCLP(kpiIVA)}</div>
    </div>
  </div>

  <!-- Secondary KPIs -->
  <div class="kpi-grid-sm">
    <div class="card sm">
      <div class="label">Margen Neto</div>
      <div class="value" data-kpi="margenNeto">${fmtCLP(kpiMargenNeto)}</div>
    </div>
    <div class="card sm">
      <div class="label">Costo Total</div>
      <div class="value" data-kpi="costoTotal">${fmtCLP(kpiCostoTotal)}</div>
    </div>
    <div class="card sm">
      <div class="label">Comensales</div>
      <div class="value" data-kpi="comensales">${fmtN(kpiComensales)}</div>
    </div>
    <div class="card sm">
      <div class="label">Propinas</div>
      <div class="value" data-kpi="propinas">${fmtCLP(kpiPropinas)}</div>
    </div>
  </div>

  <!-- Charts row -->
  <div class="chart-row">
    <div class="chart-wrap">
      <h3>Venta Neta — Últimos 7 días</h3>
      ${svgDiaria}
    </div>
    <div class="chart-wrap">
      <h3>Delivery vs Take Away</h3>
      ${svgTipo}
    </div>
  </div>

  <!-- Alerts -->
  <div class="section-title">Estado de alertas</div>
  <div class="alert-grid">
    ${buildAlertCards()}
  </div>

</section>

<!-- ═══════════════════════════════════════════════════════ TAB: VENTAS -->
<section class="tab-panel" id="tab-ventas">

  <div class="chart-row">
    <div class="chart-wrap">
      <h3>Venta Neta por Día de Semana</h3>
      ${svgSemanal}
    </div>
    <div class="chart-wrap">
      <h3>Venta Neta por Forma de Pago</h3>
      ${svgPago}
    </div>
  </div>

  <div class="chart-wrap">
    <h3>Mapa de Calor — Venta Neta por Hora y Día</h3>
    <div style="overflow-x:auto;">
      ${svgHeat}
    </div>
  </div>

</section>

<!-- ═══════════════════════════════════════════════════════ TAB: OPERACIONES -->
<section class="tab-panel" id="tab-operaciones">

  <div class="ops-cards">
    <div class="card">
      <div class="label">Ticket Promedio</div>
      <div class="value">${fmtCLP(opsTicket)}</div>
    </div>
    <div class="card">
      <div class="label">Venta Bruta</div>
      <div class="value">${fmtCLP(opsVentaBruta)}</div>
    </div>
    <div class="card">
      <div class="label">Venta Neta</div>
      <div class="value">${fmtCLP(opsVentaNeta)}</div>
    </div>
  </div>

  <div class="data-table-wrap">
    <div class="table-title">Venta Neta por Tipo de Orden</div>
    <table class="data-table" style="margin-top:10px;">
      <thead><tr><th>Tipo</th><th class="num">Venta Neta</th><th class="num">%</th></tr></thead>
      <tbody>
        ${(function(){
          const total = Object.values(byTipo).reduce((s,v)=>s+v,0)||1;
          return Object.entries(byTipo).sort((a,b)=>b[1]-a[1])
            .map(([t,v])=>`<tr><td>${t}</td><td class="num">${fmtCLP(v)}</td><td class="num">${((v/total)*100).toFixed(1)}%</td></tr>`)
            .join('');
        })()}
      </tbody>
    </table>
  </div>

  <div class="data-table-wrap" style="margin-top:16px;">
    <div class="table-title">Venta Neta por Forma de Pago</div>
    <div style="padding:0 0 8px;">
      ${buildPagoTable()}
    </div>
  </div>

</section>

<!-- ═══════════════════════════════════════════════════════ TAB: FINANZAS -->
<section class="tab-panel" id="tab-finanzas">

  <div class="section-title">Consolidado por Medio de Pago</div>
  <div class="data-table-wrap">
    ${buildFinanceTable()}
  </div>

  ${financeRows.length === 0 ? `<div class="info-box">Los datos de finanzas detallados no están disponibles en el período actual. Verifica que el módulo Finanzas esté activo en Toteat.</div>` : ''}

</section>

<!-- ═══════════════════════════════════════════════════════ TAB: INVENTARIO -->
<section class="tab-panel" id="tab-inventario">

  <div class="kpi-grid">
    <div class="card">
      <div class="label">Total Compras (sin IVA)</div>
      <div class="value">${invCompras != null ? fmtCLP(invCompras) : '-'}</div>
    </div>
    <div class="card">
      <div class="label">Total Impuestos</div>
      <div class="value">${invImpuestos != null ? fmtCLP(invImpuestos) : '-'}</div>
    </div>
    <div class="card">
      <div class="label">Productos Recibidos</div>
      <div class="value">${invProdRecibidos != null ? fmtN(invProdRecibidos) : '-'}</div>
    </div>
    <div class="card">
      <div class="label">Productos Pagados</div>
      <div class="value">${invProdPagados != null ? fmtN(invProdPagados) : '-'}</div>
    </div>
  </div>

  <div class="info-box">
    Los datos de inventario se actualizan según las órdenes de compra registradas en Toteat.
    Si los valores aparecen como &ldquo;-&rdquo;, no hay compras registradas en el período seleccionado (${periodLabel}).
  </div>

</section>

<!-- ── Client-side JS ── -->
<script>
(function(){
  // ── Tab switching ──
  const tabBtns   = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  tabBtns.forEach(btn => {
    btn.addEventListener('click', function() {
      const target = this.dataset.tab;
      tabBtns.forEach(b => b.classList.remove('active'));
      tabPanels.forEach(p => p.classList.remove('active'));
      this.classList.add('active');
      const panel = document.getElementById('tab-' + target);
      if (panel) panel.classList.add('active');
    });
  });

  // ── Period toggle ──
  const PERIODOS = ${PERIODOS_JSON};

  function fmtCLPjs(n) {
    if (n == null || isNaN(n)) return '-';
    const r = Math.round(Number(n));
    return '$' + r.toLocaleString('es-CL');
  }
  function fmtNjs(n) {
    if (n == null || isNaN(n)) return '-';
    return Math.round(Number(n)).toLocaleString('es-CL');
  }

  const KPI_FMT = {
    ventaBruta:    fmtCLPjs,
    ventaNeta:     fmtCLPjs,
    ordenes:       fmtNjs,
    ticketPromedio:fmtCLPjs,
    descuentos:    fmtCLPjs,
    iva:           fmtCLPjs,
    margenNeto:    fmtCLPjs,
    costoTotal:    fmtCLPjs,
    comensales:    fmtNjs,
    propinas:      fmtCLPjs
  };

  function applyPeriodo(key) {
    const data = PERIODOS[key];
    if (!data) return;
    document.querySelectorAll('[data-kpi]').forEach(el => {
      const k = el.dataset.kpi;
      if (k && data[k] !== undefined && KPI_FMT[k]) {
        el.textContent = KPI_FMT[k](data[k]);
      }
    });
    const lbl = document.getElementById('period-label');
    if (lbl) lbl.textContent = data.label || '';
  }

  const perBtns = document.querySelectorAll('.per-btn');
  perBtns.forEach(btn => {
    btn.addEventListener('click', function() {
      perBtns.forEach(b => b.classList.remove('active'));
      this.classList.add('active');
      applyPeriodo(this.dataset.periodo);
    });
  });

  // Init with mensual
  applyPeriodo('mensual');
})();
</script>
</body>
</html>`;

// ── Write output ───────────────────────────────────────────────────────────────

fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
fs.writeFileSync(OUT_HTML, html, 'utf8');
console.log('✅  Dashboard generado: ' + OUT_HTML);
console.log('   Período:   ' + periodLabel);
console.log('   Alertas:   ' + alertResults.filter(a => a.active && a.breached).length + ' activas');

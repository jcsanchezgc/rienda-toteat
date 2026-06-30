# Rienda Suelta MUT — Dashboard Toteat

Dashboard de gestión de ventas para el restaurante **Rienda Suelta MUT**, con extracción de datos desde la plataforma Toteat y visualización local en el navegador.

## ¿Qué hace?

1. Abre Toteat (`res8.toteat.com`) con Playwright y navega por el módulo de reportes de ventas
2. Intercepta las llamadas a la API de Superset (`analytics.toteat.com/api/v1/chart/data`) para capturar datos y credenciales de sesión
3. Genera un dashboard HTML con KPIs, comparativas de períodos y análisis por producto
4. Sirve el dashboard en `localhost:3000` con actualización bajo demanda

## Requisitos

- **Node.js** v18 o superior
- **npm** (incluido con Node.js)
- Cuenta con acceso a Toteat para **Rienda Suelta MUT**

## Instalación

```bat
cd C:\toteat_scraper
npm install
npx playwright install chromium
```

## Uso

### Opción 1 — Doble clic (recomendado)

| Archivo | Acción |
|---|---|
| `server.bat` | Levanta el servidor en localhost:3000 y abre el dashboard |
| `actualizar.bat` | Fuerza actualización de datos (útil cuando la sesión expiró) |
| `lanzar.bat` | Selector de fechas con interfaz gráfica |

### Opción 2 — Terminal

```bat
REM Levantar servidor
node server.js

REM Extraer datos manualmente (últimos 7 días)
node scrape_rienda.js

REM Extraer datos por rango de fechas
node scrape_rienda.js --from 2026-06-01 --to 2026-06-30

REM Generar dashboard desde datos existentes
node build_dashboard.js
```

## Flujo de trabajo

```
server.bat
  └─ abre localhost:3000 en el browser
       └─ usuario selecciona período y hace clic en "Actualizar"
            └─ server.js ejecuta scrape_rienda.js --auto
                 ├─ si hay sesión guardada → corre headless, sin browser
                 └─ si la sesión expiró → falla con código 2
                      └─ usuario ejecuta actualizar.bat → login manual → sesión renovada
```

## Credenciales y seguridad

- **Las credenciales no están en el código.**
- Tras el primer login manual, Playwright guarda el estado de sesión del browser en `session_state.json`.
- `session_state.json` está en `.gitignore` y **nunca debe subirse al repositorio**.
- La sesión dura aproximadamente 16 horas. Cuando expira, hay que hacer login manual nuevamente con `actualizar.bat`.

## Arquitectura técnica

### Endpoint de datos
- **Host:** `https://analytics.toteat.com`
- **Endpoint:** `POST /api/v1/chart/data`
- **Motor:** Apache Superset embebido como iframe en `res8.toteat.com/#/reportes/sales`
- **Datasource:** tabla `analytics.order_product` (id: 128)

### Autenticación
Playwright intercepta las requests del iframe y captura los headers:
- `cookie` — sesión Toteat
- `x-guesttoken` — token de Superset (guest token del iframe embebido)
- `x-csrftoken` — CSRF token

Estos headers se reutilizan para llamadas directas a la API sin pasar por el browser.

### Granularidad de datos disponibles

| Dimensión | Columnas |
|---|---|
| Tiempo | `order_date` (por día) |
| Producto | `product_name`, `category_0`, `category_1` |
| Turno | `shift_name` |
| Métricas | `gross`, `net`, `tax`, `discount`, `cost`, `product_quantity`, `legacy_id` |

No hay datos por boleta individual — todo es agregado.

## Archivos principales

```
scrape_rienda.js     ← extracción de datos desde Toteat
build_dashboard.js   ← generador del dashboard HTML
server.js            ← servidor local con API para el frontend
server.bat           ← lanzador del servidor (doble clic)
actualizar.bat       ← actualización con login interactivo
lanzar.bat           ← selector de fechas GUI
package.json         ← dependencias (playwright, express)
.gitignore           ← excluye session_state.json y node_modules
```

## Dependencias

```json
{
  "playwright": "navegación y captura de datos",
  "express": "servidor local del dashboard"
}
```

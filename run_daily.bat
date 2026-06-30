@echo off
:: ============================================================
:: Rienda Suelta MUT — Actualizacion diaria del dashboard
:: Ejecutar manualmente o via Programador de Tareas de Windows
:: ============================================================

cd /d C:\toteat_scraper
set NODE=C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe
set LOG=C:\toteat_scraper\logs\run_%date:~-4%%date:~3,2%%date:~0,2%.txt

:: Crear carpeta de logs si no existe
if not exist "C:\toteat_scraper\logs" mkdir "C:\toteat_scraper\logs"

echo [%date% %time%] Iniciando scraping... >> "%LOG%"

:: 1. Ejecutar scraper (captura datos de Rienda Suelta MUT)
"%NODE%" scrape_rienda.js >> "%LOG%" 2>&1

if %ERRORLEVEL% NEQ 0 (
  echo [%date% %time%] ERROR en scrape_rienda.js >> "%LOG%"
  exit /b 1
)

:: 2. Generar dashboard HTML con los nuevos datos
"%NODE%" build_dashboard.js >> "%LOG%" 2>&1

echo [%date% %time%] Dashboard actualizado OK >> "%LOG%"
echo Listo. Dashboard actualizado en C:\toteat_scraper\dashboard.html

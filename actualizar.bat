@echo off
cd /d C:\toteat_scraper
set NODE=C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe

:: Calcular fechas con PowerShell
for /f %%i in ('powershell -NoProfile -Command "(Get-Date).ToString(\"yyyy-MM-dd\")"') do set TODAY=%%i
for /f %%i in ('powershell -NoProfile -Command "(Get-Date).AddDays(-30).ToString(\"yyyy-MM-dd\")"') do set FROM=%%i

echo.
echo ============================================================
echo   Rienda Suelta MUT — Actualizacion del Dashboard
echo   Periodo: %FROM%  ^>  %TODAY%  (30 dias)
echo ============================================================

echo.
echo Borrando sesion expirada...
if exist session_state.json del session_state.json

echo.
echo Paso 1: Extrayendo datos de Toteat...
echo El browser se abrira. INICIA SESION cuando aparezca Toteat.
echo El scraper continuara automaticamente despues del login.
echo.
"%NODE%" scrape_rienda.js --from %FROM% --to %TODAY% --comps prev,month,year
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo ERROR en scrape_rienda.js
    pause
    exit /b 1
)

echo.
echo Paso 2: Generando dashboard...
"%NODE%" build_dashboard.js
if %ERRORLEVEL% NEQ 0 (
    echo ERROR en build_dashboard.js
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   Listo. Dashboard actualizado.
echo ============================================================
start "" "%cd%\dashboard.html"
pause

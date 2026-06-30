@echo off
cd /d C:\toteat_scraper
set NODE=C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe
echo.
echo  Rienda Suelta MUT -- Iniciando servidor...
echo  El dashboard se abrira en tu browser.
echo  Deja esta ventana abierta mientras uses el dashboard.
echo  Cierra con Ctrl+C cuando termines.
echo.
"%NODE%" server.js

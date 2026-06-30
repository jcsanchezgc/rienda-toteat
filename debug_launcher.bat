@echo off
cd /d C:\toteat_scraper
echo [%DATE% %TIME%] START > C:\toteat_scraper\debug_out.txt
C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe launcher.js >> C:\toteat_scraper\debug_out.txt 2>&1
echo [%DATE% %TIME%] EXIT_CODE=%ERRORLEVEL% >> C:\toteat_scraper\debug_out.txt

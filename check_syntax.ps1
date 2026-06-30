$node = 'C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe'
$file = 'C:\toteat_scraper\launcher.js'
$out = & $node --check $file 2>&1
$out | Out-File 'C:\toteat_scraper\check_err.txt' -Encoding utf8
Write-Host "Exit: $LASTEXITCODE"
Write-Host "Output: $out"

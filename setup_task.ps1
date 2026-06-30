# setup_task.ps1 — Registra la tarea programada diaria para Rienda Suelta MUT
# Ejecutar una sola vez como Administrador (o usuario normal con /IT)

$TaskName   = "RiendaSuelta\DashboardDiario"
$ScriptPath = "C:\toteat_scraper\run_daily.bat"
$LogDir     = "C:\toteat_scraper\logs"

# Crear carpeta de logs
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }

# Accion: ejecutar el .bat
$Action = New-ScheduledTaskAction `
    -Execute "cmd.exe" `
    -Argument "/c `"$ScriptPath`"" `
    -WorkingDirectory "C:\toteat_scraper"

# Trigger: todos los dias a las 09:00
$Trigger = New-ScheduledTaskTrigger -Daily -At "09:00"

# Configuracion: solo cuando el usuario esta logueado, pantalla completa OK
$Settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
    -RestartCount 1 `
    -RestartInterval (New-TimeSpan -Minutes 10) `
    -StartWhenAvailable

# Principal: usuario actual, solo sesion interactiva
$Principal = New-ScheduledTaskPrincipal `
    -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType Interactive `
    -RunLevel Highest

# Registrar tarea
$Params = @{
    TaskName  = $TaskName
    Action    = $Action
    Trigger   = $Trigger
    Settings  = $Settings
    Principal = $Principal
    Force     = $true
}

try {
    Register-ScheduledTask @Params -TaskPath "\RiendaSuelta\" -ErrorAction Stop
    Write-Host "OK  Tarea registrada: $TaskName" -ForegroundColor Green
    Write-Host "    Proxima ejecucion: manana a las 09:00"
    Write-Host ""
    Write-Host "Para ejecutar ahora mismo:" -ForegroundColor Cyan
    Write-Host "    Start-ScheduledTask -TaskName '$TaskName'"
    Write-Host ""
    Write-Host "Para ver el estado:"
    Write-Host "    Get-ScheduledTask -TaskName 'DashboardDiario' | Get-ScheduledTaskInfo"
} catch {
    Write-Host "ERROR: $_" -ForegroundColor Red
    Write-Host ""
    Write-Host "Si falla por permisos, ejecuta PowerShell como Administrador." -ForegroundColor Yellow
}

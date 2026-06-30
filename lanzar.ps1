# lanzar.ps1 - Selector de periodo para el dashboard Rienda Suelta MUT
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$NODE = "C:\toteat_scraper_setup\node-v20.11.1-win-x64\node.exe"
$DIR  = "C:\toteat_scraper"

# ── Helpers presets ───────────────────────────────────────────────────────────
function Set-Preset([int]$days) {
    $script:dtFrom.Value = (Get-Date).Date.AddDays(-$days)
    $script:dtTo.Value   = (Get-Date).Date
}
function Set-ThisMonth {
    $today = (Get-Date).Date
    $script:dtFrom.Value = Get-Date -Year $today.Year -Month $today.Month -Day 1
    $script:dtTo.Value   = $today
}
function Set-PrevMonth {
    $today = (Get-Date).Date
    $first = Get-Date -Year $today.Year -Month $today.Month -Day 1
    $script:dtTo.Value   = $first.AddDays(-1)
    $script:dtFrom.Value = Get-Date -Year $script:dtTo.Value.Year -Month $script:dtTo.Value.Month -Day 1
}
function Set-ThisYear {
    $today = (Get-Date).Date
    $script:dtFrom.Value = Get-Date -Year $today.Year -Month 1 -Day 1
    $script:dtTo.Value   = $today
}

# ── Form ──────────────────────────────────────────────────────────────────────
$form = New-Object System.Windows.Forms.Form
$form.Text            = "Rienda Suelta MUT"
$form.Size            = New-Object System.Drawing.Size(460, 370)
$form.StartPosition   = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox     = $false
$form.MinimizeBox     = $false
$form.BackColor       = [System.Drawing.ColorTranslator]::FromHtml("#f8fafc")
$form.Font            = New-Object System.Drawing.Font("Segoe UI", 9)

# ── Header navy ───────────────────────────────────────────────────────────────
$pnlHeader = New-Object System.Windows.Forms.Panel
$pnlHeader.Dock      = "Top"
$pnlHeader.Height    = 64
$pnlHeader.BackColor = [System.Drawing.ColorTranslator]::FromHtml("#0f2744")
$form.Controls.Add($pnlHeader)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text      = "Rienda Suelta MUT"
$lblTitle.ForeColor = [System.Drawing.Color]::White
$lblTitle.Font      = New-Object System.Drawing.Font("Segoe UI", 13, [System.Drawing.FontStyle]::Bold)
$lblTitle.Location  = New-Object System.Drawing.Point(18, 10)
$lblTitle.AutoSize  = $true
$pnlHeader.Controls.Add($lblTitle)

$lblSub = New-Object System.Windows.Forms.Label
$lblSub.Text      = "Selecciona el periodo a consultar"
$lblSub.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#7a9bb5")
$lblSub.Font      = New-Object System.Drawing.Font("Segoe UI", 9)
$lblSub.Location  = New-Object System.Drawing.Point(20, 38)
$lblSub.AutoSize  = $true
$pnlHeader.Controls.Add($lblSub)

# ── Label presets ─────────────────────────────────────────────────────────────
$lblPresets = New-Object System.Windows.Forms.Label
$lblPresets.Text      = "PERIODOS RAPIDOS"
$lblPresets.Location  = New-Object System.Drawing.Point(20, 84)
$lblPresets.AutoSize  = $true
$lblPresets.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#94a3b8")
$lblPresets.Font      = New-Object System.Drawing.Font("Segoe UI", 8, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($lblPresets)

# ── Botones preset ────────────────────────────────────────────────────────────
$presetDefs = @(
    [PSCustomObject]@{ Label = "7 dias";   Action = { Set-Preset 7 }  },
    [PSCustomObject]@{ Label = "30 dias";  Action = { Set-Preset 30 } },
    [PSCustomObject]@{ Label = "Este mes"; Action = { Set-ThisMonth }  },
    [PSCustomObject]@{ Label = "Mes ant."; Action = { Set-PrevMonth }  },
    [PSCustomObject]@{ Label = "Este ano"; Action = { Set-ThisYear }   }
)

$xPos = 20
foreach ($pd in $presetDefs) {
    $b = New-Object System.Windows.Forms.Button
    $b.Text      = $pd.Label
    $b.Location  = New-Object System.Drawing.Point($xPos, 104)
    $b.Size      = New-Object System.Drawing.Size(74, 28)
    $b.FlatStyle = "Flat"
    $b.BackColor = [System.Drawing.Color]::White
    $b.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#0f2744")
    $b.Font      = New-Object System.Drawing.Font("Segoe UI", 8.5)
    $b.FlatAppearance.BorderColor        = [System.Drawing.ColorTranslator]::FromHtml("#cbd5e1")
    $b.FlatAppearance.MouseOverBackColor = [System.Drawing.ColorTranslator]::FromHtml("#e2e8f0")
    $action = $pd.Action
    $b.Add_Click($action)
    $form.Controls.Add($b)
    $xPos += 80
}

# ── Label + picker Desde ──────────────────────────────────────────────────────
$lblFrom = New-Object System.Windows.Forms.Label
$lblFrom.Text      = "DESDE"
$lblFrom.Location  = New-Object System.Drawing.Point(20, 152)
$lblFrom.AutoSize  = $true
$lblFrom.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#64748b")
$lblFrom.Font      = New-Object System.Drawing.Font("Segoe UI", 8, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($lblFrom)

$script:dtFrom = New-Object System.Windows.Forms.DateTimePicker
$script:dtFrom.Format       = "Custom"
$script:dtFrom.CustomFormat = "dd/MM/yyyy"
$script:dtFrom.Location     = New-Object System.Drawing.Point(20, 170)
$script:dtFrom.Size         = New-Object System.Drawing.Size(190, 30)
$script:dtFrom.Value        = (Get-Date).AddDays(-30).Date
$script:dtFrom.MaxDate      = (Get-Date).Date
$form.Controls.Add($script:dtFrom)

# ── Label + picker Hasta ──────────────────────────────────────────────────────
$lblTo = New-Object System.Windows.Forms.Label
$lblTo.Text      = "HASTA"
$lblTo.Location  = New-Object System.Drawing.Point(240, 152)
$lblTo.AutoSize  = $true
$lblTo.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#64748b")
$lblTo.Font      = New-Object System.Drawing.Font("Segoe UI", 8, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($lblTo)

$script:dtTo = New-Object System.Windows.Forms.DateTimePicker
$script:dtTo.Format       = "Custom"
$script:dtTo.CustomFormat = "dd/MM/yyyy"
$script:dtTo.Location     = New-Object System.Drawing.Point(240, 170)
$script:dtTo.Size         = New-Object System.Drawing.Size(190, 30)
$script:dtTo.Value        = (Get-Date).Date
$script:dtTo.MaxDate      = (Get-Date).Date
$form.Controls.Add($script:dtTo)

# ── Info dinamica ─────────────────────────────────────────────────────────────
$lblInfo = New-Object System.Windows.Forms.Label
$lblInfo.Location  = New-Object System.Drawing.Point(20, 212)
$lblInfo.Size      = New-Object System.Drawing.Size(410, 18)
$lblInfo.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#64748b")
$lblInfo.Font      = New-Object System.Drawing.Font("Segoe UI", 9)
$form.Controls.Add($lblInfo)

$updateInfo = {
    $f = $script:dtFrom.Value.Date
    $t = $script:dtTo.Value.Date
    if ($f -gt $t) {
        $lblInfo.Text      = "  La fecha Desde debe ser anterior a Hasta"
        $lblInfo.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#ef4444")
    } else {
        $days = ($t - $f).Days + 1
        $lblInfo.Text      = "Periodo seleccionado: $days dias   ($($f.ToString('dd/MM/yyyy')) -> $($t.ToString('dd/MM/yyyy')))"
        $lblInfo.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#64748b")
    }
}
$script:dtFrom.Add_ValueChanged($updateInfo)
$script:dtTo.Add_ValueChanged($updateInfo)
& $updateInfo

# ── Separador ─────────────────────────────────────────────────────────────────
$sep = New-Object System.Windows.Forms.Panel
$sep.Location  = New-Object System.Drawing.Point(0, 244)
$sep.Size      = New-Object System.Drawing.Size(460, 1)
$sep.BackColor = [System.Drawing.ColorTranslator]::FromHtml("#e2e8f0")
$form.Controls.Add($sep)

# ── Boton Cancelar ────────────────────────────────────────────────────────────
$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text      = "Cancelar"
$btnCancel.Location  = New-Object System.Drawing.Point(228, 260)
$btnCancel.Size      = New-Object System.Drawing.Size(96, 36)
$btnCancel.FlatStyle = "Flat"
$btnCancel.BackColor = [System.Drawing.Color]::White
$btnCancel.ForeColor = [System.Drawing.ColorTranslator]::FromHtml("#64748b")
$btnCancel.FlatAppearance.BorderColor = [System.Drawing.ColorTranslator]::FromHtml("#e2e8f0")
$btnCancel.Add_Click({ $form.Close() })
$form.Controls.Add($btnCancel)

# ── Boton Actualizar ──────────────────────────────────────────────────────────
$btnOK = New-Object System.Windows.Forms.Button
$btnOK.Text      = "Actualizar  >"
$btnOK.Location  = New-Object System.Drawing.Point(332, 260)
$btnOK.Size      = New-Object System.Drawing.Size(104, 36)
$btnOK.FlatStyle = "Flat"
$btnOK.BackColor = [System.Drawing.ColorTranslator]::FromHtml("#0f2744")
$btnOK.ForeColor = [System.Drawing.Color]::White
$btnOK.Font      = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)
$btnOK.FlatAppearance.BorderColor        = [System.Drawing.ColorTranslator]::FromHtml("#0f2744")
$btnOK.FlatAppearance.MouseOverBackColor = [System.Drawing.ColorTranslator]::FromHtml("#1e3a5f")
$form.Controls.Add($btnOK)
$form.AcceptButton = $btnOK

$btnOK.Add_Click({
    $fromDate = $script:dtFrom.Value.Date
    $toDate   = $script:dtTo.Value.Date

    if ($fromDate -gt $toDate) {
        [System.Windows.Forms.MessageBox]::Show(
            "La fecha Desde debe ser anterior a Hasta.",
            "Fecha invalida", "OK", "Warning") | Out-Null
        return
    }

    $fromStr = $fromDate.ToString("yyyy-MM-dd")
    $toStr   = $toDate.ToString("yyyy-MM-dd")
    $days    = ($toDate - $fromDate).Days + 1

    $form.Hide()

    # Generar bat temporal y ejecutar en consola visible
    $cmdLines = @(
        "@echo off",
        "cd /d `"$DIR`"",
        "if exist session_state.json del session_state.json",
        "echo.",
        "echo ============================================================",
        "echo   Rienda Suelta MUT",
        "echo   Periodo: $fromStr  ^>  $toStr  ($days dias)",
        "echo ============================================================",
        "echo.",
        "echo Paso 1: Extrayendo datos de Toteat...",
        "echo El browser se abrira. Inicia sesion cuando aparezca.",
        "echo.",
        "`"$NODE`" scrape_rienda.js --from $fromStr --to $toStr --comps prev,month,year",
        "if %ERRORLEVEL% NEQ 0 (",
        "    echo.",
        "    echo ERROR en el scraper.",
        "    pause",
        "    exit /b 1",
        ")",
        "echo.",
        "echo Paso 2: Generando dashboard...",
        "`"$NODE`" build_dashboard.js",
        "echo.",
        "echo ============================================================",
        "echo   Listo. Abriendo dashboard...",
        "echo ============================================================",
        "start `"`" `"$DIR\dashboard.html`"",
        "pause"
    )

    $tmpBat = "$env:TEMP\toteat_run_$([System.Diagnostics.Process]::GetCurrentProcess().Id).bat"
    $cmdLines | Out-File -FilePath $tmpBat -Encoding ascii
    Start-Process "cmd.exe" -ArgumentList "/c", "`"$tmpBat`""
    $form.Close()
})

# ── Mostrar ───────────────────────────────────────────────────────────────────
$form.ShowDialog() | Out-Null

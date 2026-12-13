# Starts the AI Job Search dashboard in the background every time you log in to
# Windows, and restarts it if it crashes. No admin rights needed.
#   install:    install-autostart.bat   (or: powershell -ExecutionPolicy Bypass -File install-autostart.ps1)
#   uninstall:  uninstall-autostart.bat (or: ... install-autostart.ps1 -Uninstall)
param([switch]$Uninstall)
$ErrorActionPreference = "Stop"
$TaskName = "AI Job Search Dashboard"
$Here = $PSScriptRoot
$Repo = Split-Path -Parent $Here
$Server = Join-Path $Here "server.py"
$Startup = [Environment]::GetFolderPath("Startup")
$Shortcut = Join-Path $Startup "AI Job Search Dashboard.lnk"

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item $Shortcut -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*dashboard*server.py*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Write-Host "Autostart removed and the background dashboard stopped."
    exit 0
}

# Find a real Python (not the Microsoft Store alias) and its windowless pythonw.exe.
$exe = $null
foreach ($cmd in @(@("py", "-3"), @("python"))) {
    try {
        $out = & $cmd[0] @($cmd[1..9] | Where-Object { $_ }) -c "import sys; print(sys.executable)" 2>$null
        if ($LASTEXITCODE -eq 0 -and $out -and ($out -notlike "*WindowsApps*")) { $exe = $out.Trim(); break }
    } catch { }
}
if (-not $exe) {
    Write-Host "Python 3.10+ not found. Install it from https://www.python.org/downloads/ (tick 'Add python.exe to PATH') and run this again." -ForegroundColor Red
    exit 1
}
$pythonw = Join-Path (Split-Path $exe) "pythonw.exe"
if (-not (Test-Path $pythonw)) { $pythonw = $exe }
$argsLine = "`"$Server`" --no-browser"
Write-Host "Python:  $pythonw"
Write-Host "Repo:    $Repo"

$done = $false
try {
    $action = New-ScheduledTaskAction -Execute $pythonw -Argument $argsLine -WorkingDirectory $Repo
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
        -Description "AI Job Search dashboard (http://127.0.0.1:8765/) - finds, ranks and drafts job applications on a schedule." -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    $done = $true
    Write-Host "Installed as a scheduled task: '$TaskName' (starts at every login, restarts if it stops)." -ForegroundColor Green
} catch {
    Write-Host "Task Scheduler was not available ($($_.Exception.Message)). Using the Startup folder instead." -ForegroundColor Yellow
}

if (-not $done) {
    $ws = New-Object -ComObject WScript.Shell
    $lnk = $ws.CreateShortcut($Shortcut)
    $lnk.TargetPath = $pythonw
    $lnk.Arguments = $argsLine
    $lnk.WorkingDirectory = $Repo
    $lnk.WindowStyle = 7
    $lnk.Save()
    Start-Process -FilePath $pythonw -ArgumentList $argsLine -WorkingDirectory $Repo -WindowStyle Hidden
    Write-Host "Installed in the Startup folder: $Shortcut" -ForegroundColor Green
}

Start-Sleep -Seconds 3
Start-Process "http://127.0.0.1:8765/"
Write-Host ""
Write-Host "Dashboard: http://127.0.0.1:8765/  (bookmark it)"
Write-Host "Keep the PC awake for 24/7 runs: Settings > System > Power > Sleep = Never (when plugged in)."

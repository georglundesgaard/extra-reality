# Criterion 9 on Windows: the client is asked for both Windows paths -- the engine's own
# DisplayServer.send_toast_notification (Godot 4.8) and a PowerShell WinRT toast.
#
#   $env:OUT_DIR, $env:WORLD; arguments: the client command and its engine arguments
#   powershell -NoProfile -ExecutionPolicy Bypass -File verify_windows.ps1 build\xr-spike.exe
#
# Evidence printed: session facts, whether the PowerShell AppUserModelID is registered, the
# client's JSON per method (for the PowerShell path its "output" carries
# "setting=<NotificationSetting>" and "history=<toasts stored for that AppUserModelID>").
# Not verifiable here: that the banner was drawn. Show() succeeds silently when toasts are
# disabled or the AppUserModelID is unknown; the screenshot is for a human.

$ErrorActionPreference = 'Continue'
$out = if ($env:OUT_DIR) { $env:OUT_DIR } else { 'notify-evidence' }
$here = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path $out | Out-Null

Write-Output ('session id: ' + (Get-Process -Id $PID).SessionId + ', interactive: ' + [Environment]::UserInteractive)
Write-Output ('os: ' + [Environment]::OSVersion.VersionString)

try {
	$apps = @(Get-StartApps | Where-Object { $_.AppID -like '*WindowsPowerShell*powershell.exe' })
	Write-Output ('PowerShell AppUserModelID registered: ' + ($apps.Count -gt 0))
} catch {
	Write-Output ('Get-StartApps unavailable: ' + $_.Exception.Message)
}

$driver = @((Join-Path $here 'run_notify.py'), '--out', $out, '--world', $env:WORLD, '--methods', 'displayserver_toast,powershell_toast')
$driver += '--'
$driver += $args
& python @driver
$code = $LASTEXITCODE
Write-Output ('driver exit code: ' + $code)

Start-Sleep -Seconds 2
try {
	Add-Type -AssemblyName System.Windows.Forms, System.Drawing
	$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
	$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
	$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
	$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
	$bitmap.Save((Join-Path $out 'screen.png'))
	Write-Output 'screenshot: saved'
} catch {
	Write-Output ('screenshot: not available: ' + $_.Exception.Message)
}

exit $code

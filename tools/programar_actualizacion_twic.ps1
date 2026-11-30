$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $PSScriptRoot 'ejecutar_actualizacion_twic.ps1'
$taskName = 'ChessRival - Actualizar partidas TWIC'
# La ruta fija de Windows: $PSHOME puede apuntar al PowerShell de otra aplicación, que cambia al actualizarse.
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`""
$action = New-ScheduledTaskAction -Execute $powerShell -Argument $arguments -WorkingDirectory $projectRoot
# TWIC sale los lunes. El viernes se repasa por si el martes falló; si ya está al día no cambia nada.
$triggers = @(
  New-ScheduledTaskTrigger -Weekly -DaysOfWeek Tuesday -At '9:00 AM'
  New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At '9:00 AM'
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings `
  -Principal $principal -Description 'Descarga los nuevos boletines TWIC, actualiza la base personal y sincroniza los fragmentos protegidos en Cloudflare R2.' -Force | Out-Null
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State

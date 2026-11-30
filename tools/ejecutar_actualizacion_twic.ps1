# Actualiza solo la base local de este equipo. La web se actualiza sola en Cloudflare (worker/src/twic.js).
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$pythonExe = (Get-Command python.exe -ErrorAction Stop).Source
$updater = Join-Path $PSScriptRoot 'actualizar_twic.py'
$database = Join-Path $projectRoot 'BaseDatos\Basedatos.sqlite'
$logPath = Join-Path $projectRoot 'BaseDatos\twic-actualizacion.log'

"`r`n=== TWIC $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz') ===" | Add-Content -LiteralPath $logPath -Encoding UTF8
$env:PYTHONIOENCODING = 'utf-8'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
# Windows PowerShell trata cada línea de stderr como un error: no debe cortar la ejecución ni perderse del registro.
$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $projectRoot
& $pythonExe -u $updater $database --auto 2>&1 |
  ForEach-Object { "$_" } | Out-File -LiteralPath $logPath -Append -Encoding utf8
$codigo = $LASTEXITCODE
"=== Fin $(Get-Date -Format 'HH:mm:ss'), código $codigo ===" | Add-Content -LiteralPath $logPath -Encoding UTF8
exit $codigo

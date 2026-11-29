$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$pythonExe = (Get-Command python.exe -ErrorAction Stop).Source
$updater = Join-Path $PSScriptRoot 'actualizar_twic.py'
$database = Join-Path $projectRoot 'BaseDatos\Basedatos.sqlite'
$logPath = Join-Path $projectRoot 'BaseDatos\twic-actualizacion.log'

"`r`n=== TWIC $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz') ===" | Add-Content -LiteralPath $logPath -Encoding UTF8
& $pythonExe $updater $database --auto --subir-cloudflare *>> $logPath
if ($LASTEXITCODE -ne 0) {
  throw "La actualización TWIC terminó con código $LASTEXITCODE. Consulta $logPath"
}

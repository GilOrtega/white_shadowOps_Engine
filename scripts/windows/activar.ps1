# Conecta esta PC con WhiteShadow y deja al ayudante arrancando con Windows.
# La clave se escribe oculta y solo se guarda en .env.local de esta PC.
param([string]$Url = 'https://whiteshadow-ops-j4zu.vercel.app', [switch]$SoloClave)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$raiz = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$envFile = Join-Path $raiz '.env.local'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Probar([string]$clave) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/engine/pc" -Headers @{ 'x-wso-key' = $clave } -TimeoutSec 30 | Out-Null
    return 200
  } catch {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    return 0
  }
}

$lineas = @()
if (Test-Path $envFile) { $lineas = @([IO.File]::ReadAllLines($envFile)) }
$clave = ''
foreach ($l in $lineas) { if ($l -match '^\s*WSO_API_SECRET\s*=\s*(.+?)\s*$') { $clave = $Matches[1].Trim('"', "'") } }

$ok = $false
for ($i = 0; $i -lt 4 -and -not $ok; $i++) {
  if (-not $clave) {
    Write-Host ''
    Write-Host 'Pega tu clave de WhiteShadow (la de Yo > Ajustes) con clic derecho y presiona Enter.'
    Write-Host 'No se va a ver en pantalla. Es normal.'
    $s = Read-Host -AsSecureString 'Clave'
    $clave = ([Net.NetworkCredential]::new('', $s)).Password.Trim()
    if (-not $clave) { continue }
  }
  switch (Probar $clave) {
    200 { $ok = $true }
    404 { Write-Host 'La app todavia no tiene esta funcion publicada. Avisale a Claude.'; exit 1 }
    503 { Write-Host 'La app respondio que le falta la base de datos. Avisale a Claude.'; exit 1 }
    0   { Write-Host 'No pude conectar con la app. Revisa tu internet y vuelve a abrir este archivo.'; exit 1 }
    default { Write-Host 'Esa clave no funciono. Revisala e intenta otra vez.'; $clave = '' }
  }
}
if (-not $ok) { Write-Host 'No quedo conectada. Vuelve a abrir este archivo para intentarlo.'; exit 1 }

$nuevas = @($lineas | Where-Object { $_ -notmatch '^\s*WSO_API_SECRET\s*=' }) + "WSO_API_SECRET=`"$clave`""
[IO.File]::WriteAllLines($envFile, [string[]]$nuevas, (New-Object Text.UTF8Encoding($false)))
Write-Host 'Clave correcta.'
if ($SoloClave) { exit 0 }

$casa = Join-Path $env:LOCALAPPDATA 'WhiteShadow'
New-Item -ItemType Directory -Force $casa | Out-Null
$cmd = Join-Path $casa 'ayudante.cmd'
Copy-Item (Join-Path $PSScriptRoot 'ayudante.cmd') $cmd -Force
$acceso = Join-Path ([Environment]::GetFolderPath('Startup')) 'WhiteShadow.lnk'
$l = (New-Object -ComObject WScript.Shell).CreateShortcut($acceso)
$l.TargetPath = $cmd
$l.WorkingDirectory = $casa
$l.WindowStyle = 7
$l.Description = 'Saca los clips de tus grabaciones'
$l.Save()
Start-Process $acceso
exit 0

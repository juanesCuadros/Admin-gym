# Publica una versión firmada de GymDesk Escritorio para la actualización automática (fase 6).
#
# Lo corre Juan en su equipo. Deja en .\publicacion\ los tres archivos que se copian al VPS, en
# /descargas/gymdesk/ (lo sirve el nginx de gymdeskcolombia.com):
#   GymDesk_<version>_x64-setup.exe      el instalador
#   GymDesk_<version>_x64-setup.exe.sig  su firma
#   latest.json                          lo que consulta cada estación
#
# UNA SOLA VEZ, antes de la primera publicación:
#   1. npx tauri signer generate -w "$env:USERPROFILE\.tauri\gymdesk.key"
#      (pide una contraseña; guarda la llave y la contraseña fuera del repo, con copia cifrada).
#   2. Copia la llave PÚBLICA que imprime (o el contenido de gymdesk.key.pub) en
#      src-tauri/tauri.conf.json → plugins.updater.pubkey, y haz commit de ese cambio.
#   3. Instala a mano en cada estación esa primera versión con la llave: desde ahí se actualizan solas.
#
# CADA VERSIÓN:
#   1. Sube la versión en src-tauri/tauri.conf.json, src-tauri/Cargo.toml y package.json (las tres iguales).
#   2. powershell -ExecutionPolicy Bypass -File scripts\publicar-version.ps1 -Notas "Qué cambió"
#   3. Copia .\publicacion\* al VPS:  scp .\publicacion\* deploy@<vps>:<ruta-de-descargas>/gymdesk/
#      Primero el .exe y el .sig, y al final latest.json: así ninguna estación ve una versión a medio subir.
#
# Las estaciones solo instalan si la firma coincide con la llave pública, y nunca con un turno de caja abierto.
param(
  [Parameter(Mandatory = $true)][string]$Notas,
  [string]$Llave = "$env:USERPROFILE\.tauri\gymdesk.key",
  [string]$UrlBase = 'https://gymdeskcolombia.com/descargas/gymdesk'
)
$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $raiz

$conf = Get-Content 'src-tauri\tauri.conf.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $conf.version
if ($conf.plugins.updater.pubkey -like 'PENDIENTE*') { throw 'Falta la llave pública en tauri.conf.json (ver los pasos de una sola vez).' }
if (-not (Test-Path $Llave)) { throw "No encuentro la llave privada en $Llave" }
$cargo = (Select-String -Path 'src-tauri\Cargo.toml' -Pattern '^version = "(.+)"').Matches[0].Groups[1].Value
$npm = (Get-Content 'package.json' -Raw | ConvertFrom-Json).version
if ($cargo -ne $version -or $npm -ne $version) { throw "Versiones distintas: tauri.conf $version, Cargo $cargo, package.json $npm" }

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $Llave -Raw
if (-not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
  $segura = Read-Host 'Contraseña de la llave de firma' -AsSecureString
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($segura))
}
$env:Path = "$env:USERPROFILE\.cargo\bin;C:\Strawberry\perl\bin;$env:Path"

# Los artefactos de actualización solo se generan aquí: el build normal (npm run app:build) no necesita la llave.
npx tauri build --config '{\"bundle\":{\"createUpdaterArtifacts\":true}}'
if ($LASTEXITCODE -ne 0) { throw 'La compilación falló' }

$nsis = 'src-tauri\target\release\bundle\nsis'
$exe = Get-ChildItem $nsis -Filter "*_${version}_*-setup.exe" | Select-Object -First 1
if (-not $exe) { throw "No encuentro el instalador de la versión $version en $nsis" }
$firma = Get-Content "$($exe.FullName).sig" -Raw

$salida = Join-Path $raiz 'publicacion'
if (Test-Path $salida) { Remove-Item $salida -Recurse -Force -Confirm:$false }
New-Item -ItemType Directory $salida | Out-Null
Copy-Item $exe.FullName, "$($exe.FullName).sig" $salida

$latest = [ordered]@{
  version   = $version
  notes     = $Notas
  pub_date  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  platforms = [ordered]@{
    'windows-x86_64' = [ordered]@{ signature = $firma.Trim(); url = "$UrlBase/$($exe.Name)" }
  }
}
$latest | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $salida 'latest.json') -Encoding utf8
Write-Host "Listo: $salida"
Get-ChildItem $salida | Format-Table Name, Length

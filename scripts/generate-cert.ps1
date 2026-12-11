# Gera certificado HTTPS local (CA + Certificado do Servidor) para uso na rede interna (LAN)
# Inclui TODOS os IPs IPv4 locais e o nome do computador para evitar erro de SAN nos celulares
param(
  [string[]]$ExtraIps = @()
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$CertDir = Join-Path $RootDir "data\certs"
New-Item -ItemType Directory -Force -Path $CertDir | Out-Null

$DetectedIps = @(
  Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.IPAddress -notlike "169.254.*" } |
    Select-Object -ExpandProperty IPAddress -Unique
)

$HostNames = @("localhost", $env:COMPUTERNAME) | Where-Object { $_ } | Select-Object -Unique
$AllIps = @("127.0.0.1") + $DetectedIps + $ExtraIps | Where-Object { $_ } | Select-Object -Unique
$AllTargets = $HostNames + $AllIps

Write-Host "Gerando certificados HTTPS locais em $CertDir para:" -ForegroundColor Cyan
Write-Host ("  " + ($AllTargets -join ", ")) -ForegroundColor Yellow

$MkcertCmd = (Get-Command mkcert -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
if (-not $MkcertCmd) {
  $MkcertCmd = Get-ChildItem -Path "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "mkcert*.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}

if ($MkcertCmd) {
  & $MkcertCmd -install
  $caRoot = & $MkcertCmd -CAROOT
  Copy-Item (Join-Path $caRoot "rootCA.pem") (Join-Path $CertDir "ca.crt") -Force
  & $MkcertCmd -key-file (Join-Path $CertDir "server.key") -cert-file (Join-Path $CertDir "server.crt") @AllTargets
  Write-Host "Certificados gerados com sucesso via mkcert!" -ForegroundColor Green
  exit 0
}

if (Get-Command openssl -ErrorAction SilentlyContinue) {
  $caKey = Join-Path $CertDir "ca.key"
  $caCrt = Join-Path $CertDir "ca.crt"
  $srvKey = Join-Path $CertDir "server.key"
  $srvCsr = Join-Path $CertDir "server.csr"
  $srvCrt = Join-Path $CertDir "server.crt"
  $extFile = Join-Path $CertDir "san.ext"

  if (-not (Test-Path $caKey) -or -not (Test-Path $caCrt)) {
    openssl genrsa -out $caKey 2048
    openssl req -x509 -new -nodes -key $caKey -sha256 -days 3650 -subj "/CN=SCE Almoxarifado CA" -out $caCrt
  }

  openssl genrsa -out $srvKey 2048
  openssl req -new -key $srvKey -subj "/CN=$($AllIps[0])" -out $srvCsr

  $altLines = @()
  $d = 1
  foreach ($h in $HostNames) { $altLines += "DNS.$d = $h"; $d++ }
  $i = 1
  foreach ($ip in $AllIps) { $altLines += "IP.$i = $ip"; $i++ }

  @"
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage = digitalSignature, nonRepudiation, keyEncipherment, dataEncipherment
subjectAltName = @alt_names

[alt_names]
$($altLines -join "`r`n")
"@ | Set-Content -Path $extFile -Encoding ASCII

  openssl x509 -req -in $srvCsr -CA $caCrt -CAkey $caKey -CAcreateserial -out $srvCrt -days 1825 -sha256 -extfile $extFile
  Write-Host "Certificados gerados com sucesso via OpenSSL!" -ForegroundColor Green
  exit 0
}

Write-Host "Instale 'mkcert' (winget install FiloSottile.mkcert) ou 'OpenSSL' e execute este script novamente." -ForegroundColor Red
exit 1

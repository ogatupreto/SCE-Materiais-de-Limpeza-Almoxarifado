@echo off
title SCE - Materiais de Limpeza (Almoxarifado) - Porta 443
cd /d "%~dp0\.."

rem Garante bypass de proxy corporativo para rede local
set NO_PROXY=localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16

if not exist "server\dist\index.js" (
  echo Compilando sistema pela primeira vez...
  call npm run build
)

echo Iniciando servidor HTTPS na porta 443...
node server\dist\index.js
pause

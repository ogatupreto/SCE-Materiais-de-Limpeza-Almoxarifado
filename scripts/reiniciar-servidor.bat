@echo off
title SCE - Materiais de Limpeza (Almoxarifado) - Porta 443
cd /d "%~dp0\.."

rem Garante bypass de proxy corporativo para rede local
set NO_PROXY=localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16

echo =============================================================
echo  Reiniciando servidor SCE Almoxarifado...
echo =============================================================
echo [1/2] Encerrando instancia anterior nas portas 443 / 12345...

powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 443,12345 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ('Encerrando PID ' + $_.OwningProcess + '...'); Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"

timeout /t 1 /nobreak >nul

if not exist "server\dist\index.js" (
  echo Compilando sistema pela primeira vez...
  call npm run build
)

echo [2/2] Iniciando servidor HTTPS na porta 443...
echo (Mantenha esta janela aberta enquanto o sistema estiver em uso)
echo.
node server\dist\index.js

echo.
echo Servidor finalizado. Pressione qualquer tecla para fechar esta janela.
pause >nul

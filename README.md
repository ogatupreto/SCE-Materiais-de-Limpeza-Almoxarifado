# SCE — Materiais de Limpeza (Almoxarifado)

Sistema de controle de estoque de materiais de limpeza rodando em **Node.js + SQLite + React** na porta única **`12345`** (HTTPS local), preparado para operar em rede interna corporativa com proxy.

## Credenciais iniciais (primeiro acesso)
- **Nick:** `admin`
- **Senha:** `admin123`
- **CPF cadastrado:** `00000000000` | **Data de nascimento:** `1990-01-01`
*(Altere a senha imediatamente após o primeiro login.)*

## Instalação e Execução (Windows)
1. Copie `.env.example` para `.env` e ajuste se necessário.
2. Instale dependências e compile:
   ```powershell
   npm run install:all
   npm run build
   ```
3. Gere o certificado HTTPS local para liberar a câmera nos celulares na rede interna:
   ```powershell
   .\scripts\generate-cert.ps1
   ```
4. Inicie o sistema dando duplo clique em `scripts\start-almoxarifado.bat` (ou via `npm start`).
5. Acesse no PC: `https://localhost:12345` e nos celulares da rede: `https://<IP-DO-PC>:12345`.

## Configuração de Proxy Corporativo e Celulares
- **Proxy:** Adicione o IP (ou hostname) do PC do almoxarifado na lista de exceções/bypass do proxy do Windows e do Wi-Fi dos celulares. O sistema não faz chamadas externas em tempo de execução.
- **Certificado nos celulares (para câmera ao vivo):** Baixe o certificado em `https://<IP-DO-PC>:12345/api/settings/ca-cert` (ou na aba **Configurações**) e instale como Certificado CA no Android/iOS.

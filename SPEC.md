# Especificação de Software e Plano de Implementação — Sistema de Controle de Estoque de Materiais de Limpeza (Almoxarifado)

## 1. Objetivo e Visão Geral

Construir uma aplicação web completa, responsiva (Desktop e Mobile) e 100% autônoma em rede local (LAN) para gerenciar o **almoxarifado de materiais de limpeza**, rodando na máquina **Windows** do almoxarifado com **Node.js + SQLite** na porta **`12345`**.

O sistema resolve o ciclo completo de operação:
- **Entradas via XML de NF-e** (upload manual ou pasta monitorada) + **conferência física no celular** lendo o código de barras (chave de 44 dígitos) da DANFE, com fator de conversão caixa/unidade ajustável em tempo real e tela de revisão crítica de entradas (CRUD).
- **Separação de materiais para entrega no celular** (via câmera em modo scanner contínuo ou busca manual, sempre exibindo a **foto do produto**), com suporte a instabilidade de Wi-Fi (indicador online/offline + rascunho local).
- **Gestão de pedidos por Posto de Serviço**, com baixa automática de estoque ao marcar "Pronto para entrega", edição total com estorno/ajuste automático de saldo, **impressão silenciosa na impressora padrão do PC disparada pelo celular** e arquivamento automático do PDF no padrão `YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf`.
- **Controle de acesso** (`Admin` e `Usuário`) com credenciais protegidas no SQLite, reset pelo Admin e troca de senha pela tela de login validando os dados cadastrados.
- **Relatórios completos** (entregas por posto/mês/período/3m/6m/1a, posição atual com estoque mínimo e Kardex) com filtros, impressão e exportação em **XLSX (Excel)**.

---

## 2. Revisão do Usuário Necessária

> [!IMPORTANT]
> **HTTPS Local na Porta `12345` (Obrigatório para Câmera nos Celulares)**
> Navegadores modernos (Chrome Android e Safari iOS) bloqueiam a câmera (`getUserMedia`) em IPs de rede local sobre HTTP puro. O sistema rodará em `https://<IP-DA-MAQUINA>:12345` com certificado local gerado por script automatizado (`mkcert`/OpenSSL). Na primeira configuração, será necessário instalar o arquivo do certificado raiz (`ca.crt`) nos celulares usados no almoxarifado (guia passo a passo será entregue junto ao projeto).

> [!IMPORTANT]
> **Proxy Corporativo e Funcionamento 100% Offline de Internet**
> - Em tempo de execução, o sistema **não faz nenhuma requisição externa** (fontes, ícones, biblioteca de leitor de código de barras, gerador de PDF e XLSX serão empacotados localmente).
> - Nos dispositivos (PCs e celulares) que acessam a rede via proxy corporativo, o IP/hostname da máquina do almoxarifado deve estar na **lista de exceções (bypass) do proxy** para a porta `12345` (ex.: `NO_PROXY` / exceções de LAN do Windows/Wi-Fi).
> - O servidor Node terá suporte explícito a `trust proxy` e tratamento de variáveis `HTTP_PROXY`/`HTTPS_PROXY` durante instalação de pacotes (`npm`).

> [!WARNING]
> **Saldo Negativo Permitido com Alerta & Revisão Crítica de Entradas**
> - Na separação, se a quantidade informada ultrapassar o saldo do sistema, o app exibirá alerta destacado (`"Saldo ficará negativo"`) mas **permitirá concluir** para não travar entregas emergenciais, sinalizando o item em vermelho no estoque e relatórios.
> - A edição ou exclusão de entradas já confirmadas (exclusiva de `Admin`) exibirá um **modal de alerta crítico** obrigatório, exigirá justificativa e recalculará automaticamente o saldo com registro de auditoria.

---

## 3. Arquitetura Técnica

### 3.1 Stack Selecionada (Monólito em Porta Única `12345`)

Servir a API REST, os arquivos estáticos do Frontend e as fotos de produtos na **mesma porta `12345`** elimina problemas de CORS, múltiplas portas em firewall corporativo e bloqueios de proxy.

| Camada | Tecnologia | Motivo da Escolha |
| :--- | :--- | :--- |
| **Runtime / Backend** | **Node.js (LTS 20+)** + **TypeScript** + **Express 5** | Estável no Windows, baixa memória, fácil de manter e rodar como serviço. |
| **Banco de Dados** | **SQLite** via `better-sqlite3` (modo `WAL` + `foreign_keys = ON`) | Arquivo único local, altíssima velocidade síncrona/transacional, backup online seguro sem travar usuários. |
| **Frontend** | **React 19** + **Vite** + **TypeScript** + **Tailwind CSS** | Interface responsiva rápida (Desktop + Mobile), 100% empacotada localmente sem CDNs. |
| **Leitor de Código de Barras** | `html5-qrcode` / `@zxing/browser` (bundle local) | Lê `CODE_128` (DANFE 44 dígitos), `EAN_13`, `EAN_8`, `UPC` direto pela câmera do celular. |
| **Parser de XML NF-e** | `fast-xml-parser` | Leve, sem dependências nativas, lê NF-e layout 4.00 (`nfeProc`/`NFe`/`infNFe`). |
| **Geração de PDF** | `pdfmake` (Node puro, fontes locais) | Gera PDFs A4 nítidos e rápidos sem precisar baixar/rodar Chromium/Puppeteer em rede com proxy. |
| **Impressão Windows** | `pdf-to-printer` (SumatraPDF embarcado localmente) | Envia PDF silenciosamente para a impressora padrão do Windows sem abrir janelas nem depender do Adobe Reader. |
| **Exportação Excel** | `exceljs` | Gera `.xlsx` nativos com formatação, cabeçalhos congelados, filtros e totais. |
| **Monitor de Pasta XML** | `chokidar` | Monitora continuamente uma pasta no Windows para importar novos XMLs automaticamente. |
| **Imagens de Produtos** | `multer` + `sharp` (redimensionamento automático WebP/JPEG) | Mantém fotos leves (~30-80 KB) para carregamento instantâneo no celular e cache offline. |
| **Criptografia / Auth** | `crypto.scrypt` (nativo Node) + `AES-256-GCM` (CPF) + Cookie `HttpOnly` | Leve, sem bibliotecas pesadas de compilação C++, seguro para rede interna. |
| **Cache Offline Mobile** | `IndexedDB` (`idb-keyval` / wrapper leve) | Preserva catálogo de produtos (com miniaturas) e rascunho da separação se o Wi-Fi cair. |

### 3.2 Diagrama de Arquitetura (Rede Local + Windows)

```mermaid
flowchart LR
    subgraph Dispositivos ["Dispositivos na Rede Interna (LAN)"]
        MOB["Celular Almoxarifado (Browser HTTPS)"]
        PC["PCs da Empresa (Browser HTTPS)"]
    end

    subgraph WinServer ["Máquina Windows do Almoxarifado — Porta 12345 (HTTPS)"]
        NODE["Servidor Node.js + Express (API + Front React + Fotos)"]
        WATCH["Monitor de Pasta XML (chokidar)"]
        SQLITE[("SQLite DB (WAL)")]
        PDFGEN["Gerador PDF (pdfmake)"]
        SPOOL["Impressão Silenciosa (pdf-to-printer)"]
        FS_XML["Pasta XMLs Recebidos"]
        FS_PDF["Pasta PDFs Salvos (YYYYMMDD POSTO NUM.pdf)"]
        FS_IMG["Pasta Fotos Produtos"]
        FS_BKP["Pasta Backups Diários .db"]
    end

    PRINTER["Impressora Padrão do Windows"]

    MOB -->|"HTTPS :12345 (bypass proxy)"| NODE
    PC -->|"HTTPS :12345 (bypass proxy)"| NODE
    WATCH -->|"Lê novos .xml"| FS_XML
    WATCH -->|"Insere PENDENTE_CONFERENCIA"| SQLITE
    NODE <--> SQLITE
    NODE <--> FS_IMG
    NODE --> PDFGEN
    PDFGEN -->|"Salva cópia"| FS_PDF
    PDFGEN --> SPOOL
    SPOOL --> PRINTER
    SQLITE -.->|"Backup diário .backup()"| FS_BKP
```

---

## 4. Modelagem do Banco de Dados (SQLite)

Todas as operações de movimentação de estoque ocorrerão dentro de **transações ACID** (`db.transaction(...)`) garantindo consistência absoluta entre o saldo de `produtos.estoque_atual` e o histórico em `movimentacoes_estoque`.

```mermaid
erDiagram
    usuarios ||--o{ entradas : registra
    usuarios ||--o{ entregas : separa
    usuarios ||--o{ movimentacoes_estoque : executa
    usuarios ||--o{ auditoria : registra

    produtos ||--o{ produto_codigos_barras : possui
    produtos ||--o{ fornecedor_produto_mapa : mapeia
    produtos ||--o{ entrada_itens : compoe
    produtos ||--o{ entrega_itens : compoe
    produtos ||--o{ movimentacoes_estoque : movimenta

    entradas ||--o{ entrada_itens : contem
    postos_servico ||--o{ entregas : recebe
    entregas ||--o{ entrega_itens : contem
    entregas ||--o{ entrega_impressoes : gera

    usuarios {
        int id PK
        text nome
        text tier "ADMIN | USUARIO"
        text nick UK
        text cpf_enc "AES-256-GCM"
        text cpf_hash UK "HMAC-SHA256"
        text data_nascimento "YYYY-MM-DD"
        text senha_hash "scrypt salt:hash"
        int ativo
        int precisa_trocar_senha
        text criado_em
        text atualizado_em
    }

    produtos {
        int id PK
        text nome
        text descricao
        text categoria
        text unidade_padrao "UN, CX, GL, FD, LT..."
        real estoque_atual
        real estoque_minimo
        text foto_path
        int ativo
        text criado_em
        text atualizado_em
    }

    produto_codigos_barras {
        int id PK
        int produto_id FK
        text codigo UK
        text descricao_embalagem
    }

    fornecedor_produto_mapa {
        int id PK
        text cnpj_fornecedor
        text codigo_fornecedor_xml
        int produto_id FK
        text unidade_xml
        real fator_conversao_padrao
        text atualizado_em
    }

    entradas {
        int id PK
        text tipo "NFE | MANUAL"
        text status "PENDENTE_CONFERENCIA | CONFIRMADA | CANCELADA"
        text chave_acesso UK
        text numero_nf
        text serie_nf
        text cnpj_fornecedor
        text nome_fornecedor
        text data_emissao
        text xml_arquivo_path
        text observacoes
        int usuario_id FK
        text conferido_em
        text criado_em
        text atualizado_em
    }

    entrada_itens {
        int id PK
        int entrada_id FK
        int produto_id FK
        text codigo_xml
        text ean_xml
        text descricao_xml
        text unidade_xml
        real qtd_xml
        real fator_conversao
        real qtd_conferida_xml
        real qtd_estoque_final
        real valor_unitario_xml "Opcional"
        text observacao_divergencia
    }

    postos_servico {
        int id PK
        text nome UK
        text codigo
        text endereco_setor
        text responsavel
        text telefone
        text observacoes
        int ativo
        text criado_em
    }

    entregas {
        int id PK
        int posto_id FK
        text status "EM_SEPARACAO | PRONTO_PARA_ENTREGA | IMPRESSO | ENTREGUE | CANCELADA"
        int usuario_separador_id FK
        text observacoes
        text recebido_por
        text entregue_em
        int total_impressoes
        text criado_em
        text atualizado_em
    }

    entrega_itens {
        int id PK
        int entrega_id FK
        int produto_id FK
        real quantidade
        text unidade_snapshot
        int alerta_saldo_negativo
    }

    entrega_impressoes {
        int id PK
        int entrega_id FK
        int numero_impressao UK "Sequencial único"
        text nome_arquivo_pdf "YYYYMMDD POSTO NUM.pdf"
        text caminho_pdf
        text origem "CELULAR_PC | NAVEGADOR_PC"
        int usuario_id FK
        text impresso_em
    }

    movimentacoes_estoque {
        int id PK
        int produto_id FK
        text tipo "ENTRADA_NFE | ENTRADA_MANUAL | REVISAO_ENTRADA | SAIDA_ENTREGA | ESTORNO_ENTREGA | AJUSTE_MANUAL"
        real quantidade_delta "Positivo ou negativo"
        real saldo_anterior
        real saldo_posterior
        text referencia_tipo "ENTRADA | ENTREGA | AJUSTE"
        int referencia_id
        text motivo
        int usuario_id FK
        text criado_em
    }

    configuracoes {
        text chave PK
        text valor
    }

    auditoria {
        int id PK
        int usuario_id FK
        text acao
        text entidade
        int entidade_id
        text detalhes_json
        text criado_em
    }
```

---

## 5. Fluxos Funcionais Detalhados

### 5.1 Fluxo de Entrada via XML NF-e e Conferência no Celular

```mermaid
sequenceDiagram
    participant PC as PC / Pasta Monitorada
    participant SRV as Servidor Node + SQLite
    participant MOB as Celular Almoxarifado

    PC->>SRV: Upload XML ou salva arquivo na pasta monitorada
    SRV->>SRV: Faz parse do XML (chave 44 dígitos, fornecedor, itens, EAN, valor)
    SRV->>SRV: Verifica duplicidade por chave_acesso e pré-vincula produtos conhecidos
    SRV-->>PC: NF-e registrada como PENDENTE_CONFERENCIA

    MOB->>MOB: Usuário abre "Conferir NF-e" e aponta câmera para código de barras da DANFE
    MOB->>SRV: GET /api/entradas/chave/:chave44
    SRV-->>MOB: Retorna cabeçalho + lista de itens (com foto do produto vinculado e fator sugerido)

    loop Para cada item da NF-e
        MOB->>MOB: Confere foto, quantidade física e ajusta fator de conversão em tempo real (ex: 1 CX = 4 GL / 10 UN / 12 UN)
        opt Item novo / sem vínculo
            MOB->>SRV: Vincula a produto existente ou cadastra produto rápido (com foto da câmera)
        end
    end

    MOB->>SRV: POST /api/entradas/:id/confirmar
    SRV->>SRV: Transação: atualiza estoque_atual, grava movimentacoes_estoque (ENTRADA_NFE) e salva mapeamento fornecedor->produto
    SRV-->>MOB: Entrada confirmada com sucesso!
```

**Regras adicionais de Entradas:**
- **Lista de Entradas Realizadas (CRUD de Revisão)**:
  - Lista todas as entradas (`PENDENTE_CONFERENCIA`, `CONFIRMADA`, `CANCELADA`) com filtros por data, fornecedor e número da NF.
  - Permite **criar entrada manual** (materiais recebidos sem NF-e).
  - Permite **editar ou excluir/estornar** qualquer entrada.
  - **Proteção Crítica**: Para entradas já com status `CONFIRMADA`, a edição ou exclusão é permitida apenas ao `Admin` e **sempre exige passar por um Modal de Alerta Crítico** (fundo/borda vermelha, aviso explícito de impacto direto no saldo e histórico + campo obrigatório de justificativa). O backend calcula o delta exato entre a quantidade anterior e a nova, atualiza `produtos.estoque_atual`, registra `REVISAO_ENTRADA` no Kardex e grava na tabela `auditoria`.

---

### 5.2 Fluxo de Separação, Baixa de Estoque e Impressão Remota

```mermaid
stateDiagram-v2
    [*] --> EM_SEPARACAO : Inicia separação no celular ou PC
    EM_SEPARACAO --> EM_SEPARACAO : Bipa código / busca manual (com foto) / edita / troca posto
    EM_SEPARACAO --> PRONTO_PARA_ENTREGA : Marca "Pronto para entrega" (BAIXA NO ESTOQUE)
    PRONTO_PARA_ENTREGA --> PRONTO_PARA_ENTREGA : Edita itens/quantidades/posto (ajusta delta no estoque)
    PRONTO_PARA_ENTREGA --> IMPRESSO : "Imprimir no PC" (celular) ou Imprimir no PC (salva PDF + imprime)
    IMPRESSO --> IMPRESSO : Reimpressão (incrementa nº impressão + novo PDF) ou Edição (ajusta delta)
    IMPRESSO --> ENTREGUE : Opcional — folha voltou assinada ("Confirmar Entrega")
    EM_SEPARACAO --> CANCELADA : Exclui rascunho (sem impacto de estoque)
    PRONTO_PARA_ENTREGA --> CANCELADA : Cancela pedido (ESTORNA ESTOQUE automaticamente)
    IMPRESSO --> CANCELADA : Cancela pedido (ESTORNA ESTOQUE automaticamente)
```

**Detalhes essenciais da Separação (Mobile e Desktop):**
1. **Scanner contínuo estilo mercado**:
   - Câmera ativa no topo da tela; ao bipar o código de barras do produto, emite bipe sonoro/vibração e abre modal instantâneo exibindo **Foto em destaque**, Nome, Unidade, Saldo Atual e campo numérico de **Quantidade** já focado.
   - Se a quantidade exceder o saldo atual, exibe faixa de alerta laranja/vermelha (`"Atenção: Estoque atual é X. Saldo ficará negativo (-Y)"`) sem impedir o salvamento.
2. **Inserção manual por nome**:
   - Campo de busca com filtro instantâneo por nome ou código.
   - Ao tocar em um item sugerido, **sempre exibe a foto do produto** no card de confirmação antes de adicionar a quantidade.
3. **Resiliência contra queda de Wi-Fi**:
   - Indicador fixo no cabeçalho (Online / Instável / Sem Conexão via ping `/api/health` a cada 6s).
   - Catálogo (itens + códigos de barras + miniaturas de foto) sincronizado periodicamente no `IndexedDB` do navegador.
   - Cada item bipado/adicionado na separação é salvo imediatamente no `IndexedDB` como rascunho local. Se o sinal cair, o usuário continua separando e visualizando fotos; ao recuperar o sinal, o botão **"Marcar Pronto para Entrega"** envia o pedido ao servidor sem perda de dados.
4. **Impressão Remota ("Imprimir no PC") e Padrão do Arquivo PDF**:
   - Ao clicar em **"Imprimir no PC"** no celular (ou **"Imprimir"** no PC):
     - Gera número sequencial `numero_impressao` (ex.: `0001`, `0002`...).
     - Sanitiza o nome do posto removendo caracteres proibidos no Windows (`/ \ : * ? " < > |`) e monta o nome exato do arquivo:
       **`YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf`**
       *(Exemplo: `20261210 POSTO CENTRAL 0015.pdf`)*
     - Salva o PDF na pasta configurada no PC Windows (ex.: `C:\Almoxarifado\Relatorios_Entrega\`).
     - No modo **"Imprimir no PC"**, dispara silenciosamente para a impressora padrão do Windows via `pdf-to-printer` (SumatraPDF embarcado) e devolve confirmação ao celular com nome da impressora e do arquivo salvo.
   - **Layout do Relatório de Entrega (A4 — 1 via)**:
     - Cabeçalho: Logo da empresa (configurável), Razão Social/Nome do Almoxarifado, Título `"RELATÓRIO DE ENTREGA DE MATERIAIS DE LIMPEZA"`, Nº do Pedido, Nº da Impressão, Data e Hora.
     - Bloco Destino: Posto de Serviço, Endereço/Setor, Responsável do Posto, Separado por (usuário).
     - Tabela de Itens: Item #, Código, Descrição do Material, Unidade, Quantidade Entregue.
     - Campo de Observações.
     - Bloco de Assinaturas:
       - `Separado por` (Nome / Assinatura)
       - `Entregador` (Nome / Assinatura / Data)
       - `Recebido no Posto de Serviço` (Nome Legível / CPF ou Matrícula / Data / Assinatura)

---

### 5.3 Autenticação, Usuários e Permissões

| Funcionalidade | `Usuário` | `Admin` |
| :--- | :---: | :---: |
| Login / Logout / Alterar própria senha na tela de login | ✅ | ✅ |
| Importar XML NF-e e Conferir Entrada pelo celular | ✅ | ✅ |
| Cadastrar/editar Produtos, Códigos de Barras e Fotos | ✅ | ✅ |
| Visualizar Lista de Entradas | ✅ | ✅ |
| **Revisar / Editar / Excluir Entradas já Confirmadas (Alerta Crítico)** | ❌ | ✅ |
| Criar Entrada Manual / Ajuste Manual de Estoque | ❌ | ✅ |
| Separar, editar, marcar pronto, imprimir e confirmar Entregas | ✅ | ✅ |
| **Cadastrar / Editar / Excluir Postos de Serviço** | ❌ | ✅ |
| Visualizar, Imprimir e Exportar Relatórios (XLSX) | ✅ | ✅ |
| **Painel de Usuários (CRUD + Reset de Senha)** | ❌ | ✅ |
| **Configurações do Sistema (Pastas, Impressora, Logo, Backup)** | ❌ | ✅ |

**Segurança e Fluxo de Senhas:**
- **Armazenamento no SQLite**:
  - `senha_hash`: `crypto.scrypt` com salt aleatório de 16 bytes por usuário (nativo do Node.js, leve e seguro).
  - `cpf_enc`: criptografado com `AES-256-GCM` usando chave gerada localmente na instalação (`APP_SECRET` em arquivo `.env` local) + `cpf_hash` (HMAC-SHA256) para validação sem descriptografar todos os registros.
  - Sessão autenticada via cookie `HttpOnly`, `SameSite=Lax`, `Secure`.
- **Reset pelo Admin**: Admin redefine a senha do usuário no painel e pode marcar `precisa_trocar_senha = 1`.
- **Alteração de senha na tela de login**:
  1. Usuário clica em **"Alterar minha senha"** na tela de login.
  2. Informa `Nick`, `CPF` e `Data de Nascimento`.
  3. Backend valida correspondência exata (com limite de tentativas — ex.: 5 tentativas a cada 15 min por IP/nick para evitar tentativas indevidas).
  4. Se validado, libera definição da nova senha na mesma tela.

---

### 5.4 Aba de Relatórios (Filtros, Impressão e Exportação XLSX)

1. **Relatório de Materiais Entregues**:
   - **Filtros**:
     - Posto de Serviço (Todos ou seleção específica)
     - Produto / Categoria
     - Status do Pedido (`PRONTO_PARA_ENTREGA`, `IMPRESSO`, `ENTREGUE`)
     - Período com atalhos de 1 clique:
       - **Por Mês** (seletor Mês/Ano)
       - **Por Período Personalizado** (Data Início — Data Fim)
       - **Últimos 3 meses**
       - **Últimos 6 meses**
       - **Último ano (12 meses)**
   - **Modos de visualização**: Consolidado por Posto de Serviço, Consolidado por Produto, Evolução Mensal ou Detalhado por Entrega.
2. **Relatório de Posição Atual de Estoque**:
   - Lista todos os produtos com Foto (miniatura), Nome, Unidade, Estoque Atual, Estoque Mínimo e Status (`OK`, `ABAIXO DO MÍNIMO`, `NEGATIVO`).
   - Filtros: Todos / Somente Abaixo do Mínimo / Somente Saldo Negativo / Busca.
3. **Relatório Extrato de Movimentações (Kardex)**:
   - Histórico completo de todas as entradas, revisões críticas, saídas, estornos e ajustes manuais, filtrável por produto, tipo de movimentação, usuário e período.
4. **Saídas universais (em todos os relatórios)**:
   - **Imprimir**: layout A4 otimizado (`@media print` + geração PDF limpa).
   - **Exportar XLSX**: endpoint backend usando `exceljs` gerando planilha Excel real (`.xlsx`) contendo metadados dos filtros aplicados, cabeçalho estilizado, auto-largura de colunas e linha de totais.

---

## 6. Estrutura Proposta de Arquivos e Módulos

> **Diretório do projeto**: `./SCE Materiais de Limpeza (Almoxarifado)`

```text
SCE Materiais de Limpeza (Almoxarifado)/
├── package.json                     # Scripts raiz (dev, build, start, cert:generate, test)
├── .env.example                     # Porta 12345, pastas de XML/PDF/Backup, chave criptografia, HTTPS
├── scripts/
│   ├── generate-cert.ps1            # Gera CA local + certificado HTTPS para IP/hostname da LAN
│   ├── start-almoxarifado.bat       # Inicialização rápida no Windows (com bypass proxy/log)
│   └── install-windows-service.ps1  # Instruções/automação via Task Scheduler ou NSSM
├── data/                            # Dados locais (fora do git)
│   ├── almoxarifado.db              # Banco SQLite (WAL)
│   ├── certs/                       # ca.crt, server.crt, server.key
│   ├── uploads/produtos/            # Fotos otimizadas dos produtos
│   ├── xml-entrada/                 # Pasta monitorada de XMLs (e subpasta processados/)
│   ├── pdfs-entregas/               # PDFs salvos (YYYYMMDD NOME_DO_POSTO NUM.pdf)
│   └── backups/                     # Backups diários automáticos do SQLite
├── server/                          # Backend Node.js + TypeScript + Express
│   ├── src/
│   │   ├── index.ts                 # Bootstrap HTTPS/HTTP na porta 12345 + trust proxy + static front
│   │   ├── config/
│   │   │   ├── env.ts               # Carregamento seguro de variáveis e caminhos Windows
│   │   │   └── db.ts                # Conexão better-sqlite3, pragmas WAL/FK, migrations e backup diário
│   │   ├── middleware/
│   │   │   ├── auth.ts              # Validação sessão HttpOnly + requireAdmin
│   │   │   └── rateLimit.ts         # Proteção em login e troca de senha
│   │   ├── services/
│   │   │   ├── cryptoService.ts     # scrypt (senhas) + AES-256-GCM & HMAC (CPF)
│   │   │   ├── nfeParserService.ts  # Parse XML NF-e 4.00 (chave, emitente, itens, EAN, valores)
│   │   │   ├── xmlWatcherService.ts # Monitoramento contínuo da pasta de XMLs (chokidar)
│   │   │   ├── stockService.ts      # Transações ACID: entradas, revisões críticas, baixas, deltas e Kardex
│   │   │   ├── pdfDeliveryService.ts# Geração PDF A4 (pdfmake) + nome YYYYMMDD POSTO NUM.pdf
│   │   │   ├── printService.ts      # Impressão silenciosa Windows (pdf-to-printer) + listagem impressoras
│   │   │   └── excelReportService.ts# Exportação XLSX (exceljs) para todos os relatórios
│   │   └── routes/
│   │       ├── health.routes.ts     # GET /api/health (heartbeat do indicador de conexão)
│   │       ├── auth.routes.ts       # Login, logout, /me, alterar senha validando nick+CPF+nascimento
│   │       ├── users.routes.ts      # CRUD usuários + reset senha (Admin)
│   │       ├── products.routes.ts   # CRUD produtos, múltiplos códigos de barras, upload/resize foto
│   │       ├── postos.routes.ts     # CRUD postos de serviço
│   │       ├── entradas.routes.ts   # Upload XML, busca por chave 44 dígitos, conferência, CRUD revisão crítica
│   │       ├── entregas.routes.ts   # Separação, pronto (baixa), edição (delta), imprimir no PC, confirmar assinatura
│   │       ├── reports.routes.ts    # Entregas (posto/mês/período/3m/6m/1a), estoque atual, Kardex + XLSX
│   │       └── settings.routes.ts   # Logo, nome empresa, pastas, impressora padrão, backup manual
│   └── tests/                       # Testes automatizados (Vitest)
└── client/                          # Frontend React + Vite + TypeScript + Tailwind
    ├── src/
    │   ├── context/
    │   │   ├── AuthContext.tsx      # Sessão, perfil Admin/Usuário
    │   │   └── NetworkContext.tsx   # Heartbeat /api/health + banner Online/Instável/Offline
    │   ├── lib/
    │   │   ├── api.ts               # Cliente HTTP (mesma origem :12345, timeouts seguros)
    │   │   └── offlineStore.ts      # Cache IndexedDB (catálogo com fotos + rascunho de separação)
    │   ├── components/
    │   │   ├── Layout.tsx           # Sidebar Desktop + BottomNav Mobile + Status de Rede
    │   │   ├── BarcodeScanner.tsx   # Câmera ao vivo (EAN/CODE-128) + fallback manual
    │   │   ├── ProductConfirmCard.tsx # Card obrigatório com Foto do produto + alerta saldo negativo
    │   │   └── CriticalActionModal.tsx # Modal de alerta crítico para revisão/exclusão de entradas
    │   └── pages/
    │       ├── LoginPage.tsx        # Login + modal "Alterar senha" (nick + CPF + nascimento)
    │       ├── DashboardPage.tsx    # Resumo: alertas estoque mínimo/negativo, NFs pendentes, pedidos prontos
    │       ├── NfeCheckMobilePage.tsx # Leitura DANFE 44 dígitos + conferência + conversão caixa/un em tempo real
    │       ├── EntradasListPage.tsx # Importação XML + lista CRUD de entradas com alerta crítico
    │       ├── PickingPage.tsx      # Separação (scanner mercado + busca manual + foto + posto + rascunho offline)
    │       ├── EntregasListPage.tsx # Pedidos prontos/impressos/entregues + botão "Imprimir no PC" + editar/excluir
    │       ├── ProductsPage.tsx     # Catálogo de produtos, fotos (câmera/upload) e múltiplos códigos de barras
    │       ├── PostosPage.tsx       # Cadastro de Postos de Serviço (Admin)
    │       ├── ReportsPage.tsx      # Aba Relatórios (filtros, atalhos 3m/6m/1a, impressão e XLSX)
    │       ├── UsersPage.tsx        # Gestão de Usuários e Reset de Senha (Admin)
    │       └── SettingsPage.tsx     # Configurações (impressora, pasta XML, pasta PDF, logo, certificado CA, backup)
    └── vite.config.ts               # Build direto para pasta servida pelo Express
```

---

## 7. Fases de Implementação (Após Aprovação)

1. **Fase 1 — Fundação, HTTPS 12345, SQLite e Segurança**:
   - Setup do monorepo (`server` + `client`), banco SQLite com migrations iniciais e backup diário, criptografia (`scrypt` + `AES-256-GCM`), autenticação, gestão de usuários, troca de senha na tela de login, endpoint `/api/health` e scripts de certificado HTTPS local.
2. **Fase 2 — Cadastros Base (Produtos com Fotos/Códigos e Postos de Serviço)**:
   - CRUD completo de produtos, upload e compressão de fotos (PC e câmera mobile), múltiplos códigos de barras por item, controle de estoque mínimo e CRUD de Postos de Serviço.
3. **Fase 3 — Entradas de Estoque, Parser XML NF-e, Pasta Monitorada e Conferência Mobile**:
   - Parser XML NF-e 4.00, watcher de pasta no Windows, busca por código de barras de 44 dígitos (DANFE), vínculo inteligente fornecedor-produto com ajuste de fator de conversão em tempo real e tela de Lista de Entradas com CRUD e Modal de Alerta Crítico.
4. **Fase 4 — Separação Mobile/Desktop, Cache Offline, Baixa de Estoque e Impressão Remota**:
   - Tela de separação (scanner contínuo estilo mercado + busca manual sempre exibindo foto + alerta de saldo negativo + persistência offline em IndexedDB), fluxo de status com baixa e estorno automático por delta, geração do PDF A4 (`YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf`) e disparo silencioso na impressora padrão do Windows.
5. **Fase 5 — Relatórios, Exportação XLSX, Polimento e Empacotamento Windows**:
   - Relatórios de entregas (posto, mês, período, 3m, 6m, 1a), posição atual de estoque e Kardex com filtros, layout de impressão e exportação XLSX; guia de proxy/certificado nos celulares e scripts de inicialização no Windows.

---

## 8. Plano de Verificação

### 8.1 Testes Automatizados (`npm test` via Vitest)
- **Auth & Segurança**: criação de usuário, hash `scrypt`, criptografia de CPF, login válido/inválido, bloqueio de rotas `Admin` para `Usuário`, fluxo de alteração de senha validando `nick + CPF + nascimento` e rate-limit.
- **Parser NF-e & Conversão**: leitura de XML NF-e 4.00 real/mock, detecção de duplicidade por `chave_acesso`, aplicação e atualização de fator de conversão (`1 CX = 4 / 10 / 12 UN`).
- **Integridade de Estoque (ACID)**:
  - Entrada NF-e incrementa saldo e gera Kardex.
  - Revisão crítica (edição/exclusão de entrada confirmada) aplica delta exato e gera log em `auditoria`.
  - Separação -> `PRONTO_PARA_ENTREGA` baixa saldo; edição de quantidade/exclusão de item/cancelamento gera delta/estorno exato; saldo negativo grava flag de alerta sem bloquear.
- **PDF & Nomenclatura**: validação da geração do PDF A4 e sanitização do nome `YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf`.
- **Relatórios & XLSX**: verificação dos filtros de período (mês, intervalo, 3m, 6m, 1a) e leitura programática do `.xlsx` gerado confirmando abas, linhas e totais.

### 8.2 Verificação Manual (Ambiente Real Windows + Celular LAN)
1. **Rede & Proxy**: subir o servidor na porta `12345` em HTTPS, acessar via IP da LAN no PC e no celular (Android/iOS) confirmando zero requisições externas (aba Network do DevTools) e câmera funcionando nativamente.
2. **Queda de Wi-Fi**: iniciar separação no celular, ativar modo avião (confirmar mudança imediata do indicador para "Sem conexão"), continuar consultando itens/fotos e bipando no rascunho local, desativar modo avião e finalizar a separação sem perda de dados.
3. **Conferência NF-e**: jogar um arquivo `.xml` na pasta monitorada, bipar o código de barras da DANFE no celular, ajustar conversão caixa/unidade na hora e confirmar entrada; depois testar revisão crítica como `Admin` validando o modal de alerta e o recálculo de saldo.
4. **Impressão Remota**: no celular, tocar em **"Imprimir no PC"** em um pedido pronto; confirmar saída física na impressora padrão do Windows e presença do arquivo `YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf` na pasta configurada.
5. **Relatórios**: testar todos os filtros, visualização de impressão e abertura do arquivo `.xlsx` exportado no Microsoft Excel.

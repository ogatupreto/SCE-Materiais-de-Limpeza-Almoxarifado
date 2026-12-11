---
description: Regras obrigatórias de engenharia e qualidade do projeto SCE Materiais de Limpeza (Almoxarifado).
---

# Regras do Projeto — SCE Materiais de Limpeza (Almoxarifado)

## Regra Obrigatória: Testes de Regressão para Toda Correção de Bug

A partir de agora, **toda correção de erro ou bug** neste projeto deve obrigatoriamente seguir este fluxo antes de ser considerada concluída:

1. **Criar um teste de regressão dedicado** que reproduza o cenário exato do erro e valide que a correção permanece funcionando:
   - Bugs de backend: adicionar caso em `server/tests/regressions.test.ts`.
   - Bugs de frontend: adicionar caso em `client/src/tests/regressions.test.tsx`.
   - Bugs full-stack: adicionar testes de regressão em ambos os arquivos.
2. **Padronizar identificação**: numerar cada caso de regressão sequencialmente (`REG-001`, `REG-002`, `REG-003`, ...) descrevendo sintoma original, causa raiz e comportamento esperado.
3. **Integrar na suíte automatizada (`npm test`)**: garantir que o teste seja executado automaticamente pelo comando `npm test` na raiz do projeto (que roda `server` e `client`).
4. **Validar antes de concluir**: executar `npm test` (e `npm run build` quando houver alteração de código de produção) confirmando 100% dos testes passando sem regressões.

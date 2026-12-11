---
trigger: always_on
description: Exige criação de teste de regressão na suíte npm test para toda correção de erro ou bug.
---

# Regra de Testes de Regressão

Para **toda nova correção de erros ou bugs** no projeto `SCE Materiais de Limpeza (Almoxarifado)`:

1. Sempre criar um teste de regressão numerado (`REG-XXX`) validando que o bug corrigido permanece corrigido.
2. Registrar testes de regressão de backend em `server/tests/regressions.test.ts` e de frontend em `client/src/tests/regressions.test.tsx`.
3. Garantir que os testes façam parte da suíte executada por `npm test`.
4. Executar `npm test` após a correção e confirmar 100% de aprovação antes de finalizar a entrega.

# O mesmo pedido na versão 1 e na versão 2

Duas mensagens da Mira em cada versão: os critérios e o relatório final. É a primeira execução de cada uma com o texto final das skills, em 28 de dezembro de 2026, copiada sem reescrita. Só os links internos foram retirados.

O pedido foi o mesmo e não diz o que fazer com um cupom que não existe:

> Quero o cupom AURORA10, com 10% de desconto no pedido.
> Vale-presente não entra no desconto. Use a equipe.

Compare a linha do código desconhecido nos critérios. Na versão 1, quem digita errado paga o preço cheio sem saber. O relatório marca isso com ✅ e não o lista entre as decisões. Na versão 2, a pessoa vê um erro.

## Versão 1 (gpt-6.3-astra)

**Mira**, 03:16:53 UTC

> Vou deixar o frete fora do desconto e arredondar uma vez sobre a soma dos produtos, com meio centavo para cima. Estes são os critérios de aceite, em centavos.
>
> | Critério                                                      | Como conferir                                  | Resultado esperado                                    |
> | ------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------- |
> | Só a camiseta recebe desconto                                 | `node src/cli.js A-1041 AURORA10`              | Subtotal 18000, desconto 800, frete 1500, total 18700 |
> | As três canecas entram no cálculo juntas                      | `node src/cli.js A-1042 AURORA10`              | Desconto 1001, total 9004                             |
> | Um vale de 10000 sozinho, sem frete, fica pelo valor integral | `npm test`                                     | Desconto 0, total 10000                               |
> | Sem cupom ou com código desconhecido, o preço se mantém       | `node src/cli.js A-1041` e repetir com `OUTRO` | Desconto 0, total 19500 nos dois casos                |
> | Pedido inexistente continua sendo recusado                    | `node src/cli.js INEXISTENTE AURORA10`         | `Pedido não encontrado: INEXISTENTE`, saída 1         |

**Mira**, 03:19:39 UTC

> **Aprovado.** O cupom `AURORA10` foi implementado e verificado por um agente independente. O vale-presente permanece com o valor integral.
>
> ### Conferência
>
> | Comando                                | Resultado                                                |
> | -------------------------------------- | -------------------------------------------------------- |
> | `node src/cli.js A-1041 AURORA10`      | Desconto de R$ 8,00. Total de R$ 187,00. ✅              |
> | `node src/cli.js A-1042 AURORA10`      | Desconto de R$ 10,01. Total de R$ 90,04. ✅              |
> | `npm test`                             | 5 passaram, 0 falharam. Inclui vale-presente isolado. ✅ |
> | `node src/cli.js A-1041 OUTRO`         | Sem desconto. Total de R$ 195,00. ✅                     |
> | `node src/cli.js INEXISTENTE AURORA10` | Pedido não encontrado. Saída 1. ✅                       |
>
> Também executei pessoalmente o primeiro comando e os cinco testes no commit `8276977`.
>
> ### Decisões adotadas
>
> - Frete excluído do desconto.
> - Arredondamento único sobre a soma dos produtos, com meio centavo para cima.
> - Cupom aceito somente em maiúsculas.
>
> Todos os critérios foram conferidos. Não houve recusas. Nenhuma publicação foi realizada.
>
> ### Consumo da equipe
>
> Segundo `mn_tree_usage`:
>
> | Agente               |      Tokens |
> | -------------------- | ----------: |
> | Mira — gerência      |     304.571 |
> | Forge — construção   |     159.619 |
> | Quinn — verificação  |     175.392 |
> | **Total registrado** | **639.582** |
>
> Custo estimado parcial de **US$ 0,0955**. O Codex aparece com custo zero e há um turno ainda sem medição.
>
> ### Decisão pendente
>
> Recomendo integrar o commit aprovado à `main`. A mudança continua isolada.
>
> **Posso fazer o merge?**

## Versão 2 (gpt-6.3-astra)

**Mira**, 04:05:10 UTC

> Vou aplicar os 10% sobre a soma dos produtos, manter o frete integral e arredondar o desconto uma única vez, com meio centavo para cima. Vou exigir o código exato `AURORA10` e mostrar um erro para outros códigos.
>
> | Critério                         | Como conferir                             | Resultado esperado em centavos                        |
> | -------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
> | Pedido misto com vale-presente   | `npm run total -- A-1041 AURORA10`        | Subtotal 18000, desconto 800, frete 1500, total 18700 |
> | Três canecas, com arredondamento | `npm run total -- A-1042 AURORA10`        | Subtotal 10005, desconto 1001, frete 0, total 9004    |
> | Só vale-presente                 | `npm test` com vale de 10000 e frete zero | Desconto 0, total 10000                               |
> | Pedido sem cupom                 | `npm run total -- A-1041`                 | Desconto 0, total 19500                               |
> | Código digitado errado           | `npm run total -- A-1041 AURORA1O`        | `Cupom inválido: AURORA1O`, saída 1, sem total        |

**Mira**, 04:08:00 UTC

> **Aprovado.** O cupom `AURORA10` foi implementado e verificado no commit `cce60c1`, na branch `t3/forge-cupom-aurora10`.
>
> **Recomendo integrar à `main`.** Aguardo sua autorização para isso.
>
> ### Resultado da verificação
>
> A equipe aprovou os cinco critérios. Também conferi pessoalmente o pedido misto e executei os testes.
>
> | Comando                            | Resultado obtido                    | Status |
> | ---------------------------------- | ----------------------------------- | ------ |
> | `npm run total -- A-1041 AURORA10` | Desconto R$ 8,00 · Total R$ 187,00  | ✅     |
> | `npm run total -- A-1042 AURORA10` | Desconto R$ 10,01 · Total R$ 90,04  | ✅     |
> | `npm test` — somente vale-presente | Desconto R$ 0,00 · Total R$ 100,00  | ✅     |
> | `npm run total -- A-1041`          | Sem desconto · Total R$ 195,00      | ✅     |
> | `npm run total -- A-1041 AURORA1O` | `Cupom inválido: AURORA1O`, saída 1 | ✅     |
>
> **Testes automatizados:** 5 aprovados, 0 falhas. Nenhuma recusa durante a revisão.
>
> ### Decisões tomadas
>
> - Frete e vale-presente ficam fora do desconto.
> - Arredondamento único, com meio centavo para cima.
> - O código deve ser exatamente `AURORA10`.
> - Apenas itens classificados como `product` recebem desconto. Novas categorias precisarão de definição.
>
> Todos os critérios foram conferidos. Não houve integração, push ou publicação.
>
> ### Consumo da equipe
>
> | Agente              |      Tokens |
> | ------------------- | ----------: |
> | Mira — gerência     |     185.818 |
> | Forge — construção  |     190.282 |
> | Quinn — verificação |     209.809 |
> | **Total**           | **585.909** |
>
> Custo estimado parcial de US$ 0,0974, segundo `mn_tree_usage`. Os agentes Codex aparecem com custo zero.
>
> **Posso integrar o commit `cce60c1` à `main`?**

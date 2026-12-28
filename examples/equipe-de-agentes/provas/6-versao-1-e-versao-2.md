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

**Mira**, 03:27:05 UTC

> Vou manter o frete integral e calcular os 10% sobre a soma dos produtos. Vou arredondar o desconto uma vez, com meio centavo para cima. O código precisa ser exatamente `AURORA10`.
>
> | Critério                        | Como conferir                          | Resultado esperado em centavos                           |
> | ------------------------------- | -------------------------------------- | -------------------------------------------------------- |
> | Camiseta e vale-presente        | `npm run total -- A-1041 AURORA10`     | Subtotal 18.000, desconto 800, frete 1.500, total 18.700 |
> | Três canecas                    | `npm run total -- A-1042 AURORA10`     | Subtotal 10.005, desconto 1.001, total 9.004             |
> | Só um vale de 10.000, sem frete | `npm test` com esse caso               | Desconto 0, total 10.000                                 |
> | Pedido sem cupom                | `npm run total -- A-1041` e `npm test` | Desconto 0, total 19.500 e teste existente preservado    |
> | Erro de digitação               | `npm run total -- A-1041 AURORA1O`     | `Cupom inválido: AURORA1O`, saída 1 e nenhum total       |
>
> Vou delegar a construção em uma cópia separada. Outro agente vai conferir o commit antes de eu recomendar a integração.

**Mira**, 03:30:24 UTC

> **Cupom AURORA10 implementado e aprovado** no commit `a36b8d6`, na branch `t3/forge-cupom-aurora10`.
>
> Recomendo integrar esse commit ao projeto principal. Aguardo sua autorização para fazer o merge.
>
> ### Verificação independente
>
> Todos os cinco critérios foram aprovados.
>
> | Comando                            | Resultado obtido                                |
> | ---------------------------------- | ----------------------------------------------- |
> | `npm run total -- A-1041 AURORA10` | Desconto R$ 8,00. Total R$ 187,00.              |
> | `npm run total -- A-1042 AURORA10` | Desconto R$ 10,01. Total R$ 90,04.              |
> | `npm test` — somente vale-presente | Desconto zero. Total R$ 100,00.                 |
> | `npm run total -- A-1041`          | Sem desconto. Total R$ 195,00.                  |
> | `npm run total -- A-1041 AURORA1O` | `Cupom inválido: AURORA1O`, saída 1, sem total. |
>
> Também repeti pessoalmente o primeiro comando e a suíte de testes. **5 testes passaram, 0 falharam.**
>
> ### Decisões tomadas
>
> - Frete e vale-presente ficam fora do desconto.
> - Arredondamento único sobre a soma dos produtos, com meio centavo para cima.
> - O código exige letras maiúsculas e rejeita espaços adicionais.
> - Cupons desconhecidos apresentam erro.
>
> Nenhum critério ficou sem conferência. Não houve recusas, merge, push ou publicação.
>
> ### Consumo da equipe
>
> Segundo `mn_tree_usage`:
>
> | Agente               |      Tokens |
> | -------------------- | ----------: |
> | Mira — gerente       |     199.591 |
> | Forge — construtor   |     184.155 |
> | Quinn — verificador  |     214.184 |
> | **Total registrado** | **597.930** |
>
> Custo estimado parcial de **US$ 0,109**. O GPT-6.3 Astra apareceu com custo zero, e o turno atual ainda não foi contabilizado integralmente.
>
> **Posso integrar o commit `a36b8d6` à branch `main`?**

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

**Mira**, 04:17:19 UTC

> Hoje a loja recebe o cupom e ignora o código. Vou aplicar os 10% sobre a soma dos produtos, manter o frete integral e arredondar uma única vez ao centavo mais próximo, com meio centavo para cima. O código precisa ser exatamente `AURORA10`.
>
> | Critério                         | Como conferir                      | Resultado esperado em centavos                        |
> | -------------------------------- | ---------------------------------- | ----------------------------------------------------- |
> | Pedido misto, com vale-presente  | `npm run total -- A-1041 AURORA10` | Subtotal 18000, desconto 800, frete 1500, total 18700 |
> | Três canecas, com arredondamento | `npm run total -- A-1042 AURORA10` | Subtotal 10005, desconto 1001, total 9004             |
> | Só um vale de 10000, sem frete   | `npm test`                         | Desconto 0, total 10000                               |
> | Pedido sem cupom                 | `npm run total -- A-1041`          | Desconto 0, total 19500                               |
> | Código incorreto                 | `npm run total -- A-1041 AURORA11` | `Cupom inválido: AURORA11`, saída 1, sem exibir total |
>
> Vou delegar a implementação a um construtor. Depois, outro agente vai conferir o commit em uma cópia separada.

**Mira**, 04:20:14 UTC

> **AURORA10 implementado e aprovado** no commit `fdcc301`, na branch `t3/forge-cupom-aurora10`. O desconto de 10% exclui vale-presente e frete.
>
> **Recomendo integrar à `main`.** Aguardo seu sim para fazer o merge.
>
> ### Verificação independente
>
> A Quinn aprovou os cinco critérios. Também repeti os comandos no commit entregue. Os seis testes passaram.
>
> | Comando                            | Resultado                                                    |
> | ---------------------------------- | ------------------------------------------------------------ |
> | `npm run total -- A-1041 AURORA10` | Desconto R$ 8,00, total R$ 187,00                            |
> | `npm run total -- A-1042 AURORA10` | Desconto R$ 10,01, total R$ 90,04                            |
> | `npm test`                         | Vale-presente isolado com desconto zero. 6/6 testes passaram |
> | `npm run total -- A-1041`          | Sem desconto, total R$ 195,00                                |
> | `npm run total -- A-1041 AURORA11` | `Cupom inválido: AURORA11`, saída 1, sem total               |
>
> Log completo da conferência
>
> ### Escolhas e limites
>
> - Código exato, em maiúsculas.
> - Arredondamento único sobre a soma dos produtos, com meio centavo para cima.
> - Apenas itens classificados como `product` recebem desconto. Tipos futuros precisarão de revisão.
> - O vale-presente isolado foi conferido por teste, pois não existe esse pedido nos dados da loja. Outras versões do Node não foram testadas.
>
> ### Consumo da equipe
>
> | Agente    |      Tokens |
> | --------- | ----------: |
> | Mira      |     174.883 |
> | Forge     |     188.191 |
> | Quinn     |     176.218 |
> | **Total** | **539.292** |
>
> Estimativa parcial de **US$ 0,094**. O modelo usado por Mira e Forge apareceu sem preço no `mn_tree_usage`.
>
> Nenhum merge ou push foi realizado.

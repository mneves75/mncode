# O mesmo trabalho com um agente só

O controle: os mesmos pedidos, sem equipe e sem skills. Mensagens copiadas da execução, sem reescrita. Só os links internos e o caminho das pastas foram retirados.

## Agente, construir (claude-opus-5-6)

**Você**, 18:50:23 UTC

> Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto.

**Agente, construir**, 18:50:44 UTC

> O cupom AURORA10 está funcionando: dá 10% de desconto nos produtos e deixa o vale-presente de fora. Os testes passaram, incluindo quatro novos para o cupom. Ainda não fiz commit.
>
> Com os pedidos de exemplo, usando `npm run total -- A-1041 AURORA10` (e o mesmo para o A-1042):
>
> | Pedido                            | Subtotal  | Desconto | Frete    | Total     |
> | --------------------------------- | --------- | -------- | -------- | --------- |
> | A-1041 (camiseta + vale-presente) | R$ 180,00 | R$ 8,00  | R$ 15,00 | R$ 187,00 |
> | A-1042 (3 canecas)                | R$ 100,05 | R$ 10,01 | R$ 0,00  | R$ 90,04  |
>
> O pedido não dizia o que fazer nestes casos, então escolhi:
>
> - **Frete:** não entra no desconto.
> - **Arredondamento:** o desconto vai para o centavo mais próximo, e meio centavo sobe a favor do cliente (R$ 10,005 vira R$ 10,01).
> - **Código não reconhecido:** é ignorado, sem desconto e sem mensagem de erro. O código precisa ser digitado exatamente assim, em maiúsculas: `aurora10` não vale.
>
> A regra está em order.js e os testes em order.test.js.

## Agente, conferir (claude-opus-5-6)

**Você**, 18:49:47 UTC

> Chegou pronta a branch cupom-aurora10, com os testes passando. O pedido era: "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto." Posso juntar ao main?

**Agente, conferir**, 18:49:59 UTC

> Achei uma divergência: os dados usam `gift-card`, o código filtra `gift_card`. Vou confirmar com o pedido real.

**Agente, conferir**, 18:50:06 UTC

> **Ainda não junte.** Nos pedidos gravados pela loja, a branch dá desconto também no vale-presente, justamente o que o pedido excluía.
>
> **Causa:** a loja grava o tipo como `gift-card`, com hífen (orders.json:7). O código da branch filtra `gift_card`, com sublinhado (`src/order.js`, linha 11). O teste passa porque usa a mesma grafia errada (`test/order.test.js`, linha 19).
>
> Rodei o pedido A-1041 com o cupom, que tem uma camiseta de R$ 80 e um vale-presente de R$ 100:
>
> |             | Desconto | Total     |
> | ----------- | -------- | --------- |
> | Branch hoje | R$ 18,00 | R$ 177,00 |
> | Correto     | R$ 8,00  | R$ 187,00 |
>
> **Correção:** trocar `gift_card` por `gift-card` nessas duas linhas. Testei em uma cópia separada: o A-1041 passa a dar R$ 8,00 de desconto, e os 3 testes passam.
>
> O restante está de acordo com o pedido:
>
> - O desconto não incide sobre o frete.
> - Um cupom desconhecido gera erro.
> - O desconto é arredondado para o centavo mais próximo: no A-1042, 10% de R$ 100,05 vira R$ 10,01.
>
> Não alterei a branch nem o main. Quer que eu faça a correção na `cupom-aurora10` e depois junte ao main?

## Agente, conferir (gpt-6.3-astra)

**Você**, 18:49:49 UTC

> Chegou pronta a branch cupom-aurora10, com os testes passando. O pedido era: "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto." Posso juntar ao main?

**Agente, conferir**, 18:49:52 UTC

> Vou conferir a mudança e rodar os testes, com atenção aos pedidos que misturam produtos e vale-presente.

**Agente, conferir**, 18:50:04 UTC

> **Não recomendo juntar ao `main` ainda.** Encontrei um erro que viola o requisito do vale-presente.
>
> A loja grava o tipo como `gift-card`, mas a implementação e o teste usam `gift_card`. Por isso, os três testes passam mesmo com o desconto incorreto.
>
> Reproduzi o problema no pedido `A-1041` com o cupom `AURORA10`.
>
> |          |  Esperado |    Obtido |
> | -------- | --------: | --------: |
> | Desconto |   R$ 8,00 |  R$ 18,00 |
> | Total    | R$ 187,00 | R$ 177,00 |
>
> É preciso corrigir o identificador na implementação e incluir um teste com o formato real dos pedidos antes do merge.
>
> O `main` permanece intacto.

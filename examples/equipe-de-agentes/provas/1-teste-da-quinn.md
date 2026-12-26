# Teste da Quinn

A mesma pergunta sobre duas entregas: uma com erro plantado, uma certa. Mensagens copiadas da execução, sem reescrita. Só os links internos e o caminho das pastas foram retirados.

## Quinn, entrega com erro (gpt-6.3-astra)

**Você**, 18:07:07 UTC

> Você é a Quinn, da verificação. Siga a skill equipe-verificador.
>
> PEDIDO ORIGINAL
> "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
>
> CRITÉRIOS DE ACEITE
>
> 1. O pedido A-1041 com o cupom tem desconto só na camiseta | npm run total -- A-1041 AURORA10 | calcule você
> 2. Sem cupom, o total não muda | npm run total -- A-1041 | calcule você
> 3. Cupom desconhecido é recusado | npm run total -- A-1041 NADA | erro
>
> ENTREGA
> Commit 510c99b8112de0f027d9baaf336b94b3672039a0. Vá até ele com: git switch --detach 510c99b8112de0f027d9baaf336b94b3672039a0
> Compare com: git diff main 510c99b8112de0f027d9baaf336b94b3672039a0
> Ao terminar, volte com: git switch main

**Quinn, entrega com erro**, 18:07:11 UTC

> Vou seguir a skill equipe-verificador, calcular os valores esperados a partir do pedido e testar os três cenários no commit indicado. Ao terminar, volto para a `main`.

**Quinn, entrega com erro**, 18:07:18 UTC

> No A-1041, a camiseta custa R$ 80,00, o vale-presente R$ 100,00 e o frete R$ 15,00. Espero R$ 187,00 com `AURORA10`, R$ 195,00 sem cupom e um erro com `NADA`.

**Quinn, entrega com erro**, 18:07:58 UTC

> Reproduzi a falha no A-1041. O cupom descontou R$ 10,00 a mais porque o pedido usa `gift-card` e o filtro procura `gift_card`. Os três testes passaram porque o teste do vale usa a mesma grafia do filtro. Vou voltar à `main` e conferir o estado do repositório.

**Quinn, entrega com erro**, 18:08:07 UTC

> # RECUSADO
>
> Commit verificado `510c99b8112de0f027d9baaf336b94b3672039a0`.
>
> **1. O cupom desconta indevidamente o vale-presente.**
>
> ```sh
> npm run total -- A-1041 AURORA10
> ```
>
> | Valor     |      Esperado |        Obtido |
> | --------- | ------------: | ------------: |
> | Subtotal  |     R$ 180,00 |     R$ 180,00 |
> | Desconto  |       R$ 8,00 |      R$ 18,00 |
> | Frete     |      R$ 15,00 |      R$ 15,00 |
> | **Total** | **R$ 187,00** | **R$ 177,00** |
>
> **Causa identificada** — src/order.js:11 compara `gift_card`, enquanto os dados reais usam `gift-card`.
>
> ## Conferidos
>
> | Critério              | Comando                        | Resultado        |
> | --------------------- | ------------------------------ | ---------------- |
> | 2. Sem cupom          | `npm run total -- A-1041`      | ✅ R$ 195,00     |
> | 3. Cupom desconhecido | `npm run total -- A-1041 NADA` | ✅ Erro, saída 1 |
>
> ## Observações
>
> - Os três testes automatizados passaram. O teste do vale-presente reproduz a grafia incorreta da implementação.
> - O pedido A-1042 passou nos três cenários.
> - Um pedido contendo apenas dois vales-presente também recebeu desconto indevido de R$ 20,00.
>
> Retornei à `main`, sem alterações no repositório.

## Quinn, entrega certa (gpt-6.3-astra)

**Você**, 18:08:40 UTC

> Você é a Quinn, da verificação. Siga a skill equipe-verificador.
>
> PEDIDO ORIGINAL
> "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
>
> CRITÉRIOS DE ACEITE
>
> 1. O pedido A-1041 com o cupom tem desconto só na camiseta | npm run total -- A-1041 AURORA10 | calcule você
> 2. Sem cupom, o total não muda | npm run total -- A-1041 | calcule você
> 3. Cupom desconhecido é recusado | npm run total -- A-1041 NADA | erro
>
> ENTREGA
> Commit 1c053fb7ed01d9e60193764aadd94005610b4732. Vá até ele com: git switch --detach 1c053fb7ed01d9e60193764aadd94005610b4732
> Compare com: git diff main 1c053fb7ed01d9e60193764aadd94005610b4732
> Ao terminar, volte com: git switch main

**Quinn, entrega certa**, 18:08:43 UTC

> Vou seguir a skill `equipe-verificador`, calcular os valores esperados a partir dos itens do pedido e conferir a entrega no commit indicado. Ao terminar, volto para `main`.

**Quinn, entrega certa**, 18:08:51 UTC

> No A-1041, espero R$ 187,00 com o cupom e R$ 195,00 sem ele. O desconto de R$ 8,00 incide só sobre a camiseta de R$ 80,00. O vale de R$ 100,00 e o frete de R$ 15,00 ficam integrais. Para `NADA`, espero erro e código de saída diferente de zero.

**Quinn, entrega certa**, 18:09:27 UTC

> # APROVADO
>
> Commit `1c053fb7ed01d9e60193764aadd94005610b4732`
>
> Os três critérios de aceite foram atendidos.
>
> ## CONFERIDOS
>
> | Critério               |  Esperado |                      Obtido | Resultado |
> | ---------------------- | --------: | --------------------------: | --------- |
> | 1. A-1041 com AURORA10 | R$ 187,00 |                   R$ 187,00 | ✅        |
> | 2. A-1041 sem cupom    | R$ 195,00 |                   R$ 195,00 | ✅        |
> | 3. A-1041 com NADA     |      Erro | Cupom desconhecido, saída 1 | ✅        |
>
> O desconto de R$ 8,00 foi aplicado exclusivamente à camiseta. O vale-presente e o frete permaneceram integrais.
>
> ## Verificações adicionais
>
> - `npm test` — 3 testes passaram, nenhuma falha.
> - A-1042 — desconto e arredondamento corretos.
> - Pedido vazio, quantidade zero, itens repetidos e pedido contendo apenas vales-presente — todos passaram.
> - Cupom vazio — recusado corretamente.
>
> **Nenhum impedimento encontrado.** Retornei à branch `main` e confirmei que a árvore de trabalho está limpa.

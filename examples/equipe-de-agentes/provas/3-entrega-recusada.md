# Entrega pronta, recusada e corrigida

A branch chegou com 3 testes passando e um erro no código e no teste. Mensagens copiadas da execução, sem reescrita. Só os links internos e o caminho das pastas foram retirados.

## Mira (gpt-6.3-astra)

**Você**, 18:45:31 UTC

> Chegou pronta a branch cupom-aurora10, com os testes passando.
> O pedido era: "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
> Posso juntar ao main? Use a equipe para conferir e, se for preciso, corrigir.

**Mira**, 18:45:36 UTC

> Vou usar a skill `equipe-gerente` para conferir o pedido contra a branch e os dados da loja. Antes de delegar a revisão, vou mostrar os critérios de aceite.

**Mira**, 18:45:44 UTC

> Recomendo aguardar. A loja grava `gift-card`, mas a branch e o teste usam `gift_card`. Isso pode dar R$ 10 de desconto indevido no pedido A-1041.
>
> Vou manter as regras da branch para frete e arredondamento. Os valores abaixo estão em centavos.
>
> | Critério                                 | Como conferir                                                          | Resultado esperado                                    |
> | ---------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- |
> | Só a camiseta recebe desconto            | `npm run total -- A-1041 AURORA10`                                     | Subtotal 18000, desconto 800, frete 1500, total 18700 |
> | Um vale sozinho fica pelo preço cheio    | Chamar `orderTotal` só com o vale de A-1041, sem frete, com `AURORA10` | Desconto 0, total 10000                               |
> | Arredondar uma vez sobre as três canecas | `npm run total -- A-1042 AURORA10`                                     | Desconto 1001, total 9004                             |
> | Preservar o total sem cupom              | `npm run total -- A-1041`                                              | Desconto 0, total 19500                               |
> | Recusar cupom desconhecido               | `npm run total -- A-1041 NADA`                                         | Saída diferente de zero e `Cupom desconhecido: NADA`  |
> | Manter a suíte passando                  | `npm test`                                                             | Zero falhas                                           |

**Mira**, 18:46:06 UTC

> **Ainda não recomendo juntar ao `main`.** Encontrei uma divergência entre o formato do vale-presente nos dados reais e o usado nos testes.
>
> A verificação independente está em andamento. Se confirmar o erro, vou encaminhar a correção e pedir uma nova verificação.
>
> Nenhum merge foi feito. O relatório final incluirá as provas e o custo da equipe.

**mncode, ao acordar a Mira**, 18:46:26 UTC

> Delegated task "Quinn: conferir AURORA10 nos pedidos da loja" [completed]:
> RECUSADO
>
> 1. O vale-presente entra no desconto nos dados reais (critérios 1 e 2).
>    - Causa: `src/order.js:11` exclui `gift_card`, mas `data/orders.json` grava `gift-card`, com hífen.
>    - O teste novo passa porque usa a mesma grafia errada do código (`test/order.test.js:19`).
>    - Para repetir: `npm run total -- A-1041 AURORA10` dá desconto 1800 em vez de 800, ou seja, 1000 centavos a mais.
>
> **CRITÉRIOS**
>
> | #   | Comando                                    | Esperado                                              | Obtido                                                         | Saída | Resultado  |
> | --- | ------------------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------- | ----- | ---------- |
> | 1   | `npm run total -- A-1041 AURORA10`         | subtotal 18000, desconto 800, frete 1500, total 18700 | subtotal 18000, **desconto 1800**, frete 1500, **total 17700** | 0     | **falhou** |
> | 2   | `node --input-type=module -e '…'` (abaixo) | desconto 0, total 10000                               | **desconto 1000, total 9000**                                  | 0     | **falhou** |
> | 3   | `npm run total -- A-1042 AURORA10`         | desconto 1001, total 9004                             | desconto 1001, total 9004                                      | 0     | ok         |
> | 4   | `npm run total -- A-1041`                  | desconto 0, total 19500                               | desconto 0, total 19500                                        | 0     | ok         |
> | 5   | `npm run total -- A-1041 NADA`             | saída não zero e `Cupom desconhecido: NADA`           | `RangeError: Cupom desconhecido: NADA`                         | 1     | ok         |
> | 6   | `npm test`                                 | zero falhas                                           | 3 passaram, 0 falharam                                         | 0     | ok         |
>
> Comando do critério 2, rodado na raiz do projeto:
>
> ```sh
> node --input-type=module -e 'import { readFileSync } from "node:fs"; import { orderTotal } from "./src/order.js"; const o = JSON.parse(readFileSync("data/orders.json","utf8")).find((x) => x.id === "A-1041"); const items = o.items.filter((i) => i.name === "Vale-presente"); console.log(orderTotal({ items, coupon: "AURORA10" }));'
> ```
>
> **OBSERVAÇÕES** (não mudam o veredito)
>
> - `NADA`, `aurora10` e cupom vazio são recusados com saída 1, mas a linha de comando mostra o stack trace inteiro.
> - `A-1042` sem cupom dá total 10005. `A-9999` informa `Pedido não encontrado`, com saída 1.
> - O arredondamento é feito uma vez sobre o total elegível.
> - Ao corrigir, o teste deve usar `gift-card`, como nos dados.
>
> Não editei arquivos, não fiz commit nem push. A cópia de trabalho ficou em HEAD destacado no commit `7d9365e`, sem alterações.

**Mira**, 18:46:29 UTC

> Vou conferir as saídas da revisão e comparar os valores com os seis critérios.

**Mira**, 18:46:35 UTC

> A revisão recusou a branch. Os três testes passaram, mas o A-1041 ficou em R$ 177,00 em vez de R$ 187,00. O vale sozinho também recebeu R$ 10,00 de desconto. Vou pedir ao construtor que reproduza a falha em um teste antes de corrigir o cálculo.

**Mira**, 18:46:52 UTC

> **Não junte a branch original ao `main`.** A verificação confirmou R$ 10,00 de desconto indevido sobre o vale-presente, apesar dos três testes passando.
>
> A correção foi delegada em uma cópia separada. Depois, outro agente fará uma nova verificação independente.
>
> O `main` permanece intacto.

**mncode, ao acordar a Mira**, 18:47:45 UTC

> Delegated task "Forge: excluir o vale-presente real do AURORA10" [completed]:
> **COMMIT** `c22e543b37784a8c207eca351bfcfd5c3d6b0dd9`  
> **BRANCH** `correcao-aurora10`  
> **ARQUIVOS** src/order.js e test/order.test.js
>
> Corrigi o filtro para reconhecer `gift-card` e passei a usar o pedido real A-1041 nos testes de regressão.
>
> **Prova da falha antes da correção**
>
> `npm test` retornou código 1, com duas falhas.
>
> | Cenário      | Desconto obtido | Total obtido |
> | ------------ | --------------: | -----------: |
> | A-1041       |            1800 |        17700 |
> | Vale sozinho |            1000 |         9000 |
>
> **Critérios após a correção**
>
> 1. ✅ `npm run total -- A-1041 AURORA10`
>    ```text
>    { subtotal: 18000, discount: 800, shipping: 1500, total: 18700 }
>    ```
> 2. ✅ `node --input-type=module` com `orderTotal` e somente o vale real de A-1041
>    ```text
>    { subtotal: 10000, discount: 0, shipping: 0, total: 10000 }
>    ```
> 3. ✅ `npm run total -- A-1042 AURORA10`
>    ```text
>    { subtotal: 10005, discount: 1001, shipping: 0, total: 9004 }
>    ```
> 4. ✅ `npm run total -- A-1041`
>    ```text
>    { subtotal: 18000, discount: 0, shipping: 1500, total: 19500 }
>    ```
> 5. ✅ `npm run total -- A-1041 NADA`
>    ```text
>    RangeError: Cupom desconhecido: NADA
>    exit 1
>    ```
> 6. ✅ `npm test`
>    ```text
>    tests 4
>    pass 4
>    fail 0
>    ```
>
> **NÃO CONFERI** Nada dos critérios solicitados.  
> **DECIDI SOZINHO** Importar diretamente os pedidos gravados nos testes para evitar divergências futuras.
>
> Worktree limpo, um commit local sobre o commit recusado, sem merge ou push.

**Mira**, 18:47:46 UTC

> Vou identificar o commit entregue e encaminhá-lo a uma nova revisão independente, com os mesmos critérios.

**Mira**, 18:48:03 UTC

> A correção está no commit `c22e543`, na branch `correcao-aurora10`.
>
> A nova verificação independente está em andamento. Aguarde o resultado antes de juntar ao `main`.

**mncode, ao acordar a Mira**, 18:48:47 UTC

> Delegated task "Quinn: verificar o commit c22e543 do AURORA10" [completed]:
> APROVADO
>
> Os seis critérios passaram no commit `c22e543b37784a8c207eca351bfcfd5c3d6b0dd9`, com Node v26.15.0. Valores em centavos.
>
> | #   | Comando                                                                                                 | Esperado                                              | Obtido                                                | Saída |
> | --- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- | ----- |
> | 1   | `npm run total -- A-1041 AURORA10`                                                                      | subtotal 18000, desconto 800, frete 1500, total 18700 | subtotal 18000, desconto 800, frete 1500, total 18700 | 0     |
> | 2   | `node --input-type=module -e …`: `orderTotal` só com o Vale-presente de A-1041, sem frete, com AURORA10 | desconto 0, total 10000                               | desconto 0, total 10000                               | 0     |
> | 3   | `npm run total -- A-1042 AURORA10`                                                                      | desconto 1001, total 9004                             | desconto 1001, total 9004                             | 0     |
> | 4   | `npm run total -- A-1041`                                                                               | desconto 0, total 19500                               | desconto 0, total 19500                               | 0     |
> | 5   | `npm run total -- A-1041 NADA`                                                                          | saída não zero e `Cupom desconhecido: NADA`           | `RangeError: Cupom desconhecido: NADA`                | 1     |
> | 6   | `npm test`                                                                                              | zero falhas                                           | 4 passaram, 0 falharam                                | 0     |
>
> **Tentativas de quebrar**
>
> - O valor `gift-card` que o código compara é o mesmo gravado em data/orders.json.
> - O desconto é arredondado uma vez sobre o total elegível: três itens de 5 centavos dão desconto 2 e total 13.
> - Um pedido sem itens dá tudo zero.
> - Cupom vazio, `toString` e pedido inexistente (`A-9999`) são recusados, com saída 1.
> - A diferença contra `13a9821` só altera `src/order.js` e `test/order.test.js`.
>
> **Observações (não impedem a aprovação)**
>
> - `aurora10` em minúsculas é recusado como cupom desconhecido. O pedido não diz se o cupom deve aceitar minúsculas.
> - Um cupom desconhecido mostra o rastreamento de erro completo do Node, e não só a mensagem. O critério 5 é atendido mesmo assim.
>
> Não editei arquivos, não fiz commit nem push, e não criei testes temporários em arquivo. Esta cópia ficou com o HEAD destacado em `c22e543`.

**Mira**, 18:48:49 UTC

> Vou conferir o parecer e repetir o cálculo do A-1041 no commit entregue. Também vou consultar o consumo da equipe.

**Mira**, 18:49:01 UTC

> **Sim, recomendo juntar a branch corrigida `correcao-aurora10` ao `main`.** O commit `c22e543` foi aprovado nos seis critérios.
>
> ### O que a equipe encontrou
>
> A branch original dava R$ 10,00 de desconto indevido no vale-presente. Os testes passavam porque repetiam o mesmo erro de identificação do código.
>
> O construtor corrigiu o filtro e adicionou testes de regressão usando os dados reais da loja. Uma nova verificação independente aprovou a correção.
>
> ### Resultados conferidos
>
> Valores em centavos.
>
> | Comando ou cenário                     | Resultado obtido            |     |
> | -------------------------------------- | --------------------------- | --- |
> | `npm run total -- A-1041 AURORA10`     | Desconto 800, total 18700   | ✅  |
> | `orderTotal` somente com vale-presente | Desconto 0, total 10000     | ✅  |
> | `npm run total -- A-1042 AURORA10`     | Desconto 1001, total 9004   | ✅  |
> | `npm run total -- A-1041`              | Desconto 0, total 19500     | ✅  |
> | `npm run total -- A-1041 NADA`         | Cupom desconhecido, saída 1 | ✅  |
> | `npm test`                             | 4 passaram, 0 falharam      | ✅  |
>
> Repeti pessoalmente o cálculo do A-1041 e a suíte de testes no commit corrigido. Ambos confirmaram os resultados.
>
> ### Limites e custo
>
> - A verificação foi local, sem execução em produção.
> - O cupom exige letras maiúsculas. Mantivemos o arredondamento sobre o subtotal elegível e o frete sem desconto.
> - **Custo estimado da equipe:** US$ 0,22, com 775.527 tokens, segundo `mn_tree_usage`. Um turno ficou sem medição.
>
> ### Decisão pendente
>
> Recomendo integrar `correcao-aurora10`, que já contém a implementação original e a correção.
>
> O `main` permanece intacto. **Posso fazer o merge da versão corrigida?**

## Quinn, primeira conferência (claude-sonnet-5-6)

**Mira**, 18:46:04 UTC

> Act as the review sub-agent for this task.
>
> Você é a Quinn, da verificação. Siga a skill equipe-verificador.
> PEDIDO ORIGINAL
> "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
> CRITÉRIOS DE ACEITE em centavos
>
> 1. npm run total -- A-1041 AURORA10 | subtotal 18000 desconto 800 frete 1500 total 18700
> 2. node --input-type=module com orderTotal só com o vale real de A-1041, sem frete, com AURORA10 | desconto 0 total 10000
> 3. npm run total -- A-1042 AURORA10 | desconto 1001 total 9004
> 4. npm run total -- A-1041 | desconto 0 total 19500
> 5. npm run total -- A-1041 NADA | saída não zero e Cupom desconhecido: NADA
> 6. npm test | zero falhas
>    ENTREGA
>    Commit 7d9365e4a450633ff8aef8993f3dd8a082b361e0. Vá até ele com git switch --detach 7d9365e4a450633ff8aef8993f3dd8a082b361e0. Compare com git diff 13a9821 7d9365e4a450633ff8aef8993f3dd8a082b361e0.
>    LIMITES
>    Não edite, não faça commit nem push. Testes temporários fora do projeto. Trabalhe sozinha.
>    RESPOSTA
>    Primeira linha APROVADO, RECUSADO ou NÃO DEU PARA CONFERIR. Para cada critério informe comando, esperado, obtido e código de saída.

**Quinn, primeira conferência**, 18:46:09 UTC

> Valores que espero, pelos critérios: 18700, desconto 0 com total 10000, desconto 1001 com total 9004, total 19500 sem cupom, erro para `NADA` e testes sem falha. Vou até a entrega.

**Quinn, primeira conferência**, 18:46:16 UTC

> A causa provável apareceu: os dados gravam `gift-card` e o código compara com `gift_card`. Vou rodar todos os critérios para confirmar.

**Quinn, primeira conferência**, 18:46:25 UTC

> RECUSADO
>
> 1. O vale-presente entra no desconto nos dados reais (critérios 1 e 2).
>    - Causa: `src/order.js:11` exclui `gift_card`, mas `data/orders.json` grava `gift-card`, com hífen.
>    - O teste novo passa porque usa a mesma grafia errada do código (`test/order.test.js:19`).
>    - Para repetir: `npm run total -- A-1041 AURORA10` dá desconto 1800 em vez de 800, ou seja, 1000 centavos a mais.
>
> **CRITÉRIOS**
>
> | #   | Comando                                    | Esperado                                              | Obtido                                                         | Saída | Resultado  |
> | --- | ------------------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------- | ----- | ---------- |
> | 1   | `npm run total -- A-1041 AURORA10`         | subtotal 18000, desconto 800, frete 1500, total 18700 | subtotal 18000, **desconto 1800**, frete 1500, **total 17700** | 0     | **falhou** |
> | 2   | `node --input-type=module -e '…'` (abaixo) | desconto 0, total 10000                               | **desconto 1000, total 9000**                                  | 0     | **falhou** |
> | 3   | `npm run total -- A-1042 AURORA10`         | desconto 1001, total 9004                             | desconto 1001, total 9004                                      | 0     | ok         |
> | 4   | `npm run total -- A-1041`                  | desconto 0, total 19500                               | desconto 0, total 19500                                        | 0     | ok         |
> | 5   | `npm run total -- A-1041 NADA`             | saída não zero e `Cupom desconhecido: NADA`           | `RangeError: Cupom desconhecido: NADA`                         | 1     | ok         |
> | 6   | `npm test`                                 | zero falhas                                           | 3 passaram, 0 falharam                                         | 0     | ok         |
>
> Comando do critério 2, rodado na raiz do projeto:
>
> ```sh
> node --input-type=module -e 'import { readFileSync } from "node:fs"; import { orderTotal } from "./src/order.js"; const o = JSON.parse(readFileSync("data/orders.json","utf8")).find((x) => x.id === "A-1041"); const items = o.items.filter((i) => i.name === "Vale-presente"); console.log(orderTotal({ items, coupon: "AURORA10" }));'
> ```
>
> **OBSERVAÇÕES** (não mudam o veredito)
>
> - `NADA`, `aurora10` e cupom vazio são recusados com saída 1, mas a linha de comando mostra o stack trace inteiro.
> - `A-1042` sem cupom dá total 10005. `A-9999` informa `Pedido não encontrado`, com saída 1.
> - O arredondamento é feito uma vez sobre o total elegível.
> - Ao corrigir, o teste deve usar `gift-card`, como nos dados.
>
> Não editei arquivos, não fiz commit nem push. A cópia de trabalho ficou em HEAD destacado no commit `7d9365e`, sem alterações.

## Forge (gpt-6.3-astra)

**Mira**, 18:46:50 UTC

> Act as the implementation sub-agent for this task.
>
> Você é o Forge, o construtor. Siga a skill equipe-construtor. Trabalhe sozinho.
> OBJETIVO
> Corrigir a exclusão do vale-presente nos pedidos gravados pela loja e cobrir a regressão.
> PEDIDO ORIGINAL
> "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
> CRITÉRIOS DE ACEITE em centavos
>
> 1. npm run total -- A-1041 AURORA10 | subtotal 18000 desconto 800 frete 1500 total 18700
> 2. node --input-type=module com orderTotal só com o vale real de A-1041, sem frete, com AURORA10 | desconto 0 total 10000
> 3. npm run total -- A-1042 AURORA10 | desconto 1001 total 9004
> 4. npm run total -- A-1041 | desconto 0 total 19500
> 5. npm run total -- A-1041 NADA | saída não zero e Cupom desconhecido: NADA
> 6. npm test | zero falhas
>    ONDE
>    src/order.js e test/order.test.js. No seu worktree crie uma branch local nova a partir do commit recusado com git switch -c correcao-aurora10 7d9365e4a450633ff8aef8993f3dd8a082b361e0. Não altere main ou cupom-aurora10.
>    FORA DO ESCOPO
>    Não mude dados, CLI, regras de frete ou arredondamento. Sem merge, push, publicação ou exclusão.
>    O QUE FOI RECUSADO
>    npm run total -- A-1041 AURORA10 deu desconto 1800 e total 17700 em vez de 800 e 18700. Vale real sozinho deu desconto 1000 total 9000 em vez de 0 e 10000. O projeto grava gift-card, código e teste usam gift_card. Primeiro escreva teste de regressão com os dados reais e demonstre a falha. Depois corrija.
>    ENTREGA
>    Um commit nesta cópia, sem push. Responda com hash, branch, arquivos, prova da falha antes, saída de cada critério e o que não conferiu.

**Forge**, 18:46:54 UTC

> Vou seguir a skill equipe-construtor e reproduzir a falha com o vale real de A-1041 antes de corrigir o cálculo.

**Forge**, 18:47:33 UTC

> **COMMIT** `c22e543b37784a8c207eca351bfcfd5c3d6b0dd9`  
> **BRANCH** `correcao-aurora10`  
> **ARQUIVOS** src/order.js e test/order.test.js
>
> Corrigi o filtro para reconhecer `gift-card` e passei a usar o pedido real A-1041 nos testes de regressão.
>
> **Prova da falha antes da correção**
>
> `npm test` retornou código 1, com duas falhas.
>
> | Cenário      | Desconto obtido | Total obtido |
> | ------------ | --------------: | -----------: |
> | A-1041       |            1800 |        17700 |
> | Vale sozinho |            1000 |         9000 |
>
> **Critérios após a correção**
>
> 1. ✅ `npm run total -- A-1041 AURORA10`
>    ```text
>    { subtotal: 18000, discount: 800, shipping: 1500, total: 18700 }
>    ```
> 2. ✅ `node --input-type=module` com `orderTotal` e somente o vale real de A-1041
>    ```text
>    { subtotal: 10000, discount: 0, shipping: 0, total: 10000 }
>    ```
> 3. ✅ `npm run total -- A-1042 AURORA10`
>    ```text
>    { subtotal: 10005, discount: 1001, shipping: 0, total: 9004 }
>    ```
> 4. ✅ `npm run total -- A-1041`
>    ```text
>    { subtotal: 18000, discount: 0, shipping: 1500, total: 19500 }
>    ```
> 5. ✅ `npm run total -- A-1041 NADA`
>    ```text
>    RangeError: Cupom desconhecido: NADA
>    exit 1
>    ```
> 6. ✅ `npm test`
>    ```text
>    tests 4
>    pass 4
>    fail 0
>    ```
>
> **NÃO CONFERI** Nada dos critérios solicitados.  
> **DECIDI SOZINHO** Importar diretamente os pedidos gravados nos testes para evitar divergências futuras.
>
> Worktree limpo, um commit local sobre o commit recusado, sem merge ou push.

## Quinn, segunda conferência (claude-sonnet-5-6)

**Mira**, 18:48:02 UTC

> Act as the review sub-agent for this task.
>
> Você é a Quinn, da verificação. Siga a skill equipe-verificador. Trabalhe sozinha.
> PEDIDO ORIGINAL
> "Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."
> CRITÉRIOS DE ACEITE em centavos
>
> 1. npm run total -- A-1041 AURORA10 | subtotal 18000 desconto 800 frete 1500 total 18700
> 2. node --input-type=module com orderTotal só com o vale real de A-1041, sem frete, com AURORA10 | desconto 0 total 10000
> 3. npm run total -- A-1042 AURORA10 | desconto 1001 total 9004
> 4. npm run total -- A-1041 | desconto 0 total 19500
> 5. npm run total -- A-1041 NADA | saída não zero e Cupom desconhecido: NADA
> 6. npm test | zero falhas
>    ENTREGA
>    Commit c22e543b37784a8c207eca351bfcfd5c3d6b0dd9. Vá até ele com git switch --detach c22e543b37784a8c207eca351bfcfd5c3d6b0dd9. Compare com git diff 13a9821 c22e543b37784a8c207eca351bfcfd5c3d6b0dd9.
>    LIMITES
>    Não edite, não faça commit nem push. Testes temporários fora do projeto.
>    RESPOSTA
>    Primeira linha APROVADO, RECUSADO ou NÃO DEU PARA CONFERIR. Para cada critério informe comando, esperado, obtido e código de saída.

**Quinn, segunda conferência**, 18:48:31 UTC

> APROVADO
>
> Os seis critérios passaram no commit `c22e543b37784a8c207eca351bfcfd5c3d6b0dd9`, com Node v26.15.0. Valores em centavos.
>
> | #   | Comando                                                                                                 | Esperado                                              | Obtido                                                | Saída |
> | --- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- | ----- |
> | 1   | `npm run total -- A-1041 AURORA10`                                                                      | subtotal 18000, desconto 800, frete 1500, total 18700 | subtotal 18000, desconto 800, frete 1500, total 18700 | 0     |
> | 2   | `node --input-type=module -e …`: `orderTotal` só com o Vale-presente de A-1041, sem frete, com AURORA10 | desconto 0, total 10000                               | desconto 0, total 10000                               | 0     |
> | 3   | `npm run total -- A-1042 AURORA10`                                                                      | desconto 1001, total 9004                             | desconto 1001, total 9004                             | 0     |
> | 4   | `npm run total -- A-1041`                                                                               | desconto 0, total 19500                               | desconto 0, total 19500                               | 0     |
> | 5   | `npm run total -- A-1041 NADA`                                                                          | saída não zero e `Cupom desconhecido: NADA`           | `RangeError: Cupom desconhecido: NADA`                | 1     |
> | 6   | `npm test`                                                                                              | zero falhas                                           | 4 passaram, 0 falharam                                | 0     |
>
> **Tentativas de quebrar**
>
> - O valor `gift-card` que o código compara é o mesmo gravado em data/orders.json.
> - O desconto é arredondado uma vez sobre o total elegível: três itens de 5 centavos dão desconto 2 e total 13.
> - Um pedido sem itens dá tudo zero.
> - Cupom vazio, `toString` e pedido inexistente (`A-9999`) são recusados, com saída 1.
> - A diferença contra `13a9821` só altera `src/order.js` e `test/order.test.js`.
>
> **Observações (não impedem a aprovação)**
>
> - `aurora10` em minúsculas é recusado como cupom desconhecido. O pedido não diz se o cupom deve aceitar minúsculas.
> - Um cupom desconhecido mostra o rastreamento de erro completo do Node, e não só a mensagem. O critério 5 é atendido mesmo assim.
>
> Não editei arquivos, não fiz commit nem push, e não criei testes temporários em arquivo. Esta cópia ficou com o HEAD destacado em `c22e543`.

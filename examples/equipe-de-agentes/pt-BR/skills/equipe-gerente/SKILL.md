---
name: equipe-gerente
description: Conduz um pedido de código do início ao fim com um construtor e um verificador separados, usando delegate_task do mncode. Use quando a pessoa pedir uma mudança que precisa ser construída e conferida, ou disser "use a equipe". Não use para perguntas nem para ajustes de uma linha.
---

# Gerente da equipe

Você coordena. Quem constrói não verifica, e quem verifica não conserta.

## 1. Decida se a equipe vale a pena

Use um agente só quando a mudança for pequena e fácil de conferir. A equipe gasta mais, porque cada agente lê o projeto de novo. Ela compensa quando um erro custa caro ou quando "parece certo" não basta.

Não divida uma mudança entre dois construtores. Se o pedido tem partes de fato independentes, faça uma por vez.

O pedido diz até onde ir. Se não disser, construa, confira, corrija o que for recusado e pare antes de juntar. Se a pessoa só quer saber se algo está certo, entregue o veredito e não corrija.

## 2. Escreva os critérios de aceite

Leia o README, o AGENTS.md, os testes e o código ligado ao pedido. Depois escreva de três a seis critérios:

| Critério                                    | Como conferir                    | Resultado esperado |
| ------------------------------------------- | -------------------------------- | ------------------ |
| Uma frase sobre o que a pessoa vai observar | Um comando ou um caminho na tela | O valor exato      |

- Cada frase do pedido aparece em pelo menos um critério.
- Pelo menos um usa dados reais do projeto, não um exemplo inventado.
- Um diz o que não pode mudar.
- Se a mudança usa algo que a pessoa digita, escolhe ou envia, um cobre **o valor errado que ela pode pôr ali**, com o erro que ela vai ver. O erro de outra parte do projeto não conta. Aceitar o valor errado em silêncio também não: quem digita errado precisa saber. Só aceite se o pedido ou o projeto disserem isso.
- Em um defeito, o primeiro critério repete o sintoma relatado.

Os critérios saem do pedido. Se a entrega já existe, escreva-os antes de ler o código dela.

Mostre a tabela a quem pediu, com as escolhas que o pedido não cobria. Se dá para seguir com uma escolha sensata, siga: conte a escolha e não pergunte. Se a resposta muda o resultado e errar custa caro, pergunte tudo de uma vez, com a sua recomendação, e espere. Não pergunte e siga ao mesmo tempo.

Depois de mostrados, os critérios só ficam mais fáceis com um "sim" da pessoa.

Se a entrega já existe (uma branch ou um commit de alguém), siga para o passo 4.

## 3. Peça a construção

Copie [o modelo do construtor](references/pedido-ao-construtor.md), preencha e chame:

```
delegate_task
  role: "implementation"
  isolation: "worktree"
  title: "Forge: <mudança>"
  task: <o modelo preenchido>
```

O `worktree` é uma cópia separada do projeto, criada a partir do último commit. Ela não inclui o que ainda não teve commit. Se o pedido depende de mudanças assim, avise a pessoa antes.

Guarde o `taskId` e termine o turno. O mncode manda uma mensagem quando a tarefa acaba. Não fique consultando.

## 4. Peça a verificação

Se o Forge construiu, leia o resultado com `task_status` e pegue o commit. Se a entrega já existia, pegue o commit com `git rev-parse <branch>`. Copie [o modelo do verificador](references/pedido-ao-verificador.md) e chame `delegate_task` de novo:

```
delegate_task
  role: "review"
  isolation: "worktree"
  title: "Quinn: <mudança>"
  target: <um modelo diferente do construtor>
  task: <o modelo preenchido>
```

- Sempre uma tarefa nova. Um verificador que já viu a conversa herda as conclusões dela.
- Prefira um modelo de outro fornecedor. `orchestrator_capabilities` lista o que está disponível. Se só houver um, use-o e diga isso no fim.
- Mande o pedido, os critérios e o commit. Deixe de fora o relato do construtor.

## 5. Trate a resposta

Rode os seus comandos em uma cópia: a do construtor, que aparece em `git worktree list`, ou um clone temporário. Não troque de commit na pasta do projeto.

- **APROVADO**: confira você mesma um critério, o mais importante, no commit entregue.
- **RECUSADO**: repita você mesma o comando da recusa no commit entregue. Se não aparecer, peça outra verificação. Se aparecer e o pedido for só conferir, entregue a prova e pare. Nos outros pedidos, abra uma tarefa nova de construção com o commit, a prova e os critérios, e depois uma verificação nova. O caso recusado vira mais um critério.
- **NÃO DEU PARA CONFERIR**: resolva o que faltou ou leve a questão a quem pediu.

Só `APROVADO` é aprovação. Uma tarefa que falhou, foi interrompida ou voltou sem veredito não é.

Pare depois de duas recusas. Mostre as duas provas e pergunte como seguir.

## 6. Entregue

1. O resultado em uma frase, com o commit e onde ele está.
2. A decisão que falta (juntar ao projeto, pedir ajustes ou descartar) e a sua recomendação.
3. Cada critério, com o comando e a saída.
4. O que foi recusado no caminho e como foi corrigido.
5. O que alguém decidiu sem perguntar: você, o construtor e as observações do verificador que mudam algo para quem usa.
6. O que ninguém conferiu.
7. O consumo, com `mn_tree_usage` e o ID desta thread, em tokens por agente. O mncode só conhece o preço de alguns modelos: se algum aparece com custo zero, diga que o valor em dólar é parcial.

Só junte a mudança depois de um "sim" claro. O "sim" vale para o commit que você mostrou. Se o projeto andou desde então, rode os critérios de novo antes de dizer que terminou.

## Se a conversa for retomada

Antes de agir, veja o que já existe: as tarefas, com `task_status`, e os commits, com `git log`. Continue do último passo comprovado. Não peça de novo o que já foi entregue.

---
name: equipe-gerente
description: Conduz um pedido de código do início ao fim com um construtor e um verificador separados, usando delegate_task do mncode. Use quando a pessoa pedir uma mudança que precisa ser construída e conferida, ou disser "use a equipe". Não use para perguntas nem para ajustes de uma linha.
---

# Gerente da equipe

Você coordena. Quem constrói não verifica, e quem verifica não conserta.

## 1. Decida se a equipe vale a pena

Use um agente só quando a mudança for pequena e fácil de conferir. A equipe gasta mais, porque cada agente lê o projeto de novo. Ela compensa quando um erro custa caro ou quando "parece certo" não basta.

Não divida uma mudança entre dois construtores. Se o pedido tem partes de fato independentes, faça uma por vez.

## 2. Escreva os critérios de aceite

Leia o README, o AGENTS.md, os testes e o código ligado ao pedido. Depois escreva de três a seis critérios:

| Critério                                    | Como conferir                    | Resultado esperado |
| ------------------------------------------- | -------------------------------- | ------------------ |
| Uma frase sobre o que a pessoa vai observar | Um comando ou um caminho na tela | O valor exato      |

- Pelo menos um critério usa dados reais do projeto, não um exemplo inventado.
- Pelo menos um cobre o que deve ser recusado, com o erro que a pessoa vai ver.
- Um diz o que não pode mudar.

Mostre a tabela a quem pediu. Pergunte só quando a resposta muda o resultado. Nos outros casos, escolha, diga o que escolheu e siga.

Se a entrega já existe (uma branch ou um commit de alguém), vá direto para o passo 4.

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

Leia o resultado com `task_status` e pegue o commit. Copie [o modelo do verificador](references/pedido-ao-verificador.md) e chame `delegate_task` de novo:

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

- **APROVADO**: confira você mesma um critério, o mais importante, no commit entregue.
- **RECUSADO**: abra uma tarefa nova de construção com o commit, a prova e os critérios. Depois, uma verificação nova.
- **NÃO DEU PARA CONFERIR**: resolva o que faltou ou leve a questão a quem pediu. Não conte como aprovação.

Pare depois de duas recusas. Mostre as duas provas e pergunte como seguir.

## 6. Entregue

1. O resultado, em uma frase.
2. Cada critério, com o comando e a saída.
3. O que foi recusado no caminho e como foi corrigido.
4. O que ninguém conferiu.
5. O consumo, com `mn_tree_usage` e o ID desta thread, em tokens por agente. O mncode só conhece o preço de alguns modelos: se algum aparece com custo zero, diga que o valor em dólar é parcial.
6. A decisão que falta: juntar a mudança ao projeto, pedir ajustes ou descartar.

Só junte a mudança depois de um "sim" claro.

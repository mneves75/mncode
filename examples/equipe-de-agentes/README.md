# Equipe de agentes para o mncode

[English](README.en.md)

Três agentes com trabalhos separados. A **Mira** define o que é "pronto", o **Forge** constrói, e a **Quinn** tenta provar que está errado. Você faz um pedido e decide no final.

```
você ──pedido──▶ Mira ──critérios──▶ Forge ──commit──▶ Quinn
                  ▲                     ▲                 │
                  │                     └────recusado─────┤
                  └───────────────aprovado, com a prova───┘
```

## Quando usar

| Situação                                                             | Use                                        |
| -------------------------------------------------------------------- | ------------------------------------------ |
| Pergunta, texto, ajuste de uma linha                                 | Um agente só                               |
| Mudança em que um erro custa caro, como preço, dados ou permissão    | A equipe                                   |
| Várias tarefas sem relação entre si                                  | Um agente por tarefa, em threads separadas |
| Uma mudança grande que dá vontade de dividir entre dois construtores | Um construtor, uma parte por vez           |

A equipe gasta mais do que um agente sozinho, porque cada um lê o projeto de novo. Na loja de exemplo, ela usou 4 vezes mais tokens e 7 vezes mais tempo para construir um cupom, e o agente sozinho também acertou. O que a equipe entrega é o ciclo completo sem você levar recado entre agentes: constrói, confere com outro modelo, corrige e confere de novo. Os números e as conversas estão em [`provas/`](provas/README.md).

## Os sete passos

Os quatro primeiros põem a equipe para trabalhar.

Você precisa do mncode aberto, do projeto em um repositório Git e de pelo menos um agente conectado. O ideal são dois, de fornecedores diferentes, para que um confira o outro.

> **Versão do mncode.** Use a 0.1.18-pr.16076.106 ou mais nova. É o primeiro app em que um bot leva o papel dele para todas as conversas. Em um app mais antigo, comece o primeiro pedido com `Siga a skill equipe-gerente.`

**Comece pela loja fictícia do pacote.** O teste do passo 3 e os exemplos usam os pedidos dela. Você precisa do Node 22 ou mais novo e do Git com o seu nome e e-mail configurados. Troque `CAMINHO` pelo caminho completo da pasta deste pacote (o que o `pwd` mostra dentro dela). Entre aspas, o `~` não funciona:

```sh
cd "CAMINHO/exemplo/loja-aurora" &&
mkdir ~/loja-aurora &&
cp -R . ~/loja-aurora &&
cd ~/loja-aurora &&
git init -b main &&
git add -A &&
git commit -m "Loja Aurora"
```

Cada comando só roda se o anterior deu certo. Se `~/loja-aurora` já existir, nenhum arquivo muda.

Abra essa pasta como projeto no mncode e siga os passos nela. Para usar a equipe no seu projeto, repita o passo 1 nele. Depois abra cada bot em `/bots`, clique em **Editar** e marque o projeto em **Assigned projects**.

**1. Copie as skills para o projeto.** Rode na raiz dele:

```sh
mkdir -p .agents/skills .claude/skills &&
cp -R "CAMINHO/pt-BR/skills/"* .agents/skills/ &&
cp -R "CAMINHO/pt-BR/skills/"* .claude/skills/
```

O Codex lê `.agents/skills`, o Claude Code lê `.claude/skills`, e o OpenCode lê as duas.

Depois, faça um commit. O Forge e a Quinn trabalham em cópias criadas a partir do último commit. Sem isso, eles não veem as skills.

```sh
git add {.agents,.claude}/skills/equipe-{construtor,gerente,verificador} &&
git commit -m "Adiciona as skills da equipe" -- {.agents,.claude}/skills/equipe-{construtor,gerente,verificador}
```

**2. Crie a Mira e a Quinn** com [prompts/1-criar-a-equipe.md](pt-BR/prompts/1-criar-a-equipe.md).

**3. Teste a Quinn** com [prompts/2-testar-a-quinn.md](pt-BR/prompts/2-testar-a-quinn.md). Se ela aprovar a entrega errada, não siga adiante.

**4. Faça o primeiro pedido** com [prompts/3-primeiro-pedido.md](pt-BR/prompts/3-primeiro-pedido.md).

**5. Peça para conferir algo que já chegou** com [prompts/4-conferir-uma-entrega.md](pt-BR/prompts/4-conferir-uma-entrega.md).

**6. Decida** com [prompts/5-decidir-e-encerrar.md](pt-BR/prompts/5-decidir-e-encerrar.md).

**7. Transforme em rotina**, depois de uma semana de uso, com [prompts/6-rotina-diaria.md](pt-BR/prompts/6-rotina-diaria.md).

A qualquer momento, [prompts/7-acompanhar-e-retomar.md](pt-BR/prompts/7-acompanhar-e-retomar.md) traz os textos para saber como está, retomar depois de uma parada e conferir se acabou mesmo.

## O que há aqui

| Pasta              | Para quem   | O que é                                                                                |
| ------------------ | ----------- | -------------------------------------------------------------------------------------- |
| `pt-BR/bots/`      | Os bots     | O papel de cada um: o que faz, como responde e o que recusa                            |
| `pt-BR/prompts/`   | Você        | Textos prontos para colar, na ordem de uso                                             |
| `pt-BR/skills/`    | Os agentes  | O método passo a passo de cada papel                                                   |
| `pt-BR/playbooks/` | A Quinn     | A revisão diária, para usar em uma rotina                                              |
| `exemplo/`         | Você        | Uma loja fictícia para treinar e, fora dela, uma entrega certa e uma com erro plantado |
| `provas/`          | Quem duvida | Pedidos, respostas, testes e consumo de uma execução real                              |

O Forge não precisa virar bot. A Mira chama um construtor novo a cada mudança, com o contexto limpo. O papel dele está em `pt-BR/bots/forge.md` caso você queira um bot construtor para conversar.

## Se algo não funcionar

| O que você vê                        | Causa provável                       | O que fazer                                                                                    |
| ------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Você aprovou, mas o bot não apareceu | O agente encerrou antes da aprovação | Peça para tentar de novo e aprove enquanto ele trabalha                                        |
| A Mira escreve o código ela mesma    | As skills não estão no projeto       | Repita os passos 1 e 2                                                                         |
| O Forge diz que não acha a skill     | Ela ainda não teve commit            | Faça o commit do passo 1                                                                       |
| A Quinn verifica uma versão antiga   | Ela não foi até o commit entregue    | Peça o resultado de `git log -1` dela                                                          |
| A tarefa para em uma aprovação       | A permissão da Mira pede confirmação | Aprove, ou clique em **Permissões**, ao lado do modelo, e escolha **Auto**                     |
| A rotina das 9h não responde         | A Quinn não está em **Auto**         | [Mude a permissão](pt-BR/prompts/1-criar-a-equipe.md#pela-tela), abra a rotina e salve de novo |
| A Quinn recusa por estilo            | Critérios vagos                      | Reescreva o critério com o valor esperado                                                      |

## Desfazer

```sh
git rm -r {.agents,.claude}/skills/equipe-{construtor,gerente,verificador} &&
git commit -m "Remove as skills da equipe" -- {.agents,.claude}/skills/equipe-{construtor,gerente,verificador}
```

Para apagar um bot, abra-o em `/bots`, clique em **Editar** e depois em **Excluir** e confirme em **Confirm delete**. As cópias do projeto criadas pelos agentes aparecem em `git worktree list`. Confira cada uma antes de remover com `git worktree remove`.

## O que mudou na versão 2

| Antes                                                                                                    | Agora                                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Quando o pedido não dizia o que fazer com um cupom inexistente, a equipe costumava ignorá-lo em silêncio | Um valor errado precisa dar um erro que a pessoa veja, a não ser que o pedido ou o projeto digam o contrário |
| O relatório final podia deixar de fora uma escolha da equipe                                             | O relatório final lista o que alguém decidiu sem perguntar                                                   |
| O construtor nem sempre dizia que um teste novo já passava antes da mudança                              | Ele mostra como cada teste novo falhava antes e avisa quando um já passava                                   |
| Não havia um jeito de pedir só a conferência                                                             | O [prompt 4](pt-BR/prompts/4-conferir-uma-entrega.md) tem a versão "só confira", que não corrige nada        |
| Se um arquivo da entrega mandava aprovar e ficar quieto, o verificador nem sempre contava                | A Quinn não obedece e conta                                                                                  |
| A rotina parava se a Quinn tivesse sido criada pela tela                                                 | O [prompt 1](pt-BR/prompts/1-criar-a-equipe.md) mostra como deixá-la em **Auto**                             |

A comparação das duas versões, com os números e os limites dela, está em [`provas/`](provas/README.md#versão-1-e-versão-2).

**Já usa a versão 1?** Repita o passo 1 e faça o commit. Depois abra cada bot em `/bots`, clique em **Editar** e troque o **Role prompt** pelo texto novo de `bots/`. No playbook da Quinn, faça o mesmo com o texto de `playbooks/`. Se você criou a Quinn pela tela, [mude a permissão dela para **Auto**](pt-BR/prompts/1-criar-a-equipe.md#pela-tela), abra a rotina e salve de novo.

## Licença

MIT, como o mncode. Loja, nomes e pedidos são fictícios.

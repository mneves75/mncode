# 1. Criar a equipe

São dois bots: a Mira, com quem você conversa, e a Quinn, para a revisão diária. O Forge não precisa virar bot, porque a Mira chama um construtor novo a cada mudança.

## Por prompt

É o jeito recomendado, porque já cria os dois bots com a permissão **Auto**. A rotina diária da Quinn depende disso.

Abra uma thread normal do projeto em **Acesso total**, porque o mncode só deixa uma thread assim mexer nos bots. Mesmo nela, cada mudança espera a sua aprovação. Cole:

```
Crie dois bots no mncode com o pacote em <CAMINHO>/pt-BR.

1. Leia bots/mira.md e bots/quinn.md inteiros.
2. Mostre em uma tabela o que vai criar: nome, handle, projeto e permissão. Espere o meu "sim".
3. Chame bot_create uma vez para cada bot, com o texto exato do arquivo como rolePrompt.
   Handles "mira" e "quinn", defaultRuntimeMode "auto", assignedProjectIds só com este
   projeto e, depois do meu "sim", approvedByUser true.
4. O mncode vai segurar cada criação até eu aprovar. Avise que está esperando por mim e
   NÃO encerre o turno: confira com bot_list a cada 20 segundos, por até 10 minutos.
   Não chame bot_create de novo para o mesmo bot.
5. Quando os dois aparecerem em bot_list, diga o que ficou salvo.
```

Depois do seu "sim", aprove cada bot **enquanto o agente ainda está trabalhando**:

1. Abra **Configurações → Controle → Caixa de entrada**. A lista não se atualiza sozinha: se estiver vazia, clique em **Atualizar**.
2. Clique em **Revisar solicitação** e confira o nome, o projeto e a permissão. O papel aparece cortado ali. Para ler inteiro, abra o bot depois e clique em **Editar**.
3. Clique em **Aprovar e executar**. Repita para o segundo bot.

Se o agente já tiver encerrado, a aprovação falha e nenhum bot é criado. Peça a ele para tentar de novo e aprove em seguida.

## Pela tela

Não precisa de aprovação. Clique no robô no rodapé da barra lateral (**Switch to Bot Mode**) e em **New Bot**. Parte dessa tela ainda está em inglês. Preencha assim, uma vez para cada um:

| Campo                    | Mira                            | Quinn                            |
| ------------------------ | ------------------------------- | -------------------------------- |
| **Nome**                 | `Mira`                          | `Quinn`                          |
| **Handle**               | `mira`                          | `quinn`                          |
| **Role prompt**          | o texto de `pt-BR/bots/mira.md` | o texto de `pt-BR/bots/quinn.md` |
| **Default runtime mode** | **Approval required**           | **Approval required**            |
| **Assigned projects**    | o seu projeto                   | o seu projeto                    |

Clique em **Create Bot**. A conversa principal do bot abre em seguida. Na da Mira, clique em **Permissões**, ao lado do modelo na caixa de mensagem, e escolha **Auto**. Em uma janela estreita, a permissão fica no botão de mais controles.

Isso muda só aquela conversa. A tela não oferece **Auto** como padrão do bot, e sem ele a rotina da Quinn para na primeira aprovação. Para mudar o padrão, cole em uma thread normal do projeto, em **Acesso total**:

```
Mude a permissão padrão do bot "quinn" para "auto". Eu aprovo esta mudança.

1. Chame bot_update uma vez, com defaultRuntimeMode "auto" e approvedByUser true.
2. O mncode vai segurar a mudança até eu aprovar na tela. Avise que está esperando por mim e
   NÃO encerre o turno: confira com bot_list a cada 20 segundos, por até 10 minutos.
   Não chame bot_update de novo.
3. Quando mudar, diga o que ficou salvo.
```

Aprove na caixa de entrada, como acima, enquanto o agente trabalha.

## Por que Auto

Quem a Mira chama nunca recebe uma permissão maior que a dela. Em **Supervisionado** (**Approval required** na tela dos bots), você aprovaria cada comando do construtor e do verificador. Em **Acesso total** (**Full access**), ninguém pergunta nada. Em **Auto**, o próprio fornecedor aprova o rotineiro e pergunta sobre o arriscado. Testamos com o Claude e o Codex. Outros fornecedores podem continuar perguntando: confira antes de agendar a rotina.

**Inherit environment default**, a opção que já vem marcada na tela, hoje significa **Acesso total**.

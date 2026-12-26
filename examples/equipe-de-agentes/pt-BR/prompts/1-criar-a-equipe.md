# 1. Criar a equipe

São dois bots: a Mira, com quem você conversa, e a Quinn, para a revisão diária. O Forge não precisa virar bot, porque a Mira chama um construtor novo a cada mudança.

## Por prompt

É o único jeito que já cria os bots com a permissão **Automático**. Cole em uma thread normal do projeto:

```
Crie dois bots no mncode com o pacote em <CAMINHO>/pt-BR.

1. Leia bots/mira.md e bots/quinn.md inteiros.
2. Mostre em uma tabela o que vai criar: nome, handle, projeto e permissão. Espere o meu "sim".
3. Chame bot_create uma vez para cada bot, com o texto exato do arquivo como rolePrompt.
   Handles "mira" e "quinn", permissão "auto", só este projeto.
4. O mncode vai segurar cada criação até eu aprovar. Avise que está esperando por mim e
   NÃO encerre o turno: confira com bot_list a cada 20 segundos, por até 10 minutos.
   Não chame bot_create de novo para o mesmo bot.
5. Quando os dois aparecerem em bot_list, diga o que ficou salvo.
```

Depois do seu "sim", aprove cada bot **enquanto o agente ainda está trabalhando**:

1. Abra **Configurações → Controle → Caixa de entrada**.
2. Clique em **Revisar solicitação** e confira o nome, o projeto e a permissão. O papel aparece cortado ali. Para ler inteiro, abra o bot depois e clique em **Editar**.
3. Clique em **Aprovar e executar**. Repita para o segundo bot.

Se o agente já tiver encerrado, a aprovação falha e nenhum bot é criado. Peça a ele para tentar de novo e aprove em seguida.

## Pela tela

Não precisa de aprovação. Clique no robô no rodapé da barra lateral (**Switch to Bot Mode**) e em **New Bot**. Essa tela ainda está em inglês. Preencha assim, uma vez para cada um:

| Campo                    | Mira                      | Quinn                      |
| ------------------------ | ------------------------- | -------------------------- |
| **Name**                 | `Mira`                    | `Quinn`                    |
| **Handle**               | `mira`                    | `quinn`                    |
| **Role prompt**          | o texto de `bots/mira.md` | o texto de `bots/quinn.md` |
| **Default runtime mode** | **Approval required**     | **Approval required**      |
| **Assigned projects**    | o seu projeto             | o seu projeto              |

Clique em **Create Bot**. Depois abra a conversa principal da Mira e clique no nome do modelo, na caixa de mensagem. No rodapé desse menu está a permissão: troque para **Automático**, o ícone do escudo com um visto.

## Por que Automático

Quem a Mira chama nunca recebe uma permissão maior que a dela. Em **Supervisionado** (**Approval required** na tela dos bots), você aprovaria cada comando do construtor e do verificador. Em **Acesso total** (**Full access**), ninguém pergunta nada. Em **Automático**, o próprio fornecedor aprova o rotineiro e pergunta sobre o arriscado.

**Inherit environment default**, a opção que já vem marcada na tela, hoje significa **Acesso total**.

# 6. Transformar em rotina

Faça isto só depois de uma semana de uso manual. Uma rotina repete o que funciona, e também o que não funciona.

> **Antes: a Quinn precisa estar em Auto.** Se você a criou pela tela, ela está em **Approval required**, e a rotina das 9h ficaria parada esperando a sua aprovação. O [prompt 1](1-criar-a-equipe.md) mostra como mudar. Uma rotina que já existe guarda a permissão antiga até você abri-la e salvar de novo. Salvar também volta o modelo dela ao padrão: confira depois.

Use a tela, porque um bot em **Auto** não tem permissão para criar a própria rotina. Clique no robô no rodapé da barra lateral e na **Quinn**.

**1. Salve o playbook.** Na aba **Playbooks**, clique em **New playbook**:

| Campo                     | Valor                                                                     |
| ------------------------- | ------------------------------------------------------------------------- |
| **Playbook title**        | `Revisão diária`                                                          |
| **slug-name**             | `revisao-diaria`                                                          |
| **Markdown instructions** | apague o que já vem e cole o texto de `pt-BR/playbooks/revisao-diaria.md` |

**2. Crie a rotina.** Na aba **Routines**, clique em **New routine**:

| Campo               | Valor                                                       |
| ------------------- | ----------------------------------------------------------- |
| **Routine title**   | `Revisão diária`                                            |
| **Projeto**         | o seu projeto                                               |
| **Trigger**         | **Fixed time**, `09:00`, de segunda a sexta                 |
| **Modo de entrega** | **Em paralelo** (abre uma thread separada)                  |
| **Playbook**        | **Revisão diária**                                          |
| **Prompt**          | `Faça a revisão diária deste projeto, seguindo o playbook.` |

**3. Teste antes de esperar até amanhã.** Clique em **Run test**. A resposta chega em uma thread chamada "Revisão diária". Em um dia sem commits, ela responde só `NO_REPLY`, e o mncode não avisa ninguém.

A rotina sai com o modelo padrão do primeiro agente conectado, que pode ser o mesmo que constrói. Para trocar, abra **Configurações → Tarefas agendadas**, abra o menu da tarefa, clique em **Editar** e mude o modelo.

Para pausar, use a chave da rotina. Para apagar, use a lixeira ao lado dela.

O computador precisa estar ligado, com o mncode aberto, na hora marcada.

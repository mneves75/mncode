# 3. Fazer o primeiro pedido

Clique no robô no rodapé da barra lateral, na Mira e em **Start main conversation**. A conversa abre com o modelo padrão do primeiro agente conectado: confira na caixa de mensagem e troque se quiser. Depois envie o pedido como você falaria com uma pessoa. No projeto de exemplo:

```
Quero o cupom AURORA10, com 10% de desconto no pedido.
Vale-presente não entra no desconto. Use a equipe.
```

A Mira pode perguntar uma ou duas coisas antes, como se o frete entra no desconto. Na loja, não entra, e o arredondamento é um só por pedido.

Depois ela mostra os critérios de aceite. Leia essa tabela com atenção: ela decide o que "pronto" quer dizer. Confira se há pelo menos um caso que deve ser recusado. Corrija o que estiver errado agora, porque depois sai mais caro. Quando o turno acaba, a tabela fica dentro de **Trabalhou por…**.

## No seu projeto

```
<O que você quer, em uma ou duas frases.>
<O que não pode mudar.>
Use a equipe.
```

Você não precisa dizer como fazer. Diga o que uma pessoa vai observar quando estiver pronto.

## Enquanto ela trabalha

Você pode ir para outra thread. A Mira chama o Forge, é acordada quando ele termina, chama a Quinn e volta com o resultado. Para ver a conversa inteira, clique em **Abrir thread**: na página do bot, os avisos se acumulam no topo e encolhem a conversa.

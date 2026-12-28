# 3. Fazer o primeiro pedido

Clique no robô no rodapé da barra lateral e na Mira. Se a conversa dela não abrir, clique em **Start main conversation**. Ela abre com o modelo padrão do primeiro agente conectado: confira na caixa de mensagem e troque se quiser. No projeto de exemplo, envie:

```
Use a equipe.

PEDIDO
Quero o cupom AURORA10, com 10% de desconto no pedido.
Vale-presente e frete não entram no desconto.

PRONTO QUANDO
O pedido A-1041 com o cupom sai pelo valor certo.
Quem digita um cupom que não existe vê um erro.

NÃO MUDE
O total de um pedido sem cupom.

ATÉ ONDE IR
Construa, confira e corrija sem me perguntar a cada passo.
Pare com o commit aprovado e me diga se devo juntar. Sem push.
```

## No seu projeto

```
Use a equipe.

PEDIDO
<o que você quer, em uma ou duas frases>

PRONTO QUANDO
<o que uma pessoa vai observar, com um exemplo real>
<o que deve dar erro>

NÃO MUDE
<o que precisa continuar igual>

ATÉ ONDE IR
Construa, confira e corrija sem me perguntar a cada passo.
Pare com o commit aprovado e me diga se devo juntar. Sem push.
```

Cada parte evita um problema:

| Parte             | O que acontece sem ela                                       |
| ----------------- | ------------------------------------------------------------ |
| **PRONTO QUANDO** | A equipe decide sozinha o que fazer com um valor errado      |
| **NÃO MUDE**      | Uma mudança certa pode quebrar outra coisa                   |
| **ATÉ ONDE IR**   | Ela para antes do que você queria, e você precisa dizer "ok" |

Não precisa dizer como fazer. Se não souber preencher uma parte, apague-a: a Mira escolhe e conta o que escolheu.

## Enquanto ela trabalha

A Mira mostra os critérios de aceite e segue. Leia essa tabela: ela decide o que "pronto" quer dizer. Se algo estiver errado, mande a correção na hora, porque depois sai mais caro. Quando o turno acaba, a tabela fica dentro de **Trabalhou por…**.

Você pode ir para outra thread. A Mira chama o Forge, é acordada quando ele termina, chama a Quinn e volta com o resultado. Para ver a conversa inteira, clique em **Abrir thread**: na página do bot, os avisos se acumulam no topo e encolhem a conversa.

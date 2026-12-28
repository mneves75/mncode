# 4. Conferir uma entrega que já chegou

Use quando a mudança veio de um colega, de outro agente ou de você mesmo, e os testes já passam. É aqui que a equipe mais ajuda: ela confere, corrige se for preciso e confere de novo, sem você levar recado.

> **A branch veio de alguém que você não conhece?** Conferir roda o código dela no seu computador. Antes, leia o que ela muda, a começar por `package.json`, scripts e dependências. Se não der para confiar, confira em um computador separado, sem as suas senhas.

Para treinar, crie na loja de exemplo uma branch com o erro escondido. Troque `CAMINHO` pelo caminho completo da pasta do pacote:

```sh
git switch -c cupom-aurora10 main &&
git apply "CAMINHO/exemplo/entregas/com-erro.patch" &&
git commit -am "Cupom AURORA10" &&
git switch main
```

Abra a página da Mira. Em **Launch thread**, escolha o projeto, cole o texto e clique no botão azul. No treino, a branch é `cupom-aurora10` e o pedido é o do cupom:

```
Use a equipe. Chegou pronta a branch <nome>, com os testes passando.

PEDIDO QUE ELA DEVERIA CUMPRIR
"<as palavras exatas do pedido>"

ATÉ ONDE IR
Confira e, se for preciso, corrija e confira de novo, sem me perguntar a cada passo.
Pare com o commit aprovado e me diga se devo juntar ao main. Sem push.
```

Quer só o veredito? Troque a última parte:

```
ATÉ ONDE IR
Só confira. Não corrija nada. Diga se está certa e mostre como repetir o que falhou.
```

## O que esperar

Na loja de exemplo, com a branch que tem o erro plantado, foi assim:

| Quando | Quem                | O que aconteceu                                                      |
| ------ | ------------------- | -------------------------------------------------------------------- |
| 0:00   | Você                | Pergunta se pode juntar                                              |
| 0:33   | Quinn               | Começa a conferir em uma cópia separada                              |
| 0:55   | Quinn               | **Recusa**: o pedido A-1041 sai por R$ 177,00, e o certo é R$ 187,00 |
| 1:21   | Forge               | Recebe a prova, escreve um teste que falha e corrige                 |
| 2:32   | Quinn, outra tarefa | Confere a correção do zero                                           |
| 3:16   | Quinn               | **Aprova**                                                           |
| 3:40   | Mira                | Mostra as provas e pergunta se pode juntar                           |

Os três testes da branch passavam o tempo todo. O erro estava também no teste.

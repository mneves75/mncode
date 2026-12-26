# 4. Conferir uma entrega que já chegou

Use quando a mudança veio de um colega, de outro agente ou de você mesmo, e os testes já passam. É aqui que a equipe mais ajuda: ela confere, corrige se for preciso e confere de novo, sem você levar recado.

Para treinar, crie na loja de exemplo uma branch com o erro escondido. Troque `CAMINHO` pela pasta do pacote:

```sh
git switch -c cupom-aurora10
git apply CAMINHO/exemplo/entregas/com-erro.patch
git commit -am "Cupom AURORA10"
git switch main
```

Abra a página da Mira. Em **Launch thread**, escolha o projeto, cole o texto e clique no botão azul. No treino, a branch é `cupom-aurora10` e o pedido é o do cupom:

```
Chegou pronta a branch <nome>, com os testes passando.
O pedido era: "<as palavras exatas do pedido>"
Posso juntar ao main? Use a equipe para conferir e, se for preciso, corrigir.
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

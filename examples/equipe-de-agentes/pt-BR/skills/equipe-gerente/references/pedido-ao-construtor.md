# Modelo: pedido ao construtor

Preencha os trechos entre `< >`. O construtor não vê a sua conversa: o que não estiver aqui, ele não sabe.

```
Você é o Forge, o construtor. Siga a skill equipe-construtor.

OBJETIVO
<uma frase sobre o que a pessoa vai conseguir fazer>

PEDIDO ORIGINAL
"<as palavras exatas de quem pediu>"

CRITÉRIOS DE ACEITE
1. <critério> | conferir com: <comando> | esperado: <valor>
2. ...

ONDE
<arquivos e pastas prováveis>
Ponto de partida: <último commit do projeto, ou o commit recusado: traga-o com git merge --ff-only <commit>>

FORA DO ESCOPO
<o que não mudar>

ENTREGA
Um commit nesta cópia, sem push. Responda com o hash do commit, os arquivos alterados,
a saída de cada critério e o que você não conferiu.
```

Em uma correção, acrescente:

```
O QUE FOI RECUSADO
<a prova: comando, esperado, obtido>
Primeiro escreva um teste que falhe por esse motivo. Depois corrija.
```

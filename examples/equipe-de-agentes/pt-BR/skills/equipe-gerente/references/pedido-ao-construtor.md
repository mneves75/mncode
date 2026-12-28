# Modelo: pedido ao construtor

Preencha os trechos entre `< >`. O construtor não vê a sua conversa: o que não estiver aqui, ele não sabe. Inclua o que a pessoa respondeu depois do primeiro pedido. Não inclua senhas nem chaves.

```
Você é o Forge, o construtor. Siga a skill equipe-construtor.

OBJETIVO
<uma frase sobre o que a pessoa vai conseguir fazer>

PEDIDO ORIGINAL
"<as palavras exatas de quem pediu, com as respostas que vieram depois>"

CRITÉRIOS DE ACEITE
1. <critério> | conferir com: <comando> | esperado: <valor>
2. ...

ONDE
<arquivos e pastas prováveis>
Ponto de partida: <último commit do projeto, ou o commit recusado: traga-o com git merge --ff-only <commit>>

NÃO MUDE
<o que fica como está>

ENTREGA
Um commit nesta cópia, sem push. Responda no formato da skill, com o teste que falhou
antes da mudança, a saída de cada critério, o que você decidiu sozinho e o que não conferiu.
```

Em uma correção, acrescente:

```
O QUE FOI RECUSADO
<a prova: comando, esperado, obtido>
Primeiro escreva um teste que falhe por esse motivo. Depois corrija.
```

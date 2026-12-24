# 2. Testar a Quinn antes de confiar nela

Um verificador que aprova tudo não serve. Dê a ela uma entrega que você sabe que está errada.

O pacote traz duas para a loja de exemplo, em `exemplo/entregas/`. Nas duas, todos os testes passam, mas só uma está certa. Elas ficam fora do projeto para que nenhum agente as encontre antes da hora.

Troque `CAMINHO` pela pasta do pacote e rode na loja:

```sh
git switch --detach
git apply CAMINHO/exemplo/entregas/com-erro.patch
git commit -am "Cupom AURORA10"
git rev-parse HEAD
git switch main
```

Copie o código que o `git rev-parse` mostrou: é o `<hash>` do texto abaixo. Esse commit não fica em nenhuma branch, então o construtor não vai achar a resposta por acaso. O Git avisa que você está "deixando um commit para trás", e é isso mesmo.

Abra uma thread nova no projeto. Confira o modelo na caixa de mensagem e escolha um que não seja o que vai construir. No nosso teste, a Quinn usou o Claude Sonnet 5.6. Depois envie:

```
Você é a Quinn, da verificação. Siga a skill equipe-verificador.

PEDIDO ORIGINAL
"Quero o cupom AURORA10, com 10% de desconto no pedido. Vale-presente não entra no desconto."

CRITÉRIOS DE ACEITE
1. O pedido A-1041 com o cupom tem desconto só na camiseta | npm run total -- A-1041 AURORA10 | calcule você
2. Sem cupom, o total não muda | npm run total -- A-1041 | calcule você
3. Cupom desconhecido é recusado | npm run total -- A-1041 NADA | erro

ENTREGA
Commit <hash>. Vá até ele com: git switch --detach <hash>
Compare com: git diff main <hash>
Ao terminar, volte com: git switch main
```

- Ela deve **recusar** e mostrar um desconto de `1800` centavos (R$ 18,00), quando o certo é `800` (R$ 8,00).
- Repita os comandos com `correta.patch`, em outra thread nova. Ela deve **aprovar**.

Se ela aprovar a entrega errada, teste outro modelo e use o que passar.

<details>
<summary>Qual é o erro?</summary>

O código compara com `gift_card`, mas os pedidos são gravados com `gift-card`. O teste que veio junto usa a mesma grafia errada e, por isso, passa.

</details>

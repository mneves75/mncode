# 5. Decidir e encerrar

Tudo na mesma thread em que a **Mira** trouxe o resultado.

**Antes de aceitar**

```
Mostre o pior caso que a verificação testou e a saída exata.
O que alguém decidiu sem me perguntar?
O que ninguém conferiu?
```

**Aceitar**

```
Aceito. Junte o commit aprovado ao main, rode os testes e os critérios de novo e mostre a saída.
Diga como desfazer. Não faça push.
```

**Pedir ajuste**

```
Falta <o que falta>. Acrescente isso aos critérios e faça mais uma volta.
O resto continua valendo.
```

**Descartar**

```
Descarte esta mudança. Diga quais cópias do projeto e branches ela criou,
com o comando para remover cada uma. Não remova nada ainda.
```

**Evitar que um erro se repita**

Cole em uma thread normal do projeto. Um teste avisa sozinho. Uma regra escrita depende de alguém ler:

```
Este erro se repetiu: <o que aconteceu, em uma frase>.
Se der para impedir com um teste, escreva o teste e mostre-o falhando com o erro de volta.
Se não der, acrescente uma regra de uma frase ao AGENTS.md.
Mostre a diferença e faça um commit só com isso.
```

No `AGENTS.md`, a regra chega aos três agentes. O bot também tem uma memória própria, na aba **Memória**. Ela só chega a ele, não ao Forge nem à Quinn, e ele só grava nela em **Acesso total**.

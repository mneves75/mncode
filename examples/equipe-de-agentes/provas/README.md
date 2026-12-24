# O que aconteceu de verdade

[English](README.en.md)

Uma execução de cada caso, em 24 de dezembro de 2026, na loja fictícia deste pacote, com contas e modelos reais. Nada foi encenado, e uma execução só não é uma estatística: use como exemplo, não como promessa.

## Resultado

| Caso                       | Quem                      |      Tempo |  Tokens | Resultado                   |
| -------------------------- | ------------------------- | ---------: | ------: | --------------------------- |
| Construir o cupom          | Equipe                    | 2 min 19 s | 736.797 | Certo, aprovado de primeira |
| Construir o cupom          | Um agente (Opus 5.6)      |       19 s | 181.058 | Certo                       |
| Conferir a branch com erro | Equipe                    | 3 min 40 s | 871.904 | Recusou, corrigiu e aprovou |
| Conferir a branch com erro | Um agente (Opus 5.6)      |       21 s | 182.201 | Achou o erro, não corrigiu  |
| Conferir a branch com erro | Um agente (GPT-6.3 Astra) |       18 s |  78.487 | Achou o erro, não corrigiu  |

Cerca de 87% dos tokens da equipe foram releitura de cache, que os fornecedores cobram mais barato.

## O que isto mostra

- Os três testes da branch passavam, e o cupom estava errado. O teste repetia o erro do código.
- **O que achou o erro foi conferir com os dados da loja, em um contexto novo.** Um agente sozinho, chamado só para conferir, também achou.
- O que a equipe acrescenta é o ciclo inteiro: recusou, corrigiu com um teste que falhava antes, conferiu de novo com outro agente e voltou com uma recomendação.
- Para uma mudança pequena como esta, um agente que constrói e outro que confere já bastam.

## O que isto não mostra

- Que a equipe erra menos do que um agente. Aqui, os dois acertaram a construção.
- O custo em dinheiro. O mncode não conhece o preço de todos os modelos usados, então os totais em dólar que a Mira mostra são parciais.
- Como ela se sai em um projeto grande. A loja tem dois arquivos de código e um de teste.

## As conversas

1. [Teste da Quinn](1-teste-da-quinn.md): recusa a entrega errada e aprova a certa.
2. [Primeiro pedido](2-primeiro-pedido.md): a equipe constrói o cupom.
3. [Entrega recusada](3-entrega-recusada.md): a branch chega pronta, com erro.
4. [Um agente sozinho](4-um-agente-sozinho.md): os mesmos pedidos, sem equipe.
5. [Revisão diária](5-revisao-diaria.md): o teste da rotina.

## Como repetir

Siga os prompts de 1 a 4 com a loja de exemplo. Os textos dos agentes vão mudar, porque modelos não respondem sempre igual. Os valores não: A-1041 com o cupom custa 18700 centavos, e a entrega com erro dá 17700.

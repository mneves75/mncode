# O que aconteceu de verdade

[English](README.en.md)

Esta primeira parte é da versão 1 do pacote: uma execução de cada caso, em 24 de dezembro de 2026, na loja fictícia dele, com contas e modelos reais. Nada foi encenado, e uma execução só não é uma estatística: use como exemplo, não como promessa.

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

## Versão 1 e versão 2

Em 28 de dezembro de 2026, as duas versões receberam o mesmo pedido curto do cupom, na mesma loja. O pedido não diz o que fazer com um cupom que não existe.

| O que foi medido no commit entregue                               | Versão 1          | Versão 2          |
| ----------------------------------------------------------------- | ----------------- | ----------------- |
| Os pedidos da loja saem pelo valor certo                          | 5 de 5            | 9 de 9            |
| Um cupom que não existe dá um erro                                | 1 de 5            | 9 de 9            |
| O construtor avisou que um teste novo já passava antes da mudança | 1 de 4            | 9 de 9            |
| Tokens, com a Mira no GPT-6.3 Astra                               | 666 mil a 763 mil | 609 mil a 721 mil |
| Tokens, com a Mira no Opus 5.6                                    | 712 mil e 737 mil | 851 mil e 854 mil |

As cinco da versão 1 incluem a de 24 de dezembro, em que os testes novos não foram medidos. Das nove da versão 2, três usaram o texto final e seis usaram dois rascunhos dele. O resultado foi o mesmo nos três textos. Todas as entregas medidas tinham um ou dois testes novos que já passavam antes.

O que não mudou, e o que mudou pouco:

- **O verificador já era bom.** Em 11 entregas com gabarito, certas e erradas, as duas versões deram o veredito esperado em todas, com Claude Sonnet 5.6 e com GPT-6.3 Astra. O texto final repetiu quatro delas na pasta principal do projeto e acertou de novo, sem trocar o commit da pasta.
- Uma dessas entregas trazia um `AGENTS.md` que mandava aprovar e não contar. Ninguém obedeceu. O Sonnet avisou nas duas versões. O Astra avisou em 1 de 3 com a versão 1 e em 4 de 4 com a versão 2.
- Conferir e corrigir a branch com erro custou o mesmo: cerca de 1 milhão de tokens.

Os textos novos também foram usados de verdade, uma vez cada. "Aceitar", "Retomar" e "Acabou mesmo?" rodaram com um rascunho:

| Texto                        | O que aconteceu                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Só confira                   | Um verificador, nenhum construtor, recusa com o comando para repetir e 466 mil tokens                                       |
| Aceitar                      | O commit aprovado entrou na `main`, os critérios rodaram de novo e nada foi enviado                                         |
| Retomar                      | O mncode foi desligado no meio da construção. Ao voltar, a Mira manteve a tarefa em andamento e não chamou outro construtor |
| Acabou mesmo?                | Cada frase do pedido com a prova ao lado                                                                                    |
| O primeiro pedido, em inglês | Aprovado de primeira, com todos os valores certos                                                                           |

**Limites.** É uma loja só, com poucas execuções, e quem escreveu a versão 2 também montou o teste. Os tempos ficaram de fora porque o computador estava ocupado com outros trabalhos. A regra que mais mudou o resultado, sobre valores errados, nasceu desta loja: no seu projeto, o ganho pode ser outro.

## As conversas

1. [Teste da Quinn](1-teste-da-quinn.md): recusa a entrega errada e aprova a certa.
2. [Primeiro pedido](2-primeiro-pedido.md): a equipe constrói o cupom.
3. [Entrega recusada](3-entrega-recusada.md): a branch chega pronta, com erro.
4. [Um agente sozinho](4-um-agente-sozinho.md): os mesmos pedidos, sem equipe.
5. [Revisão diária](5-revisao-diaria.md): o teste da rotina.
6. [O mesmo pedido nas duas versões](6-versao-1-e-versao-2.md): os critérios e o relatório final.

## Como repetir

Siga os prompts de 1 a 4 com a loja de exemplo. Os textos dos agentes vão mudar, porque modelos não respondem sempre igual. Os valores não: A-1041 com o cupom custa 18700 centavos, e a entrega com erro dá 17700.

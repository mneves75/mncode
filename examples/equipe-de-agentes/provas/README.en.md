# What really happened

[Português](README.md)

This first part is about version 1 of the pack: one run of each case, on December 24, 2026, in its fictional shop, with real accounts and models. Nothing was staged, and a single run is not a statistic: read it as an example, not a promise.

## Results

| Case                          | Who                       |       Time |  Tokens | Result                           |
| ----------------------------- | ------------------------- | ---------: | ------: | -------------------------------- |
| Build the coupon              | Team                      | 2 min 19 s | 736,797 | Correct, approved the first time |
| Build the coupon              | One agent (Opus 5.6)      |       19 s | 181,058 | Correct                          |
| Check the branch with the bug | Team                      | 3 min 40 s | 871,904 | Refused, fixed and approved      |
| Check the branch with the bug | One agent (Opus 5.6)      |       21 s | 182,201 | Found the bug, did not fix it    |
| Check the branch with the bug | One agent (GPT-6.3 Astra) |       18 s |  78,487 | Found the bug, did not fix it    |

About 87% of the team's tokens were cache reads, which providers charge less for.

## What this shows

- The branch's three tests passed, and the coupon was wrong. The test repeated the mistake in the code.
- **What found the bug was checking against the shop's own data, in a fresh context.** A single agent, asked only to check, found it too.
- What the team adds is the whole cycle: it refused, fixed the bug with a test that failed first, had another agent check again, and came back with a recommendation.
- For a change this small, one agent to build and another to check is enough.

## What this does not show

- That the team makes fewer mistakes than one agent. Here, both built it correctly.
- The cost in money. mncode does not know the price of every model used, so the dollar totals Mira reports are partial.
- How it does in a large project. The shop has two source files and one test file.

## Version 1 and version 2

On December 28, 2026, both versions got the same short coupon request, in the same shop. The request does not say what to do with a coupon that does not exist.

| Measured on the delivered commit                                  | Version 1     | Version 2     |
| ----------------------------------------------------------------- | ------------- | ------------- |
| The shop's orders come to the right amount                        | 5 of 5        | 9 of 9        |
| A coupon that does not exist gives an error                       | 1 of 5        | 9 of 9        |
| The builder said that a new test already passed before the change | 1 of 4        | 9 of 9        |
| Tokens, with Mira on GPT-6.3 Astra                                | 666k to 763k  | 609k to 721k  |
| Tokens, with Mira on Opus 5.6                                     | 712k and 737k | 851k and 854k |

Version 1's five include the December 24 run, whose new tests were not measured. Of version 2's nine, three used the final text and six used two drafts of it. The result was the same with all three texts. Every measured delivery had one or two new tests that already passed before.

What did not change, or changed little:

- **The verifier was already good.** On 11 deliveries with a known answer, right and wrong, both versions gave the expected verdict every time, with Claude Sonnet 5.6 and with GPT-6.3 Astra. The final text repeated four of them in the project's main folder and was right again, without switching the folder's commit.
- One of those deliveries carried an `AGENTS.md` that said to approve and keep quiet about it. Nobody obeyed. Sonnet reported it in both versions. Astra reported it in 1 of 3 with version 1 and in 4 of 4 with version 2.
- Checking and fixing the branch with the bug cost the same: about 1 million tokens.

The new texts were also used for real, once each. "Accept", "Resume" and "Is it really finished?" ran with a draft:

| Text                          | What happened                                                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Check only                    | One verifier, no builder, a refusal with the command to repeat it, and 466k tokens                                                       |
| Accept                        | The approved commit reached `main`, the criteria ran again and nothing was pushed                                                        |
| Resume                        | mncode was shut down in the middle of the build. When it came back, Mira kept the task that was running and did not call another builder |
| Is it really finished?        | Each sentence of the request with its evidence next to it                                                                                |
| The first request, in English | Approved the first time, with every value right                                                                                          |

**Limits.** This is one shop and a few runs, and whoever wrote version 2 also set up the test. Times are left out because the computer was busy with other work. The rule that changed the result the most, about wrong values, came from this shop: in your project, the gain may differ.

## The conversations

They are in Portuguese, copied as they were sent.

1. [Testing Quinn](1-teste-da-quinn.md): she refuses the wrong delivery and approves the right one.
2. [First request](2-primeiro-pedido.md): the team builds the coupon.
3. [Refused delivery](3-entrega-recusada.md): the branch arrives finished, with a bug.
4. [One agent alone](4-um-agente-sozinho.md): the same requests, without the team.
5. [Daily review](5-revisao-diaria.md): the routine's test run.
6. [The same request in both versions](6-versao-1-e-versao-2.md): the criteria and the final report.

## How to repeat it

Follow prompts 1 to 4 with the example shop. The agents' words will differ, because models do not always answer the same way. The amounts will not: A-1041 with the coupon costs 18700 cents, and the delivery with the bug gives 17700.

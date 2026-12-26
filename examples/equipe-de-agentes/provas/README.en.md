# What really happened

[Português](README.md)

One run of each case, on December 24, 2026, in this pack's fictional shop, with real accounts and models. Nothing was staged, and a single run is not a statistic: read it as an example, not a promise.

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

## The conversations

They are in Portuguese, copied as they were sent.

1. [Testing Quinn](1-teste-da-quinn.md): she refuses the wrong delivery and approves the right one.
2. [First request](2-primeiro-pedido.md): the team builds the coupon.
3. [Refused delivery](3-entrega-recusada.md): the branch arrives finished, with a bug.
4. [One agent alone](4-um-agente-sozinho.md): the same requests, without the team.
5. [Daily review](5-revisao-diaria.md): the routine's test run.

## How to repeat it

Follow prompts 1 to 4 with the example shop. The agents' words will differ, because models do not always answer the same way. The amounts will not: A-1041 with the coupon costs 18700 cents, and the delivery with the bug gives 17700.

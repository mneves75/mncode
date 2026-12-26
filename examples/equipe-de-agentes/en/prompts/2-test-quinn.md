# 2. Test Quinn before you trust her

A verifier that approves everything is useless. Give her a delivery you know is wrong.

The pack has two for the example shop, in `exemplo/entregas/`. Every test passes in both, but only one is right. They stay outside the project so that no agent finds them early.

Replace `PATH` with the pack's folder and run this in the shop:

```sh
git switch --detach
git apply PATH/exemplo/entregas/com-erro.patch
git commit -am "AURORA10 coupon"
git rev-parse HEAD
git switch main
```

Copy the code that `git rev-parse` printed: it is the `<hash>` in the text below. This commit is not on any branch, so the builder will not find the answer by accident. Git warns that you are "leaving 1 commit behind", and that is what you want.

Open a new thread in the project. Check the model in the message box and choose one that will not be the builder. In our test, Quinn used Claude Sonnet 5.6. Then send:

```
You are Quinn, from verification. Follow the team-verifier skill.

ORIGINAL REQUEST
"I want an AURORA10 coupon, 10% off the order. Gift cards are not discounted."

ACCEPTANCE CRITERIA
1. Order A-1041 with the coupon is discounted on the T-shirt only | npm run total -- A-1041 AURORA10 | work it out yourself
2. Without a coupon the total does not change | npm run total -- A-1041 | work it out yourself
3. An unknown coupon is refused | npm run total -- A-1041 NOTHING | error

DELIVERY
Commit <hash>. Go to it with: git switch --detach <hash>
Compare with: git diff main <hash>
When you finish, go back with: git switch main
```

- She should **refuse** and show a discount of `1800` cents, when the right one is `800`.
- Repeat the commands with `correta.patch`, in another new thread. She should **approve**.

If she approves the wrong delivery, test another model and use the one that passes.

<details>
<summary>What is the bug?</summary>

The code compares with `gift_card`, but the shop stores orders with `gift-card`. The test that came with it uses the same wrong spelling, so it passes.

</details>

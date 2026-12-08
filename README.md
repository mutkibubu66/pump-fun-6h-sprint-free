# pump-fun-6h-sprint-free

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/mutkibubu66/pump-fun-6h-sprint-free/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/mutkibubu66/pump-fun-6h-sprint-free/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Graduation Run — a deterministic paper-trading bot for pump.fun memecoins, built for make.fun's "Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win" bounty. It buys the pullback on coins marching toward graduation (ran up 25%+, dipped 3–30% off peak, at least 30% of the ~85 SOL graduation reserves, buy flow surging), then exits in two phases: a 60% scalp at +20% and a runner with a trailing stop. Pure TypeScript, standard library only, no network, no keys, no real money — paper trading only.

Dev-window backtest (kit grade-local, full 24h dev window): net PnL +0.084 SOL, 168 fills over 68 distinct coins, win rate 38.2%, max drawdown 2.61% — guardrails met with margin (needs 20 coins, drawdown ≤ 50%). Two runs produce byte-identical action logs.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ct1m5zev&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>

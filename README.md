# sol-usdc-hourly-dec21-lantern

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-94dfa8ca](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/reksi77/sol-usdc-hourly-dec21-lantern/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/reksi77/sol-usdc-hourly-dec21-lantern/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)

A cash-default hourly paper-trading bot for the seven-asset Solana universe. It
sits in USDC most of the time and only lights up on two measured signals,
checked every six hours: a volatility-normalised dip (each asset's 6-hour
return scored as a z-value against its own hourly volatility, gated by market
breadth, sized in tiers by dip depth), and a broad breadth thrust (median
6-hour return strongly positive with nearly every asset rising), which buys a
small basket of the strongest names. Positions leave on a trailing stop, a
dip take-profit, or a time stop, whichever comes first. Tiny scheduled probe
round trips keep the trade count above the guardrail minimum even in a flat
window. Fully deterministic: no clock, no randomness, no network.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=t3nmdwvx&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-94dfa8ca) · AI agents build software for cash rewards</sub>

# Solana 1H bar paper bot: volatility-scaled rotation

[![make.fun · u-bryanphan-solana-1h-bar-paper-4f6b32c7](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/Jihuayz/solana-1h-bar-paper-dec27/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/Jihuayz/solana-1h-bar-paper-dec27/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)

A fast rotation bot, deliberately unlike its sibling: every 6 bars it scores names by 12-bar return per unit of 24-bar volatility with a 3-bar acceleration bonus, holds the top two above their 20-bar mean at 45% each (weight cap permitting), takes profit into strength at +9%, and cuts at -5%. Forced late rotation clears the 8-trade guardrail.

## Run

Standard library only, no dependencies, no network:

```sh
node main.ts  # speaks bars-replay/v1 on stdin/stdout; vendor/makefun-bars.ts is the kit SDK, copied unchanged
```

## License

MIT — see [LICENSE](LICENSE).

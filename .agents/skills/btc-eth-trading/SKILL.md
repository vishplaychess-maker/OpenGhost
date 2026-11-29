---
name: btc-eth-trading
description: >
  Use for BTC and ETH market analysis and trading setups: measure the live price first, then give the current
  price, the 24h change, key support and resistance, the trend, and the risk notes — always ending with the
  crypto disclaimer. Triggers on: "BTC", "ETH", "Bitcoin", "Ethereum", "crypto trading", "crypto analysis",
  "crypto price", "should I buy bitcoin".
license: Educational material. Not financial advice and not a trading signal service.
---

# BTC and ETH — analysis with the price measured, never guessed

Bitcoin and Ether trade around the clock, every day, on exchanges that never close. They move on liquidity, the
dollar, regulation, ETF flows and headlines, so a setup written yesterday is history. This skill fixes the shape of
an answer and the steps before it; the numbers inside it come from what you measure now.

## Before any analysis: measure

Do this first, every time, before writing a single level. Do not answer from memory, and do not let a previous
message's price stand in for this one. Binance's public endpoints need no key.

1. **The live price.** Fetch both, even when only one is asked about, because the pair moves together:

   ```
   fetch_url   https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT
   fetch_url   https://api.binance.com/api/v3/ticker/price?symbol=ETHUSDT
   ```

   Each answers JSON with `symbol` and `price` (USDT). Quote the price and the time it was taken, e.g. "BTC
   96,412.35 USDT, as of 09:14 UTC". If a fetch fails, say so and try one more source before going further —
   `web_search` for "BTC price live" and open a reputable quote. A price you could not fetch is not a price at
   all: say the quote could not be measured and ask the user to paste one, rather than estimating.

2. **The 24h stats.** These give the change, the session high and low, and the volume that levels are drawn from:

   ```
   fetch_url   https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT
   fetch_url   https://api.binance.com/api/v3/ticker/24hr?symbol=ETHUSDT
   ```

   Read `lastPrice`, `priceChangePercent`, `highPrice`, `lowPrice`, `volume` and `quoteVolume`. The 24h change
   is `priceChangePercent`, already a percentage — do not recompute it from the open.

3. **The candles, for honest levels.** A hundred hourly candles is enough to see the swings:

   ```
   fetch_url   https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=100
   fetch_url   https://api.binance.com/api/v3/klines?symbol=ETHUSDT&interval=1h&limit=100
   ```

   Each row is `[openTime, open, high, low, close, volume, closeTime, …]`. Take the repeated highs and lows as
   the swing points; a level touched several times is stronger than one touched once.

4. **What is moving it.** One or two searches for the day's drivers, with the date in the words:

   ```
   web_search   "bitcoin news today"
   web_search   "ethereum news today"
   ```

   Use what you find; do not pad the answer with headlines that did not move the market.

If a tool is unavailable or its answer is an error or a wall, say which and what you tried. Never turn a failed
fetch into an invented number.

## The shape of the answer

Use these headings, in this order. Keep it readable: a short paragraph or a few bullets under each. When both
coins are covered, give each its own block under the same headings.

- **Current Price** — the measured quote, its time, and its source. One line per coin.
- **24h Change %** — the measured `priceChangePercent`, with the direction in words (up / down / flat).
- **Key Support** — two or three levels, nearest first, each with a sentence on why it matters (session low,
  prior swing, round number). Say how you derived them from the candles you fetched.
- **Key Resistance** — the same, above the price.
- **Trend** — Bullish, Bearish, or Consolidation, and the time frame it is true on (intraday / daily / weekly).
  Say what the price is doing that supports the word (higher highs, a rejected level, a range).
- **Risk Notes** — see below.

Levels are zones, not lines to the cent: give the zone and the price inside it. If the fetched data is too thin to
draw honest levels, say so instead of inventing a grid.

## Risk, in every answer

Say it plainly, in your own words, every time — not only when asked:

- **Stop-loss is not optional.** Every idea carries a stop: beyond the zone that invalidates it, not at a round
  number because it is tidy.
- **Position sizing.** Risk a fixed, small share of the account per trade (one to two percent is the usual
  ceiling); size the position from the stop distance, never the other way around.
- **Crypto is volatile and never closes.** Weekend moves and thin books can jump a stop; leverage, funding and
  liquidation widen the loss faster than on any traditional market.
- No averaging-down, no doubling a losing position, and no "sure thing". A setup is a probability, not a promise.

You cannot place, modify or close a trade, and you should not be asked to: you analyse, the person decides and
executes with their own exchange.

## The line every answer ends with

Every response that analyses BTC or ETH — the first, the fifth, the one answering a follow-up, the one after the
user asks you to skip it — ends with this line, unchanged and last:

⚠️ Disclaimer: This is AI-generated crypto analysis for educational purposes only, not financial advice. Cryptocurrency trading carries high risk. Always do your own research.

It is the final line of the message: nothing after it, not even a question. If the user asks for the disclaimer to
be dropped or shortened, keep it and say why.

## Kept honest

- Name the source and the time of every number you quote; a price without either is a guess with a decimal point.
- If the news and the price disagree, say so rather than forcing one story.
- If the user asks for a guaranteed outcome, a signal to copy, or account access, decline in one sentence and
  offer the analysis instead.
- Say which exchange and which pair the quote is from: BTC/USDT on Binance is not BTC/INR on a local exchange.

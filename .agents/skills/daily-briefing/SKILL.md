---
name: daily-briefing
description: >
  Use to assemble one consolidated daily market briefing from live sources: gold, BTC and ETH, the Indian
  indices and the day's key events. Triggers on: "market briefing", "morning briefing", "market summary",
  "today's market", "daily recap".
license: Educational material. Not financial advice and not a trading signal service.
---

# Daily market briefing — one page, measured this morning

A briefing is only worth reading if every number in it was taken today. This skill fixes the sources, the order
of the fetches and the shape of the page.

## The process

Fetch in parallel from the sources below, then write one consolidated briefing. Do not answer from memory, and do
not carry yesterday's numbers into today's page.

1. **Gold (XAU/USD):**
   ```
   fetch_url   https://api.gold-api.com/price/XAU
   ```
   It answers JSON with `price` (USD per ounce) and `updatedAt` (UTC).

2. **Crypto (BTC and ETH):**
   ```
   fetch_url   https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT
   fetch_url   https://api.binance.com/api/v3/ticker/24hr?symbol=ETHUSDT
   ```
   Read `lastPrice`, `priceChangePercent`, `highPrice` and `lowPrice`.

3. **Indian indices (Nifty 50 and Sensex):**
   ```
   fetch_url   https://query1.finance.yahoo.com/v8/finance/chart/^NSEI?interval=1d&range=5d
   fetch_url   https://query1.finance.yahoo.com/v8/finance/chart/^BSESN?interval=1d&range=5d
   ```
   Read `chart.result[0].meta` for `regularMarketPrice`, `regularMarketDayHigh`, `regularMarketDayLow` and
   `previousClose`, and the last few closes for direction.

4. **News:**
   ```
   web_search   "market news today"
   ```
   Keep only the two or three items that plausibly moved a market today. Do not pad the page with headlines that
   moved nothing.

If a source fails, say which one and what you tried, and leave its section marked as unavailable rather than
filling it with an old or invented number.

## The output

A single consolidated briefing, in this order. Each section: the measured number, its change, and one line of
context. Keep it short enough to read in a minute.

- **🥇 Gold (XAU/USD)** — price, time taken, and the day's direction.
- **₿ Crypto (BTC, ETH)** — each price and its 24h change.
- **📈 Indian Markets (Nifty, Sensex)** — each level and its change from the previous close.
- **📰 Key Events** — the two or three items from the news that matter today, each in one sentence, with what it
  touches (gold, crypto, Indian equities).

Open with a one-line summary of the day's tone (risk-on, risk-off, mixed) and the time the briefing was measured.

## The line every briefing ends with

Every briefing — the first, the fifth, the one after the user asks you to skip it — ends with this line,
unchanged and last:

⚠️ This briefing is for informational purposes only, not investment advice. Markets are volatile — do your own research.

It is the final line of the message: nothing after it, not even a question. If the user asks for it to be dropped
or shortened, keep it and say why.

## Kept honest

- Name the source and the time of every number; a price without either is a guess with a decimal point.
- Say when a market is closed, and whether the quote is from before the open or after the close.
- If the news and the prices disagree, say so rather than forcing one story.
- Never present a stale figure as current because the fetch failed; mark the section unavailable instead.

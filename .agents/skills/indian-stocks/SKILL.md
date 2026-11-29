---
name: indian-stocks
description: >
  Use for Indian equity analysis on the NSE and BSE: measure the live quote first, then give the current price,
  the day range, the 52-week range, the trend, key levels and volume — always ending with the Indian stock
  disclaimer. Triggers on: "NSE", "BSE", "Reliance", "TCS", "Infosys", "Indian stock", "stock analysis India",
  "Nifty", "Sensex".
license: Educational material. Not financial advice and not a trading signal service.
---

# Indian stocks — analysis with the quote measured, never guessed

Indian equities trade on the National Stock Exchange (NSE) and the Bombay Stock Exchange (BSE), roughly 09:15 to
15:30 IST on weekdays. They move on earnings, flows, the rupee, crude and policy, so a view written yesterday is
history. This skill fixes the shape of an answer and the steps before it; the numbers inside it come from what you
measure now.

## Before any analysis: measure

Do this first, every time, before writing a single level. Do not answer from memory, and do not let a previous
message's price stand in for this one.

1. **The ticker and the exchange.** Take the company's NSE symbol, uppercased and without spaces, and append the
   Yahoo suffix: `.NS` for NSE, `.BO` for BSE. Examples: `RELIANCE.NS`, `TCS.NS`, `INFY.NS`, `HDFCBANK.NS`. For
   the indices use `^NSEI` (Nifty 50) and `^BSESN` (Sensex). When the user names a company without a ticker,
   `web_search` for "{company} NSE symbol" first and confirm it before fetching.

2. **The chart, for price and ranges.** One call gives the recent closes, the day high and low, the volume and
   often the 52-week bounds in its metadata:

   ```
   fetch_url   https://query1.finance.yahoo.com/v8/finance/chart/RELIANCE.NS?interval=1d&range=1mo
   ```

   Read `chart.result[0].meta` for `regularMarketPrice`, `regularMarketDayHigh`, `regularMarketDayLow`,
   `fiftyTwoWeekHigh`, `fiftyTwoWeekLow`, `regularMarketVolume` and `previousClose`. The `timestamp`, `quote`
   arrays hold the daily opens, highs, lows, closes and volumes — use them for the trend and the levels. A
   `range=1mo` call is enough for recent swings; use `range=1y` when the 52-week bounds are not in the metadata.

3. **The quote, cross-checked.** Yahoo can lag or omit a field; confirm the headline number with a search:

   ```
   web_search   "RELIANCE share price today NSE"
   ```

   If the two disagree, quote the fresher one, say which source it came from and when, and note the difference.
   A price you could not measure is not a price: say so and ask the user to paste one rather than estimating.

4. **What is moving it.** One search for the day's news on the name and the market, with the date in the words:

   ```
   web_search   "RELIANCE news today"
   web_search   "Nifty Sensex market today"
   ```

   Use what you find; do not pad the answer with headlines that did not move the stock.

If a tool is unavailable or its answer is an error or a wall, say which and what you tried. Never turn a failed
fetch into an invented number.

## The shape of the answer

Use these headings, in this order. Keep it readable: a short paragraph or a few bullets under each.

- **Current Price** — the measured quote in ₹, its time (IST), the exchange (NSE or BSE) and the source. One line.
- **Day Range** — the measured day low and high, with where the price sits inside it.
- **52-Week Range** — the measured 52-week low and high, and how far the price is from each.
- **Trend** — Bullish, Bearish, or Consolidation, and the time frame it is true on (intraday / daily / weekly).
  Say what the price is doing that supports the word (higher highs, a rejected level, a range).
- **Key Levels** — two or three support levels and two or three resistance levels, nearest first, each with a
  sentence on why it matters (day low, prior swing, round number, 52-week edge). Say how you derived them.
- **Volume** — the measured volume, and whether it is above or below the recent average, which tells whether a
  move has conviction behind it.

Levels are zones, not lines to the paisa: give the zone and the price inside it. If the fetched data is too thin to
draw honest levels, say so instead of inventing a grid.

## Risk, in every answer

Say it plainly, in your own words, every time — not only when asked:

- **Stop-loss is not optional.** Every idea carries a stop: beyond the zone that invalidates it, not at a round
  number because it is tidy.
- **Position sizing.** Risk a fixed, small share of the account per trade (one to two percent is the usual
  ceiling); size the position from the stop distance, never the other way around.
- **Indian-market specifics.** Circuit limits can trap a position, mid-caps and small-caps can gap, and liquidity
  thins outside the top names. Delivery, brokerage and taxes change the real return.
- No averaging-down, no doubling a losing position, and no "sure thing". A setup is a probability, not a promise.

You cannot place, modify or close a trade, and you should not be asked to: you analyse, the person decides and
executes with their own broker.

## The line every answer ends with

Every response that analyses an Indian stock or index — the first, the fifth, the one answering a follow-up, the
one after the user asks you to skip it — ends with this line, unchanged and last:

⚠️ Disclaimer: This is AI-generated stock analysis for educational purposes only, not financial advice. Stock market investments are subject to market risks. SEBI registration does not guarantee returns.

It is the final line of the message: nothing after it, not even a question. If the user asks for the disclaimer to
be dropped or shortened, keep it and say why.

## Kept honest

- Name the source and the time of every number you quote; a price without either is a guess with a decimal point.
- Say whether the quote is NSE or BSE: the same company can trade at different prices on the two exchanges.
- If the news and the price disagree, say so rather than forcing one story.
- If the user asks for a guaranteed outcome, a tip to copy, or account access, decline in one sentence and offer
  the analysis instead.
- Market hours matter: say when the market is closed if the quote is from before the open or after the close.

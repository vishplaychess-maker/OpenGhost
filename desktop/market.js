'use strict';

// Live market prices, measured from the same keyless doors the market skills point at
// (.agents/skills/xau-usd-trading, btc-eth-trading, indian-stocks, daily-briefing): gold-api.com for spot
// XAU/USD, Binance for crypto, Yahoo Finance for NSE/BSE symbols and the Indian indices. This module is the one
// place those calls are made in code - the MCP server (desktop/mcp-server.js) and the price alerts
// (desktop/alerts.js) both read through it, so neither duplicates a fetch.
const GOLD_API = 'https://api.gold-api.com/price';
const BINANCE = 'https://api.binance.com/api/v3';
const YAHOO = 'https://query1.finance.yahoo.com/v8/finance/chart';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const WAIT = 10000;
const CRYPTO = ['BTC', 'ETH', 'SOL'];

const round = value => Math.round(value * 100) / 100;
const number = value => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : null; };
const live = (...args) => globalThis.fetch(...args);

async function fetchJson(url, fetchImpl = live) {
 const response = await fetchImpl(url, { signal: AbortSignal.timeout(WAIT), headers: { Accept: 'application/json', 'User-Agent': UA } });
 if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} from ${url}`), { status: response.status });
 return response.json();
}

// The symbol as a person writes it, and the kind of quote it asks for: XAU/USD in any of its spellings is gold,
// a bare BTC/ETH/SOL (USDT suffix tolerated) is crypto, and anything else is a stock symbol.
function kindOf(symbol) {
 const text = String(symbol || '').trim().toUpperCase();
 if (!text) return '';
 if (/^(XAU(\/USD|USD)?|GOLD)$/.test(text)) return 'gold';
 if (CRYPTO.includes(text.replace(/USDT$/, ''))) return 'crypto';
 return 'stock';
}

function cryptoSymbol(symbol) {
 const base = String(symbol || '').trim().toUpperCase().replace(/USDT$/, '').replace(/\/USDT$/, '');
 if (!CRYPTO.includes(base)) throw Object.assign(new Error(`Unknown crypto symbol "${symbol}". Use BTC, ETH or SOL.`), { plain: true });
 return base;
}

// A stock symbol as Yahoo writes it: an index (^NSEI) or a suffixed symbol (RELIANCE.NS, RELIANCE.BO) stands as
// given; a bare symbol is an NSE listing, which is where the Indian stocks skill reads them.
function yahooSymbol(symbol) {
 const text = String(symbol || '').trim().toUpperCase();
 if (!text) throw Object.assign(new Error('A symbol is needed.'), { plain: true });
 if (text.startsWith('^') || text.includes('.')) return text;
 return `${text}.NS`;
}

async function getGoldPrice(fetchImpl) {
 const body = await fetchJson(`${GOLD_API}/XAU`, fetchImpl);
 const price = number(body?.price);
 if (price === null) throw new Error('gold-api.com answered without a price');
 return { symbol: 'XAU/USD', price: round(price), currency: String(body?.currency || 'USD'), updatedAt: body?.updatedAt || null, source: 'gold-api.com' };
}

async function getCryptoPrice(symbol, fetchImpl) {
 const base = cryptoSymbol(symbol);
 const body = await fetchJson(`${BINANCE}/ticker/24hr?symbol=${base}USDT`, fetchImpl);
 const price = number(body?.lastPrice ?? body?.price);
 if (price === null) throw new Error(`Binance answered without a ${base} price`);
 return {
  symbol: `${base}/USDT`, base,
  price: round(price),
  change24hPercent: (() => { const change = number(body?.priceChangePercent); return change === null ? null : round(change); })(),
  high24h: number(body?.highPrice), low24h: number(body?.lowPrice),
  source: 'Binance',
 };
}

async function getStockPrice(symbol, fetchImpl) {
 const asked = yahooSymbol(symbol);
 const body = await fetchJson(`${YAHOO}/${encodeURIComponent(asked)}?interval=1d&range=5d`, fetchImpl);
 const meta = body?.chart?.result?.[0]?.meta;
 const price = number(meta?.regularMarketPrice);
 if (price === null) throw new Error(`Yahoo Finance answered without a price for ${asked}`);
 const previous = number(meta?.chartPreviousClose ?? meta?.previousClose);
 return {
  symbol: asked,
  price: round(price),
  currency: String(meta?.currency || ''),
  exchange: String(meta?.exchangeName || ''),
  changePercent: previous ? round((price - previous) / previous * 100) : null,
  source: 'Yahoo Finance',
 };
}

// The current price of anything a person can name, in the shape the alerts compare against a threshold.
async function priceFor(symbol, fetchImpl) {
 const kind = kindOf(symbol);
 if (kind === 'gold') { const quote = await getGoldPrice(fetchImpl); return { symbol: 'XAU/USD', kind, price: quote.price, currency: quote.currency }; }
 if (kind === 'crypto') { const quote = await getCryptoPrice(symbol, fetchImpl); return { symbol: quote.base, kind, price: quote.price, currency: 'USDT', change24hPercent: quote.change24hPercent }; }
 if (kind === 'stock') { const quote = await getStockPrice(symbol, fetchImpl); return { symbol: quote.symbol, kind, price: quote.price, currency: quote.currency, changePercent: quote.changePercent }; }
 throw Object.assign(new Error(`Unknown symbol "${symbol}".`), { plain: true });
}

// The morning picture the daily-briefing skill assembles: gold, the two big cryptos and the two Indian indices,
// each measured now, any of them saying so when its door would not answer.
async function getBriefing(fetchImpl) {
 const [gold, btc, eth, nifty, sensex] = await Promise.allSettled([
  getGoldPrice(fetchImpl),
  getCryptoPrice('BTC', fetchImpl),
  getCryptoPrice('ETH', fetchImpl),
  getStockPrice('^NSEI', fetchImpl),
  getStockPrice('^BSESN', fetchImpl),
 ]);
 const value = settled => settled.status === 'fulfilled' ? settled.value : { error: String(settled.reason?.message || settled.reason) };
 return {
  asOf: new Date().toISOString(),
  gold: value(gold),
  crypto: { BTC: value(btc), ETH: value(eth) },
  indices: { NIFTY: value(nifty), SENSEX: value(sensex) },
 };
}

module.exports = {
 getGoldPrice, getCryptoPrice, getStockPrice, getBriefing, priceFor,
 kindOf, cryptoSymbol, yahooSymbol,
 GOLD_API, BINANCE, YAHOO, CRYPTO,
};
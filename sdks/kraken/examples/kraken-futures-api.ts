import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  DerivativesClient,
  type FuturesCancelOrderParams,
  type FuturesGetCandlesParams,
  type FuturesInstrument,
  type FuturesSendOrderParams,
} from "@siebly/kraken-api";

const DAY = 86_400_000;
type Row = Record<string, unknown>;
type Resolution = FuturesGetCandlesParams["resolution"];
type TickType = FuturesGetCandlesParams["tickType"];
const intervals: Record<Resolution, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "12h": 43200,
  "1d": 86400,
  "1w": 604800,
};

export interface MarketRow {
  symbol: string;
  base: string;
  quote: string;
  contract: string;
  tradeable: boolean;
  postOnly: boolean;
  expiry: string | null;
  last: number | null;
  mark: number | null;
  index: number | null;
  bid: number | null;
  ask: number | null;
  spreadBps: number | null;
  basisPercent: number | null;
  annualisedBasisPercent: number | null;
  change24hPercent: number | null;
  volume24h: number | null;
  volumeQuote24h: number | null;
  openInterest: number | null;
  openInterestQuote: number | null;
  fundingRatePercent: number | null;
  predictedFundingRatePercent: number | null;
  tickSize: number | null;
  contractSize: number | null;
  sizeStep: number | null;
}

export interface CandleRow {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

function need(value: string | undefined, label: string): string {
  if (value === undefined || value === "")
    throw new Error("Missing " + label + ".");
  return value;
}
function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function positive(
  value: string | undefined,
  fallback: number | undefined,
  label: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isFinite(n) || n <= 0)
    throw new Error("--" + label + " must be a positive number.");
  return n;
}
function integer(
  value: string | undefined,
  fallback: number,
  label: string,
  max = 100_000,
): number {
  const n = positive(value, fallback, label);
  if (!Number.isSafeInteger(n) || n > max)
    throw new Error(
      "--" + label + " must be an integer from 1 to " + max + ".",
    );
  return n;
}
function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
const pct = (n: number): number => Number(n.toFixed(8));
const normalBase = (value: string | undefined): string => {
  const v = (value ?? "").toUpperCase();
  return v === "XBT" ? "BTC" : v;
};

export function notional(
  i: FuturesInstrument,
  size: number,
  price: number,
): number {
  const contractSize = i.contractSize ?? 1;
  return i.type === "futures_inverse"
    ? size * contractSize
    : size * contractSize * price;
}

const publicClient = new DerivativesClient({}, { timeout: 20_000 });
const cache = new Map<string, { at: number; promise: Promise<unknown> }>();
let useCache = false;
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (!useCache) return load();
  const current = cache.get(key);
  if (current && Date.now() - current.at < 5_000)
    return current.promise as Promise<T>;
  const promise = load();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
  });
  return promise;
}

const instruments = () =>
  cached(
    "instruments",
    async () => (await publicClient.getInstruments()).instruments,
  );

async function instrument(symbol: string): Promise<FuturesInstrument> {
  const found = (await instruments()).find(
    (i) => i.symbol.toUpperCase() === symbol.toUpperCase(),
  );
  if (!found)
    throw new Error(
      "Unknown Kraken Futures symbol: " +
        symbol +
        ". Run markets to list contracts.",
    );
  return found;
}

async function markets() {
  const [list, tickers] = await Promise.all([
    instruments(),
    cached("tickers", async () => (await publicClient.getTickers()).tickers),
  ]);
  const bySymbol = new Map(tickers.map((t) => [t.symbol.toUpperCase(), t]));
  const now = Date.now();
  const rows = list.map((i): MarketRow => {
    const t = bySymbol.get(i.symbol.toUpperCase());
    const bid = num(t?.bid);
    const ask = num(t?.ask);
    const mark = num(t?.markPrice);
    const index = num(t?.indexPrice);
    const mid =
      bid !== null && ask !== null && bid > 0 && ask > 0
        ? (bid + ask) / 2
        : null;
    const basis =
      t && mark !== null && index !== null && index > 0
        ? ((mark - index) / index) * 100
        : null;
    const remaining = i.lastTradingTime
      ? Date.parse(i.lastTradingTime) - now
      : 0;
    const oi = num(t?.openInterest);
    const funding = num(t?.relativeFundingRate);
    const predicted = num(t?.relativeFundingRatePrediction);
    return {
      symbol: i.symbol.toUpperCase(),
      base: normalBase(i.base ?? t?.pair.split(":")[0]),
      quote: (i.quote ?? t?.pair.split(":")[1] ?? "").toUpperCase(),
      contract:
        i.type === "futures_inverse"
          ? "inverse"
          : i.lastTradingTime
            ? "linear dated"
            : "linear perpetual",
      tradeable: i.tradeable && !t?.suspended,
      postOnly: Boolean(i.postOnly || t?.postOnly),
      expiry: i.lastTradingTime ?? null,
      last: num(t?.last),
      mark,
      index,
      bid,
      ask,
      spreadBps:
        mid !== null && bid !== null && ask !== null
          ? pct(((ask - bid) / mid) * 10_000)
          : null,
      basisPercent: basis === null ? null : pct(basis),
      annualisedBasisPercent:
        basis !== null && remaining >= 3_600_000
          ? pct((basis * 365 * DAY) / remaining)
          : null,
      change24hPercent: num(t?.change24h),
      volume24h: num(t?.vol24h),
      volumeQuote24h: num(t?.volumeQuote),
      openInterest: oi,
      openInterestQuote:
        oi !== null && mark !== null ? pct(notional(i, oi, mark)) : null,
      fundingRatePercent: funding === null ? null : pct(funding * 100),
      predictedFundingRatePercent:
        predicted === null ? null : pct(predicted * 100),
      tickSize: num(i.tickSize),
      contractSize: num(i.contractSize),
      sizeStep:
        i.contractValueTradePrecision === undefined
          ? null
          : 10 ** -i.contractValueTradePrecision,
    };
  });
  return { rows, map: new Map(list.map((i) => [i.symbol.toUpperCase(), i])) };
}

function selectMarkets(
  rows: MarketRow[],
  get: (name: string) => string | undefined,
  includeAll = false,
): MarketRow[] {
  const base = get("base");
  const contract = get("contract");
  if (
    contract &&
    !["perpetual", "dated", "linear", "inverse"].includes(contract)
  ) {
    throw new Error("--contract must be perpetual, dated, linear or inverse.");
  }
  const search = (get("search") ?? "").toUpperCase();
  const sort = get("sort") ?? "volume";
  const keys: Record<string, (m: MarketRow) => number> = {
    volume: (m) => -(m.volumeQuote24h ?? 0),
    interest: (m) => -(m.openInterestQuote ?? 0),
    change: (m) => -Math.abs(m.change24hPercent ?? 0),
    funding: (m) => -Math.abs(m.fundingRatePercent ?? 0),
    basis: (m) => -Math.abs(m.basisPercent ?? 0),
    expiry: (m) => (m.expiry ? Date.parse(m.expiry) : Infinity),
  };
  if (!Object.prototype.hasOwnProperty.call(keys, sort))
    throw new Error("Unknown --sort: " + sort + ".");
  return rows
    .filter((m) => includeAll || m.tradeable)
    .filter((m) => !base || m.base === normalBase(base))
    .filter(
      (m) => !search || m.symbol.includes(search) || m.base.includes(search),
    )
    .filter((m) => {
      if (!contract) return true;
      if (contract === "perpetual") return m.expiry === null;
      if (contract === "dated") return m.expiry !== null;
      if (contract === "inverse") return m.contract === "inverse";
      return m.contract.startsWith("linear");
    })
    .sort((a, b) => {
      const x = keys[sort](a);
      const y = keys[sort](b);
      return x === y ? a.symbol.localeCompare(b.symbol) : x < y ? -1 : 1;
    });
}

async function book(
  symbol: string,
  depth: number,
  side: "buy" | "sell",
  size?: number,
) {
  const i = await instrument(symbol);
  const { orderBook } = await publicClient.getOrderbook({ symbol: i.symbol });
  const clean = (levels: [number, number][], descending: boolean) =>
    levels
      .map(([price, quantity]) => ({
        price: Number(price),
        size: Number(quantity),
      }))
      .filter((l) => l.price > 0 && l.size > 0)
      .sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
  const bids = clean(orderBook.bids, true);
  const asks = clean(orderBook.asks, false);
  const mid = bids[0] && asks[0] ? (bids[0].price + asks[0].price) / 2 : null;
  const topBids = bids.slice(0, depth);
  const topAsks = asks.slice(0, depth);
  const bidSize = topBids.reduce((s, l) => s + l.size, 0);
  const askSize = topAsks.reduce((s, l) => s + l.size, 0);
  let estimate = null;
  if (size !== undefined) {
    let remaining = size;
    let filled = 0;
    let quoteValue = 0;
    let baseValue = 0;
    for (const level of side === "buy" ? asks : bids) {
      if (remaining <= 1e-12) break;
      const take = Math.min(remaining, level.size);
      const value = notional(i, take, level.price);
      quoteValue += value;
      baseValue += value / level.price;
      filled += take;
      remaining -= take;
    }
    const average = baseValue > 0 ? quoteValue / baseValue : null;
    estimate = {
      side,
      requestedSize: size,
      estimatedFilledSize: Number(filled.toPrecision(12)),
      fullyCovered: remaining <= Math.max(1e-12, size * 1e-9),
      averagePrice: average,
      quoteValue,
      quote: i.quote ?? null,
      differenceFromMidBps:
        average !== null && mid !== null
          ? pct(
              ((side === "buy" ? average - mid : mid - average) / mid) * 10_000,
            )
          : null,
    };
  }
  return {
    symbol: i.symbol.toUpperCase(),
    time: new Date().toISOString(),
    mid,
    imbalance:
      bidSize + askSize > 0 ? (bidSize - askSize) / (bidSize + askSize) : null,
    bids: topBids,
    asks: topAsks,
    estimate,
  };
}

function parseDate(value: string, label: string): number {
  const s =
    /^\d{4}-\d{2}-\d{2}T/.test(value) && !/(Z|[+-]\d\d:?\d\d)$/.test(value)
      ? value + "Z"
      : value;
  const n = Date.parse(s);
  if (!Number.isFinite(n)) throw new Error("Invalid --" + label + ": " + value);
  return n;
}

interface CandleFile {
  version: 1;
  symbol: string;
  resolution: Resolution;
  tickType: TickType;
  candles: CandleRow[];
  gaps: { from: string; to: string; missing: number }[];
}

function resolution(value: string | undefined): Resolution {
  const v = value ?? "1h";
  if (!Object.prototype.hasOwnProperty.call(intervals, v)) {
    throw new Error(
      "--interval must be one of " + Object.keys(intervals).join(", ") + ".",
    );
  }
  return v as Resolution;
}
function tickType(value: string | undefined): TickType {
  const v = value ?? "trade";
  if (v !== "trade" && v !== "mark" && v !== "spot")
    throw new Error("--price-type must be trade, mark or spot.");
  return v;
}

async function candles(
  symbol: string,
  res: Resolution,
  type: TickType,
  start: number,
  end: number,
  maxPages: number,
  previous: CandleRow[] = [],
): Promise<CandleFile> {
  const i = await instrument(symbol);
  const step = intervals[res];
  const collected = new Map<number, CandleRow>();
  for (const c of previous) collected.set(Date.parse(c.time), c);
  let cursor = Math.floor(start / 1000);
  let done = false;
  for (let page = 0; page < maxPages; page++) {
    const response = await publicClient.getCandles({
      symbol: i.symbol,
      tickType: type,
      resolution: res,
      from: cursor,
      to: Math.floor(end / 1000),
      count: 1000,
    });
    for (const c of response.candles) {
      if (c.time > end) continue;
      collected.set(c.time, {
        time: new Date(c.time).toISOString(),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume),
        closed: c.time + step * 1000 <= Date.now(),
      });
    }
    if (!response.more_candles || !response.candles.length) {
      done = true;
      break;
    }
    const next =
      Math.floor(Math.max(...response.candles.map((c) => c.time)) / 1000) +
      step;
    if (next > Math.floor(end / 1000)) {
      done = true;
      break;
    }
    if (next <= cursor)
      throw new Error("Kraken candle pagination did not advance.");
    cursor = next;
    await sleep(200);
  }
  if (!done)
    throw new Error(
      "Reached the candle page limit. Increase --max-pages or narrow the date range.",
    );
  const rows = [...collected.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c);
  const gaps: CandleFile["gaps"] = [];
  for (let n = 1; n < rows.length; n++) {
    const a = Date.parse(rows[n - 1].time);
    const b = Date.parse(rows[n].time);
    const missing = Math.round((b - a) / (step * 1000)) - 1;
    if (missing > 0) {
      gaps.push({
        from: new Date(a + step * 1000).toISOString(),
        to: new Date(b - step * 1000).toISOString(),
        missing,
      });
    }
  }
  return {
    version: 1,
    symbol: i.symbol.toUpperCase(),
    resolution: res,
    tickType: type,
    candles: rows,
    gaps,
  };
}

async function funding(
  symbol: string,
  days: number,
  group: string,
): Promise<Row[]> {
  const i = await instrument(symbol);
  if (i.lastTradingTime)
    throw new Error(
      "Funding applies to perpetual contracts. " +
        i.symbol +
        " is a dated contract.",
    );
  const { rates } = await publicClient.getHistoricalFundingRates({
    symbol: i.symbol,
  });
  const start = Date.now() - days * DAY;
  const rows = rates
    .filter((r) => Date.parse(r.timestamp) >= start)
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  if (group === "none") {
    return rows.map((r) => ({
      time: r.timestamp,
      symbol: i.symbol.toUpperCase(),
      fundingRate: r.fundingRate,
      relativeFundingPercent: pct(r.relativeFundingRate * 100),
    }));
  }
  if (group !== "day" && group !== "all")
    throw new Error("--group must be none, day or all.");
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const key = group === "day" ? r.timestamp.slice(0, 10) : "all";
    const values = groups.get(key) ?? [];
    values.push(r.relativeFundingRate * 100);
    groups.set(key, values);
  }
  return [...groups.entries()].map(([period, values]) => {
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = sum / values.length;
    return {
      period,
      symbol: i.symbol.toUpperCase(),
      samples: values.length,
      totalPercent: pct(sum),
      averagePercent: pct(mean),
      minimumPercent: pct(Math.min(...values)),
      maximumPercent: pct(Math.max(...values)),
      simpleAnnualisedPercent: pct(mean * 24 * 365),
      positiveSamples: values.filter((v) => v > 0).length,
      negativeSamples: values.filter((v) => v < 0).length,
    };
  });
}

async function trades(symbol: string, minimum: number, type?: string) {
  const i = await instrument(symbol);
  const { history } = await publicClient.getTradeHistory({ symbol: i.symbol });
  return history
    .map((t) => {
      const size = Number(t.size ?? 0);
      return {
        time: t.time,
        id: t.uid ?? null,
        symbol: i.symbol.toUpperCase(),
        side: t.side ?? null,
        type: t.type ?? null,
        price: t.price,
        size,
        quoteValue: notional(i, size, t.price),
        quote: i.quote ?? null,
      };
    })
    .filter((t) => t.quoteValue >= minimum && (!type || t.type === type))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

function privateClient(): DerivativesClient {
  const apiKey = process.env.KRAKEN_FUTURES_API_KEY;
  const apiSecret = process.env.KRAKEN_FUTURES_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error(
      "Set KRAKEN_FUTURES_API_KEY and KRAKEN_FUTURES_API_SECRET to Kraken Futures credentials.",
    );
  }
  return new DerivativesClient({ apiKey, apiSecret }, { timeout: 20_000 });
}

export function positionPnl(
  i: FuturesInstrument,
  side: "long" | "short",
  size: number,
  entry: number,
  mark: number,
): { value: number; currency: string | null } {
  const direction = side === "long" ? 1 : -1;
  const contractSize = i.contractSize ?? 1;
  if (i.type === "futures_inverse") {
    return {
      value: direction * size * contractSize * (1 / entry - 1 / mark),
      currency: i.base ?? null,
    };
  }
  return {
    value: direction * size * contractSize * (mark - entry),
    currency: i.quote ?? null,
  };
}

async function account() {
  const client = privateClient();
  const [accounts, positions, orders, fills, market] = await Promise.all([
    client.getAccounts(),
    client.getOpenPositions(),
    client.getOpenOrders(),
    client.getFills(),
    markets(),
  ]);
  const wallets: Row[] = [];
  for (const [name, wallet] of Object.entries(accounts.accounts)) {
    if (!wallet) continue;
    if (wallet.type === "multiCollateralMarginAccount") {
      wallets.push({
        wallet: name,
        type: wallet.type,
        portfolioValue: wallet.portfolioValue,
        availableMargin: wallet.availableMargin,
        initialMargin: wallet.initialMargin,
        maintenanceMargin: wallet.maintenanceMargin,
        unrealisedPnl: wallet.pnl,
      });
    } else if (wallet.type === "marginAccount") {
      wallets.push({
        wallet: name,
        type: wallet.type,
        portfolioValue: wallet.auxiliary.pv,
        availableMargin: wallet.auxiliary.af,
        initialMargin: wallet.marginRequirements.im,
        maintenanceMargin: wallet.marginRequirements.mm,
        unrealisedPnl: wallet.auxiliary.pnl,
      });
    } else {
      wallets.push({
        wallet: name,
        type: wallet.type,
        balances: wallet.balances,
      });
    }
  }
  return {
    wallets,
    positions: positions.openPositions.map((p) => {
      const i = market.map.get(p.symbol.toUpperCase());
      const mark =
        market.rows.find((m) => m.symbol === p.symbol.toUpperCase())?.mark ??
        null;
      const pnl =
        i && mark !== null && mark > 0 && p.price > 0
          ? positionPnl(i, p.side, p.size, p.price, mark)
          : null;
      return {
        ...p,
        mark,
        estimatedUnrealisedPnl: pnl?.value ?? null,
        estimatedPnlCurrency: pnl?.currency ?? null,
      };
    }),
    openOrders: orders.openOrders,
    recentFills: fills.fills,
  };
}

function decimalPlaces(value: string): number {
  return (value.split(".")[1] ?? "").replace(/0+$/, "").length;
}
function multiple(value: number, step: number): boolean {
  const ratio = value / step;
  return (
    Math.abs(ratio - Math.round(ratio)) <= 1e-7 * Math.max(1, Math.abs(ratio))
  );
}

async function save(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, { mode: 0o600 });
}
function cell(value: unknown): string {
  let s =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (
    /^[=+@\t\r]/.test(s) ||
    (s.startsWith("-") && !/^-\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s))
  )
    s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
interface Output {
  format: string;
  out?: string;
}
async function output(
  data: unknown,
  options: Output,
  csvData?: object[],
): Promise<void> {
  let text: string;
  if (options.format === "csv") {
    const rows = (csvData ?? (Array.isArray(data) ? data : null)) as
      | Row[]
      | null;
    if (!rows)
      throw new Error(
        "This command returns a structured report. Use JSON output.",
      );
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    text =
      [
        columns.join(","),
        ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
      ].join("\n") + "\n";
  } else if (
    options.format === "table" &&
    Array.isArray(data) &&
    !options.out
  ) {
    console.table(data);
    return;
  } else {
    text = JSON.stringify(data, null, 2) + "\n";
  }
  if (options.out) await save(options.out, text);
  else process.stdout.write(text);
}

const HELP = [
  "Kraken Futures API",
  "",
  "Public commands:",
  "  markets                         List and filter futures contracts",
  "  contract --symbol PF_XBTUSD     Specification, margin levels and status",
  "  curve --base BTC                Compare perpetual and dated contracts",
  "  book --symbol PF_XBTUSD         Sorted order book and estimated execution",
  "  candles --symbol PF_XBTUSD      Paginated historical candles",
  "  funding --symbol PF_XBTUSD      Funding history and summaries",
  "  trades --symbol PF_XBTUSD       Recent public trades and liquidations",
  "  snapshot --out FILE             Save a market snapshot",
  "  watch                           Poll and print changes as JSON Lines",
  "  serve --port 3000               Local dashboard and read-only JSON API",
  "",
  "Account commands:",
  "  account                         Wallets, positions, open orders and fills",
  "  order                           Preview a limit or post-only order",
  "  cancel --order-id ID            Preview cancellation of an open order",
  "",
  "Options:",
  "  --symbol PF_XBTUSD --base BTC --search XBT",
  "  --contract perpetual|dated|linear|inverse",
  "  --sort volume|interest|change|funding|basis|expiry",
  "  --limit 20 --all --depth 10 --side buy|sell --size 0.01 --price 40000",
  "  --post-only --reduce-only --order-id ID",
  "  --interval 1h --price-type trade|mark|spot --days 7",
  "  --since 2026-12-01 --until 2026-12-02 --input FILE --closed --max-pages 20",
  "  --group none|day|all --min 10000 --type fill|liquidation",
  "  --seconds 10 --count 5 --port 3000",
  "  --format json|csv|table --out FILE --send",
].join("\n");

const dashboardScript = `
let selected='';
const el=id=>document.getElementById(id);
function table(id,rows,cols){
 const t=document.createElement('table'),h=document.createElement('tr');
 for(const c of cols){const x=document.createElement('th');x.textContent=c;h.appendChild(x);}t.appendChild(h);
 for(const r of rows){const tr=document.createElement('tr');
  for(const c of cols){const td=document.createElement('td'),v=r[c];
   td.textContent=v==null?'':typeof v==='number'?String(Number(v.toPrecision(8))):String(v);
   if(c==='symbol'){const b=document.createElement('button');b.textContent=td.textContent;b.onclick=()=>{selected=String(v);detail();};td.replaceChildren(b);}
   tr.appendChild(td);}
  t.appendChild(tr);}
 el(id).replaceChildren(t);
}
async function get(path){const r=await fetch(path);if(!r.ok)throw new Error(await r.text());return r.json();}
async function refresh(){try{
 const q=new URLSearchParams({search:el('search').value,contract:el('kind').value,sort:el('sort').value,limit:'100'});
 const rows=await get('/api/markets?'+q);
 table('markets',rows,['symbol','contract','expiry','mark','index','spreadBps','basisPercent','change24hPercent','openInterestQuote','fundingRatePercent']);
 el('status').textContent='Updated '+new Date().toLocaleTimeString('en-GB');
 if(!selected&&rows.length)selected=rows[0].symbol;
 if(selected)await detail();
 }catch(e){el('status').textContent=String(e);}}
async function detail(){try{
 const current=selected,s=encodeURIComponent(current);el('selected').textContent=current;
 const b=await get('/api/book?symbol='+s);
 if(current!==selected)return;
 table('bids',b.bids,['price','size']);table('asks',b.asks,['price','size']);
 const f=await fetch('/api/funding?symbol='+s+'&days=7&group=day');
 if(current!==selected)return;
 if(f.ok)table('funding',await f.json(),['period','samples','totalPercent','averagePercent']);
 else el('funding').textContent=await f.text();
 }catch(e){el('status').textContent=String(e);}}
let timer;el('search').oninput=()=>{clearTimeout(timer);timer=setTimeout(refresh,250);};
el('kind').onchange=refresh;el('sort').onchange=refresh;
refresh();setInterval(refresh,15000);
`;

const dashboard = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Kraken Futures</title>',
  "<style>body{font:15px system-ui,sans-serif;margin:24px;color:#17202a}table{border-collapse:collapse;width:100%}",
  "th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}.wrap{overflow:auto}",
  "input,select,button{margin:4px 4px 12px 0;padding:6px}.cols{display:grid;grid-template-columns:1fr 1fr;gap:20px}</style>",
  '</head><body><h1>Kraken Futures</h1><p id="status"></p>',
  '<input id="search" placeholder="Search contracts" aria-label="Search contracts">',
  '<select id="kind" aria-label="Contract type"><option value="">All contracts</option>',
  '<option value="perpetual">Perpetual</option><option value="dated">Dated</option></select>',
  '<select id="sort" aria-label="Sort"><option value="volume">Volume</option><option value="interest">Open interest</option>',
  '<option value="change">24h change</option><option value="funding">Funding</option><option value="expiry">Expiry</option></select>',
  '<div class="wrap" id="markets"></div><h2 id="selected"></h2>',
  '<div class="cols"><div><h3>Bids</h3><div id="bids"></div></div><div><h3>Asks</h3><div id="asks"></div></div></div>',
  '<h3>Funding by day</h3><div id="funding"></div><script>',
  dashboardScript,
  "</script></body></html>",
].join("\n");

async function serve(port: number): Promise<void> {
  useCache = true;
  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (
          req.headers.host !== "127.0.0.1:" + port &&
          req.headers.host !== "localhost:" + port
        ) {
          res.writeHead(403).end("Forbidden");
          return;
        }
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        const get = (name: string) => url.searchParams.get(name) || undefined;
        const symbol = (get("symbol") ?? "PF_XBTUSD").toUpperCase();
        for (const [key, entry] of cache) {
          if (Date.now() - entry.at >= 5_000) cache.delete(key);
        }
        let data: unknown;
        if (url.pathname === "/") {
          res
            .writeHead(200, { "content-type": "text/html; charset=utf-8" })
            .end(dashboard);
          return;
        } else if (url.pathname === "/api/markets") {
          data = selectMarkets((await markets()).rows, get).slice(
            0,
            integer(get("limit"), 20, "limit", 1000),
          );
        } else if (url.pathname === "/api/book") {
          data = await cached("book:" + symbol, () => book(symbol, 10, "buy"));
        } else if (url.pathname === "/api/funding") {
          const days = positive(get("days"), 7, "days");
          const group = get("group") ?? "day";
          data = await cached(
            "funding:" + symbol + ":" + days + ":" + group,
            () => funding(symbol, days, group),
          );
        } else {
          res.writeHead(404).end("Not found");
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json" + "; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(data));
      } catch (error) {
        res
          .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
          .end(describe(error));
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  console.error("Dashboard: http://127.0.0.1:" + port);
  await new Promise<void>((resolve) => {
    const stop = () => {
      server.closeAllConnections();
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

async function main(): Promise<void> {
  const strings = [
    "symbol",
    "base",
    "contract",
    "search",
    "sort",
    "limit",
    "depth",
    "side",
    "size",
    "price",
    "order-id",
    "interval",
    "price-type",
    "days",
    "since",
    "until",
    "input",
    "max-pages",
    "group",
    "min",
    "type",
    "seconds",
    "count",
    "port",
    "format",
    "out",
  ];
  const options: Record<string, { type: "string" | "boolean" }> = {};
  for (const s of strings) options[s] = { type: "string" };
  for (const s of ["all", "post-only", "reduce-only", "closed", "send", "help"])
    options[s] = { type: "boolean" };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options,
  });
  const v = (name: string): string | undefined => {
    const x = values[name];
    return typeof x === "string" ? x : undefined;
  };
  const flag = (name: string): boolean => values[name] === true;
  const command = positionals[0] ?? "help";
  if (command === "help" || flag("help")) {
    console.log(HELP);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  const format = v("format") ?? "json";
  if (!["json", "csv", "table"].includes(format))
    throw new Error("--format must be json, csv or table.");
  const out: Output = { format, out: v("out") };
  const symbol = (v("symbol") ?? "PF_XBTUSD").toUpperCase();
  const sideValue = v("side") ?? "buy";
  if (sideValue !== "buy" && sideValue !== "sell")
    throw new Error("--side must be buy or sell.");
  const side: "buy" | "sell" = sideValue;
  if (flag("send") && command !== "order" && command !== "cancel") {
    throw new Error("--send applies only to order and cancel.");
  }

  switch (command) {
    case "markets": {
      const data = await markets();
      await output(
        selectMarkets(data.rows, v, flag("all")).slice(
          0,
          integer(v("limit"), 20, "limit"),
        ),
        out,
      );
      return;
    }
    case "contract": {
      const i = await instrument(symbol);
      const [data, status] = await Promise.all([
        markets(),
        publicClient.getInstrumentStatus({ symbol: i.symbol }),
      ]);
      await output(
        {
          market: data.rows.find((m) => m.symbol === i.symbol.toUpperCase()),
          specification: {
            type: i.type,
            pair: i.pair ?? null,
            category: i.category ?? null,
            contractSize: i.contractSize ?? null,
            tickSize: i.tickSize ?? null,
            maxPositionSize: i.maxPositionSize ?? null,
            openingDate: i.openingDate ?? null,
            lastTradingTime: i.lastTradingTime ?? null,
          },
          status: {
            experiencingDislocation: status.experiencingDislocation,
            priceDislocationDirection: status.priceDislocationDirection,
            experiencingExtremeVolatility: status.experiencingExtremeVolatility,
          },
          marginLevels: i.marginLevels ?? [],
          retailMarginLevels: i.retailMarginLevels ?? [],
        },
        out,
      );
      return;
    }
    case "curve": {
      const base = normalBase(need(v("base"), "--base"));
      const data = await markets();
      const rows = data.rows
        .filter((m) => m.base === base && m.tradeable)
        .sort((a, b) => {
          const x = a.expiry ? Date.parse(a.expiry) : 0;
          const y = b.expiry ? Date.parse(b.expiry) : 0;
          return x - y || a.symbol.localeCompare(b.symbol);
        });
      const perpetual = rows.find((m) => m.contract === "linear perpetual");
      await output(
        rows.map((m) => ({
          symbol: m.symbol,
          contract: m.contract,
          expiry: m.expiry,
          daysToExpiry: m.expiry
            ? Number(((Date.parse(m.expiry) - Date.now()) / DAY).toFixed(2))
            : null,
          mark: m.mark,
          index: m.index,
          basisPercent: m.basisPercent,
          annualisedBasisPercent: m.annualisedBasisPercent,
          differenceFromPerpetualPercent:
            perpetual?.mark && m.mark !== null && perpetual.quote === m.quote
              ? pct(((m.mark - perpetual.mark) / perpetual.mark) * 100)
              : null,
          openInterest: m.openInterest,
        })),
        out,
      );
      return;
    }
    case "book": {
      const data = await book(
        symbol,
        integer(v("depth"), 10, "depth", 1000),
        side,
        v("size") === undefined
          ? undefined
          : positive(v("size"), undefined, "size"),
      );
      const levels = (["bids", "asks"] as const).flatMap((key) =>
        data[key].map((l, index) => ({
          symbol: data.symbol,
          side: key === "bids" ? "bid" : "ask",
          level: index + 1,
          ...l,
        })),
      );
      await output(data, out, levels);
      return;
    }
    case "candles": {
      let res = resolution(v("interval"));
      let type = tickType(v("price-type"));
      const end = v("until")
        ? parseDate(need(v("until"), "--until"), "until")
        : Date.now();
      let start = v("since")
        ? parseDate(need(v("since"), "--since"), "since")
        : end - positive(v("days"), 7, "days") * DAY;
      let previous: CandleRow[] = [];
      if (v("input")) {
        const saved = JSON.parse(
          await readFile(need(v("input"), "--input"), "utf8"),
        ) as CandleFile;
        if (
          saved.version !== 1 ||
          !Array.isArray(saved.candles) ||
          saved.symbol !== symbol
        ) {
          throw new Error(
            "--input must be a candle JSON file for the same symbol.",
          );
        }
        if (
          (v("interval") && saved.resolution !== res) ||
          (v("price-type") && saved.tickType !== type)
        ) {
          throw new Error(
            "The saved candles use a different interval or price type.",
          );
        }
        if (v("since") || v("days"))
          throw new Error(
            "--input continues a saved file; do not combine it with --since or --days.",
          );
        res = resolution(saved.resolution);
        type = tickType(saved.tickType);
        previous = saved.candles;
        if (previous.length)
          start = Date.parse(previous[previous.length - 1].time);
      }
      if (start > end) throw new Error("The start must not be after the end.");
      const data = await candles(
        symbol,
        res,
        type,
        start,
        end,
        integer(v("max-pages"), 20, "max-pages", 1000),
        previous,
      );
      const selected = flag("closed")
        ? data.candles.filter((c) => c.closed)
        : data.candles;
      if (data.gaps.length)
        console.error(
          "Found " + data.gaps.length + " gaps in the returned candle series.",
        );
      if (format === "json") await output({ ...data, candles: selected }, out);
      else await output(selected, out);
      return;
    }
    case "funding":
      await output(
        await funding(
          symbol,
          positive(v("days"), 7, "days"),
          v("group") ?? "day",
        ),
        out,
      );
      return;
    case "trades": {
      const minimum =
        v("min") === undefined ? 0 : positive(v("min"), undefined, "min");
      await output(await trades(symbol, minimum, v("type")), out);
      return;
    }
    case "snapshot": {
      const data = await markets();
      const rows = selectMarkets(data.rows, v, flag("all"));
      await output(
        { version: 1, time: new Date().toISOString(), markets: rows },
        out,
        rows,
      );
      return;
    }
    case "watch": {
      if (format !== "json")
        throw new Error("watch writes JSON Lines; omit --format.");
      const symbols = [
        ...new Set(
          (v("symbol") ?? "PF_XBTUSD,PF_ETHUSD")
            .split(",")
            .map((s) => s.trim().toUpperCase()),
        ),
      ];
      const available = await instruments();
      for (const s of symbols) {
        if (!available.some((i) => i.symbol.toUpperCase() === s))
          throw new Error("Unknown Kraken Futures symbol: " + s);
      }
      const seconds = integer(v("seconds"), 10, "seconds", 86_400);
      const count =
        v("count") === undefined ? Infinity : integer(v("count"), 1, "count");
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      const previous = new Map<string, MarketRow>();
      if (v("out"))
        await mkdir(dirname(need(v("out"), "--out")), { recursive: true });
      try {
        for (let n = 0; n < count && !controller.signal.aborted; n++) {
          try {
            const data = await markets();
            for (const s of symbols) {
              const current = data.rows.find((m) => m.symbol === s);
              if (!current) continue;
              const before = previous.get(s);
              const row = {
                time: new Date().toISOString(),
                symbol: s,
                tradeable: current.tradeable,
                mark: current.mark,
                markChangePercent:
                  before?.mark && current.mark !== null
                    ? pct(((current.mark - before.mark) / before.mark) * 100)
                    : null,
                openInterest: current.openInterest,
                openInterestChange:
                  before?.openInterest != null && current.openInterest !== null
                    ? Number(
                        (current.openInterest - before.openInterest).toFixed(8),
                      )
                    : null,
                fundingRatePercent: current.fundingRatePercent,
                basisPercent: current.basisPercent,
              };
              previous.set(s, current);
              const line = JSON.stringify(row) + "\n";
              if (v("out"))
                await appendFile(need(v("out"), "--out"), line, {
                  mode: 0o600,
                });
              process.stdout.write(line);
            }
          } catch (error) {
            console.error("Watch error:", describe(error));
            process.exitCode = 1;
          }
          if (n + 1 < count) {
            try {
              await sleep(seconds * 1000, undefined, {
                signal: controller.signal,
              });
            } catch {
              break;
            }
          }
        }
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
      return;
    }
    case "serve":
      await serve(integer(v("port"), 3000, "port", 65535));
      return;
    case "account":
      await output(await account(), out);
      return;
    case "order": {
      const i = await instrument(symbol);
      if (!i.tradeable)
        throw new Error(i.symbol + " is not currently tradeable.");
      const rawSize = need(v("size"), "--size");
      const rawPrice = need(v("price"), "--price");
      if (!/^\d+(\.\d+)?$/.test(rawSize) || !/^\d+(\.\d+)?$/.test(rawPrice)) {
        throw new Error("--size and --price must be positive decimal numbers.");
      }
      const size = positive(rawSize, undefined, "size");
      const price = positive(rawPrice, undefined, "price");
      const precision = i.contractValueTradePrecision;
      if (precision !== undefined) {
        const step = 10 ** -precision;
        if (
          (precision >= 0 && decimalPlaces(rawSize) > precision) ||
          !multiple(size, step)
        ) {
          throw new Error(
            "Size must be a multiple of " + step + " for " + i.symbol + ".",
          );
        }
      }
      if (i.tickSize && !multiple(price, i.tickSize)) {
        throw new Error(
          "Price must be a multiple of the tick size " + i.tickSize + ".",
        );
      }
      if (i.maxPositionSize !== undefined && size > i.maxPositionSize) {
        throw new Error(
          "Size exceeds the maximum position size for " + i.symbol + ".",
        );
      }
      if (i.postOnly && !flag("post-only"))
        throw new Error(i.symbol + " is post-only. Add --post-only.");
      const request: FuturesSendOrderParams = {
        orderType: flag("post-only") ? "post" : "lmt",
        symbol: i.symbol,
        side,
        size,
        limitPrice: price,
        reduceOnly: flag("reduce-only"),
        cliOrdId: randomUUID(),
      };
      const preview = {
        request,
        orderValue: notional(i, size, price),
        quote: i.quote ?? null,
      };
      if (!flag("send")) {
        await output({ dryRun: true, ...preview }, out);
        return;
      }
      const client = privateClient();
      try {
        const response = await client.submitOrder(request);
        await output(
          { dryRun: false, ...preview, result: response.sendStatus },
          out,
        );
        if (
          !["placed", "partiallyFilled", "filled"].includes(
            response.sendStatus.status,
          )
        )
          process.exitCode = 1;
      } catch (error) {
        throw new Error(
          "Order failed or its result is unknown. Check open orders and fills for client order ID " +
            request.cliOrdId +
            " before retrying. " +
            describe(error),
        );
      }
      return;
    }
    case "cancel": {
      const id = need(v("order-id"), "--order-id");
      const client = privateClient();
      const { openOrders } = await client.getOpenOrders();
      const order = openOrders.find((o) => o.order_id === id);
      if (!order) throw new Error("No open order with ID " + id + ".");
      const request: FuturesCancelOrderParams = { order_id: id };
      if (!flag("send")) {
        await output({ dryRun: true, request, order }, out);
        return;
      }
      const response = await client.cancelOrder(request);
      await output(
        { dryRun: false, request, result: response.cancelStatus },
        out,
      );
      if (response.cancelStatus.status !== "cancelled") process.exitCode = 1;
      return;
    }
    default:
      throw new Error("Unknown command: " + command + ". Use --help.");
  }
}

if (
  /^kraken-futures-api\.(ts|mts|js|mjs)$/.test(basename(process.argv[1] ?? ""))
) {
  main().catch((error: unknown) => {
    console.error(describe(error));
    process.exitCode = 1;
  });
}

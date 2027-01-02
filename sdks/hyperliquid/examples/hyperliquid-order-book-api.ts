import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient,
  WebsocketClient,
  type BboEvent,
  type GetOrderBookRequest,
  type OrderBookLevel,
  type ResolvedAsset,
  type Trade,
  type WebsocketSubscription,
  type WsBook,
} from "@siebly/hyperliquid-api";

type Market = Pick<ResolvedAsset, "canonicalName" | "kind"> & { name: string };
interface Level {
  price: number;
  size: number;
  orders: number;
  notional: number;
  cumulativeSize: number;
  cumulativeNotional: number;
}
interface BookState {
  channel: "l2Book";
  market: Market;
  environment: string;
  time: number;
  book: WsBook;
  aggregation: string;
}
interface Options {
  markets: string;
  format: string;
  sig?: string;
  mantissa?: string;
  levels: string;
  quantity?: string;
  notional?: string;
  limitPrice?: string;
  interval: string;
  count: string;
  seconds: string;
  port: string;
  out?: string;
  input?: string;
  fast: boolean;
  testnet: boolean;
  help: boolean;
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function numeric(v: unknown, name: string): number {
  const n =
    typeof v === "string" && v.trim() !== ""
      ? Number(v)
      : typeof v === "number"
        ? v
        : NaN;
  if (!Number.isFinite(n))
    throw new Error("Invalid numeric value for " + name + ".");
  return n;
}
function positive(v: string, name: string): number {
  const n = numeric(v, "--" + name);
  if (n <= 0) throw new Error("--" + name + " must be greater than zero.");
  return n;
}
function integer(v: string, name: string, min: number, max: number): number {
  const n = numeric(v, "--" + name);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  }
  return n;
}
function isList<T>(v: readonly T[] | object): v is readonly T[] {
  return Array.isArray(v);
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function isLevel(v: unknown): v is OrderBookLevel {
  return (
    record(v) &&
    typeof v.px === "string" &&
    typeof v.sz === "string" &&
    Number.isFinite(Number(v.px)) &&
    Number(v.px) > 0 &&
    Number.isFinite(Number(v.sz)) &&
    Number(v.sz) >= 0 &&
    v.px !== "" &&
    v.sz !== "" &&
    typeof v.n === "number" &&
    Number.isInteger(v.n) &&
    v.n >= 0
  );
}
function isBook(v: unknown): v is WsBook {
  return (
    record(v) &&
    typeof v.coin === "string" &&
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    Array.isArray(v.levels) &&
    v.levels.length === 2 &&
    v.levels.every(
      (side: unknown) => Array.isArray(side) && side.every(isLevel),
    )
  );
}
function isBbo(v: unknown): v is BboEvent {
  return (
    record(v) &&
    typeof v.coin === "string" &&
    typeof v.time === "number" &&
    Number.isFinite(v.time) &&
    Array.isArray(v.bbo) &&
    v.bbo.length === 2 &&
    v.bbo.every((l: unknown) => l === null || isLevel(l))
  );
}
function isTrade(v: unknown): v is Trade {
  return (
    record(v) &&
    typeof v.coin === "string" &&
    (v.side === "A" || v.side === "B") &&
    typeof v.px === "string" &&
    typeof v.sz === "string" &&
    typeof v.hash === "string" &&
    typeof v.tid === "number" &&
    typeof v.time === "number" &&
    Array.isArray(v.users) &&
    v.users.length === 2 &&
    v.users.every((u: unknown) => typeof u === "string")
  );
}

const parsed = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    markets: { type: "string", default: "BTC" },
    format: { type: "string", default: "json" },
    sig: { type: "string" },
    mantissa: { type: "string" },
    levels: { type: "string", default: "20" },
    quantity: { type: "string" },
    notional: { type: "string" },
    "limit-price": { type: "string" },
    interval: { type: "string", default: "10" },
    count: { type: "string", default: "10" },
    seconds: { type: "string" },
    port: { type: "string", default: "8796" },
    out: { type: "string" },
    input: { type: "string" },
    fast: { type: "boolean", default: false },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
const o: Options = {
  markets: parsed.values.markets ?? "BTC",
  format: parsed.values.format ?? "json",
  sig: parsed.values.sig,
  mantissa: parsed.values.mantissa,
  levels: parsed.values.levels ?? "20",
  quantity: parsed.values.quantity,
  notional: parsed.values.notional,
  limitPrice: parsed.values["limit-price"],
  interval: parsed.values.interval ?? "10",
  count: parsed.values.count ?? "10",
  seconds: parsed.values.seconds ?? "",
  port: parsed.values.port ?? "8796",
  out: parsed.values.out,
  input: parsed.values.input,
  fast: parsed.values.fast ?? false,
  testnet: parsed.values.testnet ?? false,
  help: parsed.values.help ?? false,
};
const environment = o.testnet ? "testnet" : "mainnet";
const client = new RestClient({ testnet: o.testnet }, { timeout: 10_000 });

interface Aggregation {
  nSigFigs?: 2 | 3 | 4 | 5;
  mantissa?: 1 | 2 | 5;
}
function aggregation(): Aggregation {
  const result: Aggregation = {};
  if (o.sig !== undefined) {
    const n = integer(o.sig, "sig", 2, 5);
    if (n !== 2 && n !== 3 && n !== 4 && n !== 5)
      throw new Error("Invalid --sig.");
    result.nSigFigs = n;
  }
  if (o.mantissa !== undefined) {
    if (result.nSigFigs !== 5) throw new Error("--mantissa requires --sig 5.");
    const m = integer(o.mantissa, "mantissa", 1, 5);
    if (m !== 1 && m !== 2 && m !== 5)
      throw new Error("--mantissa must be 1, 2 or 5.");
    result.mantissa = m;
  }
  return result;
}
function aggregationLabel(): string {
  const a = aggregation();
  return a.nSigFigs === undefined
    ? "full"
    : String(a.nSigFigs) + (a.mantissa === undefined ? "" : ":" + a.mantissa);
}

async function resolveMarkets(single = false): Promise<Market[]> {
  const names = [
    ...new Set(
      o.markets
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (names.length < 1 || names.length > 10)
    throw new Error("Supply between 1 and 10 markets.");
  if (single && names.length !== 1)
    throw new Error("Supply one market with --markets.");
  const markets: Market[] = [];
  for (const name of names) {
    const asset = await client.resolveAsset(name);
    const existing = markets.find(
      (m) => m.canonicalName === asset.canonicalName,
    );
    if (!existing)
      markets.push({
        name,
        canonicalName: asset.canonicalName,
        kind: asset.kind,
      });
  }
  return markets;
}

function levels(
  source: readonly OrderBookLevel[],
  side: "bid" | "ask",
): Level[] {
  const sorted = [...source].sort((a, b) =>
    side === "bid" ? Number(b.px) - Number(a.px) : Number(a.px) - Number(b.px),
  );
  let cumulativeSize = 0,
    cumulativeNotional = 0;
  return sorted.map((l) => {
    const price = numeric(l.px, "px"),
      size = numeric(l.sz, "sz");
    cumulativeSize += size;
    cumulativeNotional += price * size;
    return {
      price,
      size,
      orders: l.n,
      notional: price * size,
      cumulativeSize,
      cumulativeNotional,
    };
  });
}
function quote(
  bid: OrderBookLevel | null | undefined,
  ask: OrderBookLevel | null | undefined,
) {
  const bestBid = bid ? numeric(bid.px, "bid") : null;
  const bestAsk = ask ? numeric(ask.px, "ask") : null;
  const spread =
    bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  const mid =
    bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  return {
    bestBid,
    bestAsk,
    spread,
    mid,
    spreadBps: spread !== null && mid ? (spread / mid) * 10000 : null,
  };
}
function imbalance(bid: number, ask: number): number | null {
  return bid + ask === 0 ? null : (bid - ask) / (bid + ask);
}
function summarise(state: BookState) {
  const bids = levels(state.book.levels[0], "bid");
  const asks = levels(state.book.levels[1], "ask");
  const bidSize = bids.at(-1)?.cumulativeSize ?? 0;
  const askSize = asks.at(-1)?.cumulativeSize ?? 0;
  return {
    market: state.market.name,
    coin: state.market.canonicalName,
    kind: state.market.kind,
    time: new Date(state.book.time).toISOString(),
    aggregation: state.aggregation,
    ...quote(state.book.levels[0][0], state.book.levels[1][0]),
    bidLevels: bids.length,
    askLevels: asks.length,
    bidSize,
    askSize,
    bidNotional: bids.at(-1)?.cumulativeNotional ?? 0,
    askNotional: asks.at(-1)?.cumulativeNotional ?? 0,
    bidOrders: bids.reduce((sum, l) => sum + l.orders, 0),
    askOrders: asks.reduce((sum, l) => sum + l.orders, 0),
    imbalance: imbalance(bidSize, askSize),
    lowestBid: bids.at(-1)?.price ?? null,
    highestAsk: asks.at(-1)?.price ?? null,
  };
}
function detail(state: BookState) {
  const n = integer(o.levels, "levels", 1, 20);
  return {
    ...summarise(state),
    bids: levels(state.book.levels[0], "bid").slice(0, n),
    asks: levels(state.book.levels[1], "ask").slice(0, n),
  };
}
function depthRows(state: BookState) {
  const d = detail(state);
  return (["bid", "ask"] as const).flatMap((side) =>
    (side === "bid" ? d.bids : d.asks).map((l, i) => ({
      market: d.market,
      coin: d.coin,
      time: d.time,
      aggregation: d.aggregation,
      side,
      level: i + 1,
      ...l,
    })),
  );
}
async function fetchBook(
  market: Market,
  group: Aggregation = aggregation(),
): Promise<BookState> {
  const request: GetOrderBookRequest = { coin: market.canonicalName, ...group };
  const book = await client.getOrderBook(request);
  if (!isBook(book))
    throw new Error("Invalid order book for " + market.name + ".");
  const label =
    group.nSigFigs === undefined
      ? "full"
      : String(group.nSigFigs) +
        (group.mantissa === undefined ? "" : ":" + group.mantissa);
  return {
    channel: "l2Book",
    market,
    environment,
    time: book.time,
    book,
    aggregation: label,
  };
}
async function fetchAll(markets: Market[]): Promise<BookState[]> {
  const result: BookState[] = [];
  for (let i = 0; i < markets.length; i += 3) {
    result.push(
      ...(await Promise.all(markets.slice(i, i + 3).map((m) => fetchBook(m)))),
    );
  }
  return result;
}

function estimate(state: BookState, side: "buy" | "sell") {
  const source =
    side === "buy"
      ? levels(state.book.levels[1], "ask")
      : levels(state.book.levels[0], "bid");
  const byNotional = o.notional !== undefined;
  const requested = byNotional
    ? positive(o.notional ?? "", "notional")
    : positive(o.quantity ?? "0.01", "quantity");
  const limit =
    o.limitPrice === undefined ? null : positive(o.limitPrice, "limit-price");
  let remaining = requested,
    filledSize = 0,
    filledNotional = 0,
    used = 0;
  let stoppedByLimit = false;
  for (const l of source) {
    if (remaining <= requested * 1e-12) {
      remaining = 0;
      break;
    }
    if (
      limit !== null &&
      (side === "buy" ? l.price > limit : l.price < limit)
    ) {
      stoppedByLimit = true;
      break;
    }
    const available = byNotional ? l.notional : l.size;
    const take = Math.min(available, remaining);
    if (byNotional) {
      filledSize += take / l.price;
      filledNotional += take;
    } else {
      filledSize += take;
      filledNotional += take * l.price;
    }
    remaining -= take;
    used++;
    if (remaining <= requested * 1e-12) remaining = 0;
  }
  const averagePrice = filledSize > 0 ? filledNotional / filledSize : null;
  const best = source[0]?.price ?? null;
  const q = summarise(state);
  return {
    market: state.market.name,
    coin: state.market.canonicalName,
    time: new Date(state.book.time).toISOString(),
    side,
    requested,
    requestedUnit: byNotional ? "quote notional" : "base quantity",
    limitPrice: limit,
    filledSize,
    filledNotional,
    remaining,
    complete: remaining === 0,
    stoppedByLimit,
    levelsUsed: used,
    averagePrice,
    bestPrice: best,
    slippageFromBestBps:
      averagePrice !== null && best !== null
        ? ((side === "buy" ? averagePrice - best : best - averagePrice) /
            best) *
          10000
        : null,
    slippageFromMidBps:
      averagePrice !== null && q.mid !== null
        ? ((side === "buy" ? averagePrice - q.mid : q.mid - averagePrice) /
            q.mid) *
          10000
        : null,
  };
}

function csvCell(v: unknown): string {
  const text = v === null || v === undefined ? "" : String(v);
  const safe =
    typeof v === "string" && /^[=+@-]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}
function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  return [
    keys.join(","),
    ...items.map((r) => keys.map((k) => csvCell(r[k])).join(",")),
  ].join("\n");
}
async function createFile(file: string, text = "") {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, { flag: "wx", mode: 0o600 });
}
async function output(
  data: readonly object[] | object,
  rows?: readonly object[],
) {
  if (!["json", "csv", "table"].includes(o.format)) {
    throw new Error("--format must be json, csv or table.");
  }
  const list = rows ?? (isList(data) ? data : undefined);
  if (o.format === "csv" && !list)
    throw new Error("CSV output is unavailable for this command.");
  if (o.format === "table" && list && !o.out) {
    console.table(list);
    return;
  }
  const text =
    (o.format === "csv" && list ? csv(list) : JSON.stringify(data, null, 2)) +
    "\n";
  if (o.out) {
    await createFile(o.out, text);
    console.error("Saved " + o.out);
  } else process.stdout.write(text);
}

async function recordBooks(markets: Market[]) {
  if (!o.out) throw new Error("record requires --out <file>.");
  const interval = integer(o.interval, "interval", 2, 3600);
  const count = integer(o.count, "count", 1, 10000);
  aggregation();
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let saved = 0;
  try {
    await createFile(o.out);
    for (let i = 0; i < count && !controller.signal.aborted; i++) {
      const books = await fetchAll(markets);
      await appendFile(
        o.out,
        books.map((b) => JSON.stringify(b)).join("\n") + "\n",
      );
      saved += books.length;
      console.error("Saved snapshot " + (i + 1) + " of " + count + ".");
      if (i + 1 < count) {
        try {
          await sleep(interval * 1000, undefined, {
            signal: controller.signal,
          });
        } catch (e) {
          if (!controller.signal.aborted) throw e;
        }
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
  console.error("Recorded " + saved + " order books in " + o.out + ".");
}

function decodeState(v: unknown): BookState {
  if (
    !record(v) ||
    v.channel !== "l2Book" ||
    !record(v.market) ||
    typeof v.market.name !== "string" ||
    typeof v.market.canonicalName !== "string" ||
    !["hip3", "outcome", "perp", "spot"].includes(String(v.market.kind)) ||
    (v.environment !== "mainnet" && v.environment !== "testnet") ||
    typeof v.aggregation !== "string" ||
    !isBook(v.book) ||
    v.book.coin !== v.market.canonicalName
  ) {
    throw new Error("Invalid order book recording.");
  }
  const kind = v.market.kind;
  if (
    kind !== "hip3" &&
    kind !== "outcome" &&
    kind !== "perp" &&
    kind !== "spot"
  ) {
    throw new Error("Invalid market type.");
  }
  return {
    channel: "l2Book",
    market: {
      name: v.market.name,
      canonicalName: v.market.canonicalName,
      kind,
    },
    environment: v.environment,
    time: v.book.time,
    book: v.book,
    aggregation: v.aggregation,
  };
}
function average(values: number[]): number | null {
  return values.length
    ? values.reduce((a, b) => a + b, 0) / values.length
    : null;
}
async function analyse() {
  if (!o.input) throw new Error("analyse requires --input <file>[,<file>].");
  const groups = new Map<string, BookState[]>();
  let recordedEnvironment: string | undefined;
  for (const file of o.input.split(",")) {
    const lines = (await readFile(file, "utf8")).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line?.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
        if (
          record(value) &&
          (value.channel === "bbo" || value.channel === "trades")
        )
          continue;
        const state = decodeState(value);
        if (recordedEnvironment && recordedEnvironment !== state.environment) {
          throw new Error("Do not combine mainnet and testnet recordings.");
        }
        recordedEnvironment = state.environment;
        const key = JSON.stringify([
          state.market.canonicalName,
          state.aggregation,
        ]);
        const list = groups.get(key) ?? [];
        list.push(state);
        groups.set(key, list);
      } catch (e) {
        throw new Error(file + ":" + (i + 1) + ": " + describe(e));
      }
    }
  }
  const filter =
    parsed.values.markets &&
    process.argv.some((a) => a === "--markets" || a.startsWith("--markets="))
      ? o.markets.split(",").map((s) => s.trim())
      : [];
  const result = [...groups.values()].flatMap((list) => {
    const unique = [...new Map(list.map((b) => [b.time, b])).values()].sort(
      (a, b) => a.time - b.time,
    );
    const firstState = unique[0],
      lastState = unique.at(-1);
    if (!firstState || !lastState) return [];
    if (
      filter.length &&
      !filter.includes(firstState.market.name) &&
      !filter.includes(firstState.market.canonicalName)
    )
      return [];
    const rows = unique.map(summarise);
    const spreads = rows.flatMap((r) =>
      r.spreadBps === null ? [] : [r.spreadBps],
    );
    const imbalances = rows.flatMap((r) =>
      r.imbalance === null ? [] : [r.imbalance],
    );
    return [
      {
        market: firstState.market.name,
        coin: firstState.market.canonicalName,
        environment: firstState.environment,
        aggregation: firstState.aggregation,
        samples: unique.length,
        start: new Date(firstState.time).toISOString(),
        end: new Date(lastState.time).toISOString(),
        averageSpreadBps: average(spreads),
        maxSpreadBps: spreads.length
          ? spreads.reduce((a, b) => Math.max(a, b), -Infinity)
          : null,
        averageImbalance: average(imbalances),
        averageBidNotional: average(rows.map((r) => r.bidNotional)),
        averageAskNotional: average(rows.map((r) => r.askNotional)),
        initialMid: summarise(firstState).mid,
        finalMid: summarise(lastState).mid,
      },
    ];
  });
  // The output file may use --out, which must differ from every input file.
  await output(result);
}

interface TradeFlow {
  buySize: number;
  sellSize: number;
  buyNotional: number;
  sellNotional: number;
  trades: number;
}
function addTrade(flow: TradeFlow, trade: Trade) {
  const size = numeric(trade.sz, "trade size");
  const price = numeric(trade.px, "trade price");
  flow.trades++;
  if (trade.side === "B") {
    flow.buySize += size;
    flow.buyNotional += size * price;
  } else {
    flow.sellSize += size;
    flow.sellNotional += size * price;
  }
}
function emptyFlow(): TradeFlow {
  return {
    buySize: 0,
    sellSize: 0,
    buyNotional: 0,
    sellNotional: 0,
    trades: 0,
  };
}

async function compareFlow(market: Market) {
  const [book, trades] = await Promise.all([
    fetchBook(market),
    client.getRecentTrades({ coin: market.canonicalName }),
  ]);
  const flow = emptyFlow();
  for (const t of trades) addTrade(flow, t);
  const times = trades.map((t) => t.time);
  await output({
    book: summarise(book),
    trades: {
      ...flow,
      start: times.length
        ? new Date(times.reduce((a, b) => Math.min(a, b))).toISOString()
        : null,
      end: times.length
        ? new Date(times.reduce((a, b) => Math.max(a, b))).toISOString()
        : null,
      netBuyNotional: flow.buyNotional - flow.sellNotional,
    },
  });
}

const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hyperliquid order book</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
section{display:flex;gap:2rem;flex-wrap:wrap}section>div{flex:1;min-width:280px}
table{border-collapse:collapse;width:100%;margin-bottom:1.5rem}
td,th{padding:.35rem;text-align:right;border-bottom:1px solid #ddd}
td:first-child,th:first-child{text-align:left}
.bid{color:#176b35}.ask{color:#b3261e}
</style></head><body>
<h1>Hyperliquid order book</h1><p id="status">Connecting</p>
<label>Market <select id="market"></select></label><p id="quote"></p>
<section><div><h2 class="bid">Bids</h2><table id="bids"></table></div>
<div><h2 class="ask">Asks</h2><table id="asks"></table></div></section>
<h2>Latest best bid and ask stream</h2><table id="bbo"></table>
<h2>Estimated execution</h2><table id="estimates"></table>
<h2>Streamed trades</h2><table id="trades"></table>
<script>
const el=id=>document.getElementById(id);
let data=null;
function show(id,rows,keys){
 const t=el(id);t.replaceChildren();
 for(const values of [keys,...rows.map(r=>keys.map(k=>r[k]))]){
  const tr=document.createElement("tr");
  for(const v of values){
   const td=document.createElement("td");
   td.textContent=typeof v==="number"?v.toLocaleString("en-GB",{maximumFractionDigits:6}):String(v??"");
   tr.append(td);
  }
  t.append(tr);
 }
}
function format(v){return v===null||v===undefined?"unavailable":Number(v).toLocaleString("en-GB",{maximumFractionDigits:6});}
function render(){
 if(!data)return;
 const select=el("market");
 if(select.options.length!==data.markets.length){
  select.replaceChildren();
  for(const m of data.markets){const option=document.createElement("option");option.value=m.coin;option.textContent=m.market;select.append(option);}
 }
 const m=data.markets.find(m=>m.coin===select.value)||data.markets[0];
 if(!m)return;
 el("status").textContent=data.environment+" | "+data.status+" | "+m.source+" | "+m.time;
 el("quote").textContent="Best bid "+format(m.bestBid)+" | Best ask "+format(m.bestAsk)+" | Spread "+format(m.spreadBps)+" bps | Imbalance "+format(m.imbalance);
 show("bids",m.bids,["price","size","orders","cumulativeSize"]);
 show("asks",m.asks,["price","size","orders","cumulativeSize"]);
 show("bbo",m.bbo?[m.bbo]:[],["time","bestBid","bestAsk","spreadBps"]);
 show("estimates",m.estimates,["side","requested","requestedUnit","filledSize","averagePrice","slippageFromMidBps","remaining"]);
 show("trades",m.tradeFlow?[m.tradeFlow]:[],["trades","buySize","sellSize","buyNotional","sellNotional"]);
}
el("market").addEventListener("change",render);
async function refresh(){
 try{
  const r=await fetch("/api/snapshot");if(!r.ok)throw new Error("HTTP "+r.status);
  data=await r.json();render();
 }catch{el("status").textContent="Dashboard connection lost";}
}
refresh();setInterval(refresh,1000);
</script></body></html>`;

async function stream(markets: Market[], serve: boolean) {
  const seconds =
    o.seconds === ""
      ? serve
        ? 0
        : 60
      : integer(o.seconds, "seconds", serve ? 0 : 1, 86400);
  const port = integer(o.port, "port", 1, 65535);
  const group = aggregation();
  integer(o.levels, "levels", 1, 20);
  const books = new Map<string, { state: BookState; source: string }>();
  const bbo = new Map<string, ReturnType<typeof quote> & { time: string }>();
  const flows = new Map<string, TradeFlow>();
  const byCoin = new Map(markets.map((m) => [m.canonicalName, m]));
  for (const state of await fetchAll(markets)) {
    books.set(state.market.canonicalName, { state, source: "REST" });
    flows.set(state.market.canonicalName, emptyFlow());
    estimate(state, "buy");
  }
  if (o.out) await createFile(o.out);
  const silent = () => {};
  const ws = new WebsocketClient(
    { testnet: o.testnet },
    {
      trace: silent,
      info: silent,
      error: (...args: unknown[]) => console.error(...args),
    },
  );
  const subscriptions: WebsocketSubscription[] = markets.flatMap(
    (m): WebsocketSubscription[] => [
      {
        type: "l2Book",
        coin: m.canonicalName,
        ...group,
        ...(o.fast ? { fast: true } : {}),
      },
      { type: "bbo", coin: m.canonicalName },
      { type: "trades", coin: m.canonicalName },
    ],
  );
  const started = Date.now();
  const seenTrades = new Set<string>();
  const seenQueue: string[] = [];
  let status = "connecting";
  let writes = Promise.resolve();

  function snapshot() {
    return {
      environment,
      status,
      markets: markets.flatMap((m) => {
        const entry = books.get(m.canonicalName);
        if (!entry) return [];
        return [
          {
            ...detail(entry.state),
            source: entry.source,
            bbo: bbo.get(m.canonicalName) ?? null,
            tradeFlow: flows.get(m.canonicalName) ?? emptyFlow(),
            estimates: [
              estimate(entry.state, "buy"),
              estimate(entry.state, "sell"),
            ],
          },
        ];
      }),
    };
  }

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const server = createServer((req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end();
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      }
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/") {
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(html);
      } else if (path === "/api/snapshot") {
        res
          .writeHead(200, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(JSON.stringify(snapshot()));
      } else if (path === "/api/order-books.csv") {
        res
          .writeHead(200, { "Content-Type": "text/csv; charset=utf-8" })
          .end(
            csv([...books.values()].flatMap((b) => depthRows(b.state))) + "\n",
          );
      } else res.writeHead(404).end();
    });
    const report = setInterval(() => {
      if (!serve) {
        for (const m of markets) {
          const entry = books.get(m.canonicalName);
          if (entry)
            console.log(
              JSON.stringify({
                ...summarise(entry.state),
                source: entry.source,
                bbo: bbo.get(m.canonicalName) ?? null,
                tradeFlow: flows.get(m.canonicalName),
              }),
            );
        }
      }
    }, 2000);
    const timer =
      seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;

    function stop() {
      finish();
    }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearInterval(report);
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      writes.then(() => {
        if (error !== undefined) reject(error);
        else resolve();
      }, reject);
    }
    function fail(error: unknown) {
      finish(error ?? new Error("WebSocket failed."));
    }
    function save(value: object) {
      const file = o.out;
      if (file) {
        writes = writes.then(() =>
          appendFile(file, JSON.stringify(value) + "\n"),
        );
        writes.catch(fail);
      }
    }
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    ws.on("message", (message: unknown) => {
      if (finished || !record(message)) return;
      try {
        if (message.channel === "error")
          throw new Error("Hyperliquid rejected a WebSocket subscription.");
        if (message.channel === "l2Book" && isBook(message.data)) {
          const book = message.data;
          const market = byCoin.get(book.coin);
          if (!market) return;
          const previous = books.get(book.coin);
          if (previous && previous.state.time > book.time) return;
          const state: BookState = {
            channel: "l2Book",
            market,
            environment,
            time: book.time,
            book,
            aggregation: aggregationLabel() + (o.fast ? ":fast" : ""),
          };
          books.set(book.coin, { state, source: "WebSocket" });
          status = "live";
          save(state);
        } else if (message.channel === "bbo" && isBbo(message.data)) {
          const data = message.data;
          if (!byCoin.has(data.coin)) return;
          const previous = bbo.get(data.coin);
          if (previous && Date.parse(previous.time) > data.time) return;
          const row = {
            time: new Date(data.time).toISOString(),
            ...quote(data.bbo[0], data.bbo[1]),
          };
          bbo.set(data.coin, row);
          save({ channel: "bbo", environment, coin: data.coin, ...row });
        } else if (
          message.channel === "trades" &&
          Array.isArray(message.data)
        ) {
          for (const t of message.data as unknown[]) {
            if (!isTrade(t)) continue;
            const flow = flows.get(t.coin);
            if (!flow || t.time < started) continue;
            const key = t.coin + ":" + t.time + ":" + t.tid;
            if (seenTrades.has(key)) continue;
            seenTrades.add(key);
            seenQueue.push(key);
            if (seenQueue.length > 10000) {
              const removed = seenQueue.shift();
              if (removed !== undefined) seenTrades.delete(removed);
            }
            addTrade(flow, t);
            save({ channel: "trades", environment, trade: t });
          }
        }
      } catch (e) {
        fail(e);
      }
    });
    ws.on("reconnecting", () => {
      status = "reconnecting";
    });
    ws.on("reconnected", () => {
      status = "waiting for updates";
    });
    ws.on("exception", fail);
    try {
      if (serve) {
        server.on("error", fail);
        server.listen(port, "127.0.0.1", () => {
          console.error("Dashboard: http://127.0.0.1:" + port);
        });
      }
      ws.subscribe(subscriptions).catch(fail);
    } catch (e) {
      fail(e);
    }
  });
}

async function main() {
  const command = parsed.positionals[0] ?? "help";
  if (o.help || command === "help") {
    console.log(
      [
        "Usage: node hyperliquid-order-book-api.mts <command> [options]",
        "Commands: book, aggregate, depth, estimate, flow, record, analyse, stream, serve",
        "Options: --markets, --sig, --mantissa, --levels, --quantity, --notional,",
        "         --limit-price, --interval, --count, --seconds, --port, --fast,",
        "         --format, --out, --input, --testnet",
      ].join("\n"),
    );
    return;
  }
  if (parsed.positionals.length > 1)
    throw new Error("Supply only one command.");
  if (o.quantity !== undefined && o.notional !== undefined) {
    throw new Error("Use either --quantity or --notional.");
  }
  if (o.quantity !== undefined) positive(o.quantity, "quantity");
  if (o.notional !== undefined) positive(o.notional, "notional");
  if (o.limitPrice !== undefined) positive(o.limitPrice, "limit-price");
  aggregation();
  integer(o.levels, "levels", 1, 20);
  if (command === "analyse") return analyse();
  const commands = [
    "book",
    "aggregate",
    "depth",
    "estimate",
    "flow",
    "record",
    "stream",
    "serve",
  ];
  if (!commands.includes(command))
    throw new Error("Unknown command " + command + ". Use --help.");
  const markets = await resolveMarkets(
    ["aggregate", "flow", "estimate"].includes(command),
  );
  const firstMarket = markets[0];
  if (!firstMarket) throw new Error("No market selected.");
  switch (command) {
    case "book": {
      const books = await fetchAll(markets);
      await output(books.map(detail), books.flatMap(depthRows));
      return;
    }
    case "aggregate": {
      const groups: Aggregation[] = [
        {},
        { nSigFigs: 5 },
        { nSigFigs: 5, mantissa: 2 },
        { nSigFigs: 5, mantissa: 5 },
        { nSigFigs: 4 },
        { nSigFigs: 3 },
        { nSigFigs: 2 },
      ];
      const rows = [];
      for (const group of groups)
        rows.push(summarise(await fetchBook(firstMarket, group)));
      await output(rows);
      return;
    }
    case "depth": {
      const books = await fetchAll(markets);
      await output(books.map(summarise));
      return;
    }
    case "estimate": {
      if (o.sig !== undefined || o.mantissa !== undefined) {
        throw new Error(
          "Use full-precision books for estimate; remove --sig and --mantissa.",
        );
      }
      const book = await fetchBook(firstMarket, {});
      await output([estimate(book, "buy"), estimate(book, "sell")]);
      return;
    }
    case "flow":
      return compareFlow(firstMarket);
    case "record":
      return recordBooks(markets);
    case "stream":
      return stream(markets, false);
    case "serve":
      return stream(markets, true);
  }
}
main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error("Hyperliquid: " + describe(e));
    process.exit(1);
  });

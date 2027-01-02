import { mkdir, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  type Candle,
  type CandleInterval,
  type FundingHistory,
  type OrderBookLevel,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";

const HOUR = 60 * 60 * 1000;

export type MarketType = "perpetual" | "hip3" | "spot";

export interface Market {
  id: string;
  coin: string;
  symbol: string;
  type: MarketType;
  dex: string | null;
  base: string;
  quote: string;
  price: number | null;
  midPrice: number | null;
  markPrice: number | null;
  oraclePrice: number | null;
  change24hPercent: number | null;
  volume24h: number;
  baseVolume24h: number;
  openInterest: number | null;
  openInterestValue: number | null;
  fundingHourly: number | null;
  fundingEightHour: number | null;
  fundingAnnualised: number | null;
  premium: number | null;
  maxLeverage: number | null;
  sizeDecimals: number | null;
}

export interface Catalogue {
  retrievedAt: string;
  markets: Market[];
  unavailable: { source: string; error: string }[];
}

export interface MarketQuery {
  type?: string;
  dex?: string;
  search?: string;
  minVolume?: string;
  sort?: string;
  order?: string;
  limit?: string;
  offset?: string;
}

const intervals: Partial<Record<CandleInterval, number>> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": HOUR,
  "2h": 2 * HOUR,
  "4h": 4 * HOUR,
  "8h": 8 * HOUR,
  "12h": 12 * HOUR,
  "1d": 24 * HOUR,
  "3d": 72 * HOUR,
  "1w": 168 * HOUR,
};

const sortFields = [
  "volume24h",
  "change24hPercent",
  "openInterestValue",
  "fundingHourly",
  "price",
  "symbol",
] as const;
type SortField = (typeof sortFields)[number];

class InputError extends Error {}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function numeric(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(parsed) ||
    parsed < min ||
    parsed > max
  ) {
    throw new InputError(
      name + " must be an integer from " + min + " to " + max,
    );
  }
  return parsed;
}

function isInterval(value: string): value is CandleInterval {
  return Object.prototype.hasOwnProperty.call(intervals, value);
}

function isSortField(value: string): value is SortField {
  return sortFields.some((field) => field === value);
}

function change(price: number | null, previous: string): number | null {
  const prev = numeric(previous);
  return price !== null && prev !== null && prev > 0
    ? ((price - prev) / prev) * 100
    : null;
}

export function filterMarkets(markets: Market[], query: MarketQuery = {}) {
  const type = query.type ?? "all";
  if (!["all", "perpetual", "hip3", "spot"].includes(type)) {
    throw new InputError("type must be all, perpetual, hip3 or spot");
  }
  const search = (query.search ?? "").trim().toUpperCase();
  const minVolume = query.minVolume === undefined ? 0 : Number(query.minVolume);
  if (!Number.isFinite(minVolume) || minVolume < 0) {
    throw new InputError("min-volume must be a non-negative number");
  }
  const sort = query.sort ?? "volume24h";
  if (!isSortField(sort)) {
    throw new InputError("sort must be one of " + sortFields.join(", "));
  }
  const order = query.order ?? (sort === "symbol" ? "asc" : "desc");
  if (order !== "asc" && order !== "desc") {
    throw new InputError("order must be asc or desc");
  }
  const limit = integer(query.limit, 50, 1, 5000, "limit");
  const offset = integer(query.offset, 0, 0, 1_000_000, "offset");

  const selected = markets.filter(
    (m) =>
      (type === "all" || m.type === type) &&
      (query.dex === undefined || m.dex === query.dex) &&
      m.volume24h >= minVolume &&
      (!search ||
        m.symbol.toUpperCase().includes(search) ||
        m.coin.toUpperCase().includes(search)),
  );

  selected.sort((a, b) => {
    const left = a[sort];
    const right = b[sort];
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    let result = 0;
    if (typeof left === "string" && typeof right === "string") {
      result = left.localeCompare(right);
    } else if (typeof left === "number" && typeof right === "number") {
      result = left - right;
    }
    if (result === 0) return a.id.localeCompare(b.id);
    return order === "asc" ? result : -result;
  });

  return {
    total: selected.length,
    offset,
    limit,
    markets: selected.slice(offset, offset + limit),
  };
}

function depth(
  levels: OrderBookLevel[],
  mid: number | null,
  bandPercent?: number,
) {
  return levels.reduce(
    (sum, level) => {
      const price = Number(level.px);
      const size = Number(level.sz);
      if (
        bandPercent !== undefined &&
        (mid === null || (Math.abs(price - mid) / mid) * 100 > bandPercent)
      ) {
        return sum;
      }
      sum.size += size;
      sum.value += price * size;
      sum.orders += level.n;
      return sum;
    },
    { size: 0, value: 0, orders: 0 },
  );
}

function csv(rows: object[]): string {
  if (rows.length === 0) return "";
  const columns = Object.keys(rows[0]);
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return "";
    let text = String(value);
    if (
      typeof value === "string" &&
      /^[=+\-@]/.test(text) &&
      !/^@\d+$/.test(text)
    ) {
      text = "'" + text;
    }
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return (
    [
      columns.join(","),
      ...rows.map((row) =>
        columns
          .map((column) =>
            cell(Object.entries(row).find(([key]) => key === column)?.[1]),
          )
          .join(","),
      ),
    ].join("\n") + "\n"
  );
}

function candleRows(candles: Candle[], now: number) {
  const unique = new Map<number, Candle>();
  for (const candle of candles) unique.set(candle.t, candle);
  return [...unique.values()]
    .sort((a, b) => a.t - b.t)
    .map((c) => ({
      time: new Date(c.t).toISOString(),
      closeTime: new Date(c.T).toISOString(),
      open: Number(c.o),
      high: Number(c.h),
      low: Number(c.l),
      close: Number(c.c),
      volume: Number(c.v),
      trades: c.n,
      closed: c.T < now,
    }));
}

export class HyperliquidMarketData {
  private catalogueCache?: { expires: number; value: Promise<Catalogue> };
  private detailsCache = new Map<
    string,
    { expires: number; value: ReturnType<HyperliquidMarketData["loadDetail"]> }
  >();

  constructor(private readonly client: RestClient = new RestClient()) {}

  private perpMarkets(
    [meta, contexts]: PerpMetaAndAssetContexts,
    dex: string | null,
    tokens: Map<number, { name: string; szDecimals: number }>,
  ): Market[] {
    return meta.universe.flatMap((asset, index) => {
      const context = contexts[index];
      if (!context || asset.isDelisted) return [];
      const mark = numeric(context.markPx);
      const mid = numeric(context.midPx);
      const price = mid ?? mark;
      const openInterest = numeric(context.openInterest);
      const funding = numeric(context.funding);
      return [
        {
          id: (dex ? "hip3:" : "perp:") + asset.name,
          coin: asset.name,
          symbol: asset.name,
          type: dex ? ("hip3" as const) : ("perpetual" as const),
          dex,
          base: asset.name,
          quote:
            tokens.get(meta.collateralToken)?.name ??
            String(meta.collateralToken),
          price,
          midPrice: mid,
          markPrice: mark,
          oraclePrice: numeric(context.oraclePx),
          change24hPercent: change(price, context.prevDayPx),
          volume24h: Number(context.dayNtlVlm),
          baseVolume24h: Number(context.dayBaseVlm),
          openInterest,
          openInterestValue:
            openInterest !== null && mark !== null ? openInterest * mark : null,
          fundingHourly: funding,
          fundingEightHour: funding === null ? null : funding * 8,
          fundingAnnualised: funding === null ? null : funding * 24 * 365,
          premium: numeric(context.premium),
          maxLeverage: asset.maxLeverage,
          sizeDecimals: asset.szDecimals,
        },
      ];
    });
  }

  catalogue(): Promise<Catalogue> {
    if (this.catalogueCache && this.catalogueCache.expires > Date.now()) {
      return this.catalogueCache.value;
    }
    const value = this.loadCatalogue();
    const entry = { expires: Date.now() + 30_000, value };
    this.catalogueCache = entry;
    value.catch(() => {
      if (this.catalogueCache === entry) this.catalogueCache = undefined;
    });
    return value;
  }

  private async loadCatalogue(): Promise<Catalogue> {
    const [spot, main, dexs] = await Promise.all([
      this.client.getSpotAssetContexts(),
      this.client.getPerpAssetContexts(),
      this.client.getPerpDexs(),
    ]);
    const [spotMeta, spotContexts] = spot;
    const tokens = new Map(
      spotMeta.tokens.map((token) => [token.index, token]),
    );
    const markets = this.perpMarkets(main, null, tokens);
    const unavailable: Catalogue["unavailable"] = [];
    const byCoin = new Map(
      spotContexts.map((context) => [context.coin, context]),
    );

    for (const pair of spotMeta.universe) {
      const context = byCoin.get(pair.name);
      if (!context) continue;
      const base = tokens.get(pair.tokens[0]);
      const quote = tokens.get(pair.tokens[1]);
      const baseName = base?.name ?? String(pair.tokens[0]);
      const quoteName = quote?.name ?? String(pair.tokens[1]);
      const mark = numeric(context.markPx);
      const mid = numeric(context.midPx);
      const price = mid ?? mark;
      markets.push({
        id: "spot:" + pair.name,
        coin: pair.name,
        symbol: baseName + "/" + quoteName,
        type: "spot",
        dex: null,
        base: baseName,
        quote: quoteName,
        price,
        midPrice: mid,
        markPrice: mark,
        oraclePrice: null,
        change24hPercent: change(price, context.prevDayPx),
        volume24h: Number(context.dayNtlVlm),
        baseVolume24h: Number(context.dayBaseVlm),
        openInterest: null,
        openInterestValue: null,
        fundingHourly: null,
        fundingEightHour: null,
        fundingAnnualised: null,
        premium: null,
        maxLeverage: null,
        sizeDecimals: base?.szDecimals ?? null,
      });
    }

    const names = dexs.flatMap((dex) => (dex ? [dex.name] : []));
    const hip3: Market[][] = new Array(names.length);
    let next = 0;
    const worker = async () => {
      while (next < names.length) {
        const index = next++;
        const dex = names[index];
        try {
          const data: PerpMetaAndAssetContexts =
            await this.client.getPerpAssetContexts({ dex });
          hip3[index] = this.perpMarkets(data, dex, tokens);
        } catch (error) {
          hip3[index] = [];
          unavailable.push({ source: dex, error: message(error) });
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(3, names.length) }, worker),
    );
    for (const group of hip3) markets.push(...group);
    return { retrievedAt: new Date().toISOString(), markets, unavailable };
  }

  async resolve(name: string): Promise<Market> {
    const { markets } = await this.catalogue();
    const exactId = markets.find((m) => m.id === name);
    if (exactId) return exactId;
    const exact = markets.filter((m) => m.coin === name || m.symbol === name);
    if (exact.length === 1) return exact[0];
    const upper = name.toUpperCase();
    const matches =
      exact.length > 1
        ? exact
        : markets.filter(
            (m) =>
              m.id.toUpperCase() === upper ||
              m.coin.toUpperCase() === upper ||
              m.symbol.toUpperCase() === upper,
          );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new InputError(
        "Ambiguous market " +
          name +
          "; use one of " +
          matches.map((m) => m.id).join(", "),
      );
    }
    throw new InputError("Unknown or inactive Hyperliquid market: " + name);
  }

  private async funding(coin: string, start: number, end: number) {
    const records = new Map<number, FundingHistory>();
    let cursor = start;
    let complete = false;
    for (let page = 0; page < 5 && cursor <= end; page++) {
      const batch: FundingHistory[] = await this.client.getFundingHistory({
        coin,
        startTime: cursor,
        endTime: end,
      });
      let latest = cursor - 1;
      for (const record of batch) {
        if (record.time >= start && record.time <= end) {
          records.set(record.time, record);
        }
        latest = Math.max(latest, record.time);
      }
      if (batch.length < 500) {
        complete = true;
        break;
      }
      if (latest < cursor) break;
      cursor = latest + 1;
      if (cursor > end) {
        complete = true;
        break;
      }
    }
    const history = [...records.values()]
      .sort((a, b) => a.time - b.time)
      .map((record) => ({
        time: new Date(record.time).toISOString(),
        fundingRate: Number(record.fundingRate),
        premium: Number(record.premium),
      }));
    const cumulative = history.reduce(
      (sum, record) => sum + record.fundingRate,
      0,
    );
    return {
      complete,
      cumulative,
      average: history.length ? cumulative / history.length : null,
      history,
    };
  }

  detail(
    name: string,
    options: { interval?: string; candles?: string; days?: string } = {},
  ) {
    const interval = options.interval ?? "1h";
    if (!isInterval(interval)) {
      throw new InputError(
        "interval must be one of " + Object.keys(intervals).join(", "),
      );
    }
    const count = integer(options.candles, 48, 1, 1000, "candles");
    const days = integer(options.days, 3, 1, 90, "days");
    const key = JSON.stringify([name, interval, count, days]);
    const cached = this.detailsCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;

    const now = Date.now();
    for (const [k, entry] of this.detailsCache) {
      if (entry.expires <= now) this.detailsCache.delete(k);
    }
    if (this.detailsCache.size >= 100) {
      const first = this.detailsCache.keys().next();
      if (!first.done) this.detailsCache.delete(first.value);
    }
    const value = this.loadDetail(name, interval, count, days);
    const entry = { expires: now + 15_000, value };
    this.detailsCache.set(key, entry);
    value.catch(() => {
      if (this.detailsCache.get(key) === entry) this.detailsCache.delete(key);
    });
    return value;
  }

  private async loadDetail(
    name: string,
    interval: CandleInterval,
    count: number,
    days: number,
  ) {
    const market = await this.resolve(name);
    const coin = market.coin;
    const end = Date.now();
    const step = intervals[interval] ?? HOUR;
    const [book, rawCandles, rawTrades, funding] = await Promise.all([
      this.client.getOrderBook({ coin }),
      this.client.getCandles({
        coin,
        interval,
        startTime: Math.floor(end / step) * step - (count - 1) * step,
        endTime: end,
      }),
      this.client.getRecentTrades({ coin }),
      market.type === "spot"
        ? Promise.resolve(null)
        : this.funding(coin, end - days * 24 * HOUR, end),
    ]);

    const bids = book?.levels[0] ?? [];
    const asks = book?.levels[1] ?? [];
    const bestBid = bids.length ? Number(bids[0].px) : null;
    const bestAsk = asks.length ? Number(asks[0].px) : null;
    const mid =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
    const spread =
      bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
    const candles = candleRows(rawCandles, end);
    const trades = rawTrades.map((trade) => ({
      time: new Date(trade.time).toISOString(),
      id: trade.tid,
      side: trade.side === "B" ? "buy" : "sell",
      price: Number(trade.px),
      size: Number(trade.sz),
      value: Number(trade.px) * Number(trade.sz),
      hash: trade.hash,
    }));
    const traded = trades.reduce(
      (sum, trade) => {
        if (trade.side === "buy") sum.buyVolume += trade.size;
        else sum.sellVolume += trade.size;
        sum.value += trade.value;
        sum.volume += trade.size;
        return sum;
      },
      { buyVolume: 0, sellVolume: 0, volume: 0, value: 0 },
    );

    return {
      retrievedAt: new Date().toISOString(),
      market,
      orderBook: book
        ? {
            time: new Date(book.time).toISOString(),
            bestBid,
            bestAsk,
            spread,
            spreadBasisPoints:
              spread !== null && mid ? (spread / mid) * 10_000 : null,
            bids: {
              allReturned: depth(bids, mid),
              withinHalfPercent: depth(bids, mid, 0.5),
              withinOnePercent: depth(bids, mid, 1),
              levels: bids,
            },
            asks: {
              allReturned: depth(asks, mid),
              withinHalfPercent: depth(asks, mid, 0.5),
              withinOnePercent: depth(asks, mid, 1),
              levels: asks,
            },
          }
        : null,
      interval,
      candleSummary: candles.length
        ? {
            count: candles.length,
            high: Math.max(...candles.map((c) => c.high)),
            low: Math.min(...candles.map((c) => c.low)),
            volume: candles.reduce((sum, c) => sum + c.volume, 0),
          }
        : null,
      candles,
      recentTrades: {
        count: trades.length,
        buyVolume: traded.buyVolume,
        sellVolume: traded.sellVolume,
        volumeWeightedPrice:
          traded.volume > 0 ? traded.value / traded.volume : null,
        trades,
      },
      funding,
    };
  }
}

const dashboard = [
  '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  "<title>Hyperliquid market data</title><style>",
  "body{font:15px system-ui,sans-serif;margin:24px;color:#17202a}table{border-collapse:collapse;width:100%;margin:16px 0}",
  "th,td{padding:7px;border-bottom:1px solid #ddd;text-align:right}th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}",
  "button{cursor:pointer}pre{background:#f4f5f6;padding:16px;overflow:auto;max-height:480px}nav{display:flex;gap:8px;flex-wrap:wrap}",
  "</style></head><body><h1>Hyperliquid market data</h1>",
  '<nav><input id="search" placeholder="Search markets" aria-label="Search markets">',
  '<select id="type" aria-label="Market type"><option value="all">All markets</option>',
  '<option value="perpetual">Main perpetuals</option><option value="hip3">HIP-3 perpetuals</option>',
  '<option value="spot">Spot</option></select><input id="dex" placeholder="HIP-3 DEX" aria-label="HIP-3 DEX">',
  '<select id="sort" aria-label="Sort"><option value="volume24h">24h volume</option>',
  '<option value="change24hPercent">24h change</option><option value="openInterestValue">Open interest</option>',
  '<option value="fundingHourly">Funding</option><option value="symbol">Symbol</option></select>',
  '<select id="order" aria-label="Order"><option value="">Default order</option><option value="desc">Descending</option>',
  '<option value="asc">Ascending</option></select><button id="refresh">Refresh</button>',
  '<a id="csv" href="#">Download CSV</a></nav><p id="status"></p>',
  "<table><thead><tr><th>Market</th><th>Type</th><th>Price</th><th>24h change</th>",
  '<th>24h volume</th><th>Open interest value</th><th>Hourly funding</th></tr></thead><tbody id="rows"></tbody></table>',
  '<section id="detail" hidden><h2 id="heading"></h2><pre id="summary"></pre><a id="candles" href="#">Download candles CSV</a></section>',
  "<script>",
  "const el=id=>document.getElementById(id);let sequence=0;",
  'const fmt=(v,d=2)=>v===null||v===undefined?"n/a":Number(v).toLocaleString("en-GB",{maximumFractionDigits:d});',
  "async function api(url){const r=await fetch(url);const j=await r.json();if(!r.ok)throw new Error(j.error||r.statusText);return j;}",
  'async function show(id){try{const q=new URLSearchParams({market:id});const d=await api("/api/market?"+q);',
  'el("detail").hidden=false;el("heading").textContent=d.market.symbol;el("candles").href="/api/market.csv?"+q;',
  'const b=d.orderBook;el("summary").textContent=JSON.stringify({market:d.market,spread:b?{bestBid:b.bestBid,bestAsk:b.bestAsk,spreadBasisPoints:b.spreadBasisPoints}:null,candles:d.candleSummary,recentTrades:{count:d.recentTrades.count,buyVolume:d.recentTrades.buyVolume,sellVolume:d.recentTrades.sellVolume,volumeWeightedPrice:d.recentTrades.volumeWeightedPrice},funding:d.funding?{complete:d.funding.complete,cumulative:d.funding.cumulative,average:d.funding.average,settlements:d.funding.history.length}:null},null,2);',
  '}catch(e){el("status").textContent=e.message;}}',
  "async function load(){const current=++sequence;const q=new URLSearchParams();",
  'for(const k of ["search","type","dex","sort","order"]){if(el(k).value)q.set(k,el(k).value);}',
  'el("csv").href="/api/markets.csv?"+q;try{const d=await api("/api/markets?"+q);if(current!==sequence)return;',
  'el("rows").replaceChildren();for(const m of d.markets){const tr=document.createElement("tr");',
  'const td=document.createElement("td");const bt=document.createElement("button");bt.textContent=m.symbol;bt.onclick=()=>show(m.id);td.append(bt);tr.append(td);',
  'for(const v of [m.type,fmt(m.price,6),m.change24hPercent===null?"n/a":fmt(m.change24hPercent)+"%",fmt(m.volume24h),fmt(m.openInterestValue),m.fundingHourly===null?"n/a":fmt(m.fundingHourly*100,5)+"%"]){const c=document.createElement("td");c.textContent=v;tr.append(c);}el("rows").append(tr);}',
  'el("status").textContent="Showing "+d.markets.length+" of "+d.total+" markets. Retrieved "+new Date(d.retrievedAt).toLocaleString("en-GB")+(d.unavailable.length?". Unavailable: "+d.unavailable.map(x=>x.source).join(", "):"");',
  '}catch(e){if(current===sequence)el("status").textContent=e.message;}}',
  'for(const k of ["type","sort","order"])el(k).addEventListener("change",load);',
  'for(const k of ["search","dex"])el(k).addEventListener("change",load);el("refresh").onclick=load;load();',
  "setInterval(()=>{if(!document.hidden)load();},30000);",
  "<" + "/script></body></html>",
].join("");

function queryFrom(params: URLSearchParams): MarketQuery {
  const query: MarketQuery = {};
  for (const key of [
    "type",
    "dex",
    "search",
    "sort",
    "order",
    "limit",
    "offset",
  ] as const) {
    const value = params.get(key);
    if (value !== null && value !== "") query[key] = value;
  }
  const minVolume = params.get("minVolume");
  if (minVolume !== null && minVolume !== "") query.minVolume = minVolume;
  return query;
}

export function createMarketDataServer(data: HyperliquidMarketData) {
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (
      status: number,
      type: string,
      body: string,
      filename?: string,
    ) => {
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(filename
          ? { "Content-Disposition": 'attachment; filename="' + filename + '"' }
          : {}),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const json = (status: number, body: unknown) =>
      send(
        status,
        "application/json; charset=utf-8",
        JSON.stringify(body, null, 2),
      );

    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        json(405, { error: "Method not allowed" });
        return;
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const params = url.searchParams;
      if (url.pathname === "/") {
        send(200, "text/html; charset=utf-8", dashboard);
      } else if (url.pathname === "/health") {
        json(200, { status: "ok" });
      } else if (
        url.pathname === "/api/markets" ||
        url.pathname === "/api/markets.csv"
      ) {
        const catalogue = await data.catalogue();
        const query = queryFrom(params);
        if (url.pathname.endsWith(".csv")) {
          query.limit ??= "5000";
          const selected = filterMarkets(catalogue.markets, query);
          send(
            200,
            "text/csv; charset=utf-8",
            csv(selected.markets),
            "hyperliquid-markets.csv",
          );
        } else {
          json(200, {
            retrievedAt: catalogue.retrievedAt,
            unavailable: catalogue.unavailable,
            ...filterMarkets(catalogue.markets, query),
          });
        }
      } else if (
        url.pathname === "/api/market" ||
        url.pathname === "/api/market.csv"
      ) {
        const detail = await data.detail(params.get("market") ?? "BTC", {
          interval: params.get("interval") ?? undefined,
          candles: params.get("candles") ?? undefined,
          days: params.get("days") ?? undefined,
        });
        if (url.pathname.endsWith(".csv")) {
          send(
            200,
            "text/csv; charset=utf-8",
            csv(detail.candles),
            "hyperliquid-candles.csv",
          );
        } else {
          json(200, detail);
        }
      } else {
        json(404, { error: "Not found" });
      }
    } catch (error) {
      if (error instanceof InputError) json(400, { error: error.message });
      else {
        console.error(message(error));
        json(502, { error: "Unable to retrieve Hyperliquid market data" });
      }
    }
  }
  return createServer((req, res) => {
    void handle(req, res);
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: "string" },
      dex: { type: "string" },
      search: { type: "string" },
      market: { type: "string" },
      "min-volume": { type: "string" },
      sort: { type: "string" },
      order: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
      interval: { type: "string" },
      candles: { type: "string" },
      days: { type: "string" },
      out: { type: "string" },
      format: { type: "string" },
      port: { type: "string" },
    },
  });
  const command = positionals[0] ?? "markets";
  if (
    positionals.length > 1 ||
    !["markets", "detail", "export", "serve"].includes(command)
  ) {
    throw new InputError("Use markets, detail, export or serve");
  }
  const data = new HyperliquidMarketData();
  const query: MarketQuery = {
    type: values.type,
    dex: values.dex,
    search: values.search,
    minVolume: values["min-volume"],
    sort: values.sort,
    order: values.order,
    limit: values.limit,
    offset: values.offset,
  };
  // The filter uses default values only when a property is absent.
  for (const key of Object.keys(query) as (keyof MarketQuery)[]) {
    if (query[key] === undefined) delete query[key];
  }
  const options = {
    interval: values.interval,
    candles: values.candles,
    days: values.days,
  };

  if (command === "serve") {
    const port = integer(values.port, 8080, 1, 65535, "port");
    const server = createMarketDataServer(data);
    server.listen(port, "127.0.0.1", () => {
      console.log("Hyperliquid market data: http://127.0.0.1:" + port);
    });
    const stop = () => {
      server.close();
      server.closeIdleConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }

  if (command === "detail") {
    console.log(
      JSON.stringify(
        await data.detail(values.market ?? "BTC", options),
        null,
        2,
      ),
    );
    return;
  }

  const catalogue = await data.catalogue();
  for (const failure of catalogue.unavailable) {
    console.error("Unavailable:", failure.source, failure.error);
  }
  if (command === "export") {
    const output = values.out ?? "hyperliquid-data";
    query.limit ??= "5000";
    const selected = filterMarkets(catalogue.markets, query);
    const detail = values.market
      ? await data.detail(values.market, options)
      : null;
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, "markets.json"),
      JSON.stringify(
        {
          retrievedAt: catalogue.retrievedAt,
          unavailable: catalogue.unavailable,
          ...selected,
        },
        null,
        2,
      ),
    );
    await writeFile(path.join(output, "markets.csv"), csv(selected.markets));
    if (detail) {
      await writeFile(
        path.join(output, "market.json"),
        JSON.stringify(detail, null, 2),
      );
      await writeFile(path.join(output, "candles.csv"), csv(detail.candles));
      if (detail.funding) {
        await writeFile(
          path.join(output, "funding.csv"),
          csv(detail.funding.history),
        );
      }
    }
    console.log("Saved", selected.markets.length, "markets to", output);
    return;
  }

  const selected = filterMarkets(catalogue.markets, query);
  if (values.format === "json") {
    console.log(
      JSON.stringify(
        { ...selected, unavailable: catalogue.unavailable },
        null,
        2,
      ),
    );
  } else if (values.format === undefined || values.format === "table") {
    const round = (value: number | null, digits = 2) =>
      value === null ? null : Number(value.toFixed(digits));
    console.table(
      selected.markets.map((m) => ({
        id: m.id,
        symbol: m.symbol,
        price: m.price,
        change24hPercent: round(m.change24hPercent),
        volume24h: round(m.volume24h),
        openInterestValue: round(m.openInterestValue),
        fundingPercent:
          m.fundingHourly === null ? null : round(m.fundingHourly * 100, 5),
      })),
    );
    console.log(
      "Showing",
      selected.markets.length,
      "of",
      selected.total,
      "markets",
    );
  } else {
    throw new InputError("format must be table or json");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}

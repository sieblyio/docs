import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import {
  RestClient,
  type Instrument,
  type OrderBook,
  type Ticker,
} from "okx-api";

type Kind = "SPOT" | "SWAP";
export interface Market {
  instrument: string;
  type: Kind;
  base: string;
  quote: string;
  contractType: string | null;
  lastPrice: number | null;
  bid: number | null;
  ask: number | null;
  spreadBasisPoints: number | null;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  volumeUnit: string;
  turnover24h: number | null;
  markPrice: number | null;
  openInterestContracts: number | null;
  openInterestUsd: number | null;
  tickSize: string;
  lotSize: string;
  minimumSize: string;
  tickerTime: string;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function err(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function positive(
  value: string,
  name: string,
  max: number,
  minimum = 1,
): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < minimum || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + minimum + " to " + max,
    );
  }
  return n;
}

interface DerivativeData {
  instId: string;
  value: number | null;
  contracts: number | null;
}
function derivativeData(
  rows: unknown[],
  field: "markPx" | "oiUsd",
): Map<string, DerivativeData> {
  const result = new Map<string, DerivativeData>();
  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      !("instId" in row) ||
      typeof row.instId !== "string"
    ) {
      continue;
    }
    const values = Object.fromEntries(Object.entries(row));
    result.set(row.instId, {
      instId: row.instId,
      value: num(values[field]),
      contracts: num(values.oi),
    });
  }
  return result;
}

function contractMultiplier(instrument: Instrument): number | null {
  if (instrument.instType === "SPOT") return 1;
  const value = num(instrument.ctVal);
  const multiplier = instrument.ctMult === "" ? 1 : num(instrument.ctMult);
  return value !== null && multiplier !== null ? value * multiplier : null;
}

function currencies(instrument: Instrument) {
  if (instrument.instType === "SPOT") {
    return { base: instrument.baseCcy, quote: instrument.quoteCcy };
  }
  const [base = "", quote = ""] = (
    instrument.uly || instrument.instFamily
  ).split("-");
  return { base, quote };
}

function toMarket(
  instrument: Instrument,
  ticker: Ticker,
  marks: Map<string, DerivativeData>,
  interests: Map<string, DerivativeData>,
): Market {
  const type: Kind = instrument.instType === "SWAP" ? "SWAP" : "SPOT";
  const { base, quote } = currencies(instrument);
  const last = num(ticker.last);
  const bid = num(ticker.bidPx);
  const ask = num(ticker.askPx);
  const open = num(ticker.open24h);
  const currencyVolume = num(ticker.volCcy24h);
  let turnover: number | null = null;
  if (currencyVolume !== null) {
    if (type === "SPOT") turnover = currencyVolume;
    else if (instrument.ctType === "inverse") turnover = currencyVolume;
    else if (last !== null) turnover = currencyVolume * last;
  }
  const mid =
    bid !== null && ask !== null && bid > 0 && ask > 0 ? (bid + ask) / 2 : null;
  return {
    instrument: instrument.instId,
    type,
    base,
    quote,
    contractType: type === "SWAP" ? instrument.ctType : null,
    lastPrice: last,
    bid,
    ask,
    spreadBasisPoints:
      mid !== null && bid !== null && ask !== null
        ? ((ask - bid) / mid) * 10000
        : null,
    change24hPercent:
      last !== null && open !== null && open > 0
        ? ((last - open) / open) * 100
        : null,
    high24h: num(ticker.high24h),
    low24h: num(ticker.low24h),
    volume24h: num(ticker.vol24h),
    volumeUnit: type === "SPOT" ? base : "contracts",
    turnover24h: turnover,
    markPrice: marks.get(instrument.instId)?.value ?? null,
    openInterestContracts: interests.get(instrument.instId)?.contracts ?? null,
    openInterestUsd: interests.get(instrument.instId)?.value ?? null,
    tickSize: instrument.tickSz,
    lotSize: instrument.lotSz,
    minimumSize: instrument.minSz,
    tickerTime: new Date(Number(ticker.ts)).toISOString(),
  };
}

export async function loadMarkets(client: RestClient) {
  const [
    spotInstruments,
    swapInstruments,
    spotTickers,
    swapTickers,
    markRows,
    interestRows,
  ] = await Promise.all([
    client.getInstruments({ instType: "SPOT" }),
    client.getInstruments({ instType: "SWAP" }),
    client.getTickers({ instType: "SPOT" }),
    client.getTickers({ instType: "SWAP" }),
    client.getMarkPrice({ instType: "SWAP" }),
    client.getOpenInterest({ instType: "SWAP" }),
  ]);
  const instruments = [...spotInstruments, ...swapInstruments].filter(
    (i) => i.state === "live",
  );
  const tickers = new Map(
    [...spotTickers, ...swapTickers].map((t) => [t.instId, t]),
  );
  const marks = derivativeData(markRows, "markPx");
  const interests = derivativeData(interestRows, "oiUsd");
  const markets: Market[] = [];
  for (const instrument of instruments) {
    const ticker = tickers.get(instrument.instId);
    if (ticker) markets.push(toMarket(instrument, ticker, marks, interests));
  }
  return {
    retrievedAt: new Date().toISOString(),
    instruments: new Map(instruments.map((i) => [i.instId, i])),
    markets,
  };
}

type Sort = "turnover" | "change" | "spread" | "openInterest" | "instrument";

function select(
  markets: Market[],
  options: {
    type?: string;
    quote?: string;
    search?: string;
    sort?: string;
    limit?: string;
  },
) {
  const type = (options.type ?? "all").toUpperCase();
  if (!["ALL", "SPOT", "SWAP"].includes(type))
    throw new Error("--type must be all, spot or swap");
  const quote = (options.quote ?? "USDT").toUpperCase();
  const search = (options.search ?? "").toUpperCase();
  const sort = options.sort ?? "turnover";
  const sorts: Sort[] = [
    "turnover",
    "change",
    "spread",
    "openInterest",
    "instrument",
  ];
  if (!sorts.some((s) => s === sort))
    throw new Error("--sort must be " + sorts.join(", "));
  const limit = positive(options.limit ?? "20", "limit", 5000);
  const selected = markets.filter(
    (m) =>
      (type === "ALL" || m.type === type) &&
      (quote === "ALL" || m.quote === quote) &&
      (!search || m.instrument.toUpperCase().includes(search)),
  );
  const value = (m: Market): number | null => {
    switch (sort) {
      case "change":
        return m.change24hPercent;
      case "spread":
        return m.spreadBasisPoints;
      case "openInterest":
        return m.openInterestUsd;
      default:
        return m.turnover24h;
    }
  };
  selected.sort((a, b) => {
    if (sort === "instrument") return a.instrument.localeCompare(b.instrument);
    const x = value(a);
    const y = value(b);
    if (x === null)
      return y === null ? a.instrument.localeCompare(b.instrument) : 1;
    if (y === null) return -1;
    return y - x || a.instrument.localeCompare(b.instrument);
  });
  return { total: selected.length, markets: selected.slice(0, limit) };
}

async function compare(
  client: RestClient,
  data: Awaited<ReturnType<typeof loadMarkets>>,
  assets: string[],
  quote: string,
) {
  const map = new Map(data.markets.map((m) => [m.instrument, m]));
  const results = [];
  for (const asset of assets) {
    const spotId = asset + "-" + quote;
    const swapId = spotId + "-SWAP";
    const spot = map.get(spotId);
    const swap = map.get(swapId);
    let funding = null;
    let fundingError: string | null = null;
    if (swap) {
      try {
        const [rate] = await client.getFundingRate({ instId: swapId });
        if (rate) {
          funding = {
            rate: num(rate.fundingRate),
            premium: num(rate.premium),
            fundingTime: rate.fundingTime
              ? new Date(Number(rate.fundingTime)).toISOString()
              : null,
            nextFundingTime: rate.nextFundingTime
              ? new Date(Number(rate.nextFundingTime)).toISOString()
              : null,
          };
        }
        await delay(120);
      } catch (error) {
        fundingError = err(error);
      }
    }
    const spotPrice = spot?.lastPrice ?? null;
    const swapPrice = swap?.lastPrice ?? null;
    results.push({
      asset,
      quote,
      spot: spot
        ? {
            instrument: spot.instrument,
            price: spotPrice,
            change24hPercent: spot.change24hPercent,
            turnover24h: spot.turnover24h,
          }
        : null,
      swap: swap
        ? {
            instrument: swap.instrument,
            price: swapPrice,
            markPrice: swap.markPrice,
            change24hPercent: swap.change24hPercent,
            turnover24h: swap.turnover24h,
            openInterestUsd: swap.openInterestUsd,
          }
        : null,
      swapMinusSpot:
        spotPrice !== null && swapPrice !== null ? swapPrice - spotPrice : null,
      differenceBasisPoints:
        spotPrice !== null && spotPrice > 0 && swapPrice !== null
          ? ((swapPrice - spotPrice) / spotPrice) * 10000
          : null,
      funding,
      fundingError,
    });
  }
  return results;
}

function summariseSide(levels: OrderBook["bids"], instrument: Instrument) {
  const multiplier = contractMultiplier(instrument);
  let contractsOrBase = 0;
  let baseOrContractValue = 0;
  let quoteValue = 0;
  let orders = 0;
  let supported = multiplier !== null;
  for (const level of levels) {
    const price = Number(level[0]);
    const size = Number(level[1]);
    contractsOrBase += size;
    orders += Number(level[3] ?? 0);
    if (multiplier === null) continue;
    if (instrument.instType === "SPOT") {
      baseOrContractValue += size;
      quoteValue += size * price;
    } else if (instrument.ctType === "linear") {
      baseOrContractValue += size * multiplier;
      quoteValue += size * multiplier * price;
    } else if (instrument.ctType === "inverse" && price > 0) {
      quoteValue += size * multiplier;
      baseOrContractValue += (size * multiplier) / price;
    } else {
      supported = false;
    }
  }
  return {
    rawSize: contractsOrBase,
    baseSize: supported ? baseOrContractValue : null,
    quoteValue: supported ? quoteValue : null,
    orders,
  };
}

export async function loadDetail(
  client: RestClient,
  instId: string,
  bar: string,
  count: number,
) {
  const type: Kind = instId.endsWith("-SWAP") ? "SWAP" : "SPOT";
  if (!instId.match(/^[A-Z0-9]+-[A-Z0-9]+(?:-SWAP)?$/)) {
    throw new Error("Use an instrument such as BTC-USDT or BTC-USDT-SWAP");
  }
  const [instrument] = await client.getInstruments({ instType: type, instId });
  if (!instrument) throw new Error("Unknown OKX instrument: " + instId);
  const [books, candles, trades] = await Promise.all([
    client.getOrderBook({ instId, sz: "20" }),
    client.getCandles({ instId, bar, limit: String(count) }),
    client.getTrades({ instId, limit: 100 }),
  ]);
  const book = books[0];
  const bid = book?.bids[0] ? Number(book.bids[0][0]) : null;
  const ask = book?.asks[0] ? Number(book.asks[0][0]) : null;
  const bids = book ? summariseSide(book.bids, instrument) : null;
  const asks = book ? summariseSide(book.asks, instrument) : null;
  const multiplier = contractMultiplier(instrument);
  let buySize = 0;
  let sellSize = 0;
  for (const trade of trades) {
    if (trade.side === "buy") buySize += Number(trade.sz);
    else if (trade.side === "sell") sellSize += Number(trade.sz);
  }
  const history = [...candles]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map((c) => ({
      time: new Date(Number(c[0])).toISOString(),
      open: Number(c[1]),
      high: Number(c[2]),
      low: Number(c[3]),
      close: Number(c[4]),
      volume: Number(c[5]),
      closed: c[8] === "1",
    }));
  return {
    retrievedAt: new Date().toISOString(),
    instrument: instId,
    type,
    ...currencies(instrument),
    contractType: type === "SWAP" ? instrument.ctType : null,
    contractValue: type === "SWAP" ? multiplier : null,
    contractValueCurrency: type === "SWAP" ? instrument.ctValCcy : null,
    rules: {
      state: instrument.state,
      tickSize: instrument.tickSz,
      lotSize: instrument.lotSz,
      minimumSize: instrument.minSz,
    },
    orderBook: book
      ? {
          time: new Date(Number(book.ts)).toISOString(),
          bestBid: bid,
          bestAsk: ask,
          spreadBasisPoints:
            bid !== null && ask !== null && bid + ask > 0
              ? ((ask - bid) / ((ask + bid) / 2)) * 10000
              : null,
          bids,
          asks,
          imbalance:
            bids?.baseSize != null &&
            asks?.baseSize != null &&
            bids.baseSize + asks.baseSize > 0
              ? (bids.baseSize - asks.baseSize) /
                (bids.baseSize + asks.baseSize)
              : null,
        }
      : null,
    bar,
    candles: history,
    recentTrades: {
      count: trades.length,
      sizeUnit: type === "SPOT" ? currencies(instrument).base : "contracts",
      buySize,
      sellSize,
      trades: trades.map((t) => ({
        time: new Date(Number(t.ts)).toISOString(),
        id: t.tradeId,
        side: t.side,
        price: Number(t.px),
        size: Number(t.sz),
      })),
    },
  };
}

function csv(rows: object[]): string {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    const text = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      keys.join(","),
      ...rows.map((row) => {
        const entries = new Map(Object.entries(row));
        return keys.map((key) => cell(entries.get(key))).join(",");
      }),
    ].join("\n") + "\n"
  );
}

function list(value: string, name: string, max: number): string[] {
  const values = [
    ...new Set(value.split(",").map((v) => v.trim().toUpperCase())),
  ];
  if (values.length > max || values.some((v) => !/^[A-Z0-9]+$/.test(v))) {
    throw new Error(
      "--" + name + " must contain 1 to " + max + " comma-separated names",
    );
  }
  return values;
}

const controller = new AbortController();

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: "string" },
      quote: { type: "string" },
      search: { type: "string" },
      sort: { type: "string" },
      limit: { type: "string" },
      assets: { type: "string" },
      instrument: { type: "string" },
      bar: { type: "string" },
      candles: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      seconds: { type: "string" },
      duration: { type: "string" },
    },
  });
  const command = positionals[0] ?? "markets";
  if (
    positionals.length > 1 ||
    !["markets", "compare", "detail", "export", "watch"].includes(command)
  ) {
    throw new Error("Use markets, compare, detail, export or watch");
  }
  const format = values.format ?? "table";
  if (format !== "table" && format !== "json")
    throw new Error("--format must be table or json");
  const outputJson = (value: unknown) =>
    console.log(JSON.stringify(value, null, 2));
  const client = new RestClient();

  if (command === "detail") {
    const bar = values.bar ?? "1H";
    const allowed = [
      "1m",
      "3m",
      "5m",
      "15m",
      "30m",
      "1H",
      "2H",
      "4H",
      "6Hutc",
      "12Hutc",
      "1Dutc",
      "1Wutc",
    ];
    if (!allowed.includes(bar))
      throw new Error("--bar must be one of " + allowed.join(", "));
    const count = positive(values.candles ?? "24", "candles", 300);
    outputJson(
      await loadDetail(
        client,
        (values.instrument ?? "BTC-USDT").toUpperCase(),
        bar,
        count,
      ),
    );
    return;
  }

  const quote = (values.quote ?? "USDT").toUpperCase();
  const assets = list(values.assets ?? "BTC,ETH,SOL", "assets", 10);
  if ((command === "compare" || command === "watch") && quote === "ALL") {
    throw new Error("Choose one --quote currency for comparisons");
  }

  if (command === "compare" || command === "watch") {
    const seconds = positive(values.seconds ?? "30", "seconds", 3600, 10);
    const duration = positive(values.duration ?? "120", "duration", 86400);
    const deadline = Date.now() + duration * 1000;
    const file = values.out;
    do {
      const data = await loadMarkets(client);
      const comparisons = await compare(client, data, assets, quote);
      const snapshot = { retrievedAt: data.retrievedAt, comparisons };
      if (command === "watch" && file) {
        await mkdir(path.dirname(path.resolve(file)), { recursive: true });
        await appendFile(file, JSON.stringify(snapshot) + "\n");
      }
      if (format === "json") outputJson(snapshot);
      else {
        console.log(snapshot.retrievedAt);
        console.table(
          comparisons.map((c) => ({
            asset: c.asset,
            spot: c.spot?.price ?? null,
            swap: c.swap?.price ?? null,
            differenceBasisPoints:
              c.differenceBasisPoints === null
                ? null
                : Number(c.differenceBasisPoints.toFixed(2)),
            fundingPercent:
              c.funding?.rate != null
                ? Number((c.funding.rate * 100).toFixed(5))
                : null,
            openInterestUsd: c.swap?.openInterestUsd ?? null,
          })),
        );
        for (const c of comparisons) {
          if (c.fundingError)
            console.error(c.asset, "funding unavailable:", c.fundingError);
        }
      }
      if (command !== "watch" || controller.signal.aborted) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await delay(Math.min(seconds * 1000, remaining), undefined, {
        signal: controller.signal,
      });
    } while (!controller.signal.aborted && Date.now() < deadline);
    return;
  }

  const data = await loadMarkets(client);
  const selected = select(data.markets, {
    ...values,
    limit: values.limit ?? (command === "export" ? "5000" : "20"),
  });
  if (command === "export") {
    const output = values.out ?? "okx-market-data";
    const detail = values.instrument
      ? await loadDetail(
          client,
          values.instrument.toUpperCase(),
          "1H",
          positive(values.candles ?? "24", "candles", 300),
        )
      : null;
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, "markets.json"),
      JSON.stringify({ retrievedAt: data.retrievedAt, ...selected }, null, 2),
    );
    await writeFile(path.join(output, "markets.csv"), csv(selected.markets));
    if (detail) {
      await writeFile(
        path.join(output, "instrument.json"),
        JSON.stringify(detail, null, 2),
      );
      await writeFile(path.join(output, "candles.csv"), csv(detail.candles));
    }
    console.log("Saved", selected.markets.length, "OKX markets to", output);
    return;
  }
  if (format === "json") {
    outputJson({ retrievedAt: data.retrievedAt, ...selected });
  } else {
    console.table(
      selected.markets.map((m) => ({
        instrument: m.instrument,
        price: m.lastPrice,
        change24hPercent:
          m.change24hPercent === null
            ? null
            : Number(m.change24hPercent.toFixed(2)),
        spreadBasisPoints:
          m.spreadBasisPoints === null
            ? null
            : Number(m.spreadBasisPoints.toFixed(2)),
        turnover24h: m.turnover24h === null ? null : Math.round(m.turnover24h),
        quote: m.quote,
        openInterestUsd: m.openInterestUsd,
      })),
    );
    console.log(
      "Showing",
      selected.markets.length,
      "of",
      selected.total,
      "markets",
    );
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => controller.abort());
}
main().catch((error: unknown) => {
  if (controller.signal.aborted) return;
  console.error(err(error));
  process.exitCode = 1;
});

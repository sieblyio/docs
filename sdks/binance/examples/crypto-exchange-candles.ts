import { writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  RestClient as HyperliquidClient,
  type GetCandlesRequest,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type KlinesParams } from "binance";
import { RestClientV5 as BybitClient, type GetKlineParamsV5 } from "bybit-api";
import { RestClient as OkxClient, type CandleRequest } from "okx-api";
import {
  RestClientV2 as BitgetClient,
  type SpotCandlesRequestV2,
  type SpotHistoricCandlesRequestV2,
  type SpotCandlestickV2,
} from "bitget-api";
import {
  SpotClient as KucoinClient,
  type GetSpotKlinesRequest,
} from "kucoin-api";
import { RestClient as GateClient, type GetSpotCandlesReq } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductCandlesRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOHLCParams,
} from "@siebly/kraken-api";
import {
  FuturesClient as HtxClient,
  type FuturesGetKlinesReq,
} from "@siebly/htx-api";

const INTERVAL_MS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};
type Interval = keyof typeof INTERVAL_MS;

const PAGE_SIZE = {
  hyperliquid: 1000,
  binance: 1000,
  bybit: 1000,
  okx: 300,
  bitget: 200,
  kucoin: 1000,
  gateio: 1000,
  coinbase: 300,
  kraken: 10_000,
  htx: 500,
};
type Exchange = keyof typeof PAGE_SIZE;

export interface Candle {
  exchange: Exchange;
  symbol: string;
  interval: Interval;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Series {
  exchange: Exchange;
  asset: string;
  interval: Interval;
}

type Mapping<T> = Record<Interval, T>;

const BYBIT_INTERVALS: Mapping<GetKlineParamsV5["interval"]> = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};
const OKX_INTERVALS: Mapping<NonNullable<CandleRequest["bar"]>> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc",
};
const BITGET_INTERVALS: Mapping<SpotCandlesRequestV2["granularity"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};
const KUCOIN_INTERVALS: Mapping<GetSpotKlinesRequest["type"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1hour",
  "4h": "4hour",
  "1d": "1day",
};
const COINBASE_INTERVALS: Mapping<
  GetAdvTradePublicProductCandlesRequest["granularity"]
> = {
  "1m": "ONE_MINUTE",
  "5m": "FIVE_MINUTE",
  "15m": "FIFTEEN_MINUTE",
  "1h": "ONE_HOUR",
  "4h": "ONE_HOUR",
  "1d": "ONE_DAY",
};
const KRAKEN_INTERVALS: Mapping<NonNullable<SpotGetOHLCParams["interval"]>> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};
const HTX_INTERVALS: Mapping<FuturesGetKlinesReq["period"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "60min",
  "4h": "4hour",
  "1d": "1day",
};

function candle(
  s: Series,
  symbol: string,
  timestamp: number | string,
  open: number | string,
  high: number | string,
  low: number | string,
  close: number | string,
  volume: number | string,
): Candle {
  const fields = { timestamp, open, high, low, close, volume };
  for (const [name, value] of Object.entries(fields)) {
    if (
      value === undefined ||
      value === null ||
      value === "" ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error(
        `${s.exchange} returned an invalid ${name} value for ${symbol}`,
      );
    }
  }
  return {
    exchange: s.exchange,
    symbol,
    interval: s.interval,
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  };
}

function rowsOrThrow<T>(rows: T[] | undefined | null, exchange: Exchange): T[] {
  if (!Array.isArray(rows))
    throw new Error(`${exchange} returned an invalid candle response`);
  return rows;
}

const BITGET_RECENT_MS = 28 * 86_400_000;

// #region requests
const hyperliquid = new HyperliquidClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const kucoin = new KucoinClient();
const gateio = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

interface Window {
  start: number;
  end: number;
}

const sec = (ms: number): number => Math.floor(ms / 1000);

async function requestWindow(s: Series, w: Window): Promise<Candle[]> {
  const { exchange, asset: base, interval } = s;
  const quote = "USDT";
  const limit = Math.ceil((w.end - w.start) / INTERVAL_MS[interval]);
  const last = w.end - 1;
  const pair = `${base}${quote}`;
  const dashed = `${base}-${quote}`;

  switch (exchange) {
    case "hyperliquid": {
      const params: GetCandlesRequest = {
        coin: base,
        interval,
        startTime: w.start,
        endTime: last,
      };
      const rows = await hyperliquid.getCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, base, k.t, k.o, k.h, k.l, k.c, k.v),
      );
    }
    case "binance": {
      const params: KlinesParams = {
        symbol: pair,
        interval,
        startTime: w.start,
        endTime: last,
        limit,
      };
      const rows = await binance.getKlines(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, k[0], k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "bybit": {
      const params: GetKlineParamsV5 = {
        category: "spot",
        symbol: pair,
        interval: BYBIT_INTERVALS[interval],
        start: w.start,
        end: last,
        limit,
      };
      const res = await bybit.getKline(params);
      return rowsOrThrow(res.result?.list, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "okx": {
      const params: CandleRequest = {
        instId: dashed,
        bar: OKX_INTERVALS[interval],
        before: String(w.start - 1),
        after: String(w.end),
        limit: String(limit),
      };
      if (w.start === 0) delete params.before;
      const rows = await okx.getHistoricCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, dashed, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "bitget": {
      const granularity = BITGET_INTERVALS[interval];
      // Bitget historical candles are used for older data.
      let rows: SpotCandlestickV2[];
      if (w.start >= Date.now() - BITGET_RECENT_MS) {
        const params: SpotCandlesRequestV2 = {
          symbol: pair,
          granularity,
          startTime: String(w.start - 1),
          endTime: String(last),
          limit: String(limit),
        };
        rows = (await bitget.getSpotCandles(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: pair,
          granularity,
          endTime: String(w.end),
          limit: String(limit),
        };
        rows = (await bitget.getSpotHistoricCandles(params)).data;
      }
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, pair, Number(k[0]), k[1], k[2], k[3], k[4], k[5]),
      );
    }
    case "kucoin": {
      const params: GetSpotKlinesRequest = {
        symbol: dashed,
        type: KUCOIN_INTERVALS[interval],
        startAt: sec(w.start),
        endAt: sec(last),
      };
      const res = await kucoin.getKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(s, dashed, Number(k[0]) * 1000, k[1], k[3], k[4], k[2], k[5]),
      );
    }
    case "gateio": {
      const symbol = `${base}_${quote}`;
      const params: GetSpotCandlesReq = {
        currency_pair: symbol,
        interval,
        from: sec(w.start),
        to: sec(last),
      };
      const rows = await gateio.getSpotCandles(params);
      return rowsOrThrow(rows, exchange).map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[5], k[3], k[4], k[2], k[6]),
      );
    }
    case "coinbase": {
      const symbol = `${base}-${quote === "USDT" ? "USD" : quote}`;
      const params: GetAdvTradePublicProductCandlesRequest = {
        product_id: symbol,
        start: String(sec(w.start)),
        end: String(sec(last)),
        granularity: COINBASE_INTERVALS[interval],
        limit,
      };
      const res = await coinbase.getPublicProductCandles(params);
      return rowsOrThrow(res.candles, exchange).map((k) =>
        candle(
          s,
          symbol,
          Number(k.start) * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.volume,
        ),
      );
    }
    case "kraken": {
      const symbol = `${base}${quote === "USDT" ? "USD" : quote}`;
      const params: SpotGetOHLCParams = {
        pair: symbol,
        interval: KRAKEN_INTERVALS[interval],
        since: Math.max(0, sec(w.start) - 1),
      };
      const res = await kraken.getCandles(params);
      const key = Object.keys(res.result ?? {}).find((k) => k !== "last");
      if (!key) return [];
      const rows = res.result[key];
      if (!Array.isArray(rows))
        throw new Error("kraken returned an invalid candle response");
      return rows.map((k) =>
        candle(s, symbol, Number(k[0]) * 1000, k[1], k[2], k[3], k[4], k[6]),
      );
    }
    case "htx": {
      const params: FuturesGetKlinesReq = {
        contract_code: dashed,
        period: HTX_INTERVALS[interval],
        from: sec(w.start),
        to: sec(last),
      };
      const res = await htx.getLinearSwapKlines(params);
      return rowsOrThrow(res.data, exchange).map((k) =>
        candle(
          s,
          dashed,
          k.id * 1000,
          k.open,
          k.high,
          k.low,
          k.close,
          k.amount,
        ),
      );
    }
    default: {
      const exhaustive: never = exchange;
      throw new Error(`Unsupported exchange "${String(exhaustive)}"`);
    }
  }
}

// #endregion requests

async function withTimeout<T>(
  request: Promise<T>,
  exchange: Exchange,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${exchange} request timed out`)),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === "object") {
    if (
      "body" in error &&
      error.body !== null &&
      typeof error.body === "object"
    ) {
      const body = error.body;
      if ("msg" in body && typeof body.msg === "string") return body.msg;
      if ("message" in body && typeof body.message === "string")
        return body.message;
    }
    if ("message" in error && typeof error.message === "string")
      return error.message;
  }
  return String(error);
}

export type { Exchange, Interval };

// #region database
export interface SyncOptions {
  asset: string;
  interval: Interval;
  startTime: number;
  endTime: number;
  exchanges?: Exchange[];
}

export interface SyncResult {
  exchange: Exchange;
  requests: number;
  written: number;
  stored: number;
  missing: number[];
  error?: string;
}

export const exchanges = Object.keys(PAGE_SIZE) as Exchange[];

export function openCandleDatabase(filename: string) {
  const db = new DatabaseSync(filename);
  db.exec(
    [
      "PRAGMA busy_timeout = 5000;",
      "PRAGMA journal_mode = WAL;",
      "CREATE TABLE IF NOT EXISTS candles (",
      "exchange TEXT NOT NULL, asset TEXT NOT NULL, interval TEXT NOT NULL,",
      "symbol TEXT NOT NULL, timestamp INTEGER NOT NULL, open REAL NOT NULL,",
      "high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,",
      "PRIMARY KEY (exchange, asset, interval, timestamp));",
    ].join("\n"),
  );

  const upsert = db.prepare(
    "INSERT INTO candles (exchange, asset, interval, symbol, timestamp, open, high, low, close, volume) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (exchange, asset, interval, timestamp) DO UPDATE SET " +
      "symbol = excluded.symbol, open = excluded.open, high = excluded.high, " +
      "low = excluded.low, close = excluded.close, volume = excluded.volume",
  );
  const select = db.prepare(
    "SELECT exchange, symbol, interval, timestamp, open, high, low, close, volume " +
      "FROM candles WHERE exchange = ? AND asset = ? AND interval = ? " +
      "AND timestamp >= ? AND timestamp < ? ORDER BY timestamp",
  );

  function read(series: Series, startTime: number, endTime: number): Candle[] {
    return select.all(
      series.exchange,
      series.asset,
      series.interval,
      startTime,
      endTime,
    ) as unknown as Candle[];
  }

  function missingTimes(
    series: Series,
    startTime: number,
    endTime: number,
  ): number[] {
    const stored = new Set(
      read(series, startTime, endTime).map((row) => row.timestamp),
    );
    const missing: number[] = [];
    for (let t = startTime; t < endTime; t += INTERVAL_MS[series.interval]) {
      if (!stored.has(t)) missing.push(t);
    }
    return missing;
  }

  function save(series: Series, rows: Candle[]): number {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        upsert.run(
          series.exchange,
          series.asset,
          series.interval,
          row.symbol,
          row.timestamp,
          row.open,
          row.high,
          row.low,
          row.close,
          row.volume,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return rows.length;
  }

  async function syncOne(
    exchange: Exchange,
    options: SyncOptions,
  ): Promise<SyncResult> {
    const series: Series = {
      exchange,
      asset: options.asset,
      interval: options.interval,
    };
    const step = INTERVAL_MS[options.interval];
    let requests = 0;
    let written = 0;
    let error: string | undefined;
    try {
      const missing = missingTimes(series, options.startTime, options.endTime);
      const windows: Window[] = [];
      for (const time of missing) {
        const last = windows[windows.length - 1];
        if (
          last &&
          last.end === time &&
          (last.end - last.start) / step < PAGE_SIZE[exchange]
        ) {
          last.end += step;
        } else {
          windows.push({ start: time, end: time + step });
        }
      }

      if (exchange === "kraken" && windows.length > 1) {
        windows.splice(0, windows.length, {
          start: windows[0]!.start,
          end: windows[windows.length - 1]!.end,
        });
      }

      for (const window of windows) {
        let rows: Candle[] | undefined;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            requests++;
            rows = await withTimeout(requestWindow(series, window), exchange);
            break;
          } catch (cause) {
            if (attempt === 2) throw cause;
            await sleep(750);
          }
        }
        const accepted = (rows ?? []).filter(
          (row) =>
            row.timestamp >= window.start &&
            row.timestamp < window.end &&
            row.timestamp >= options.startTime &&
            row.timestamp < options.endTime &&
            row.timestamp % step === 0,
        );
        written += save(series, accepted);
        if (windows.length > 1) await sleep(120);
      }
    } catch (cause) {
      error = errorMessage(cause);
    }
    const result: SyncResult = {
      exchange,
      requests,
      written,
      stored: read(series, options.startTime, options.endTime).length,
      missing: missingTimes(series, options.startTime, options.endTime),
    };
    if (error !== undefined) result.error = error;
    return result;
  }

  async function sync(options: SyncOptions): Promise<SyncResult[]> {
    const step = INTERVAL_MS[options.interval];
    if (!step || !/^[A-Z0-9]{1,20}$/.test(options.asset)) {
      throw new Error(
        "Use an uppercase asset symbol and a supported interval.",
      );
    }
    if (
      !Number.isSafeInteger(options.startTime) ||
      !Number.isSafeInteger(options.endTime) ||
      options.startTime < 0 ||
      options.endTime <= options.startTime ||
      options.startTime % step !== 0 ||
      options.endTime % step !== 0
    ) {
      throw new Error("The start and end must align with the candle interval.");
    }
    if (options.endTime > Date.now()) {
      throw new Error("Choose an end time that includes only closed candles.");
    }
    if ((options.endTime - options.startTime) / step > 5000) {
      throw new Error("Request at most 5,000 candles per exchange in one run.");
    }
    const selected = [...new Set(options.exchanges ?? exchanges)];
    if (!selected.length || selected.some((e) => !isExchange(e))) {
      throw new Error("Choose exchanges from: " + exchanges.join(", "));
    }
    if (options.interval === "4h" && selected.includes("coinbase")) {
      throw new Error(
        "This module reads native intervals only. Coinbase native intervals here exclude 4h.",
      );
    }

    const results: SyncResult[] = new Array(selected.length);
    let next = 0;
    async function worker() {
      while (next < selected.length) {
        const index = next++;
        results[index] = await syncOne(selected[index]!, options);
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(5, selected.length) }, worker),
    );
    return results;
  }

  return { sync, read, missingTimes, close: () => db.close() };
}
// #endregion database

function isExchange(value: string): value is Exchange {
  return exchanges.includes(value as Exchange);
}

// #region csv
export function candlesCsv(rows: Candle[]): string {
  const lines = [
    "exchange,symbol,interval,time_utc,open,high,low,close,volume",
  ];
  for (const row of rows) {
    const fields = [
      row.exchange,
      row.symbol,
      row.interval,
      new Date(row.timestamp).toISOString(),
      row.open,
      row.high,
      row.low,
      row.close,
      row.volume,
    ];
    lines.push(
      fields
        .map((value) => '"' + String(value).split('"').join('""') + '"')
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}
// #endregion csv

function parseDate(value: string, name: string): number {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + "T00:00:00Z")
    : NaN;
  if (
    !Number.isFinite(date) ||
    new Date(date).toISOString().slice(0, 10) !== value
  ) {
    throw new Error("--" + name + " must be a date in YYYY-MM-DD format.");
  }
  return date;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      asset: { type: "string", default: "BTC" },
      interval: { type: "string", default: "1h" },
      count: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      exchanges: { type: "string" },
      db: { type: "string", default: "crypto-candles.db" },
      csv: { type: "string" },
    },
  });
  const command = positionals[0] ?? "sync";
  if (!["sync", "export"].includes(command) || positionals.length > 1) {
    throw new Error("Usage: crypto-exchange-candles.mts sync|export [options]");
  }
  const intervalName = values.interval!;
  if (!Object.keys(INTERVAL_MS).includes(intervalName)) {
    throw new Error(
      "Choose --interval from " + Object.keys(INTERVAL_MS).join(", "),
    );
  }
  const interval = intervalName as Interval;
  const step = INTERVAL_MS[interval];
  const asset = values.asset!.toUpperCase();
  const selected = values.exchanges
    ? values.exchanges
        .toLowerCase()
        .split(",")
        .map((value) => {
          if (!isExchange(value)) throw new Error("Unknown exchange: " + value);
          return value;
        })
    : exchanges;

  let startTime: number;
  let endTime: number;
  if (values.from || values.to) {
    if (!values.from || !values.to || values.count) {
      throw new Error("Use --from and --to together, or use --count.");
    }
    startTime = parseDate(values.from, "from");
    endTime = parseDate(values.to, "to");
  } else {
    const count = Number(values.count ?? "48");
    if (!Number.isInteger(count) || count < 1 || count > 5000) {
      throw new Error("--count must be an integer from 1 to 5,000.");
    }
    endTime = Math.floor(Date.now() / step) * step;
    startTime = endTime - count * step;
  }

  const store = openCandleDatabase(values.db!);
  try {
    if (command === "sync") {
      const results = await store.sync({
        asset,
        interval,
        startTime,
        endTime,
        exchanges: selected,
      });
      console.table(
        results.map((r) => ({
          exchange: r.exchange,
          requests: r.requests,
          written: r.written,
          stored: r.stored,
          missing: r.missing.length,
          error: r.error ?? "",
        })),
      );
      if (results.some((r) => r.error || r.missing.length))
        process.exitCode = 2;
    }
    if (command === "export" && !values.csv) {
      throw new Error("Pass --csv filename.csv to export stored candles.");
    }
    if (values.csv) {
      const rows = [...new Set(selected)].flatMap((exchange) =>
        store.read({ exchange, asset, interval }, startTime, endTime),
      );
      await writeFile(values.csv, candlesCsv(rows));
      console.log("Exported " + rows.length + " candles to " + values.csv);
    }
  } finally {
    store.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}

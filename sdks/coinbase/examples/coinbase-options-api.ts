import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  CBAdvancedTradeGlobalClient,
  type AdvTradeGlobalBookSummary,
  type AdvTradeGlobalInstrument,
} from "coinbase-api";

export type OptionsClient = Pick<
  CBAdvancedTradeGlobalClient,
  | "getInstruments"
  | "getBookSummaryByCurrency"
  | "getInstrument"
  | "getTicker"
  | "getLastTradesByInstrument"
  | "getHistoricalVolatility"
  | "getVolatilityIndexData"
>;

function num(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (
    (value !== undefined && value.trim() === "") ||
    !Number.isInteger(n) ||
    n < min ||
    n > max
  ) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return n;
}

function positive(value: string | undefined, name: string): number {
  const n = value === undefined ? NaN : Number(value);
  if (
    value === undefined ||
    value.trim() === "" ||
    !Number.isFinite(n) ||
    n <= 0
  ) {
    throw new Error(name + " must be a positive number");
  }
  return n;
}

export interface OptionRow {
  instrument: string;
  underlying: string;
  expiry: string;
  expiryTime: number;
  type: "call" | "put";
  strike: number;
  instrumentType: string;
  priceCurrency: string;
  settlementCurrency: string;
  contractSize: number;
  minTradeAmount: number;
  tickSize: number;
  underlyingPrice: number | null;
  bid: number | null;
  ask: number | null;
  mark: number | null;
  last: number | null;
  spread: number | null;
  markIv: number | null;
  openInterest: number | null;
  volume24h: number | null;
}

export function joinOption(
  instrument: AdvTradeGlobalInstrument,
  summary: AdvTradeGlobalBookSummary | undefined,
): OptionRow {
  if (
    instrument.kind !== "option" ||
    !instrument.option_type ||
    instrument.strike === undefined
  ) {
    throw new Error(instrument.instrument_name + " is not an options contract");
  }
  const bid = num(summary?.bid_price);
  const ask = num(summary?.ask_price);
  return {
    instrument: instrument.instrument_name,
    underlying: instrument.base_currency,
    expiry: new Date(instrument.expiration_timestamp)
      .toISOString()
      .slice(0, 10),
    expiryTime: instrument.expiration_timestamp,
    type: instrument.option_type,
    strike: instrument.strike,
    instrumentType: instrument.instrument_type ?? "unknown",
    priceCurrency: instrument.quote_currency,
    settlementCurrency:
      instrument.settlement_currency ?? summary?.quote_currency ?? "unknown",
    contractSize: instrument.contract_size,
    minTradeAmount: instrument.min_trade_amount,
    tickSize: instrument.tick_size,
    underlyingPrice: num(summary?.underlying_price),
    bid,
    ask,
    mark: num(summary?.mark_price),
    last: num(summary?.last),
    spread: bid !== null && ask !== null ? ask - bid : null,
    markIv: num(summary?.mark_iv),
    openInterest: num(summary?.open_interest),
    volume24h: num(summary?.volume),
  };
}

export async function loadOptions(
  client: OptionsClient,
  currency: string,
  underlying?: string,
): Promise<OptionRow[]> {
  const [instruments, summaries] = await Promise.all([
    client.getInstruments({ currency, kind: "option" }),
    client.getBookSummaryByCurrency({ currency, kind: "option" }),
  ]);
  const byName = new Map(summaries.map((s) => [s.instrument_name, s]));
  const now = Date.now();
  return instruments
    .filter(
      (i) =>
        i.kind === "option" &&
        i.is_active &&
        i.expiration_timestamp > now &&
        i.option_type !== undefined &&
        i.strike !== undefined &&
        (!underlying || i.base_currency === underlying),
    )
    .map((i) => joinOption(i, byName.get(i.instrument_name)))
    .sort(
      (a, b) =>
        a.expiryTime - b.expiryTime ||
        a.underlying.localeCompare(b.underlying) ||
        a.strike - b.strike ||
        a.type.localeCompare(b.type) ||
        a.instrument.localeCompare(b.instrument),
    );
}

function sum(values: Array<number | null>): number {
  return values.reduce<number>((total, v) => total + (v ?? 0), 0);
}

export function summarise(rows: OptionRow[]) {
  const groups = new Map<string, OptionRow[]>();
  for (const row of rows) {
    const key = [
      row.underlying,
      row.instrumentType,
      row.settlementCurrency,
      row.expiry,
    ].join("|");
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const calls = group.filter((r) => r.type === "call");
    const puts = group.filter((r) => r.type === "put");
    const callOpenInterest = sum(calls.map((r) => r.openInterest));
    const putOpenInterest = sum(puts.map((r) => r.openInterest));
    const callVolume = sum(calls.map((r) => r.volume24h));
    const putVolume = sum(puts.map((r) => r.volume24h));
    const priced = group.filter(
      (r) => r.underlyingPrice !== null && r.markIv !== null,
    );
    priced.sort(
      (a, b) =>
        Math.abs(a.strike - a.underlyingPrice!) -
          Math.abs(b.strike - b.underlyingPrice!) ||
        a.instrument.localeCompare(b.instrument),
    );
    return {
      underlying: first.underlying,
      expiry: first.expiry,
      instrumentType: first.instrumentType,
      settlementCurrency: first.settlementCurrency,
      contracts: group.length,
      callOpenInterest,
      putOpenInterest,
      putCallOpenInterest:
        callOpenInterest > 0 ? putOpenInterest / callOpenInterest : null,
      callVolume,
      putVolume,
      putCallVolume: callVolume > 0 ? putVolume / callVolume : null,
      nearestStrike: priced[0]?.strike ?? null,
      nearestMarkIv: priced.length
        ? sum(
            priced
              .filter((r) => r.strike === priced[0]!.strike)
              .map((r) => r.markIv),
          ) / priced.filter((r) => r.strike === priced[0]!.strike).length
        : null,
    };
  });
}

export function intrinsicValue(
  type: "call" | "put",
  strike: number,
  settlementPrice: number,
): number {
  return type === "call"
    ? Math.max(settlementPrice - strike, 0)
    : Math.max(strike - settlementPrice, 0);
}

export interface Snapshot {
  currency: string;
  savedAt: string;
  rows: OptionRow[];
}

export async function readSnapshot(file: string): Promise<Snapshot> {
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !record(value) ||
    typeof value.currency !== "string" ||
    typeof value.savedAt !== "string" ||
    !Array.isArray(value.rows) ||
    !value.rows.every(
      (r) =>
        record(r) &&
        typeof r.instrument === "string" &&
        (r.openInterest === null || typeof r.openInterest === "number") &&
        (r.markIv === null || typeof r.markIv === "number"),
    )
  ) {
    throw new Error("Invalid options snapshot: " + file);
  }
  return value as unknown as Snapshot;
}

export function compare(before: OptionRow[], after: OptionRow[]) {
  const old = new Map(before.map((r) => [r.instrument, r]));
  const current = new Map(after.map((r) => [r.instrument, r]));
  const changes = after.flatMap((row) => {
    const previous = old.get(row.instrument);
    if (!previous) return [];
    const difference = (a: number | null, b: number | null) =>
      a !== null && b !== null ? b - a : null;
    const openInterestChange = difference(
      previous.openInterest,
      row.openInterest,
    );
    const markIvChange = difference(previous.markIv, row.markIv);
    if (openInterestChange === 0 && markIvChange === 0) return [];
    return [
      {
        instrument: row.instrument,
        status: "changed",
        openInterestChange,
        markIvChange,
      },
    ];
  });
  for (const row of after) {
    if (!old.has(row.instrument)) {
      changes.push({
        instrument: row.instrument,
        status: "added",
        openInterestChange: null,
        markIvChange: null,
      });
    }
  }
  for (const row of before) {
    if (!current.has(row.instrument)) {
      changes.push({
        instrument: row.instrument,
        status: "removed",
        openInterestChange: null,
        markIvChange: null,
      });
    }
  }
  return changes.sort(
    (a, b) =>
      Math.abs(b.openInterestChange ?? 0) - Math.abs(a.openInterestChange ?? 0),
  );
}

function csv(rows: Array<Record<string, unknown>>): string {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (keys.length === 0) return "";
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    let s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (typeof v === "string" && /^[=+@-]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      keys.map(cell).join(","),
      ...rows.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}

async function output(
  data: unknown,
  format: string,
  file?: string,
): Promise<void> {
  const rows = (Array.isArray(data) ? data : [data]).map(
    (r): Record<string, unknown> => (record(r) ? r : { value: r }),
  );
  let text: string;
  if (format === "csv") text = csv(rows);
  else if (format === "json") text = JSON.stringify(data, null, 2) + "\n";
  else if (rows.length === 0) text = "No results." + "\n";
  else if (Array.isArray(data)) {
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    text =
      [
        keys.join(" | "),
        ...rows.map((r) =>
          keys
            .map((k) => {
              const v = r[k];
              if (v === null || v === undefined) return "";
              if (typeof v === "number")
                return String(Number(v.toPrecision(8)));
              return typeof v === "object" ? JSON.stringify(v) : String(v);
            })
            .join(" | "),
        ),
      ].join("\n") + "\n";
  } else text = JSON.stringify(data, null, 2) + "\n";
  if (file) {
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await writeFile(file, text, "utf8");
  } else process.stdout.write(text);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      currency: { type: "string" },
      underlying: { type: "string" },
      expiry: { type: "string" },
      type: { type: "string" },
      instrument: { type: "string" },
      limit: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      file: { type: "string" },
      side: { type: "string" },
      amount: { type: "string" },
      premium: { type: "string" },
      strikes: { type: "string" },
      hours: { type: "string" },
      count: { type: "string" },
      interval: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      [
        "Commands: expirations, chain, summary, details, trades, volatility, payoff, save, compare, monitor",
        "Options: --currency BTC|ETH|USDC --underlying AVAX --expiry YYYY-MM-DD --type call|put --instrument NAME",
        "Output: --limit 20 --format table|json|csv --out FILE",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Unexpected argument");
  const command = positionals[0] ?? "chain";
  const currency = (values.currency ?? "BTC").toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(currency)) throw new Error("Invalid currency");
  const underlying = values.underlying?.toUpperCase();
  const type = values.type;
  if (type !== undefined && type !== "call" && type !== "put") {
    throw new Error("--type must be call or put");
  }
  if (values.expiry !== undefined) {
    const date = new Date(values.expiry + "T00:00:00Z");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(values.expiry) ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== values.expiry
    ) {
      throw new Error("--expiry must be a valid YYYY-MM-DD date");
    }
  }
  const limit = integer(values.limit, 20, 1, 10000, "--limit");
  const format = values.format ?? "table";
  if (!["table", "json", "csv"].includes(format)) {
    throw new Error("--format must be table, json or csv");
  }
  const client: OptionsClient = new CBAdvancedTradeGlobalClient(
    {},
    { timeout: 15_000 },
  );
  const print = (data: unknown) => output(data, format, values.out);
  const filter = (rows: OptionRow[]) =>
    rows.filter(
      (r) =>
        (!type || r.type === type) &&
        (!values.expiry || r.expiry === values.expiry),
    );
  const instrumentName = () => {
    if (!values.instrument)
      throw new Error("Set --instrument to an options contract name");
    return values.instrument;
  };

  if (command === "expirations") {
    const rows = filter(await loadOptions(client, currency, underlying));
    const groups = new Map<string, OptionRow[]>();
    for (const row of rows) {
      const key = row.underlying + "|" + row.expiry;
      const list = groups.get(key);
      if (list) list.push(row);
      else groups.set(key, [row]);
    }
    await print(
      [...groups.values()].slice(0, limit).map((group) => ({
        underlying: group[0]!.underlying,
        expiry: new Date(group[0]!.expiryTime).toISOString(),
        calls: group.filter((r) => r.type === "call").length,
        puts: group.filter((r) => r.type === "put").length,
        lowestStrike: Math.min(...group.map((r) => r.strike)),
        highestStrike: Math.max(...group.map((r) => r.strike)),
      })),
    );
    return;
  }

  if (command === "chain") {
    const available = filter(await loadOptions(client, currency, underlying));
    const first = available[0];
    if (!first) {
      await print([]);
      return;
    }
    const expiry = values.expiry ?? first.expiry;
    const selected = available.filter((r) => r.expiry === expiry);
    // With no underlying selected, group the snapshot by its first underlying
    // when using a shared settlement currency such as USDC.
    const base = underlying ?? first.underlying;
    const group = selected.filter((r) => r.underlying === base);
    const reference = group.find(
      (r) => r.underlyingPrice !== null,
    )?.underlyingPrice;
    if (reference !== null && reference !== undefined) {
      group.sort(
        (a, b) =>
          Math.abs(a.strike - reference) - Math.abs(b.strike - reference) ||
          a.type.localeCompare(b.type),
      );
    }
    const chosen = group.slice(0, limit);
    chosen.sort((a, b) => a.strike - b.strike || a.type.localeCompare(b.type));
    if (format === "table") {
      await print(
        chosen.map((r) => ({
          instrument: r.instrument,
          type: r.type,
          strike: r.strike,
          bid: r.bid,
          ask: r.ask,
          mark: r.mark,
          currency: r.priceCurrency,
          markIv: r.markIv,
          openInterest: r.openInterest,
          volume24h: r.volume24h,
        })),
      );
    } else await print(chosen);
    return;
  }

  if (command === "summary") {
    const rows = filter(await loadOptions(client, currency, underlying));
    await print(summarise(rows).slice(0, limit));
    return;
  }

  if (command === "details") {
    const name = instrumentName();
    const [instrument, ticker] = await Promise.all([
      client.getInstrument({ instrument_name: name }),
      client.getTicker({ instrument_name: name }),
    ]);
    if (instrument.kind !== "option")
      throw new Error(name + " is not an options contract");
    await print({
      instrument: instrument.instrument_name,
      underlying: instrument.base_currency,
      type: instrument.option_type ?? null,
      strike: instrument.strike ?? null,
      expiry: new Date(instrument.expiration_timestamp).toISOString(),
      state: ticker.state,
      instrumentType: instrument.instrument_type ?? null,
      contractSize: instrument.contract_size,
      minTradeAmount: instrument.min_trade_amount,
      tickSize: instrument.tick_size,
      priceCurrency: instrument.quote_currency,
      settlementCurrency: instrument.settlement_currency ?? null,
      indexPrice: num(ticker.index_price),
      underlyingPrice: num(ticker.underlying_price),
      bid: num(ticker.best_bid_price),
      bidAmount: num(ticker.best_bid_amount),
      ask: num(ticker.best_ask_price),
      askAmount: num(ticker.best_ask_amount),
      mark: num(ticker.mark_price),
      bidIv: num(ticker.bid_iv),
      askIv: num(ticker.ask_iv),
      markIv: num(ticker.mark_iv),
      openInterest: num(ticker.open_interest),
      delta: num(ticker.greeks?.delta),
      gamma: num(ticker.greeks?.gamma),
      vega: num(ticker.greeks?.vega),
      theta: num(ticker.greeks?.theta),
      rho: num(ticker.greeks?.rho),
      time: new Date(ticker.timestamp).toISOString(),
    });
    return;
  }

  if (command === "trades") {
    const name = instrumentName();
    const instrument = await client.getInstrument({ instrument_name: name });
    if (instrument.kind !== "option")
      throw new Error(name + " is not an options contract");
    const count = integer(values.count, 20, 1, 1000, "--count");
    const result = await client.getLastTradesByInstrument({
      instrument_name: name,
      count,
    });
    await print(
      result.trades
        .slice()
        .sort((a, b) => b.timestamp - a.timestamp)
        .map((t) => ({
          time: new Date(t.timestamp).toISOString(),
          instrument: t.instrument_name,
          direction: t.direction,
          price: t.price,
          priceCurrency: instrument.quote_currency,
          amount: t.amount,
          impliedVolatility: num(t.iv),
        })),
    );
    if (result.has_more) {
      console.error(
        "More trades are available. Increase --count to request a larger set.",
      );
    }
    return;
  }

  if (command === "volatility") {
    const hours = integer(values.hours, 24, 1, 720, "--hours");
    const end = Date.now();
    const start = end - hours * 3_600_000;
    const historical: unknown = await client.getHistoricalVolatility({
      currency,
    });
    const index = await client.getVolatilityIndexData({
      currency,
      start_timestamp: start,
      end_timestamp: end,
      resolution: hours > 168 ? "43200" : "3600",
    });
    if (!Array.isArray(historical))
      throw new Error("Unexpected historical volatility response");
    if (index.continuation) {
      console.error(
        "Coinbase returned partial volatility data. Use a shorter --hours range.",
      );
    }
    const series = new Map<
      number,
      {
        time: string;
        historicalVolatility: number | null;
        indexClose: number | null;
      }
    >();
    const add = (
      timestamp: number,
      field: "historicalVolatility" | "indexClose",
      value: number | null,
    ) => {
      if (timestamp < start || timestamp > end) return;
      const row = series.get(timestamp) ?? {
        time: new Date(timestamp).toISOString(),
        historicalVolatility: null,
        indexClose: null,
      };
      row[field] = value;
      series.set(timestamp, row);
    };
    for (const item of historical as unknown[]) {
      if (Array.isArray(item) && num(item[0]) !== null) {
        add(item[0] as number, "historicalVolatility", num(item[1]));
      } else if (record(item) && num(item.timestamp) !== null) {
        add(item.timestamp as number, "historicalVolatility", num(item.value));
      } else {
        throw new Error("Unexpected historical volatility entry");
      }
    }
    for (const item of (index.data ?? []) as unknown[]) {
      if (!Array.isArray(item) || num(item[0]) === null) {
        throw new Error("Unexpected volatility index entry");
      }
      add(item[0] as number, "indexClose", num(item[4]));
    }
    const rows = [...series.entries()]
      .sort((a, b) => a[0] - b[0])
      .map((e) => e[1]);
    await print(values.limit === undefined ? rows : rows.slice(-limit));
    return;
  }

  if (command === "payoff") {
    const name = instrumentName();
    const instrument = await client.getInstrument({ instrument_name: name });
    if (
      instrument.kind !== "option" ||
      !instrument.option_type ||
      instrument.strike === undefined
    ) {
      throw new Error(name + " is not an options contract");
    }
    const side = values.side ?? "buy";
    if (side !== "buy" && side !== "sell") {
      throw new Error("--side must be buy or sell");
    }
    const amount =
      values.amount === undefined ? 1 : positive(values.amount, "--amount");
    let premium: number | null;
    if (values.premium !== undefined) {
      premium =
        values.premium.trim() === "0"
          ? 0
          : positive(values.premium, "--premium");
    } else {
      const ticker = await client.getTicker({ instrument_name: name });
      premium = num(ticker.mark_price);
    }
    if (premium === null)
      throw new Error("No premium available; set --premium");
    const strike = instrument.strike;
    const prices = values.strikes
      ? values.strikes.split(",").map((p) => positive(p.trim(), "--strikes"))
      : [0.8, 0.9, 1, 1.1, 1.2].map((factor) => strike * factor);
    if (prices.length > 100) throw new Error("Specify at most 100 prices");
    const inverse = instrument.instrument_type === "reversed";
    if (!inverse && instrument.instrument_type !== "linear") {
      throw new Error(
        "Unsupported contract type: " + String(instrument.instrument_type),
      );
    }
    const direction = side === "buy" ? 1 : -1;
    const paid = premium;
    await print(
      prices.map((price) => {
        const intrinsic = intrinsicValue(
          instrument.option_type!,
          strike,
          price,
        );
        const value = inverse ? intrinsic / price : intrinsic;
        return {
          instrument: name,
          side,
          settlementPrice: price,
          amount,
          premium: paid,
          intrinsicValue: value,
          result: direction * (value - paid) * amount,
          resultCurrency:
            instrument.settlement_currency ?? instrument.quote_currency,
        };
      }),
    );
    return;
  }

  if (command === "save" || command === "compare") {
    if (!values.file) throw new Error("Set --file to a snapshot filename");
    if (command === "save") {
      const snapshot: Snapshot = {
        currency,
        savedAt: new Date().toISOString(),
        rows: filter(await loadOptions(client, currency, underlying)),
      };
      await mkdir(path.dirname(path.resolve(values.file)), { recursive: true });
      await writeFile(values.file, JSON.stringify(snapshot, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      console.log(
        "Saved " + snapshot.rows.length + " options to " + values.file,
      );
      return;
    }
    const before = await readSnapshot(values.file);
    if (before.currency !== currency) {
      throw new Error(
        "Snapshot currency is " + before.currency + "; set --currency to match",
      );
    }
    const after = filter(await loadOptions(client, currency, underlying));
    await print(
      compare(
        filter(before.rows).filter(
          (r) => !underlying || r.underlying === underlying,
        ),
        after,
      ).slice(0, limit),
    );
    return;
  }

  if (command === "monitor") {
    const count = integer(values.count, 3, 1, 1000, "--count");
    const interval = integer(values.interval, 30, 5, 3600, "--interval");
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    let previous: OptionRow[] | undefined;
    try {
      if (values.file) {
        await mkdir(path.dirname(path.resolve(values.file)), {
          recursive: true,
        });
      }
      for (let i = 0; i < count && !controller.signal.aborted; i++) {
        const rows = filter(await loadOptions(client, currency, underlying));
        const time = new Date().toISOString();
        const changes = previous ? compare(previous, rows) : [];
        const entry = {
          time,
          currency,
          contracts: rows.length,
          changes: changes.slice(0, limit),
          changedContracts: changes.length,
        };
        if (values.file) {
          await appendFile(values.file, JSON.stringify(entry) + "\n", "utf8");
        }
        console.log(
          time +
            ": " +
            rows.length +
            " options, " +
            changes.length +
            " changes",
        );
        if (previous && changes.length) await print(changes.slice(0, limit));
        previous = rows;
        if (i + 1 < count) {
          try {
            await sleep(interval * 1000, undefined, {
              signal: controller.signal,
            });
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  }

  throw new Error(
    "Unknown command: " + command + ". Use --help to list commands.",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  CoinMClient,
  USDMClient,
  WebsocketClient,
  type FundingRateHistory,
  type IncomeHistory,
  type MarkPrice,
} from "binance";

type Market = "usdm" | "coinm";
type Client = USDMClient | CoinMClient;
interface Current {
  time: string;
  market: Market;
  symbol: string;
  base: string;
  marginAsset: string;
  fundingRate: number;
  fundingPercent: number;
  intervalHours: number;
  annualisedPercent: number;
  capPercent: number | null;
  floorPercent: number | null;
  markPrice: number;
  indexPrice: number;
  nextFundingTime: string | null;
  payer: "longs" | "shorts" | "neither";
}
interface Settlement {
  time: string;
  timestamp: number;
  market: Market;
  symbol: string;
  fundingRate: number;
  fundingPercent: number;
  markPrice: number | null;
  rateType: string;
}
interface Contract {
  symbol: string;
  base: string;
  marginAsset: string;
  perpetual: boolean;
  trading: boolean;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    market: { type: "string", default: "usdm" },
    symbols: { type: "string" },
    sort: { type: "string", default: "absolute" },
    sign: { type: "string", default: "all" },
    limit: { type: "string", default: "20" },
    days: { type: "string", default: "7" },
    from: { type: "string" },
    to: { type: "string" },
    group: { type: "string", default: "symbol" },
    notional: { type: "string", default: "10000" },
    side: { type: "string", default: "long" },
    threshold: { type: "string", default: "0.01" },
    seconds: { type: "string", default: "60" },
    port: { type: "string", default: "8798" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    input: { type: "string" },
    testnet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const testnet = values.testnet ?? false;
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function num(v: unknown, name: string): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error("Invalid numeric value for " + name + ".");
  return n;
}
function rounded(n: number): number {
  return Number(n.toPrecision(10));
}
function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
function integer(
  name: "limit" | "days" | "seconds" | "port",
  min: number,
  max: number,
  override?: number,
): number {
  const n = override ?? num(values[name], name);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error("--" + name + " must be an integer from " + min + " to " + max + ".");
  }
  return n;
}
function chosenMarkets(): Market[] {
  switch (values.market) {
    case "usdm":
      return ["usdm"];
    case "coinm":
      return ["coinm"];
    case "all":
      return ["usdm", "coinm"];
    default:
      throw new Error("--market must be usdm, coinm or all.");
  }
}
const publicClients: Record<Market, Client> = {
  usdm: new USDMClient({ testnet }, { timeout: 10_000 }),
  coinm: new CoinMClient({ testnet }, { timeout: 10_000 }),
};

function requestedSymbols(): string[] {
  if (values.symbols === undefined) return [];
  const symbols = [...new Set(values.symbols.split(",").map((s) => s.trim().toUpperCase()))];
  if (symbols.some((s) => !/^[\p{L}\p{N}_]+$/u.test(s))) {
    throw new Error("--symbols must be a comma-separated list of Binance contract symbols.");
  }
  return symbols;
}
function selectedMarketForSymbol(symbol: string): Market | undefined {
  if (values.market !== "all") return chosenMarkets()[0];
  return symbol.endsWith("_PERP") ? "coinm" : "usdm";
}

function payer(rate: number): Current["payer"] {
  return rate > 0 ? "longs" : rate < 0 ? "shorts" : "neither";
}
function isoTime(n: number): string | null {
  return n > 0 ? new Date(n).toISOString() : null;
}

async function readCurrent(market: Market): Promise<Current[]> {
  const client = publicClients[market];
  const [info, marks, intervals] = await Promise.all([
    client.getExchangeInfo(),
    client.getMarkPrice(),
    client instanceof USDMClient ? client.getFundingRates() : client.getFundingRate(),
  ]);
  const contracts = new Map<string, Contract>();
  for (const s of info.symbols) {
    const status = "contractStatus" in s ? s.contractStatus : "status" in s ? s.status : "";
    contracts.set(s.symbol, {
      symbol: s.symbol,
      base: s.baseAsset,
      marginAsset: s.marginAsset,
      perpetual: s.contractType === "PERPETUAL" || String(s.contractType) === "TRADIFI_PERPETUAL",
      trading: status === "TRADING",
    });
  }
  const settings = new Map(intervals.map((i) => [i.symbol, i]));
  const list: MarkPrice[] = Array.isArray(marks) ? marks : [marks];
  const rows: Current[] = [];
  for (const m of list) {
    const c = contracts.get(m.symbol);
    if (!c || !c.perpetual || !c.trading) continue;
    if (m.lastFundingRate === "" || m.lastFundingRate === undefined || m.lastFundingRate === null)
      continue;
    const rate = num(m.lastFundingRate, m.symbol + " funding rate");
    const setting = settings.get(m.symbol);
    const hours = setting?.fundingIntervalHours ?? 8;
    if (!Number.isFinite(hours) || hours <= 0)
      throw new Error("Invalid funding interval for " + m.symbol + ".");
    rows.push({
      time: new Date(m.time).toISOString(),
      market,
      symbol: m.symbol,
      base: c.base,
      marginAsset: c.marginAsset,
      fundingRate: rate,
      fundingPercent: rounded(rate * 100),
      intervalHours: hours,
      annualisedPercent: rounded(rate * (24 / hours) * 365 * 100),
      capPercent: setting
        ? rounded(num(setting.adjustedFundingRateCap, "funding cap") * 100)
        : null,
      floorPercent: setting
        ? rounded(num(setting.adjustedFundingRateFloor, "funding floor") * 100)
        : null,
      markPrice: num(m.markPrice, "markPrice"),
      indexPrice: num(m.indexPrice, "indexPrice"),
      nextFundingTime: isoTime(m.nextFundingTime),
      payer: payer(rate),
    });
  }
  return rows;
}

function filterCurrent(all: Current[], defaultSelection: boolean): Current[] {
  const symbols = requestedSymbols();
  let rows = all;
  if (symbols.length) {
    for (const symbol of symbols) {
      if (!all.some((r) => r.symbol === symbol)) {
        throw new Error(symbol + " is not an available perpetual contract in the selected market.");
      }
    }
    rows = all.filter((r) => symbols.includes(r.symbol));
  } else if (defaultSelection) {
    const defaults = new Set(["BTCUSDT", "ETHUSDT", "BTCUSD_PERP", "ETHUSD_PERP"]);
    rows = all.filter((r) => defaults.has(r.symbol));
    if (!rows.length)
      throw new Error("The default contracts are unavailable. Set --symbols explicitly.");
  }
  const sign = values.sign ?? "all";
  if (!["all", "positive", "negative", "zero"].includes(sign)) {
    throw new Error("--sign must be all, positive, negative or zero.");
  }
  rows = rows.filter(
    (r) =>
      sign === "all" ||
      (sign === "positive" && r.fundingRate > 0) ||
      (sign === "negative" && r.fundingRate < 0) ||
      (sign === "zero" && r.fundingRate === 0),
  );
  const sorted = [...rows];
  switch (values.sort) {
    case "absolute":
      return sorted.sort((a, b) => Math.abs(b.annualisedPercent) - Math.abs(a.annualisedPercent));
    case "highest":
      return sorted.sort((a, b) => b.annualisedPercent - a.annualisedPercent);
    case "lowest":
      return sorted.sort((a, b) => a.annualisedPercent - b.annualisedPercent);
    case "next":
      return sorted.sort((a, b) =>
        (a.nextFundingTime ?? "9999").localeCompare(b.nextFundingTime ?? "9999"),
      );
    case "symbol":
      return sorted.sort((a, b) => a.symbol.localeCompare(b.symbol));
    default:
      throw new Error("--sort must be absolute, highest, lowest, next or symbol.");
  }
}

async function current(defaultSelection = false): Promise<Current[]> {
  const all: Current[] = [];
  for (const market of chosenMarkets()) all.push(...(await readCurrent(market)));
  return filterCurrent(all, defaultSelection);
}

function date(v: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(v)) {
    throw new Error("Use a date such as 2026-12-01 or a timestamp with Z or a UTC offset: " + v);
  }
  const day = v.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw new Error("Invalid date: " + v);
  }
  const n = Date.parse(v.length === 10 ? v + "T00:00:00Z" : v);
  if (!Number.isFinite(n)) throw new Error("Invalid date: " + v);
  return n;
}
function range(): { start: number; end: number } {
  const end = values.to === undefined ? Date.now() : date(values.to);
  const start = values.from === undefined ? end - integer("days", 1, 365) * DAY : date(values.from);
  if (start > end) throw new Error("--from must be before --to.");
  if (end - start > 365 * DAY) throw new Error("Select a date range of at most 365 days.");
  return { start, end };
}
function historySymbols(): { market: Market; symbol: string }[] {
  const requested = requestedSymbols();
  const result: { market: Market; symbol: string }[] = [];
  if (requested.length) {
    for (const symbol of requested) {
      const market = selectedMarketForSymbol(symbol);
      if (market) result.push({ market, symbol });
    }
  } else {
    for (const market of chosenMarkets()) {
      result.push({ market, symbol: market === "usdm" ? "BTCUSDT" : "BTCUSD_PERP" });
    }
  }
  if (result.length > 10) throw new Error("Select at most 10 contracts for history or estimates.");
  return result;
}

async function history(): Promise<Settlement[]> {
  const { start, end } = range();
  const result: Settlement[] = [];
  for (const { market, symbol } of historySymbols()) {
    const unique = new Map<string, Settlement>();
    let cursor = start;
    let complete = false;
    for (let page = 0; page < 20; page++) {
      const batch: FundingRateHistory[] = await publicClients[market].getFundingRateHistory({
        symbol,
        startTime: cursor,
        endTime: end,
        limit: 1000,
      });
      let last = cursor;
      for (const f of batch) {
        if (f.symbol !== symbol) continue;
        last = Math.max(last, f.fundingTime);
        if (f.fundingTime < start || f.fundingTime > end) continue;
        const rate = num(f.fundingRate, "fundingRate");
        const mark =
          f.markPrice === "" || f.markPrice == null ? null : num(f.markPrice, "markPrice");
        const rateType = f.rateType ?? "Regular";
        unique.set([f.fundingTime, rateType].join(":"), {
          time: new Date(f.fundingTime).toISOString(),
          timestamp: f.fundingTime,
          market,
          symbol,
          fundingRate: rate,
          fundingPercent: rounded(rate * 100),
          markPrice: mark,
          rateType,
        });
      }
      if (batch.length < 1000 || last >= end) {
        complete = true;
        break;
      }
      // Binance allows only one funding event of each type at a given timestamp per symbol.
      cursor = last + 1;
      await sleep(300);
    }
    if (!complete)
      throw new Error("Too many funding records for " + symbol + ". Use a shorter date range.");
    if (!unique.size)
      console.error("No funding settlements returned for " + market + " " + symbol + ".");
    result.push(...unique.values());
    await sleep(100);
  }
  return result.sort((a, b) => a.timestamp - b.timestamp || a.symbol.localeCompare(b.symbol));
}

function statistics(rows: Settlement[]) {
  const group = values.group ?? "symbol";
  if (group !== "symbol" && group !== "day" && group !== "month") {
    throw new Error("--group must be symbol, day or month.");
  }
  const groups = new Map<
    string,
    { market: Market; symbol: string; period: string; rows: Settlement[] }
  >();
  for (const r of rows) {
    const period =
      group === "day" ? r.time.slice(0, 10) : group === "month" ? r.time.slice(0, 7) : "all";
    const key = JSON.stringify([r.market, r.symbol, period]);
    let g = groups.get(key);
    if (!g) {
      g = { market: r.market, symbol: r.symbol, period, rows: [] };
      groups.set(key, g);
    }
    g.rows.push(r);
  }
  return [...groups.values()].map((g) => {
    const rates = g.rows.map((r) => r.fundingRate);
    const sum = rates.reduce((a, b) => a + b, 0);
    const first = g.rows[0];
    const last = g.rows[g.rows.length - 1];
    return {
      market: g.market,
      symbol: g.symbol,
      period: g.period,
      settlements: rates.length,
      sumPercent: rounded(sum * 100),
      averagePercent: rounded((sum / rates.length) * 100),
      minimumPercent: rounded(Math.min(...rates) * 100),
      maximumPercent: rounded(Math.max(...rates) * 100),
      positive: rates.filter((r) => r > 0).length,
      negative: rates.filter((r) => r < 0).length,
      zero: rates.filter((r) => r === 0).length,
      first: first?.time ?? null,
      last: last?.time ?? null,
    };
  });
}

async function estimate() {
  const notional = num(values.notional, "notional");
  if (notional <= 0) throw new Error("--notional must be greater than zero.");
  const side = values.side;
  if (side !== "long" && side !== "short") throw new Error("--side must be long or short.");
  const rows = await current(true);
  if (rows.length > 10) throw new Error("Select at most 10 contracts for an estimate.");
  const settled = await history();
  const direction = side === "long" ? -1 : 1;
  return rows.map((r) => {
    const past = settled.filter((s) => s.market === r.market && s.symbol === r.symbol);
    const historical = past.reduce((sum, s) => sum + direction * notional * s.fundingRate, 0);
    const next = direction * notional * r.fundingRate;
    const paymentAsset = r.market === "usdm" ? r.marginAsset : "USD";
    const nextAssetAmount =
      r.market === "usdm" ? next : r.markPrice > 0 ? next / r.markPrice : null;
    const historicalAssetAmount =
      r.market === "usdm"
        ? historical
        : past.some((s) => s.markPrice === null || s.markPrice <= 0)
          ? null
          : past.reduce(
              (sum, s) => sum + (direction * notional * s.fundingRate) / (s.markPrice ?? 1),
              0,
            );
    return {
      market: r.market,
      symbol: r.symbol,
      side,
      constantNotional: notional,
      paymentCurrency: paymentAsset,
      currentFundingPercent: r.fundingPercent,
      nextFundingTime: r.nextFundingTime,
      nextPayment: rounded(next),
      historicalSettlements: past.length,
      historicalPayment: rounded(historical),
      settlementAsset: r.marginAsset,
      nextAssetAmount: nextAssetAmount === null ? null : rounded(nextAssetAmount),
      historicalAssetAmount: historicalAssetAmount === null ? null : rounded(historicalAssetAmount),
    };
  });
}

interface Comparison {
  base: string;
  contracts: number;
  lowestContract: string;
  lowestIntervalHours: number;
  lowestAnnualisedPercent: number;
  highestContract: string;
  highestIntervalHours: number;
  highestAnnualisedPercent: number;
  differencePercentagePoints: number;
}

async function compare() {
  if (values.market !== "usdm" && values.market !== "all") {
    throw new Error("compare reads both USD-M and COIN-M. Omit --market or use --market all.");
  }
  const rows = [...(await readCurrent("usdm")), ...(await readCurrent("coinm"))];
  const symbols = requestedSymbols();
  const bases = new Set<string>();
  for (const symbol of symbols) {
    const found = rows.find((r) => r.symbol === symbol);
    if (!found) throw new Error("Unknown perpetual contract: " + symbol + ".");
    bases.add(found.base);
  }
  const groups = new Map<string, Current[]>();
  for (const r of rows) {
    if (bases.size && !bases.has(r.base)) continue;
    const g = groups.get(r.base) ?? [];
    g.push(r);
    groups.set(r.base, g);
  }
  const result: Comparison[] = [];
  for (const [base, group] of groups) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.annualisedPercent - b.annualisedPercent);
    const low = group[0];
    const high = group[group.length - 1];
    if (!low || !high) continue;
    result.push({
      base,
      contracts: group.length,
      lowestContract: low.market + ":" + low.symbol,
      lowestIntervalHours: low.intervalHours,
      lowestAnnualisedPercent: low.annualisedPercent,
      highestContract: high.market + ":" + high.symbol,
      highestIntervalHours: high.intervalHours,
      highestAnnualisedPercent: high.annualisedPercent,
      differencePercentagePoints: rounded(high.annualisedPercent - low.annualisedPercent),
    });
  }
  return result.sort((a, b) => b.differencePercentagePoints - a.differencePercentagePoints);
}

async function account() {
  const apiKey = process.env.BINANCE_API_KEY;
  const secret = process.env.BINANCE_API_SECRET;
  if (!apiKey || !secret)
    throw new Error("Set BINANCE_API_KEY and BINANCE_API_SECRET for account funding payments.");
  const options = { api_key: apiKey, api_secret: secret, testnet };
  const clients: Record<Market, Client> = {
    usdm: new USDMClient(options, { timeout: 10_000 }),
    coinm: new CoinMClient(options, { timeout: 10_000 }),
  };
  const { start, end } = range();
  const requested = requestedSymbols();
  const rows: {
    time: string;
    market: Market;
    symbol: string;
    asset: string;
    amount: number;
    transactionId: string;
  }[] = [];
  let requests = 0;
  async function readWindow(
    market: Market,
    symbol: string | undefined,
    from: number,
    to: number,
  ): Promise<void> {
    if (++requests > 1000) throw new Error("Too many account requests. Use a shorter date range.");
    const batch: IncomeHistory[] = await clients[market].getIncomeHistory({
      ...(symbol ? { symbol } : {}),
      incomeType: "FUNDING_FEE",
      startTime: from,
      endTime: to,
      limit: 1000,
    });
    if (batch.length >= 1000) {
      if (from === to) throw new Error("Too many funding payments at a single timestamp.");
      const middle = from + Math.floor((to - from) / 2);
      await readWindow(market, symbol, from, middle);
      await readWindow(market, symbol, middle + 1, to);
      return;
    }
    for (const item of batch) {
      rows.push({
        time: new Date(item.time).toISOString(),
        market,
        symbol: item.symbol ?? symbol ?? "",
        asset: item.asset,
        amount: num(item.income, "funding payment"),
        transactionId: String(item.tranId),
      });
    }
    await sleep(150);
  }
  for (const market of chosenMarkets()) {
    const symbols: (string | undefined)[] = requested.length
      ? requested.filter((s) => values.market !== "all" || selectedMarketForSymbol(s) === market)
      : [undefined];
    for (const symbol of symbols) {
      for (let from = start; from <= end; from += 7 * DAY) {
        await readWindow(market, symbol, from, Math.min(end, from + 7 * DAY - 1));
      }
    }
  }
  rows.sort((a, b) => a.time.localeCompare(b.time));
  if (positionals[0] === "payments") return output(rows);
  const totals = new Map<
    string,
    {
      market: Market;
      asset: string;
      payments: number;
      received: number;
      paid: number;
      net: number;
    }
  >();
  for (const r of rows) {
    const key = JSON.stringify([r.market, r.asset]);
    const t = totals.get(key) ?? {
      market: r.market,
      asset: r.asset,
      payments: 0,
      received: 0,
      paid: 0,
      net: 0,
    };
    t.payments++;
    if (r.amount >= 0) t.received += r.amount;
    else t.paid -= r.amount;
    t.net = t.received - t.paid;
    totals.set(key, t);
  }
  return output(
    [...totals.values()].map((t) => ({
      ...t,
      received: rounded(t.received),
      paid: rounded(t.paid),
      net: rounded(t.net),
    })),
  );
}

function csv(rows: readonly object[]): string {
  const items: Record<string, unknown>[] = rows.map((r) => ({ ...r }));
  const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
  function cell(v: unknown): string {
    const s = v == null ? "" : String(v);
    const safe = typeof v === "string" && /^[=+@-]/.test(s) ? "'" + s : s;
    return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  }
  return [keys.join(","), ...items.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\n");
}
async function output(rows: readonly object[]) {
  const format = values.format ?? "json";
  if (!["json", "csv", "jsonl", "table"].includes(format)) {
    throw new Error("--format must be json, csv, jsonl or table.");
  }
  if (format === "table" && !values.out) {
    console.table(rows);
    return;
  }
  const text =
    format === "csv"
      ? csv(rows) + "\n"
      : format === "jsonl"
        ? rows.map((r) => JSON.stringify(r) + "\n").join("")
        : JSON.stringify(rows, null, 2) + "\n";
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, text, { flag: "wx", mode: 0o600 });
    console.error("Saved " + values.out);
  } else process.stdout.write(text);
}

async function analyse() {
  if (!values.input) throw new Error("analyse requires --input with a JSON Lines recording.");
  const lines = (await readFile(values.input, "utf8")).split("\n");
  const groups = new Map<
    string,
    {
      market: string;
      symbol: string;
      updates: number;
      firstPercent: number;
      lastPercent: number;
      minimumPercent: number;
      maximumPercent: number;
      alerts: number;
    }
  >();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new Error(values.input + ":" + (i + 1) + " is not valid JSON.");
    }
    if (
      !isRecord(v) ||
      (v.market !== "usdm" && v.market !== "coinm") ||
      typeof v.symbol !== "string" ||
      typeof v.fundingPercent !== "number" ||
      !Number.isFinite(v.fundingPercent)
    ) {
      throw new Error(values.input + ":" + (i + 1) + " is not a Binance funding record.");
    }
    const key = v.market + ":" + v.symbol;
    const p = v.fundingPercent;
    let g = groups.get(key);
    if (!g) {
      g = {
        market: v.market,
        symbol: v.symbol,
        updates: 0,
        firstPercent: p,
        lastPercent: p,
        minimumPercent: p,
        maximumPercent: p,
        alerts: 0,
      };
      groups.set(key, g);
    }
    g.updates++;
    g.lastPercent = p;
    g.minimumPercent = Math.min(g.minimumPercent, p);
    g.maximumPercent = Math.max(g.maximumPercent, p);
    if (v.alert === true) g.alerts++;
  }
  return [...groups.values()].map((g) => ({
    ...g,
    changePercentagePoints: rounded(g.lastPercent - g.firstPercent),
  }));
}

const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Binance funding rates</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
section{overflow-x:auto}table{border-collapse:collapse;width:100%;margin-bottom:2rem}
td,th{padding:.4rem;text-align:right;border-bottom:1px solid #ddd}
td:first-child,th:first-child{text-align:left}</style></head><body>
<h1>Binance funding rates</h1><p id="status">Connecting</p>
<p><a href="/api/funding.csv">Download current funding rates as CSV</a></p>
<section><h2>Live contracts</h2><table id="live"></table></section>
<section><h2>Recent alerts</h2><table id="alerts"></table></section>
<script>
function show(id,rows,keys){
  const t=document.getElementById(id);
  t.replaceChildren();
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
async function refresh(){
  try{
    const r=await fetch("/api/snapshot");
    if(!r.ok)throw new Error("Snapshot request failed");
    const s=await r.json();
    document.getElementById("status").textContent=s.environment+" | "+s.status;
    show("live",s.live,["market","symbol","fundingPercent","intervalHours","annualisedPercent","payer","markPrice","nextFundingTime","time"]);
    show("alerts",s.alerts,["time","market","symbol","fundingPercent","payer"]);
  }catch{
    document.getElementById("status").textContent="Dashboard connection lost";
  }
}
refresh();
setInterval(refresh,1000);
</script></body></html>`;

async function live(serve: boolean) {
  const explicitSeconds = process.argv
    .slice(2)
    .some((a) => a === "--seconds" || a.startsWith("--seconds="));
  const seconds = integer(
    "seconds",
    serve ? 0 : 1,
    86400,
    serve && !explicitSeconds ? 0 : undefined,
  );
  const port = integer("port", 1, 65535);
  const threshold = num(values.threshold, "threshold");
  if (threshold < 0) throw new Error("--threshold cannot be negative.");
  const initial = await current(true);
  if (!initial.length) throw new Error("No contracts match the selected filters.");
  if (initial.length > 20) throw new Error("Stream at most 20 contracts.");
  const latest = new Map(initial.map((r) => [r.market + ":" + r.symbol, r]));
  const above = new Set<string>();
  const alerts: Current[] = [];
  const ws = new WebsocketClient(
    { testnet },
    {
      trace() {},
      info() {},
      error(...args: unknown[]) {
        console.error(...args);
      },
    },
  );
  let status = "connecting";
  let writes = Promise.resolve();
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, "", { flag: "wx", mode: 0o600 });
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
      if (path === "/")
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      else if (path === "/api/snapshot") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(
          JSON.stringify({
            environment: testnet ? "testnet" : "mainnet",
            status,
            live: [...latest.values()],
            alerts: [...alerts].reverse(),
          }),
        );
      } else if (path === "/api/funding.csv") {
        res
          .writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="binance-funding-rates.csv"',
          })
          .end(csv([...latest.values()]) + "\n");
      } else res.writeHead(404).end();
    });
    const timer = seconds > 0 ? setTimeout(() => finish(), seconds * 1000) : undefined;
    function stop() {
      finish();
    }
    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      clearInterval(report);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      ws.closeAll();
      if (server.listening) {
        server.close();
        server.closeAllConnections();
      }
      writes.then(() => (error === undefined ? resolve() : reject(error)), reject);
    }
    function fail(error: unknown) {
      finish(error ?? new Error("Binance WebSocket failed."));
    }
    const report = setInterval(() => {
      if (!serve) {
        for (const r of latest.values()) console.log(JSON.stringify(r));
      }
    }, 10_000);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    ws.on("message", (message: unknown) => {
      if (finished || !isRecord(message)) return;
      const data = isRecord(message.data) ? message.data : message;
      if (data.e !== "markPriceUpdate" || typeof data.s !== "string") return;
      const streamName = typeof data.streamName === "string" ? data.streamName : "";
      const market: Market | undefined =
        data.wsMarket === "usdm" || data.wsMarket === "coinm"
          ? data.wsMarket
          : message.wsMarket === "usdm" || message.wsMarket === "coinm"
            ? message.wsMarket
            : streamName.includes("_perp")
              ? "coinm"
              : undefined;
      if (!market) return;
      const key = market + ":" + data.s;
      const previous = latest.get(key);
      if (!previous) return;
      try {
        if (data.r === "" || data.r == null) return;
        const rate = num(data.r, "funding rate");
        const next: Current = {
          ...previous,
          time: new Date(num(data.E, "event time")).toISOString(),
          fundingRate: rate,
          fundingPercent: rounded(rate * 100),
          annualisedPercent: rounded(rate * (24 / previous.intervalHours) * 365 * 100),
          markPrice: num(data.p, "markPrice"),
          indexPrice: num(data.i, "indexPrice"),
          nextFundingTime: isoTime(num(data.T, "next funding time")),
          payer: payer(rate),
        };
        latest.set(key, next);
        status = "live";
        const triggered = Math.abs(next.fundingPercent) >= threshold;
        const alert = triggered && !above.has(key);
        if (triggered) above.add(key);
        else above.delete(key);
        if (alert) {
          alerts.push(next);
          if (alerts.length > 50) alerts.shift();
          console.error(
            "Funding alert: " + next.market + " " + next.symbol + " " + next.fundingPercent + "%",
          );
        }
        const file = values.out;
        if (file)
          writes = writes.then(() => appendFile(file, JSON.stringify({ ...next, alert }) + "\n"));
        writes.catch(fail);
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
      for (const market of chosenMarkets()) {
        const topics = initial
          .filter((r) => r.market === market)
          .map(
            (r) => r.symbol.toLowerCase() + (market === "usdm" ? "@markPrice@1s" : "@markPrice"),
          );
        if (topics.length) ws.subscribe(topics, market).catch(fail);
      }
    } catch (e) {
      fail(e);
    }
  });
}

function limited<T>(rows: T[]): T[] {
  return rows.slice(0, integer("limit", 1, 10000));
}
async function main() {
  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    console.log(
      [
        "Usage: node binance-funding-rate-api.mts <command> [options]",
        "Commands: current, compare, history, stats, estimate, payments, totals, stream, serve, analyse",
        "Options: --market, --symbols, --sort, --sign, --limit, --days, --from, --to,",
        "         --group, --notional, --side, --threshold, --seconds, --port,",
        "         --format, --out, --input, --testnet",
      ].join("\n"),
    );
    return;
  }
  if (positionals.length > 1) throw new Error("Supply only one command.");
  switch (command) {
    case "current":
      return output(limited(await current()));
    case "compare":
      return output(limited(await compare()));
    case "history":
      return output(await history());
    case "stats":
      return output(statistics(await history()));
    case "estimate":
      return output(await estimate());
    case "payments":
    case "totals":
      return account();
    case "stream":
      return live(false);
    case "serve":
      return live(true);
    case "analyse":
      return output(await analyse());
    default:
      throw new Error("Unknown command " + command + ". Use --help to list commands.");
  }
}
main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e: unknown) => {
    console.error("Binance: " + describe(e));
    process.exit(1);
  });

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type PerpPosition,
} from "@siebly/hyperliquid-api";
import { USDMClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient, type PositionV5 } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { FuturesClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { DerivativesClient as KrakenClient } from "@siebly/kraken-api";
import { FuturesClient as HtxClient } from "@siebly/htx-api";

export const exchanges = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
export type Exchange = (typeof exchanges)[number];

const pair = (prefix: string): string[] => [
  prefix + "_API_KEY",
  prefix + "_API_SECRET",
];
export const credentials: Record<Exchange, string[]> = {
  hyperliquid: ["HYPERLIQUID_ACCOUNT_ADDRESS"],
  binance: pair("BINANCE"),
  bybit: pair("BYBIT"),
  okx: [...pair("OKX"), "OKX_API_PASSPHRASE"],
  bitget: [...pair("BITGET"), "BITGET_API_PASSPHRASE"],
  kucoin: [...pair("KUCOIN"), "KUCOIN_API_PASSPHRASE"],
  gateio: pair("GATEIO"),
  coinbase: pair("COINBASE"),
  kraken: ["KRAKEN_FUTURES_API_KEY", "KRAKEN_FUTURES_API_SECRET"],
  htx: pair("HTX"),
};

type Numeric = string | number | null | undefined;
export interface Position {
  [key: string]: string | number | null;
  id: string;
  exchange: Exchange;
  account: string;
  symbol: string;
  asset: string;
  side: "long" | "short" | "unknown";
  size: number;
  sizeUnit: string;
  baseSize: number | null;
  entryPrice: number | null;
  markPrice: number | null;
  liquidationPrice: number | null;
  liquidationDistancePct: number | null;
  leverage: number | null;
  notionalUsd: number | null;
  unrealisedPnl: number | null;
  pnlCurrency: string | null;
}

interface Input {
  account: string;
  symbol: string;
  asset: string;
  side: Position["side"];
  size: Numeric;
  sizeUnit: string;
  baseSize?: Numeric;
  entry?: Numeric;
  mark?: Numeric;
  liquidation?: Numeric;
  leverage?: Numeric;
  notional?: Numeric;
  pnl?: Numeric;
  pnlCurrency?: string | null;
}

export interface Snapshot {
  version: 1;
  capturedAt: string;
  positions: Position[];
  successful: Exchange[];
  requested: Exchange[];
  skipped: Exchange[];
  errors: Array<{ exchange: Exchange; error: string }>;
}

const options = { timeout: 15_000 };
const errorText = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (e !== null && typeof e === "object") {
    const record = e as Record<string, unknown>;
    for (const key of ["message", "msg", "err_msg", "retMsg", "error"]) {
      if (typeof record[key] === "string") return record[key];
    }
    try {
      return JSON.stringify(e);
    } catch {
      return "Unknown exchange error";
    }
  }
  return String(e);
};

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || String(value).trim() === "")
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positive(value: Numeric): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

function product(a: Numeric, b: Numeric): number | null {
  const x = num(a);
  const y = num(b);
  return x === null || y === null ? null : Math.abs(x * y);
}

function assetName(value: string): string {
  const s = value.trim().toUpperCase();
  return s === "XBT" ? "BTC" : s;
}

function linearAsset(symbol: string): string {
  const s = symbol.toUpperCase();
  return assetName(s.replace(/(USDT|USDC|USD)(_[0-9]+)?$/, "") || s);
}

function signedSide(value: Numeric): Position["side"] {
  const n = num(value) ?? 0;
  return n < 0 ? "short" : n > 0 ? "long" : "unknown";
}

function dollar(currency: string | undefined | null): boolean {
  return ["USD", "USDT", "USDC", "USDG", "USD1"].includes(
    (currency ?? "").toUpperCase(),
  );
}

function add(out: Position[], exchange: Exchange, i: Input): void {
  const size = num(i.size);
  if (size === null)
    throw new Error(
      exchange + " returned an invalid position size for " + i.symbol,
    );
  if (size === 0) return;
  const mark = positive(i.mark);
  const liquidation = positive(i.liquidation);
  const notional = num(i.notional);
  out.push({
    id: [exchange, i.account, i.symbol, i.side].join("|"),
    exchange,
    account: i.account,
    symbol: i.symbol,
    asset: assetName(i.asset),
    side: i.side,
    size: Math.abs(size),
    sizeUnit: i.sizeUnit,
    baseSize:
      i.baseSize === undefined ||
      i.baseSize === null ||
      num(i.baseSize) === null
        ? null
        : Math.abs(Number(i.baseSize)),
    entryPrice: positive(i.entry),
    markPrice: mark,
    liquidationPrice: liquidation,
    liquidationDistancePct:
      mark !== null && liquidation !== null && i.side !== "unknown"
        ? ((i.side === "long" ? mark - liquidation : liquidation - mark) /
            mark) *
          100
        : null,
    leverage: positive(i.leverage),
    notionalUsd: notional === null ? null : Math.abs(notional),
    unrealisedPnl: num(i.pnl),
    pnlCurrency: i.pnlCurrency ? i.pnlCurrency.toUpperCase() : null,
  });
}

async function hyperliquid(): Promise<Position[]> {
  const user = env("HYPERLIQUID_ACCOUNT_ADDRESS");
  if (!/^0x[0-9a-fA-F]{40}$/.test(user))
    throw new Error("HYPERLIQUID_ACCOUNT_ADDRESS must be a 0x wallet address.");
  const client = new HyperliquidClient({}, options);
  const dexes = [""];
  if (process.argv.includes("--include-hip3")) {
    for (const dex of await client.getPerpDexs()) if (dex) dexes.push(dex.name);
  }
  const out: Position[] = [];
  for (const dex of dexes) {
    const summary = await client.getPerpAccountSummary(
      dex ? { user, dex } : { user },
    );
    for (const item of summary.assetPositions) {
      const p: PerpPosition = item.position;
      const size = Math.abs(Number(p.szi));
      const value = num(p.positionValue);
      add(out, "hyperliquid", {
        account: dex || "default",
        symbol: p.coin,
        asset: p.coin,
        side: signedSide(p.szi),
        size: p.szi,
        sizeUnit: "base",
        baseSize: p.szi,
        entry: p.entryPx,
        mark: value !== null && size > 0 ? Math.abs(value) / size : null,
        liquidation: p.liquidationPx,
        leverage: p.leverage.value,
        notional: p.positionValue,
        pnl: p.unrealizedPnl,
        pnlCurrency: "USDC",
      });
    }
  }
  return out;
}

async function binance(): Promise<Position[]> {
  const client = new BinanceClient(
    {
      api_key: env("BINANCE_API_KEY"),
      api_secret: env("BINANCE_API_SECRET"),
    },
    options,
  );
  const positions = await client.getPositionsV3();
  const out: Position[] = [];
  for (const p of positions) {
    if (num(p.positionAmt) === 0) continue;
    const side =
      p.positionSide === "LONG"
        ? "long"
        : p.positionSide === "SHORT"
          ? "short"
          : signedSide(p.positionAmt);
    add(out, "binance", {
      account: "usdm",
      symbol: p.symbol,
      asset: linearAsset(p.symbol),
      side,
      size: p.positionAmt,
      sizeUnit: "base",
      baseSize: p.positionAmt,
      entry: p.entryPrice,
      mark: p.markPrice,
      liquidation: p.liquidationPrice,
      notional: dollar(p.marginAsset) ? p.notional : null,
      pnl: p.unRealizedProfit,
      pnlCurrency: p.marginAsset,
    });
  }
  return out;
}

async function bybit(): Promise<Position[]> {
  const client = new BybitClient(
    {
      key: env("BYBIT_API_KEY"),
      secret: env("BYBIT_API_SECRET"),
      throwExceptions: true,
    },
    options,
  );
  const out: Position[] = [];
  const settlements = (process.env.BYBIT_SETTLE_COINS || "USDT,USDC")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  for (const settleCoin of [...new Set(settlements)]) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const response = await client.getPositionInfo({
        category: "linear",
        settleCoin,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      if (response.retCode !== 0) throw new Error("Bybit: " + response.retMsg);
      for (const p of response.result.list as PositionV5[]) {
        if (num(p.size) === 0) continue;
        const side =
          p.side === "Buy" ? "long" : p.side === "Sell" ? "short" : "unknown";
        const markNotional = product(p.size, p.markPrice);
        add(out, "bybit", {
          account: "linear-" + settleCoin + "-" + p.positionIdx,
          symbol: p.symbol,
          asset: linearAsset(p.symbol),
          side,
          size: p.size,
          sizeUnit: "base",
          baseSize: p.size,
          entry: p.avgPrice,
          mark: p.markPrice,
          liquidation: p.liqPrice,
          leverage: p.leverage,
          notional: dollar(settleCoin) ? markNotional : null,
          pnl: p.unrealisedPnl,
          pnlCurrency: settleCoin,
        });
      }
      cursor = response.result.nextPageCursor || undefined;
      if (cursor) {
        if (seen.has(cursor))
          throw new Error("Bybit repeated a pagination cursor.");
        seen.add(cursor);
      }
    } while (cursor);
  }
  return out;
}

async function okx(): Promise<Position[]> {
  const client = new OkxClient(
    {
      apiKey: env("OKX_API_KEY"),
      apiSecret: env("OKX_API_SECRET"),
      apiPass: env("OKX_API_PASSPHRASE"),
    },
    options,
  );
  const out: Position[] = [];
  for (const instType of ["SWAP", "FUTURES"] as const) {
    const positions = (await client.getPositions({ instType })).filter(
      (p) => num(p.pos) !== 0,
    );
    if (!positions.length) continue;
    const instruments = await client.getInstruments({ instType });
    const metadata = new Map(instruments.map((i) => [i.instId, i]));
    for (const p of positions) {
      const m = metadata.get(p.instId);
      const asset = p.instId.split("-")[0] ?? p.instId;
      let baseSize: number | null = null;
      if (m) {
        const contract = Math.abs(
          Number(p.pos) * Number(m.ctVal) * Number(m.ctMult || 1),
        );
        if (m.ctType === "linear") baseSize = contract;
        else if (m.ctType === "inverse" && positive(p.markPx))
          baseSize = contract / Number(p.markPx);
      }
      add(out, "okx", {
        account: p.instType + "-" + p.mgnMode,
        symbol: p.instId,
        asset,
        side:
          p.posSide === "long" || p.posSide === "short"
            ? p.posSide
            : signedSide(p.pos),
        size: p.pos,
        sizeUnit: "contracts",
        baseSize,
        entry: p.avgPx,
        mark: p.markPx,
        liquidation: p.liqPx,
        leverage: p.lever,
        notional: p.notionalUsd,
        pnl: p.upl,
        pnlCurrency: p.ccy,
      });
    }
  }
  return out;
}

async function bitget(): Promise<Position[]> {
  const client = new BitgetClient(
    {
      apiKey: env("BITGET_API_KEY"),
      apiSecret: env("BITGET_API_SECRET"),
      apiPass: env("BITGET_API_PASSPHRASE"),
    },
    options,
  );
  const out: Position[] = [];
  for (const productType of ["USDT-FUTURES", "USDC-FUTURES"] as const) {
    const response = await client.getFuturesPositions({ productType });
    if (response.code !== "00000") throw new Error("Bitget: " + response.msg);
    for (const p of response.data) {
      add(out, "bitget", {
        account: productType,
        symbol: p.symbol,
        asset: linearAsset(p.symbol),
        side:
          p.holdSide === "long" || p.holdSide === "short"
            ? p.holdSide
            : "unknown",
        size: p.total,
        sizeUnit: "base",
        baseSize: p.total,
        entry: p.openPriceAvg,
        mark: p.markPrice,
        liquidation: p.liquidationPrice,
        leverage: p.leverage,
        notional: product(p.total, p.markPrice),
        pnl: p.unrealizedPL,
        pnlCurrency: p.marginCoin,
      });
    }
  }
  return out;
}

async function kucoin(): Promise<Position[]> {
  const client = new KucoinClient(
    {
      apiRegion: "global",
      apiKey: env("KUCOIN_API_KEY"),
      apiSecret: env("KUCOIN_API_SECRET"),
      apiPassphrase: env("KUCOIN_API_PASSPHRASE"),
    },
    options,
  );
  const positions = (await client.getPositions()).data.filter(
    (p) => p.currentQty !== 0,
  );
  const out: Position[] = [];
  if (!positions.length) return out;
  const metadata = new Map(
    (await client.getSymbols()).data.map((s) => [s.symbol, s]),
  );
  for (const p of positions) {
    const m = metadata.get(p.symbol);
    const base = m && !p.isInverse ? product(p.currentQty, m.multiplier) : null;
    add(out, "kucoin", {
      account: p.marginMode.toLowerCase(),
      symbol: p.symbol,
      asset: m?.baseCurrency ?? p.symbol,
      side: signedSide(p.currentQty),
      size: p.currentQty,
      sizeUnit: "contracts",
      baseSize: base,
      entry: p.avgEntryPrice,
      mark: p.markPrice,
      liquidation: p.liquidationPrice,
      leverage: p.realLeverage,
      notional: dollar(p.settleCurrency) ? p.markValue : null,
      pnl: p.unrealisedPnl,
      pnlCurrency: p.settleCurrency,
    });
  }
  return out;
}

async function gateio(): Promise<Position[]> {
  const client = new GateClient(
    {
      apiKey: env("GATEIO_API_KEY"),
      apiSecret: env("GATEIO_API_SECRET"),
    },
    options,
  );
  const out: Position[] = [];
  for (let offset = 0; ; offset += 100) {
    const positions = await client.getFuturesPositions({
      settle: "usdt",
      holding: true,
      limit: 100,
      offset,
    });
    for (const p of positions) {
      if (!p.contract || p.size === undefined)
        throw new Error("Gate.io returned an incomplete position.");
      const value = num(p.value);
      const mark = positive(p.mark_price);
      const asset = p.contract.split("_")[0] ?? p.contract;
      add(out, "gateio", {
        account: "usdt-" + (p.mode ?? "single"),
        symbol: p.contract,
        asset,
        side:
          p.mode === "dual_short"
            ? "short"
            : p.mode === "dual_long"
              ? "long"
              : signedSide(p.size),
        size: p.size,
        sizeUnit: "contracts",
        baseSize:
          value !== null && mark !== null ? Math.abs(value) / mark : null,
        entry: p.entry_price,
        mark: p.mark_price,
        liquidation: p.liq_price ?? p.liquidation_price,
        leverage: p.leverage,
        notional: value,
        pnl: p.unrealised_pnl,
        pnlCurrency: "USDT",
      });
    }
    if (positions.length < 100) break;
  }
  if (out.some((p) => p.exchange === "gateio")) {
    const contracts = new Map(
      (await client.getFuturesContracts({ settle: "usdt" })).map((c) => [
        c.name,
        c,
      ]),
    );
    for (const p of out) {
      const multiplier = num(contracts.get(p.symbol)?.quanto_multiplier);
      if (multiplier !== null) p.baseSize = Math.abs(p.size * multiplier);
    }
  }
  return out;
}

async function coinbase(): Promise<Position[]> {
  const client = new CoinbaseClient(
    {
      apiKey: env("COINBASE_API_KEY"),
      apiSecret: env("COINBASE_API_SECRET").replace(/\\n/g, "\n"),
    },
    options,
  );
  const out: Position[] = [];
  const portfolio = process.env.COINBASE_PERPETUALS_PORTFOLIO;
  if (process.env.COINBASE_FUTURES_MODE !== "perpetuals") {
    const { positions } = await client.getFuturesPositions();
    for (const p of positions) {
      if (num(p.number_of_contracts) === 0) continue;
      const info = await client.getPublicProduct({ product_id: p.product_id });
      const details = info.future_product_details;
      const contract = num(details?.contract_size);
      const base =
        contract === null
          ? null
          : Math.abs(Number(p.number_of_contracts) * contract);
      add(out, "coinbase", {
        account: "futures",
        symbol: p.product_id,
        asset: p.product_id.split("-")[0] ?? p.product_id,
        side:
          p.side === "LONG" ? "long" : p.side === "SHORT" ? "short" : "unknown",
        size: p.number_of_contracts,
        sizeUnit: "contracts",
        baseSize: base,
        entry: p.avg_entry_price,
        mark: p.current_price,
        notional:
          base !== null && dollar(info.quote_currency_id)
            ? product(base, p.current_price)
            : null,
        pnl: p.unrealized_pnl,
        pnlCurrency: info.quote_currency_id,
      });
    }
  }
  if (portfolio) {
    const { positions } = await client.getPerpetualsPositions({
      portfolio_uuid: portfolio,
    });
    for (const p of positions) {
      const side = p.position_side.toUpperCase();
      add(out, "coinbase", {
        account: "perpetuals",
        symbol: p.product_id,
        asset: p.symbol.split("-")[0] ?? p.symbol,
        side:
          side === "LONG" || side === "BUY"
            ? "long"
            : side === "SHORT" || side === "SELL"
              ? "short"
              : signedSide(p.net_size),
        size: p.net_size,
        sizeUnit: "contracts",
        entry: p.entry_vwap?.value,
        mark: p.mark_price?.value,
        liquidation: p.liquidation_price?.value,
        leverage: p.leverage,
        notional: dollar(p.position_notional?.currency)
          ? p.position_notional.value
          : null,
        pnl: p.unrealized_pnl?.value,
        pnlCurrency: p.unrealized_pnl?.currency ?? null,
      });
    }
  } else if (process.env.COINBASE_FUTURES_MODE === "perpetuals") {
    throw new Error("Set COINBASE_PERPETUALS_PORTFOLIO.");
  }
  return out;
}

async function kraken(): Promise<Position[]> {
  const client = new KrakenClient(
    {
      apiKey: env("KRAKEN_FUTURES_API_KEY"),
      apiSecret: env("KRAKEN_FUTURES_API_SECRET"),
    },
    options,
  );
  const { openPositions } = await client.getOpenPositions();
  const out: Position[] = [];
  if (!openPositions.length) return out;
  const [{ instruments }, { tickers }] = await Promise.all([
    client.getInstruments(),
    client.getTickers(),
  ]);
  for (const p of openPositions) {
    const symbol = p.symbol.toUpperCase();
    const i = instruments.find((item) => item.symbol.toUpperCase() === symbol);
    const t = tickers.find((item) => item.symbol.toUpperCase() === symbol);
    const mark = positive(t?.markPrice);
    let base: number | null = null;
    let notional: number | null = null;
    let pnl: number | null = null;
    if (i) {
      const contract = i.contractSize ?? 1;
      const direction = p.side === "short" ? -1 : 1;
      if (i.type === "futures_inverse") {
        notional = dollar(i.quote) ? Math.abs(p.size * contract) : null;
        if (mark !== null) base = Math.abs(p.size * contract) / mark;
        if (mark !== null && p.price > 0) {
          pnl =
            direction * Math.abs(p.size) * contract * (1 / p.price - 1 / mark);
        }
      } else {
        base = Math.abs(p.size * contract);
        notional = mark !== null && dollar(i.quote) ? base * mark : null;
        if (mark !== null) pnl = direction * base * (mark - p.price);
      }
    }
    add(out, "kraken", {
      account: "futures",
      symbol: p.symbol,
      asset: i?.base ?? p.symbol,
      side: p.side,
      size: p.size,
      sizeUnit: "contracts",
      baseSize: base,
      entry: p.price,
      mark,
      notional,
      pnl,
      pnlCurrency:
        p.pnlCurrency ??
        (i?.type === "futures_inverse" ? i.base : i?.quote) ??
        null,
    });
  }
  return out;
}

async function htx(): Promise<Position[]> {
  const client = new HtxClient(
    {
      apiKey: env("HTX_API_KEY"),
      apiSecret: env("HTX_API_SECRET"),
    },
    options,
  );
  const [cross, isolated] = await Promise.all([
    client.getLinearSwapCrossPositions(),
    client.getLinearSwapIsolatedPositions(),
  ]);
  const positions = [...(cross.data ?? []), ...(isolated.data ?? [])].filter(
    (p) => p.volume !== 0,
  );
  const out: Position[] = [];
  if (!positions.length) return out;
  const contracts = await client.getLinearSwapContractInfo({
    support_margin_mode: "all",
    business_type: "all",
  });
  for (const p of positions) {
    const m = contracts.data?.find((c) => c.contract_code === p.contract_code);
    const base = m ? Math.abs(p.volume * m.contract_size) : null;
    add(out, "htx", {
      account: p.margin_mode,
      symbol: p.contract_code,
      asset: p.symbol,
      side:
        p.direction === "buy"
          ? "long"
          : p.direction === "sell"
            ? "short"
            : "unknown",
      size: p.volume,
      sizeUnit: "contracts",
      baseSize: base,
      entry: p.cost_open,
      mark: p.last_price,
      liquidation: p.liquidation_price,
      leverage: p.lever_rate,
      notional:
        base !== null && dollar(p.margin_asset) ? base * p.last_price : null,
      pnl: p.profit_unreal,
      pnlCurrency: p.margin_asset,
    });
  }
  return out;
}

const loaders: Record<Exchange, () => Promise<Position[]>> = {
  hyperliquid,
  binance,
  bybit,
  okx,
  bitget,
  kucoin,
  gateio,
  coinbase,
  kraken,
  htx,
};

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function select(values: { exchanges?: string; address?: string }): {
  requested: Exchange[];
  selected: Exchange[];
  skipped: Exchange[];
} {
  const explicit = list(values.exchanges).map((s) => s.toLowerCase());
  for (const e of explicit) {
    if (!exchanges.includes(e as Exchange))
      throw new Error("Unknown exchange: " + e);
  }
  if (values.address) process.env.HYPERLIQUID_ACCOUNT_ADDRESS = values.address;
  const requested: Exchange[] = explicit.length
    ? [...new Set(explicit as Exchange[])]
    : exchanges.filter((e) => credentials[e].some((k) => process.env[k]));
  if (!requested.length)
    throw new Error(
      "Pass --address 0x... or set the environment variables for an exchange.",
    );
  const selected: Exchange[] = [];
  for (const e of requested) {
    const missing = credentials[e].filter((k) => !process.env[k]);
    if (missing.length) throw new Error("Set " + missing.join(", ") + ".");
    selected.push(e);
  }
  return {
    requested,
    selected,
    skipped: exchanges.filter((e) => !requested.includes(e)),
  };
}

function cleanError(error: unknown): string {
  let text = errorText(error);
  for (const keys of Object.values(credentials)) {
    for (const key of keys) {
      const value = process.env[key];
      if (value && key !== "HYPERLIQUID_ACCOUNT_ADDRESS")
        text = text.split(value).join("[redacted]");
    }
  }
  return text;
}

async function collect(
  selected: Exchange[],
  skipped: Exchange[],
): Promise<Snapshot> {
  const results = await Promise.allSettled(selected.map((e) => loaders[e]()));
  const snapshot: Snapshot = {
    version: 1,
    capturedAt: new Date().toISOString(),
    positions: [],
    successful: [],
    requested: selected,
    skipped,
    errors: [],
  };
  results.forEach((r, index) => {
    const exchange = selected[index];
    if (!exchange) return;
    if (r.status === "fulfilled") {
      snapshot.successful.push(exchange);
      snapshot.positions.push(...r.value);
    } else {
      snapshot.errors.push({ exchange, error: cleanError(r.reason) });
    }
  });
  return snapshot;
}

export function summarise(positions: Position[]) {
  const assets = new Map<
    string,
    {
      asset: string;
      positions: number;
      longUsd: number;
      shortUsd: number;
      grossUsd: number;
      netUsd: number;
      missingNotional: number;
    }
  >();
  const unrealisedPnl: Record<string, number> = {};
  for (const p of positions) {
    const row = assets.get(p.asset) ?? {
      asset: p.asset,
      positions: 0,
      longUsd: 0,
      shortUsd: 0,
      grossUsd: 0,
      netUsd: 0,
      missingNotional: 0,
    };
    row.positions += 1;
    if (p.notionalUsd === null || p.side === "unknown")
      row.missingNotional += 1;
    else if (p.side === "long") row.longUsd += p.notionalUsd;
    else row.shortUsd += p.notionalUsd;
    row.grossUsd = row.longUsd + row.shortUsd;
    row.netUsd = row.longUsd - row.shortUsd;
    assets.set(p.asset, row);
    if (p.unrealisedPnl !== null) {
      const currency = p.pnlCurrency ?? "unknown";
      unrealisedPnl[currency] =
        (unrealisedPnl[currency] ?? 0) + p.unrealisedPnl;
    }
  }
  return {
    assets: [...assets.values()].sort((a, b) => b.grossUsd - a.grossUsd),
    unrealisedPnl,
  };
}

export function compare(before: Snapshot, after: Snapshot) {
  const common = new Set(
    before.successful.filter((e) => after.successful.includes(e)),
  );
  const a = new Map(
    before.positions
      .filter((p) => common.has(p.exchange))
      .map((p) => [p.id, p]),
  );
  const b = new Map(
    after.positions.filter((p) => common.has(p.exchange)).map((p) => [p.id, p]),
  );
  const changes = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const previous = a.get(id);
    const current = b.get(id);
    const p = current ?? previous;
    if (!p || previous?.size === current?.size) continue;
    changes.push({
      exchange: p.exchange,
      account: p.account,
      symbol: p.symbol,
      side: p.side,
      change: !previous
        ? "opened"
        : !current
          ? "closed"
          : current.size > previous.size
            ? "increased"
            : "decreased",
      previousSize: previous?.size ?? 0,
      currentSize: current?.size ?? 0,
      sizeUnit: p.sizeUnit,
    });
  }
  return {
    changes,
    excludedExchanges: [
      ...new Set([...before.requested, ...after.requested]),
    ].filter((e) => !common.has(e)),
  };
}

async function loadSnapshot(file: string): Promise<Snapshot> {
  const data = JSON.parse(await readFile(file, "utf8")) as Snapshot;
  if (
    data.version !== 1 ||
    !Array.isArray(data.positions) ||
    !Array.isArray(data.successful) ||
    !Array.isArray(data.requested) ||
    !Array.isArray(data.errors) ||
    !Array.isArray(data.skipped)
  ) {
    throw new Error(file + " is not a complete JSON positions snapshot.");
  }
  return data;
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content, { mode: 0o600 });
}

const columns: Array<keyof Position> = [
  "exchange",
  "account",
  "symbol",
  "asset",
  "side",
  "size",
  "sizeUnit",
  "baseSize",
  "entryPrice",
  "markPrice",
  "liquidationPrice",
  "liquidationDistancePct",
  "leverage",
  "notionalUsd",
  "unrealisedPnl",
  "pnlCurrency",
];

export function csv(positions: Position[]): string {
  const cell = (v: string | number | null | undefined): string => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...positions.map((p) => columns.map((c) => cell(p[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[c] ?? c;
  });
}

const help = `Usage: node crypto-positions-api.mts [list|watch|compare|serve] [options]

Options:
  --address 0x...          Public Hyperliquid wallet address
  --include-hip3           Include all Hyperliquid HIP-3 perpetual DEXs
  --exchanges a,b          Select exchanges; defaults to configured exchanges
  --assets BTC,ETH         Filter by underlying asset
  --side long|short        Filter by position side
  --near-liquidation 10    Show positions within 10 percent of liquidation
  --out file.json|file.csv Export the current result
  --input file.json        Read a saved JSON snapshot
  --against file.json      Older snapshot for compare; compare saves next snapshot
  --interval 30            Seconds between watch updates (minimum 10)
  --count 3                Number of watch updates; defaults to unlimited
  --port 3000              Local dashboard port
  --json                   Print JSON
  --help                   Show this help
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      address: { type: "string" },
      "include-hip3": { type: "boolean" },
      exchanges: { type: "string" },
      assets: { type: "string" },
      side: { type: "string" },
      "near-liquidation": { type: "string" },
      out: { type: "string" },
      input: { type: "string" },
      against: { type: "string" },
      interval: { type: "string" },
      count: { type: "string" },
      port: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const command = positionals[0] ?? "list";
  if (
    positionals.length > 1 ||
    !["list", "watch", "compare", "serve"].includes(command)
  ) {
    throw new Error("Unknown command. Use --help.");
  }
  if (values.side && values.side !== "long" && values.side !== "short") {
    throw new Error("--side must be long or short.");
  }
  const integer = (
    value: string | undefined,
    fallback: number,
    min: number,
    name: string,
  ): number => {
    const n = value === undefined ? fallback : Number(value);
    if (!Number.isInteger(n) || n < min)
      throw new Error(name + " must be an integer of at least " + min + ".");
    return n;
  };
  const threshold =
    values["near-liquidation"] === undefined
      ? null
      : Number(values["near-liquidation"]);
  if (threshold !== null && (!Number.isFinite(threshold) || threshold <= 0)) {
    throw new Error("--near-liquidation must be a positive number.");
  }
  const assets = new Set(list(values.assets).map(assetName));
  const filtered =
    values.assets !== undefined ||
    values.side !== undefined ||
    threshold !== null;
  function filter(snapshot: Snapshot): Snapshot {
    return {
      ...snapshot,
      positions: snapshot.positions
        .filter(
          (p) =>
            (!assets.size || assets.has(p.asset)) &&
            (!values.side || p.side === values.side) &&
            (threshold === null ||
              (p.liquidationDistancePct !== null &&
                p.liquidationDistancePct <= threshold)),
        )
        .sort((a, b) => (b.notionalUsd ?? -1) - (a.notionalUsd ?? -1)),
    };
  }
  for (const source of [values.input, values.against]) {
    if (source && values.out && resolve(source) === resolve(values.out)) {
      throw new Error("--out must be different from input files.");
    }
  }

  const saved = values.input ? await loadSnapshot(values.input) : undefined;
  const selection = saved ? undefined : select(values);
  const current = async (): Promise<Snapshot> =>
    saved ?? collect(selection?.selected ?? [], selection?.skipped ?? []);

  if (command === "compare") {
    if (!values.against) throw new Error("Pass --against previous.json.");
    if (filtered)
      throw new Error(
        "Compare uses complete snapshots. Remove position filters.",
      );
    const previous = await loadSnapshot(values.against);
    const now = await current();
    const result = compare(previous, now);
    if (values.out) {
      if (!values.out.endsWith(".json"))
        throw new Error("Compare exports a JSON snapshot.");
      await save(values.out, JSON.stringify(now, null, 2) + "\n");
    }
    if (values.json)
      console.log(JSON.stringify({ ...result, errors: now.errors }, null, 2));
    else {
      console.table(result.changes);
      if (result.excludedExchanges.length)
        console.error(
          "Excluded exchanges: " + result.excludedExchanges.join(", "),
        );
      for (const e of now.errors) console.error(e.exchange + ": " + e.error);
    }
    if (now.errors.length) process.exitCode = 2;
    return;
  }

  if (command === "serve") {
    if (values.out) throw new Error("--out is not used with serve.");
    const port = integer(values.port, 3000, 1, "--port");
    if (port > 65535) throw new Error("--port must be at most 65535.");
    let cache: { time: number; data: Promise<Snapshot> } | undefined;
    const get = (): Promise<Snapshot> => {
      if (!cache || Date.now() - cache.time > 30_000) {
        cache = { time: Date.now(), data: current().then(filter) };
      }
      return cache.data;
    };
    const server = createServer(async (req, res) => {
      const host = req.headers.host;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end("Method not allowed");
        return;
      }
      try {
        const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (!["/", "/positions.csv", "/positions.json"].includes(path)) {
          res.writeHead(404).end("Not found");
          return;
        }
        const data = await get();
        const headers = {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        };
        if (path === "/positions.csv") {
          res
            .writeHead(200, {
              ...headers,
              "Content-Type": "text/csv; charset=utf-8",
            })
            .end(csv(data.positions));
        } else if (path === "/positions.json") {
          res
            .writeHead(200, { ...headers, "Content-Type": "application/json" })
            .end(
              JSON.stringify({ ...data, summary: summarise(data.positions) }),
            );
        } else {
          const summary = summarise(data.positions);
          const rows = data.positions
            .map(
              (p) =>
                "<tr>" +
                columns
                  .map((c) => {
                    const v = p[c];
                    return (
                      "<td>" +
                      escapeHtml(
                        typeof v === "number" ? Number(v.toFixed(6)) : v,
                      ) +
                      "</td>"
                    );
                  })
                  .join("") +
                "</tr>",
            )
            .join("");
          const assetsHtml = summary.assets
            .map(
              (a) =>
                "<tr><td>" +
                escapeHtml(a.asset) +
                "</td><td>" +
                a.longUsd.toFixed(2) +
                "</td><td>" +
                a.shortUsd.toFixed(2) +
                "</td><td>" +
                a.netUsd.toFixed(2) +
                "</td><td>" +
                a.missingNotional +
                "</td></tr>",
            )
            .join("");
          const errors = data.errors
            .map(
              (e) =>
                "<p>Error on " +
                escapeHtml(e.exchange) +
                ": " +
                escapeHtml(e.error) +
                "</p>",
            )
            .join("");
          res
            .writeHead(200, {
              ...headers,
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy":
                "default-src 'none'; style-src 'unsafe-inline'",
            })
            .end(
              "<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
                "<title>Crypto positions</title><style>body{font-family:system-ui;margin:24px}table{border-collapse:collapse}" +
                "td,th{border:1px solid #ccc;padding:6px;text-align:right}.scroll{overflow:auto}</style>" +
                "<h1>Crypto positions</h1><p>Captured " +
                escapeHtml(data.capturedAt) +
                "</p>" +
                errors +
                "<p><a href='/positions.csv'>Download CSV</a> | <a href='/positions.json'>Download JSON</a></p>" +
                "<h2>Exposure by asset</h2><table><tr><th>Asset</th><th>Long USD</th><th>Short USD</th><th>Net USD</th><th>Missing values</th></tr>" +
                assetsHtml +
                "</table><h2>Positions</h2><div class='scroll'><table><tr>" +
                columns.map((c) => "<th>" + escapeHtml(c) + "</th>").join("") +
                "</tr>" +
                rows +
                "</table></div></html>",
            );
        }
      } catch (error) {
        cache = undefined;
        res.writeHead(500).end(cleanError(error));
      }
    });
    await new Promise<void>((done, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", done);
    });
    console.log("Open http://127.0.0.1:" + port);
    return;
  }

  const interval = integer(values.interval, 30, 10, "--interval");
  const count =
    values.count === undefined
      ? command === "watch"
        ? Infinity
        : 1
      : integer(values.count, 1, 1, "--count");
  if (command === "watch" && saved)
    throw new Error("Watch requires live data.");
  if (command === "watch" && values.out)
    throw new Error("--out is supported by list and compare.");
  let previous: Snapshot | undefined;
  for (
    let iteration = 0;
    iteration < (command === "watch" ? count : 1);
    iteration++
  ) {
    if (iteration > 0) await sleep(interval * 1000);
    const snapshot = await current();
    const view = filter(snapshot);
    const summary = summarise(view.positions);
    const changes = previous ? compare(previous, snapshot) : undefined;
    if (values.out) {
      if (values.out.endsWith(".csv"))
        await save(values.out, csv(view.positions));
      else if (values.out.endsWith(".json"))
        await save(values.out, JSON.stringify(view, null, 2) + "\n");
      else throw new Error("--out must end in .json or .csv.");
    }
    if (values.json) {
      const result = { ...view, summary, ...(changes ? { changes } : {}) };
      console.log(
        command === "watch"
          ? JSON.stringify(result)
          : JSON.stringify(result, null, 2),
      );
    } else {
      console.log("Crypto positions at " + snapshot.capturedAt);
      console.table(
        view.positions.map((p) => ({
          exchange: p.exchange,
          symbol: p.symbol,
          side: p.side,
          size: p.size,
          unit: p.sizeUnit,
          entry: p.entryPrice,
          mark: p.markPrice,
          liquidation: p.liquidationPrice,
          notionalUsd: p.notionalUsd,
          unrealisedPnl: p.unrealisedPnl,
          pnlCurrency: p.pnlCurrency,
        })),
      );
      console.table(summary.assets);
      console.log("Unrealised PnL by currency:", summary.unrealisedPnl);
      if (changes?.changes.length) {
        console.log("Position changes:");
        console.table(changes.changes);
      }
      for (const e of snapshot.errors)
        console.error(e.exchange + ": " + e.error);
      if (values.out) console.log("Saved " + values.out);
    }
    previous = snapshot;
    if (
      iteration === (command === "watch" ? count : 1) - 1 &&
      snapshot.errors.length
    ) {
      process.exitCode = 2;
    }
    if (
      snapshot.successful.length === 0 &&
      snapshot.errors.length &&
      command === "list"
    )
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(cleanError(error));
  process.exitCode = 1;
});

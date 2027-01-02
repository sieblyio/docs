import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type OrderWireInput,
} from "@siebly/hyperliquid-api";
import { USDMClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { FuturesClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import { DerivativesClient as KrakenClient } from "@siebly/kraken-api";
import { FuturesClient as HtxClient } from "@siebly/htx-api";

type First<F> = F extends (arg: infer A, ...rest: infer _R) => unknown ? A : never;

const symbols = {
  hyperliquid: "BTC",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT-SWAP",
  bitget: "BTCUSDT",
  kucoin: "XBTUSDTM",
  gateio: "BTC_USDT",
  coinbase: "BTC-USD",
  kraken: "PF_XBTUSD",
  htx: "BTC-USDT",
} as const;
export type Exchange = keyof typeof symbols;
type Kind = "stop-loss" | "take-profit";

export type Request =
  | { exchange: "hyperliquid"; method: "submitOrder"; params: First<HyperliquidClient["submitOrder"]> }
  | { exchange: "binance"; method: "submitNewAlgoOrder"; params: First<BinanceClient["submitNewAlgoOrder"]> }
  | { exchange: "bybit"; method: "setTradingStop"; params: First<BybitClient["setTradingStop"]> }
  | { exchange: "okx"; method: "placeAlgoOrder"; params: First<OkxClient["placeAlgoOrder"]> }
  | { exchange: "bitget"; method: "futuresSubmitTPSLOrder"; params: First<BitgetClient["futuresSubmitTPSLOrder"]> }
  | { exchange: "kucoin"; method: "submitOrder"; params: First<KucoinClient["submitOrder"]> }
  | { exchange: "gateio"; method: "submitFuturesPriceTriggeredOrder"; params: First<GateClient["submitFuturesPriceTriggeredOrder"]> }
  | { exchange: "coinbase"; method: "submitOrder"; params: First<CoinbaseClient["submitOrder"]> }
  | { exchange: "kraken"; method: "submitOrder"; params: First<KrakenClient["submitOrder"]> }
  | { exchange: "htx"; method: "submitLinearSwapCrossTpslOrder"; params: First<HtxClient["submitLinearSwapCrossTpslOrder"]> };

interface Part {
  quantity: string;
  stopLoss?: string;
  takeProfit?: string;
  stopLimit?: string;
}

interface Plan {
  exchange: Exchange;
  symbol: string;
  position: "long" | "short";
  referencePrice: number;
  parts: Part[];
  linkedExits: boolean;
  requests: Request[];
  warnings: string[];
}

const SCALE = 10n ** 18n;
function units(value: string): bigint {
  if (!/^\d+(\.\d{1,18})?$/.test(value)) throw new Error("Invalid decimal number: " + value);
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, "0"));
}
function decimal(value: bigint): string {
  const whole = value / SCALE;
  const fraction = (value % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
  return whole.toString() + (fraction ? "." + fraction : "");
}
function positive(value: string | undefined, name: string): number {
  const n = value === undefined ? NaN : Number(value);
  if (value === undefined || !/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n) || n <= 0)
    throw new Error("--" + name + " must be a positive decimal number.");
  return n;
}
function rounded(value: number, tick: number, up: boolean): string {
  const ratio = value / tick;
  const n = up ? Math.ceil(ratio - 1e-8) : Math.floor(ratio + 1e-8);
  const places = Math.max(0, ...String(tick).split(".").slice(1).map((x) => x.length));
  const out = new Intl.NumberFormat("en-GB", { useGrouping: false, maximumFractionDigits: Math.min(20, places) })
    .format(Number((n * tick).toPrecision(15)));
  if (!Number.isFinite(Number(out)) || Number(out) <= 0) throw new Error("Rounded price must be positive.");
  return out;
}
function hyperliquidTick(price: number, szDecimals: number): number {
  const magnitude = Math.floor(Math.log10(price));
  const places = Math.min(Math.max(0, 6 - szDecimals), Math.max(0, 4 - magnitude));
  return Number((10 ** -places).toFixed(20));
}
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}
function isExchange(value: string): value is Exchange {
  return Object.prototype.hasOwnProperty.call(symbols, value);
}
function id(): string {
  return randomUUID().replace(/-/g, "");
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchange: { type: "string" },
      symbol: { type: "string" },
      position: { type: "string" },
      quantity: { type: "string" },
      price: { type: "string" },
      "stop-loss": { type: "string" },
      "take-profit": { type: "string" },
      "stop-pct": { type: "string" },
      "take-pct": { type: "string" },
      "limit-offset-pct": { type: "string" },
      tick: { type: "string" },
      step: { type: "string" },
      hedge: { type: "boolean", default: false },
      address: { type: "string" },
      test: { type: "boolean", default: false },
      submit: { type: "boolean", default: false },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (v.help) {
    console.log(
      "Usage: node crypto-stop-loss-take-profit-api.mts [preview|place|all] --exchange hyperliquid " +
      "--position long --quantity 0.001 --price 65000 --stop-loss 63000 --take-profit 68000\n" +
      "Options: --symbol, --stop-pct, --take-pct, --tick, --step, --hedge, --address, " +
      "--limit-offset-pct, --test, --out, --submit",
    );
    return;
  }
  const command = positionals[0] ?? "preview";
  if (positionals.length > 1 || !["preview", "place", "all"].includes(command))
    throw new Error("Use preview, place or all. Run with --help for options.");
  if (v.submit && command !== "place") throw new Error("--submit is only valid with the place command.");
  if (command === "all") {
    const plans: unknown[] = [];
    for (const exchange of Object.keys(symbols)) {
      if (!isExchange(exchange)) continue;
      plans.push(await prepare(exchange, v, false, true));
    }
    await output(plans, v.out);
    return;
  }
  const exchange = v.exchange ?? "hyperliquid";
  if (!isExchange(exchange)) throw new Error("Unknown exchange: " + exchange);
  const plan = await prepare(exchange, v, v.submit, false);
  await output(plan, v.out);
  if (!v.submit) {
    console.error("Preview only. Use the place command with --submit to send these requests.");
    return;
  }
  const results: unknown[] = [];
  for (const [index, request] of plan.requests.entries()) {
    try {
      const response = await send(request, v.test);
      checkResponse(request.exchange, response);
      results.push({ exchange: request.exchange, method: request.method, response });
      console.log(JSON.stringify(results[results.length - 1], null, 2));
    } catch (error) {
      throw new Error(
        "Request " + (index + 1) + " of " + plan.requests.length + " failed or its result is unknown. " +
        index + " earlier request(s) returned successfully. Check open orders on the exchange before retrying. " +
        (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

type Values = {
  symbol?: string;
  position?: string;
  quantity?: string;
  price?: string;
  "stop-loss"?: string;
  "take-profit"?: string;
  "stop-pct"?: string;
  "take-pct"?: string;
  "limit-offset-pct"?: string;
  tick?: string;
  step?: string;
  hedge?: boolean;
  address?: string;
  test?: boolean;
};

async function prepare(exchange: Exchange, v: Values, submitting: boolean, combined: boolean): Promise<Plan> {
  const symbol = combined ? symbols[exchange] : (v.symbol ?? symbols[exchange]);
  let position = v.position ?? "long";
  let quantity = v.quantity;
  let reference = v.price;
  let asset = 0;
  let szDecimals = 5;

  if (v.test && exchange !== "hyperliquid")
    throw new Error("--test is supported only for Hyperliquid in this program.");
  if (v.address && exchange !== "hyperliquid" && !combined)
    throw new Error("--address reads a Hyperliquid wallet only.");

  if (exchange === "hyperliquid") {
    const client = new HyperliquidClient({ testnet: Boolean(v.test) });
    const resolved = await client.resolveAsset(symbol);
    if (resolved.kind !== "perp" && resolved.kind !== "hip3")
      throw new Error("Choose a Hyperliquid perpetual market.");
    asset = resolved.assetId;
    szDecimals = resolved.szDecimals ?? 0;
    const dex = resolved.canonicalName.includes(":") ? resolved.canonicalName.split(":")[0] : undefined;
    const address = v.address ?? (submitting ? env("HYPERLIQUID_ACCOUNT_ADDRESS") : undefined);
    if (address) {
      const summary = await client.getPerpAccountSummary({ user: address, ...(dex ? { dex } : {}) });
      const p = summary.assetPositions.find((x) => x.position.coin === resolved.canonicalName)?.position;
      if (!p || Number(p.szi) === 0) throw new Error("No open Hyperliquid position for " + symbol + ".");
      const actual = Number(p.szi) > 0 ? "long" : "short";
      const size = p.szi.replace(/^-/, "");
      if (v.position && v.position !== actual) throw new Error("The Hyperliquid position is " + actual + ".");
      if (quantity !== undefined) {
        positive(quantity, "quantity");
        if (units(quantity) > units(size)) throw new Error("--quantity exceeds the Hyperliquid position size.");
      }
      position = actual;
      quantity ??= size;
      const existing = await client.getFrontendOpenOrders({ user: address, ...(dex ? { dex } : {}) });
      const pending = existing.filter((o) => o.coin === resolved.canonicalName && o.isTrigger && o.reduceOnly);
      if (pending.length) {
        const ids = pending.map((o) => String(o.oid)).join(", ");
        if (submitting) throw new Error("Existing Hyperliquid exit orders: " + ids + ". Cancel them or keep using them.");
        console.error("Existing Hyperliquid exit orders: " + ids);
      }
    }
    if (submitting || address || reference === undefined) {
      const mids = await client.getAllMids(dex ? { dex } : undefined);
      const mid = mids[resolved.canonicalName];
      if (mid === undefined) throw new Error("No Hyperliquid mid price for " + symbol + ".");
      reference = mid;
    }
  }

  if (position !== "long" && position !== "short") throw new Error("--position must be long or short.");
  const long = position === "long";
  const close: "buy" | "sell" = long ? "sell" : "buy";
  const current = positive(reference, "price");
  positive(quantity, "quantity");
  if (quantity === undefined) throw new Error("Set --quantity.");
  if (exchange === "coinbase" && !long)
    throw new Error("The Coinbase example sells an existing Spot holding. Use --position long.");
  const hedging = Boolean(v.hedge);
  if (hedging && !["binance", "bybit", "okx", "bitget", "kucoin"].includes(exchange))
    throw new Error("--hedge is not supported for " + exchange + " in this program.");
  if (v["stop-loss"] && v["stop-pct"]) throw new Error("Use --stop-loss or --stop-pct, not both.");
  if (v["take-profit"] && v["take-pct"]) throw new Error("Use --take-profit or --take-pct, not both.");
  if (!v["stop-loss"] && !v["stop-pct"] && !v["take-profit"] && !v["take-pct"])
    throw new Error("Set a stop-loss, a take-profit, or both.");

  const tick = v.tick === undefined ? undefined : positive(v.tick, "tick");
  function level(kind: Kind, raw: string, percentage: boolean): string {
    const n = positive(raw, kind === "stop-loss" ? "stop-loss" : "take-profit");
    if (percentage && n >= 100) throw new Error("Percentage distances must be less than 100.");
    const above = (kind === "take-profit") === long;
    const price = percentage ? current * (1 + (above ? n : -n) / 100) : n;
    let out = raw;
    if (exchange === "hyperliquid") {
      out = rounded(price, hyperliquidTick(price, szDecimals), above);
    } else if (tick !== undefined) {
      out = rounded(price, tick, above);
    } else if (percentage) {
      throw new Error("Set --tick to the market's price increment when using percentage distances on " + exchange + ".");
    }
    const final = Number(out);
    if (above ? final <= current : final >= current)
      throw new Error(kind + " " + out + " is on the wrong side of the current price " + current + ".");
    return out;
  }

  const stopLoss = v["stop-loss"] !== undefined
    ? level("stop-loss", v["stop-loss"], false)
    : v["stop-pct"] !== undefined ? level("stop-loss", v["stop-pct"], true) : undefined;
  const takes = v["take-profit"] !== undefined
    ? v["take-profit"].split(",").map((x) => level("take-profit", x.trim(), false))
    : v["take-pct"] !== undefined
      ? v["take-pct"].split(",").map((x) => level("take-profit", x.trim(), true))
      : [];
  if (takes.length > 5) throw new Error("Use at most five take-profit levels.");
  for (let i = 1; i < takes.length; i++) {
    const prev = Number(takes[i - 1]);
    const next = Number(takes[i]);
    if (long ? next <= prev : next >= prev)
      throw new Error("Take-profit levels must move successively further away from the current price.");
  }

  const contractExchange = exchange === "kucoin" || exchange === "htx";
  const stepText = v.step ?? (contractExchange || exchange === "gateio" ? "1" : undefined);
  let step = stepText === undefined ? (exchange === "hyperliquid" ? units(decimal(SCALE / 10n ** BigInt(szDecimals))) : undefined) : units(stepText);
  if (step === 0n) throw new Error("--step must be positive.");
  const total = units(quantity);
  if (step !== undefined && total % step !== 0n) throw new Error("--quantity must be a multiple of " + decimal(step) + ".");
  if (step === undefined) {
    const fraction = quantity.split(".")[1] ?? "";
    step = 10n ** BigInt(18 - fraction.length);
  }
  const count = BigInt(Math.max(1, takes.length));
  const each = (total / step / count) * step;
  if (each <= 0n) throw new Error("Quantity is too small to split between the take-profit levels.");

  const parts: Part[] = [];
  for (let i = 0; i < Number(count); i++) {
    const size = i === Number(count) - 1 ? total - each * (count - 1n) : each;
    const part: Part = { quantity: decimal(size) };
    if (stopLoss !== undefined) part.stopLoss = stopLoss;
    const tp = takes[i];
    if (tp !== undefined) part.takeProfit = tp;
    if (exchange === "coinbase") {
      if (part.stopLoss !== undefined) {
        const offset = positive(v["limit-offset-pct"] ?? "0.5", "limit-offset-pct");
        if (offset >= 100) throw new Error("--limit-offset-pct must be less than 100.");
        const limit = Number(part.stopLoss) * (1 - offset / 100);
        part.stopLimit = tick !== undefined ? rounded(limit, tick, false) : String(Number(limit.toFixed(8)));
        if (Number(part.stopLimit) <= 0) throw new Error("Coinbase stop-limit price must be positive.");
      }
    }
    parts.push(part);
  }
  if (v["limit-offset-pct"] !== undefined && exchange !== "coinbase" && !combined)
    throw new Error("--limit-offset-pct applies only to Coinbase stop-limit orders.");

  const requests: Request[] = [];
  for (const p of parts) {
    const exits: Array<{ kind: Kind; price: string }> = [];
    if (p.stopLoss !== undefined) exits.push({ kind: "stop-loss", price: p.stopLoss });
    if (p.takeProfit !== undefined) exits.push({ kind: "take-profit", price: p.takeProfit });
    const q = p.quantity;

    switch (exchange) {
      case "hyperliquid": {
        const orders: OrderWireInput[] = exits.map((e) => ({
          a: asset,
          b: !long,
          p: e.price,
          s: q,
          r: true,
          c: "0x" + id(),
          t: { trigger: { isMarket: true, tpsl: e.kind === "stop-loss" ? "sl" : "tp", triggerPx: e.price } },
        }));
        requests.push({ exchange, method: "submitOrder", params: { grouping: "na", orders } });
        break;
      }
      case "binance":
        for (const e of exits) {
          const params: First<BinanceClient["submitNewAlgoOrder"]> = {
            algoType: "CONDITIONAL",
            symbol,
            side: long ? "SELL" : "BUY",
            positionSide: hedging ? (long ? "LONG" : "SHORT") : "BOTH",
            type: e.kind === "stop-loss" ? "STOP_MARKET" : "TAKE_PROFIT_MARKET",
            quantity: q,
            triggerPrice: e.price,
            workingType: "MARK_PRICE",
            clientAlgoId: id(),
            ...(hedging ? {} : { reduceOnly: "true" as const }),
          };
          requests.push({ exchange, method: "submitNewAlgoOrder", params });
        }
        break;
      case "bybit":
        requests.push({
          exchange,
          method: "setTradingStop",
          params: {
            category: "linear",
            symbol,
            positionIdx: hedging ? (long ? 1 : 2) : 0,
            tpslMode: "Partial",
            ...(p.stopLoss !== undefined ? { stopLoss: p.stopLoss, slSize: q, slOrderType: "Market" as const, slTriggerBy: "MarkPrice" as const } : {}),
            ...(p.takeProfit !== undefined ? { takeProfit: p.takeProfit, tpSize: q, tpOrderType: "Market" as const, tpTriggerBy: "MarkPrice" as const } : {}),
          },
        });
        break;
      case "okx":
        requests.push({
          exchange,
          method: "placeAlgoOrder",
          params: {
            instId: symbol,
            tdMode: "cross",
            side: close,
            ...(hedging ? { posSide: position } : {}),
            ordType: exits.length === 2 ? "oco" : "conditional",
            sz: q,
            algoClOrdId: id(),
            ...(hedging ? {} : { reduceOnly: true }),
            ...(p.stopLoss !== undefined ? { slTriggerPx: p.stopLoss, slOrdPx: "-1", slTriggerPxType: "mark" as const } : {}),
            ...(p.takeProfit !== undefined ? { tpTriggerPx: p.takeProfit, tpOrdPx: "-1", tpTriggerPxType: "mark" as const } : {}),
          },
        });
        break;
      case "bitget":
        for (const e of exits) {
          requests.push({
            exchange,
            method: "futuresSubmitTPSLOrder",
            params: {
              marginCoin: "USDT",
              productType: "USDT-FUTURES",
              symbol,
              planType: e.kind === "stop-loss" ? "loss_plan" : "profit_plan",
              triggerPrice: e.price,
              triggerType: "mark_price",
              executePrice: "0",
              holdSide: hedging ? position : long ? "buy" : "sell",
              size: q,
              clientOid: id(),
            },
          });
        }
        break;
      case "kucoin":
        if (!Number.isSafeInteger(Number(q))) throw new Error("KuCoin quantity must be a whole number of contracts.");
        for (const e of exits) {
          requests.push({
            exchange,
            method: "submitOrder",
            params: {
              clientOid: id(),
              symbol,
              side: close,
              type: "market",
              size: Number(q),
              stop: Number(e.price) > current ? "up" : "down",
              stopPrice: e.price,
              stopPriceType: "MP",
              ...(hedging ? { positionSide: long ? "LONG" as const : "SHORT" as const } : { reduceOnly: true }),
            },
          });
        }
        break;
      case "gateio":
        if (!Number.isSafeInteger(Number(q))) throw new Error("Gate.io quantity must be a whole number of contracts with the default --step.");
        for (const e of exits) {
          requests.push({
            exchange,
            method: "submitFuturesPriceTriggeredOrder",
            params: {
              settle: "usdt",
              initial: {
                contract: symbol,
                size: long ? -Number(q) : Number(q),
                price: "0",
                tif: "ioc",
                reduce_only: true,
                text: "t-" + id().slice(0, 26),
              },
              trigger: { strategy_type: 0, price_type: 1, price: e.price, rule: Number(e.price) > current ? 1 : 2 },
            },
          });
        }
        break;
      case "coinbase": {
        const params: First<CoinbaseClient["submitOrder"]> = {
          client_order_id: randomUUID(),
          product_id: symbol,
          side: "SELL",
          order_configuration:
            p.stopLoss !== undefined && p.takeProfit !== undefined
              ? { trigger_bracket_gtc: { base_size: q, limit_price: p.takeProfit, stop_trigger_price: p.stopLoss } }
              : p.stopLoss !== undefined && p.stopLimit !== undefined
                ? { stop_limit_stop_limit_gtc: { base_size: q, limit_price: p.stopLimit, stop_price: p.stopLoss, stop_direction: "STOP_DIRECTION_STOP_DOWN" } }
                : { limit_limit_gtc: { base_size: q, limit_price: p.takeProfit ?? "" } },
        };
        requests.push({ exchange, method: "submitOrder", params });
        break;
      }
      case "kraken":
        for (const e of exits) {
          requests.push({
            exchange,
            method: "submitOrder",
            params: {
              orderType: e.kind === "stop-loss" ? "stp" : "take_profit",
              symbol,
              side: close,
              size: Number(q),
              stopPrice: Number(e.price),
              triggerSignal: "mark",
              reduceOnly: true,
              cliOrdId: id(),
            },
          });
        }
        break;
      case "htx":
        if (!Number.isSafeInteger(Number(q))) throw new Error("HTX quantity must be a whole number of contracts.");
        requests.push({
          exchange,
          method: "submitLinearSwapCrossTpslOrder",
          params: {
            contract_code: symbol,
            direction: close,
            volume: Number(q),
            ...(p.stopLoss !== undefined ? { sl_trigger_price: p.stopLoss, sl_order_price_type: "market" as const } : {}),
            ...(p.takeProfit !== undefined ? { tp_trigger_price: p.takeProfit, tp_order_price_type: "market" as const } : {}),
          },
        });
        break;
    }
  }

  const linkedExits = exchange === "okx" || exchange === "coinbase";
  const warnings: string[] = [];
  if (stopLoss !== undefined && takes.length > 0 && !linkedExits)
    warnings.push("Check the remaining exit orders after one side fills, and cancel any orders you no longer need.");
  if (exchange === "coinbase")
    warnings.push("Coinbase sells an existing Spot holding. The two legs of a combined Coinbase order use limit execution rules.");
  return { exchange, symbol, position, referencePrice: current, parts, linkedExits, requests, warnings };
}

async function send(r: Request, test: boolean): Promise<unknown> {
  const pair = (prefix: string) => ({ apiKey: env(prefix + "_API_KEY"), apiSecret: env(prefix + "_API_SECRET") });
  switch (r.exchange) {
    case "hyperliquid":
      return new HyperliquidClient({
        privateKey: env("HYPERLIQUID_API_WALLET_KEY"),
        accountAddress: env("HYPERLIQUID_ACCOUNT_ADDRESS"),
        testnet: test,
      }).submitOrder(r.params);
    case "binance":
      return new BinanceClient({ api_key: env("BINANCE_API_KEY"), api_secret: env("BINANCE_API_SECRET") }).submitNewAlgoOrder(r.params);
    case "bybit":
      return new BybitClient({ key: env("BYBIT_API_KEY"), secret: env("BYBIT_API_SECRET"), throwExceptions: true }).setTradingStop(r.params);
    case "okx":
      return new OkxClient({ ...pair("OKX"), apiPass: env("OKX_API_PASSPHRASE") }).placeAlgoOrder(r.params);
    case "bitget":
      return new BitgetClient({ ...pair("BITGET"), apiPass: env("BITGET_API_PASSPHRASE") }).futuresSubmitTPSLOrder(r.params);
    case "kucoin":
      return new KucoinClient({ ...pair("KUCOIN"), apiRegion: "global", apiPassphrase: env("KUCOIN_API_PASSPHRASE") }).submitOrder(r.params);
    case "gateio":
      return new GateClient(pair("GATEIO")).submitFuturesPriceTriggeredOrder(r.params);
    case "coinbase":
      return new CoinbaseClient({
        apiKey: env("COINBASE_API_KEY"),
        apiSecret: env("COINBASE_API_SECRET").replace(/\\n/g, "\n"),
      }).submitOrder(r.params);
    case "kraken":
      return new KrakenClient({
        apiKey: env("KRAKEN_FUTURES_API_KEY"),
        apiSecret: env("KRAKEN_FUTURES_API_SECRET"),
      }).submitOrder(r.params);
    case "htx":
      return new HtxClient(pair("HTX")).submitLinearSwapCrossTpslOrder(r.params);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
function checkResponse(exchange: Exchange, response: unknown): void {
  const fail = () => { throw new Error(exchange + " rejected the request: " + JSON.stringify(response)); };
  if (Array.isArray(response)) {
    for (const item of response) {
      const r = record(item);
      if (r?.sCode !== undefined && String(r.sCode) !== "0") fail();
    }
    return;
  }
  const r = record(response);
  if (!r) return;
  if (r.status === "err" || r.status === "error" || r.success === false || r.result === "error") fail();
  if (exchange === "bybit" && r.retCode !== undefined && Number(r.retCode) !== 0) fail();
  if (exchange === "bitget" && r.code !== undefined && String(r.code) !== "00000") fail();
  if (exchange === "hyperliquid") {
    const data = record(record(r.response)?.data);
    if (Array.isArray(data?.statuses)) {
      for (const s of data.statuses) if (record(s)?.error !== undefined) fail();
    }
  }
  if (exchange === "kraken") {
    const sendStatus = record(r.sendStatus) ?? record(record(r.result)?.sendStatus);
    if (sendStatus && typeof sendStatus.status === "string" && sendStatus.status !== "placed") fail();
  }
}

async function output(value: unknown, file?: string): Promise<void> {
  const text = JSON.stringify(value, null, 2) + "\n";
  if (file) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  process.stdout.write(text);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

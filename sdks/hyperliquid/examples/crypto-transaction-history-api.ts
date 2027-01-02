import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, basename } from "node:path";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type UserNonFundingLedgerUpdate,
  type UserFunding,
} from "@siebly/hyperliquid-api";
import { USDMClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import {
  RestClientV2 as BitgetClassicClient,
  RestClientV3 as BitgetClient,
  type GetFinancialRecordsRequestV3,
} from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAppClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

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

const credentials: Record<Exchange, string[]> = {
  hyperliquid: ["HYPERLIQUID_ACCOUNT_ADDRESS"],
  binance: ["BINANCE_API_KEY", "BINANCE_API_SECRET"],
  bybit: ["BYBIT_API_KEY", "BYBIT_API_SECRET"],
  okx: ["OKX_API_KEY", "OKX_API_SECRET", "OKX_API_PASSPHRASE"],
  bitget: ["BITGET_API_KEY", "BITGET_API_SECRET", "BITGET_API_PASSPHRASE"],
  kucoin: ["KUCOIN_API_KEY", "KUCOIN_API_SECRET", "KUCOIN_API_PASSPHRASE"],
  gateio: ["GATEIO_API_KEY", "GATEIO_API_SECRET"],
  coinbase: ["COINBASE_APP_API_KEY", "COINBASE_APP_API_SECRET"],
  kraken: ["KRAKEN_API_KEY", "KRAKEN_API_SECRET"],
  htx: ["HTX_API_KEY", "HTX_API_SECRET"],
};

export interface Transaction {
  key: string;
  exchange: Exchange;
  account: string;
  time: string;
  type: string;
  symbol: string | null;
  asset: string | null;
  change: string | null;
  balance: string | null;
  status: string;
}

export interface Query {
  start: number;
  end: number;
  pages: number;
  bitgetClassic: boolean;
  bitgetCategories: GetFinancialRecordsRequestV3["category"][];
  htxDetails: boolean;
  krakenAccount?: string;
}

interface Collection {
  transactions: Transaction[];
  warnings: string[];
}

const DAY = 86_400_000;
const SCALE = 18;
const options = { timeout: 15_000 };
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function decimalString(value: string | number): string {
  if (typeof value === "number" && !Number.isFinite(value))
    throw new Error("Invalid numeric amount.");
  return String(value).trim();
}

export function decimal(value: string | number): bigint {
  let s = decimalString(value);
  const scientific = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(s);
  if (scientific) {
    const sign = scientific[1] ?? "";
    const digits = (scientific[2] ?? "") + (scientific[3] ?? "");
    const point = (scientific[2] ?? "").length + Number(scientific[4]);
    if (Math.abs(point) > 100)
      throw new Error("Decimal exponent is out of range.");
    s =
      sign +
      (point <= 0
        ? "0." + "0".repeat(-point) + digits
        : point >= digits.length
          ? digits + "0".repeat(point - digits.length)
          : digits.slice(0, point) + "." + digits.slice(point));
  }
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) throw new Error("Invalid decimal amount: " + s);
  const fraction = m[3] ?? "";
  if (/[1-9]/.test(fraction.slice(SCALE)))
    throw new Error("Amount has more than 18 decimal places: " + s);
  const n = BigInt((m[2] || "0") + fraction.slice(0, SCALE).padEnd(SCALE, "0"));
  return m[1] === "-" ? -n : n;
}

export function plain(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value)
    .toString()
    .padStart(SCALE + 1, "0");
  const whole = digits.slice(0, -SCALE);
  const fraction = digits.slice(-SCALE).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}

const negate = (v: string | number): string => plain(-decimal(v));
const optionalAmount = (
  v: string | number | null | undefined,
): string | null =>
  v === null || v === undefined || v === "" ? null : plain(decimal(v));

function timeOf(v: string | number, seconds = false): number {
  const n =
    typeof v === "number"
      ? v
      : /^\d+(\.\d+)?$/.test(v)
        ? Number(v)
        : Date.parse(v);
  const ms = Math.round(seconds ? n * 1000 : n);
  if (!Number.isFinite(ms))
    throw new Error("Invalid transaction timestamp: " + String(v));
  return ms;
}

const hash = (v: unknown): string =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 24);

interface Input {
  id: string;
  account: string;
  time: number;
  type: string;
  symbol?: string | null;
  asset?: string | null;
  change: string | number | null;
  balance?: string | number | null;
  status?: string;
}

class Report implements Collection {
  transactions: Transaction[] = [];
  warnings: string[] = [];
  private keys = new Map<string, Transaction>();
  exchange: Exchange;
  q: Query;
  constructor(exchange: Exchange, q: Query) {
    this.exchange = exchange;
    this.q = q;
  }
  add(i: Input): void {
    if (i.time < this.q.start || i.time > this.q.end) return;
    const key = this.exchange + ":" + i.account + ":" + i.id;
    if (this.keys.has(key)) return;
    const row: Transaction = {
      key,
      exchange: this.exchange,
      account: i.account,
      time: new Date(i.time).toISOString(),
      type: i.type,
      symbol: i.symbol || null,
      asset: i.asset ? i.asset.toUpperCase() : null,
      change: optionalAmount(i.change),
      balance: optionalAmount(i.balance),
      status: i.status ?? "completed",
    };
    this.keys.set(key, row);
    this.transactions.push(row);
  }
  warn(message: string): void {
    const text = this.exchange + ": " + message;
    if (!this.warnings.includes(text)) this.warnings.push(text);
  }
  limited(label: string): void {
    this.warn(
      label +
        ": pagination stopped before all records were read; increase --pages or shorten the date range.",
    );
  }
}

function windows(q: Query, days: number): [number, number][] {
  const result: [number, number][] = [];
  const size = days * DAY;
  for (let from = q.start; from <= q.end; from += size) {
    result.push([from, Math.min(q.end, from + size - 1)]);
  }
  return result;
}

function list(s: string | undefined): string[] {
  return (s ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function hyperliquidLedger(
  r: Report,
  e: UserNonFundingLedgerUpdate,
  user: string,
): void {
  const d: UserNonFundingLedgerUpdate["delta"] = e.delta;
  let asset: string | null = "USDC";
  let change: string | null = null;
  switch (d.type) {
    case "deposit":
    case "vaultDistribution":
      change = d.usdc;
      break;
    case "withdraw":
    case "vaultDeposit":
    case "vaultCreate":
      change = negate(d.usdc);
      break;
    case "vaultWithdraw":
      change = d.netWithdrawnUsd;
      break;
    case "internalTransfer":
    case "subAccountTransfer":
    case "spotTransfer":
    case "send": {
      const incoming = d.destination.toLowerCase() === user;
      const outgoing = d.user.toLowerCase() === user;
      if (d.type === "spotTransfer" || d.type === "send") asset = d.token;
      const amount =
        d.type === "spotTransfer" || d.type === "send" ? d.amount : d.usdc;
      if (incoming !== outgoing)
        change = incoming ? plain(decimal(amount)) : negate(amount);
      break;
    }
    case "rewardsClaim":
      if (d.token) {
        asset = d.token;
        change = d.amount;
      } else asset = null;
      break;
    case "cStakingTransfer":
      asset = d.token;
      change = d.isDeposit ? negate(d.amount) : d.amount;
      break;
    default:
      asset = null;
  }
  if (d.type === "vaultDeposit" || d.type === "vaultDistribution") {
    if (d.vault.toLowerCase() === user && change !== null)
      change = negate(change);
  } else if (d.type === "vaultWithdraw") {
    if (d.vault.toLowerCase() === user) change = negate(d.requestedUsd);
    else if (d.user.toLowerCase() !== user) change = null;
  }
  r.add({
    id: "ledger:" + hash(e),
    account: "account",
    time: e.time,
    type: d.type,
    asset,
    change,
  });
}

async function forward<T extends { time: number }>(
  r: Report,
  label: string,
  threshold: number,
  fetch: (from: number) => Promise<T[]>,
  add: (e: T) => void,
  start = r.q.start,
): Promise<void> {
  let from = start;
  for (let page = 0; page < r.q.pages; page++) {
    const batch = await fetch(from);
    for (const e of batch) add(e);
    if (batch.length < threshold) return;
    const last = Math.max(...batch.map((e) => e.time));
    if (last <= from || last > r.q.end) {
      if (last < r.q.end) r.limited(label);
      return;
    }
    from = last;
  }
  r.limited(label);
}

function check(ok: boolean, message: unknown): void {
  if (!ok) throw new Error(String(message));
}

export async function fetchExchange(
  exchange: Exchange,
  q: Query,
): Promise<Collection> {
  const r = new Report(exchange, q);
  switch (exchange) {
    case "hyperliquid": {
      const c = new HyperliquidClient(undefined, options);
      const user = env("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase();
      await forward<UserNonFundingLedgerUpdate>(
        r,
        "ledger",
        500,
        (startTime) =>
          c.getUserNonFundingLedgerUpdates({ user, startTime, endTime: q.end }),
        (e) => hyperliquidLedger(r, e, user),
      );
      await forward<UserFunding>(
        r,
        "funding",
        500,
        (startTime) =>
          c.getUserFundingHistory({ user, startTime, endTime: q.end }),
        (e) =>
          r.add({
            id: "funding:" + hash(e),
            account: "perpetuals",
            time: e.time,
            type: "funding",
            symbol: e.delta.coin,
            asset: "USDC",
            change: e.delta.usdc,
          }),
      );
      break;
    }
    case "binance": {
      const c = new BinanceClient(
        {
          api_key: env("BINANCE_API_KEY"),
          api_secret: env("BINANCE_API_SECRET"),
        },
        options,
      );
      for (const [start, end] of windows(q, 7)) {
        await forward(
          r,
          "USD-M income",
          1000,
          (startTime) =>
            c.getIncomeHistory({ startTime, endTime: end, limit: 1000 }),
          (e) =>
            r.add({
              id: e.incomeType + ":" + e.tranId,
              account: "usdm",
              time: e.time,
              type: e.incomeType,
              symbol: e.symbol,
              asset: e.asset,
              change: e.income,
            }),
          start,
        );
      }
      break;
    }
    case "bybit": {
      const c = new BybitClient(
        {
          key: env("BYBIT_API_KEY"),
          secret: env("BYBIT_API_SECRET"),
        },
        options,
      );
      for (const [startTime, endTime] of windows(q, 7)) {
        let cursor: string | undefined;
        const seen = new Set<string>();
        for (let page = 0; page < q.pages; page++) {
          const res = await c.getTransactionLog({
            accountType: "UNIFIED",
            startTime,
            endTime,
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          check(res.retCode === 0, res.retMsg);
          for (const e of res.result.list) {
            r.add({
              id: hash(e),
              account: "unified",
              time: timeOf(e.transactionTime),
              type: e.type,
              symbol: e.symbol,
              asset: e.currency,
              change: e.change,
              balance: e.cashBalance,
            });
          }
          cursor = res.result.nextPageCursor || undefined;
          if (!cursor || !res.result.list.length) break;
          if (seen.has(cursor) || page === q.pages - 1) {
            r.limited("unified");
            break;
          }
          seen.add(cursor);
        }
      }
      break;
    }
    case "okx": {
      const c = new OkxClient(
        {
          apiKey: env("OKX_API_KEY"),
          apiSecret: env("OKX_API_SECRET"),
          apiPass: env("OKX_API_PASSPHRASE"),
        },
        options,
      );
      let after: string | undefined;
      for (let page = 0; page < q.pages; page++) {
        const batch = await c.getBillsArchive({
          begin: String(q.start),
          end: String(q.end),
          limit: "100",
          ...(after ? { after } : {}),
        });
        for (const e of batch)
          r.add({
            id: e.billId,
            account: "trading",
            time: timeOf(e.ts),
            type: e.type,
            symbol: e.instId,
            asset: e.ccy,
            change: e.balChg,
            balance: e.bal,
          });
        if (batch.length < 100) break;
        const last = batch[batch.length - 1];
        if (!last || last.billId === after || page === q.pages - 1) {
          r.limited("trading");
          break;
        }
        after = last.billId;
      }
      break;
    }
    case "bitget": {
      const creds = {
        apiKey: env("BITGET_API_KEY"),
        apiSecret: env("BITGET_API_SECRET"),
        apiPass: env("BITGET_API_PASSPHRASE"),
      };
      for (const [start, end] of windows(q, 30)) {
        if (q.bitgetClassic) {
          const c = new BitgetClassicClient(creds, options);
          let cursor: string | undefined;
          const seen = new Set<string>();
          for (let page = 0; page < q.pages; page++) {
            const res = await c.getSpotAccountBills({
              startTime: String(start),
              endTime: String(end),
              limit: "500",
              ...(cursor ? { idLessThan: cursor } : {}),
            });
            check(res.code === "00000", res.msg);
            for (const e of res.data)
              r.add({
                id: e.billId,
                account: "classic-spot",
                time: timeOf(e.cTime),
                type: e.businessType,
                asset: e.coin,
                change: e.size,
                balance: e.balance,
              });
            if (res.data.length < 500) break;
            cursor = res.data[res.data.length - 1]?.billId;
            if (!cursor || seen.has(cursor) || page === q.pages - 1) {
              r.limited("classic-spot");
              break;
            }
            seen.add(cursor);
          }
        } else {
          const c = new BitgetClient(creds, options);
          for (const category of q.bitgetCategories) {
            let cursor: string | undefined;
            const seen = new Set<string>();
            for (let page = 0; page < q.pages; page++) {
              const res = await c.getFinancialRecords({
                category,
                startTime: String(start),
                endTime: String(end),
                limit: "100",
                ...(cursor ? { cursor } : {}),
              });
              check(res.code === "00000", res.msg);
              const data = res.data?.list ?? [];
              for (const e of data)
                r.add({
                  id: e.id,
                  account: "unified-" + category,
                  time: timeOf(e.ts),
                  type: e.type,
                  symbol: e.symbol,
                  asset: e.coin,
                  change: e.amount,
                  balance: e.balance,
                });
              cursor = res.data?.cursor || undefined;
              if (!cursor || !data.length) break;
              if (seen.has(cursor) || page === q.pages - 1) {
                r.limited("unified-" + category);
                break;
              }
              seen.add(cursor);
            }
          }
        }
      }
      break;
    }
    case "kucoin": {
      const c = new KucoinClient(
        {
          apiKey: env("KUCOIN_API_KEY"),
          apiSecret: env("KUCOIN_API_SECRET"),
          apiPassphrase: env("KUCOIN_API_PASSPHRASE"),
        },
        options,
      );
      for (const [startAt, endAt] of windows(q, 1)) {
        for (let page = 0; page < q.pages; page++) {
          const res = await c.getTransactions({
            startAt,
            endAt,
            currentPage: page + 1,
            pageSize: 50,
          });
          check(res.code === "200000", res.code);
          for (const e of res.data.items) {
            const magnitude = decimal(e.amount);
            const absolute = magnitude < 0n ? -magnitude : magnitude;
            r.add({
              id: e.id,
              account: e.accountType || "account",
              time: timeOf(e.createdAt),
              type: e.bizType,
              asset: e.currency,
              change: plain(e.direction === "out" ? -absolute : absolute),
              balance: e.balance,
            });
          }
          if (page + 1 >= Number(res.data.totalPage) || !res.data.items.length)
            break;
          if (page === q.pages - 1) r.limited("account ledgers");
        }
      }
      break;
    }
    case "gateio": {
      const c = new GateClient(
        {
          apiKey: env("GATEIO_API_KEY"),
          apiSecret: env("GATEIO_API_SECRET"),
        },
        options,
      );
      for (const [start, end] of windows(q, 29)) {
        for (let page = 0; page < q.pages; page++) {
          const data = await c.getSpotAccountBook({
            from: Math.floor(start / 1000),
            to: Math.ceil(end / 1000),
            page: page + 1,
            limit: 100,
          });
          for (const e of data)
            r.add({
              id: e.id,
              account: "spot",
              time: timeOf(e.time, true),
              type: e.type,
              asset: e.currency,
              change: e.change,
              balance: e.balance,
            });
          if (data.length < 100) break;
          if (page === q.pages - 1) r.limited("spot");
        }
      }
      break;
    }
    case "coinbase": {
      const c = new CoinbaseClient(
        {
          apiKey: env("COINBASE_APP_API_KEY"),
          apiSecret: env("COINBASE_APP_API_SECRET"),
        },
        options,
      );
      const accounts = list(process.env.COINBASE_APP_ACCOUNT_ID);
      if (!accounts.length) {
        const seen = new Set<string>();
        let next: string | null | undefined;
        for (let page = 0; page < q.pages; page++) {
          const res = await c.getAccounts(next ? { paginationURL: next } : {});
          for (const a of res.data) accounts.push(a.id);
          next = res.pagination.next_uri;
          if (!next) break;
          if (seen.has(next) || page === q.pages - 1) {
            r.limited("account list");
            break;
          }
          seen.add(next);
        }
      }
      for (const account of new Set(accounts)) {
        let next: string | null | undefined;
        const seen = new Set<string>();
        for (let page = 0; page < q.pages; page++) {
          const res = await c.getTransactions({
            account_id: account,
            ...(next ? { paginationURL: next } : {}),
          });
          let oldest = Infinity;
          for (const e of res.data) {
            const time = timeOf(e.created_at);
            oldest = Math.min(oldest, time);
            r.add({
              id: e.id,
              account,
              time,
              type: e.type,
              asset: e.amount.currency,
              change: e.amount.amount,
              status: e.status,
            });
          }
          next = res.pagination.next_uri;
          if (!next || oldest < q.start) break;
          if (seen.has(next) || page === q.pages - 1) {
            r.limited("account " + account);
            break;
          }
          seen.add(next);
        }
      }
      break;
    }
    case "kraken": {
      const c = new KrakenClient(
        {
          apiKey: env("KRAKEN_API_KEY"),
          apiSecret: env("KRAKEN_API_SECRET"),
        },
        options,
      );
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (let page = 0; page < q.pages; page++) {
        const res = await c.getLedgersInfo({
          start: Math.floor(q.start / 1000),
          end: Math.ceil(q.end / 1000) + 1,
          with_cursor: true,
          ...(cursor ? { cursor } : {}),
          ...(q.krakenAccount ? { account_id: q.krakenAccount } : {}),
        });
        check(!res.error?.length, res.error?.join("; "));
        const entries = Object.entries(res.result.ledger ?? {});
        for (const [id, e] of entries) {
          r.add({
            id,
            account: q.krakenAccount ?? "default",
            time: timeOf(e.time, true),
            type: e.type,
            asset: e.asset,
            change: plain(decimal(e.amount) - decimal(e.fee || "0")),
            balance: e.balance,
          });
        }
        cursor = res.result.cursor?.next || undefined;
        if (!cursor || !entries.length) break;
        if (seen.has(cursor) || page === q.pages - 1) {
          r.limited("ledger");
          break;
        }
        seen.add(cursor);
      }
      break;
    }
    case "htx": {
      const c = new HtxClient(
        {
          apiKey: env("HTX_API_KEY"),
          apiSecret: env("HTX_API_SECRET"),
        },
        options,
      );
      let accounts = list(process.env.HTX_ACCOUNT_ID);
      if (!accounts.length) {
        const res = await c.getAccounts();
        check(res.status === "ok", res.status);
        accounts = res.data
          .filter((a) => a.type === "spot")
          .map((a) => String(a.id));
      }
      const retention = q.htxDetails ? 30 : 180;
      if (q.start < Date.now() - retention * DAY) {
        throw new Error(
          "HTX " +
            (q.htxDetails
              ? "account history covers 30 days."
              : "ledger covers 180 days."),
        );
      }
      for (const account of new Set(accounts)) {
        for (const [startTime, endTime] of windows(
          q,
          q.htxDetails ? 1 / 24 : 10,
        )) {
          let fromId: number | undefined;
          const seen = new Set<number>();
          for (let page = 0; page < q.pages; page++) {
            if (q.htxDetails) {
              const res = await c.getAccountHistory({
                "account-id": account,
                "start-time": startTime,
                "end-time": endTime,
                size: 500,
                sort: "asc",
                ...(fromId !== undefined ? { "from-id": fromId } : {}),
              });
              check(res.status === "ok", res.status);
              for (const e of res.data)
                r.add({
                  id: String(e["record-id"]),
                  account: "detail-" + account,
                  time: e["transact-time"],
                  type: e["transact-type"],
                  asset: e.currency,
                  change: e["transact-amt"],
                  balance: e["acct-balance"],
                });
              fromId = res["next-id"] || undefined;
              if (!res.data.length) fromId = undefined;
            } else {
              const res = await c.getAccountLedger({
                accountId: account,
                startTime,
                endTime,
                limit: 500,
                ...(fromId !== undefined ? { fromId } : {}),
              });
              check(res.status === "ok" || res.success === true, res.status);
              for (const e of res.data)
                r.add({
                  id: String(e.transactId) + ":" + e.transactType,
                  account: "ledger-" + account,
                  time: e.transactTime,
                  type: e.transferType || e.transactType,
                  asset: e.currency,
                  change: e.transactAmt,
                });
              fromId = res.nextId || undefined;
              if (!res.data.length) fromId = undefined;
            }
            if (fromId === undefined) break;
            if (seen.has(fromId) || page === q.pages - 1) {
              r.limited("account " + account);
              break;
            }
            seen.add(fromId);
          }
        }
      }
      break;
    }
  }
  return { transactions: r.transactions, warnings: r.warnings };
}

export function merge(...groups: Transaction[][]): Transaction[] {
  const rows = new Map<string, Transaction>();
  for (const group of groups) for (const row of group) rows.set(row.key, row);
  return [...rows.values()].sort(
    (a, b) => a.time.localeCompare(b.time) || a.key.localeCompare(b.key),
  );
}

export interface Filters {
  exchange?: string;
  asset?: string;
  type?: string;
  direction?: string;
  start?: number;
  end?: number;
}

export function filter(rows: Transaction[], f: Filters): Transaction[] {
  const ex = list(f.exchange).map((s) => s.toLowerCase());
  const assets = list(f.asset).map((s) => s.toUpperCase());
  const types = list(f.type).map((s) => s.toLowerCase());
  if (f.direction && !["in", "out", "unknown"].includes(f.direction))
    throw new Error("--direction must be in, out or unknown.");
  return rows.filter((r) => {
    const t = Date.parse(r.time);
    if (ex.length && !ex.includes(r.exchange)) return false;
    if (assets.length && (!r.asset || !assets.includes(r.asset))) return false;
    if (types.length && !types.includes(r.type.toLowerCase())) return false;
    if (f.start !== undefined && t < f.start) return false;
    if (f.end !== undefined && t > f.end) return false;
    if (f.direction === "unknown") return r.change === null;
    if (f.direction === "in")
      return r.change !== null && decimal(r.change) > 0n;
    if (f.direction === "out")
      return r.change !== null && decimal(r.change) < 0n;
    return true;
  });
}

type Cell = string | number | null;
type Row = Record<string, Cell>;

export function summarise(rows: Transaction[], group = "exchange"): Row[] {
  if (!["exchange", "asset", "type", "day", "month"].includes(group))
    throw new Error("--group must be exchange, asset, type, day or month.");
  const groups = new Map<
    string,
    {
      group: string;
      asset: string;
      count: number;
      incoming: bigint;
      outgoing: bigint;
      unknown: number;
      excluded: number;
    }
  >();
  for (const r of rows) {
    const name =
      group === "exchange"
        ? r.exchange
        : group === "asset"
          ? r.asset ?? "unknown"
          : group === "type"
            ? r.exchange + ":" + r.type
            : group === "day"
              ? r.time.slice(0, 10)
              : r.time.slice(0, 7);
    const asset = r.asset ?? "unknown";
    const key = JSON.stringify([name, asset]);
    let g = groups.get(key);
    if (!g) {
      g = {
        group: name,
        asset,
        count: 0,
        incoming: 0n,
        outgoing: 0n,
        unknown: 0,
        excluded: 0,
      };
      groups.set(key, g);
    }
    g.count++;
    if (r.status !== "completed") {
      g.excluded++;
    } else if (r.change === null || r.asset === null) {
      g.unknown++;
    } else {
      const n = decimal(r.change);
      if (n >= 0n) g.incoming += n;
      else g.outgoing -= n;
    }
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.group.localeCompare(b.group) || a.asset.localeCompare(b.asset),
    )
    .map((g) => ({
      group: g.group,
      asset: g.asset,
      transactions: g.count,
      incoming: plain(g.incoming),
      outgoing: plain(g.outgoing),
      net: plain(g.incoming - g.outgoing),
      withoutAmount: g.unknown,
      notCompleted: g.excluded,
    }));
}

const transactionColumns: (keyof Transaction)[] = [
  "key",
  "exchange",
  "account",
  "time",
  "type",
  "symbol",
  "asset",
  "change",
  "balance",
  "status",
];

export function render(data: Transaction[] | Row[], format: string): string {
  if (format === "json") return JSON.stringify(data, null, 2) + "\n";
  if (format === "jsonl")
    return (
      data.map((r) => JSON.stringify(r)).join("\n") + (data.length ? "\n" : "")
    );
  let columns = Object.keys(data[0] ?? {});
  if (format === "table" && data.length && "key" in (data[0] ?? {}))
    columns = [
      "time",
      "exchange",
      "type",
      "asset",
      "change",
      "balance",
      "status",
    ];
  if (!data.length && format === "csv") columns = transactionColumns;
  if (format === "csv" || format === "table") {
    if (format === "table") {
      if (!data.length) return "No transactions.\n";
      const values = [
        columns,
        ...data.map((r) =>
          columns.map((c) => String((r as unknown as Row)[c] ?? "")),
        ),
      ];
      const widths = columns.map((_, i) =>
        Math.max(...values.map((v) => (v[i] ?? "").length)),
      );
      return (
        values
          .map((v) =>
            v
              .map((c, i) => c.padEnd(widths[i] ?? 0))
              .join("  ")
              .trimEnd(),
          )
          .join("\n") + "\n"
      );
    }
    const cell = (v: Cell | undefined): string => {
      let s = v === null || v === undefined ? "" : String(v);
      if (/^[=+@\-\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return (
      [
        columns.map(cell).join(","),
        ...data.map((r) =>
          columns.map((c) => cell((r as unknown as Row)[c])).join(","),
        ),
      ].join("\n") + "\n"
    );
  }
  throw new Error("Format must be table, json, jsonl or csv.");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isExchange(s: unknown): s is Exchange {
  return typeof s === "string" && (exchanges as readonly string[]).includes(s);
}
function nullableString(s: unknown): boolean {
  return s === null || typeof s === "string";
}

export async function readSaved(path: string): Promise<Transaction[]> {
  const data: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isObject(data) || !Array.isArray(data.transactions))
    throw new Error(
      "Expected a JSON file created by --out file.json, archive or --input.",
    );
  return data.transactions.map((v: unknown): Transaction => {
    if (
      !isObject(v) ||
      !isExchange(v.exchange) ||
      typeof v.key !== "string" ||
      typeof v.account !== "string" ||
      typeof v.time !== "string" ||
      !Number.isFinite(Date.parse(v.time)) ||
      typeof v.type !== "string" ||
      typeof v.status !== "string" ||
      !nullableString(v.symbol) ||
      !nullableString(v.asset) ||
      !nullableString(v.change) ||
      !nullableString(v.balance)
    )
      throw new Error("Invalid saved transaction in " + path + ".");
    const row = v as unknown as Transaction;
    if (row.change !== null) decimal(row.change);
    if (row.balance !== null) decimal(row.balance);
    return row;
  });
}

async function save(
  path: string,
  content: string,
  exclusive = false,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  if (exclusive) {
    await writeFile(path, content, { mode: 0o600, flag: "wx" });
    return;
  }
  const temp = path + "." + process.pid + ".tmp";
  await writeFile(temp, content, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

function integer(
  s: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (s === undefined) return fallback;
  const n = Number(s);
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max + ".",
    );
  return n;
}

function date(s: string, name: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
    throw new Error("--" + name + " must be YYYY-MM-DD.");
  const n = Date.parse(s + "T00:00:00Z");
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== s)
    throw new Error("Invalid --" + name + " date.");
  return n;
}

const bitgetCategories = [
  "SPOT",
  "MARGIN",
  "USDT-FUTURES",
  "COIN-FUTURES",
  "USDC-FUTURES",
] as const;
function isCategory(s: string): s is GetFinancialRecordsRequestV3["category"] {
  return (bitgetCategories as readonly string[]).includes(s);
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchange: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pages: { type: "string" },
      asset: { type: "string" },
      type: { type: "string" },
      direction: { type: "string" },
      group: { type: "string" },
      input: { type: "string", multiple: true },
      out: { type: "string" },
      archive: { type: "string" },
      format: { type: "string" },
      port: { type: "string" },
      "bitget-classic": { type: "boolean" },
      "bitget-category": { type: "string" },
      "htx-details": { type: "boolean" },
      "kraken-account": { type: "string" },
      replace: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (!command || command === "help" || v.help) {
    console.log(
      "Usage: node crypto-transaction-history-api.mts <config|history|summary|archive|serve> [options]\n" +
        "--exchange hyperliquid,binance --days 7 | --from YYYY-MM-DD --to YYYY-MM-DD\n" +
        "--asset USDC,USDT --type deposit,funding --direction in|out|unknown\n" +
        "--group exchange|asset|type|day|month --input file.json --out file.csv|file.json|file.jsonl",
    );
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  if (!["config", "history", "summary", "archive", "serve"].includes(command))
    throw new Error("Unknown command: " + command);
  if (command === "config") {
    console.table(
      exchanges.map((exchange) => ({
        exchange,
        variables: credentials[exchange].join(", "),
        configured: credentials[exchange].every((name) =>
          Boolean(process.env[name]),
        ),
      })),
    );
    return;
  }

  const selected = list(v.exchange).map((s) => {
    const name = s.toLowerCase();
    if (!isExchange(name)) throw new Error("Unknown exchange: " + s);
    return name;
  });
  const categories = list(v["bitget-category"] ?? "SPOT").map((s) => {
    const name = s.toUpperCase();
    if (!isCategory(name)) throw new Error("Unknown Bitget category: " + s);
    return name;
  });
  const now = Date.now();
  if (v.days !== undefined && (v.from !== undefined || v.to !== undefined))
    throw new Error("Use either --days or --from and --to.");
  if (v.to !== undefined && v.from === undefined)
    throw new Error("--to requires --from.");
  const hasDates = v.days !== undefined || v.from !== undefined;
  const end = v.to ? Math.min(now, date(v.to, "to") + DAY - 1) : now;
  const start = v.from
    ? date(v.from, "from")
    : end - integer(v.days, "days", 7, 1, 89) * DAY;
  if (start > end)
    throw new Error("The start date must not be after the end date.");

  const filters: Filters = {
    exchange: v.exchange,
    asset: v.asset,
    type: v.type,
    direction: v.direction,
    ...(hasDates ? { start, end } : {}),
  };
  filter([], filters);
  summarise([], v.group);

  let saved: Transaction[] = [];
  const warnings: string[] = [];
  let failed = false;
  if (v.input?.length) {
    if (command === "archive")
      throw new Error("Use --archive to update an archive from the exchanges.");
    saved = merge(...(await Promise.all(v.input.map(readSaved))));
  } else if (command === "archive" && !v.archive) {
    throw new Error("Set --archive to a JSON file.");
  } else {
    if (now - start > 89 * DAY + 60_000)
      throw new Error(
        "Live queries support the last 89 days. Split older history into saved archives.",
      );
    const active: Exchange[] = selected.length
      ? [...new Set(selected)]
      : exchanges.filter((e) => {
          const present = credentials[e].filter((name) =>
            Boolean(process.env[name]),
          ).length;
          if (present > 0 && present < credentials[e].length)
            throw new Error(
              "Incomplete credentials for " +
                e +
                ": set " +
                credentials[e].join(", ") +
                ".",
            );
          return present > 0;
        });
    if (!active.length)
      throw new Error(
        "No exchanges configured. Run config to see the required variables.",
      );
    const q: Query = {
      start,
      end,
      pages: integer(v.pages, "pages", 10, 1, 1000),
      bitgetClassic: Boolean(v["bitget-classic"]),
      bitgetCategories: [...new Set(categories)],
      htxDetails: Boolean(v["htx-details"]),
      ...(v["kraken-account"] ? { krakenAccount: v["kraken-account"] } : {}),
    };
    const results = await Promise.allSettled(
      active.map((e) => fetchExchange(e, q)),
    );
    const groups: Transaction[][] = [];
    results.forEach((result, i) => {
      if (result.status === "fulfilled") {
        groups.push(result.value.transactions);
        warnings.push(...result.value.warnings);
      } else {
        failed = true;
        warnings.push(active[i] + ": " + errorText(result.reason));
      }
    });
    saved = merge(...groups);
    if (results.every((result) => result.status === "rejected"))
      throw new Error(warnings.join("\n"));
  }

  if (warnings.length) {
    for (const warning of warnings) console.error(warning);
    process.exitCode = failed ? 1 : 2;
  }

  if (command === "archive") {
    const path = v.archive as string;
    if (!path.endsWith(".json"))
      throw new Error("--archive must end in .json.");
    let previous: Transaction[] = [];
    try {
      previous = await readSaved(path);
    } catch (e) {
      if (!(isObject(e) && e.code === "ENOENT")) throw e;
    }
    const combined = merge(previous, saved);
    await save(
      path,
      JSON.stringify({ transactions: combined, warnings }, null, 2) + "\n",
    );
    console.log(
      "Archive contains " +
        combined.length +
        " transactions (" +
        (combined.length - previous.length) +
        " new).",
    );
    return;
  }

  if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1, 65535);
    const base = filter(saved, filters);
    const server = createServer((req, res) => {
      try {
        const host = req.headers.host ?? "";
        if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
          res.writeHead(403).end("Forbidden");
          return;
        }
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port);
        if (url.pathname === "/") {
          res
            .writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            })
            .end(dashboard);
          return;
        }
        if (url.pathname !== "/api/data") {
          res.writeHead(404).end("Not found");
          return;
        }
        const rows = filter(base, {
          exchange: url.searchParams.get("exchange") || undefined,
          asset: url.searchParams.get("asset") || undefined,
          direction: url.searchParams.get("direction") || undefined,
        });
        const data =
          url.searchParams.get("view") === "summary"
            ? summarise(rows, url.searchParams.get("group") || "exchange")
            : rows;
        if (url.searchParams.get("format") === "csv") {
          res
            .writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="transactions.csv"',
              "Cache-Control": "no-store",
            })
            .end(render(data, "csv"));
        } else {
          res
            .writeHead(200, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            })
            .end(JSON.stringify({ data, warnings }));
        }
      } catch (e) {
        res.writeHead(400).end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.log("Open http://127.0.0.1:" + port);
    });
    return;
  }

  const rows = filter(saved, filters);
  const data = command === "summary" ? summarise(rows, v.group) : rows;
  const extension = v.out ? extname(v.out).slice(1).toLowerCase() : "";
  const format = v.format ?? (v.out ? extension || "json" : "table");
  const output =
    format === "json" && command === "history"
      ? JSON.stringify({ transactions: rows, warnings }, null, 2) + "\n"
      : render(data, format);
  if (v.out) {
    await save(v.out, output, !v.replace);
    console.error("Saved " + data.length + " rows to " + v.out + ".");
  } else process.stdout.write(output);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Crypto transaction history</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style>" +
  '<h1>Crypto transaction history</h1><p><select id="view" aria-label="View"><option value="history">Transactions</option><option value="summary">Summary</option></select> ' +
  '<select id="exchange" aria-label="Exchange"><option value="">All exchanges</option>' +
  exchanges.map((e) => "<option>" + e + "</option>").join("") +
  '</select> <input id="asset" aria-label="Asset" placeholder="Asset"> <select id="direction" aria-label="Direction"><option value="">All directions</option><option value="in">Incoming</option><option value="out">Outgoing</option><option value="unknown">No amount</option></select> ' +
  '<a id="csv" href="/api/data?format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre>' +
  '<script>const el=id=>document.getElementById(id);async function load(){try{const p=new URLSearchParams();for(const id of ["view","exchange","asset","direction"])p.set(id,el(id).value);el("csv").href="/api/data?"+p.toString()+"&format=csv";const r=await fetch("/api/data?"+p.toString());if(!r.ok)throw new Error(await r.text());const b=await r.json();const rows=b.data;const cols=rows.length?Object.keys(rows[0]).filter(c=>c!=="key"):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(c=>r[c])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}el("errors").textContent=b.warnings.join(String.fromCharCode(10))}catch(e){el("errors").textContent=String(e)}}for(const id of ["view","exchange","asset","direction"])el(id).addEventListener("change",load);load();</script></html>';

if (
  process.argv[1] &&
  /^crypto-transaction-history-api[.](ts|mts|js|mjs)$/.test(
    basename(process.argv[1]),
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}

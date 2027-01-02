import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
  type UserNonFundingLedgerUpdate,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import {
  RestClientV2 as BitgetPriceClient,
  RestClientV3 as BitgetClient,
} from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbasePriceClient,
  CBAppClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function integer(
  value: string | undefined,
  name: string,
  fallback?: number,
  min = 0,
): number {
  const n = value === undefined ? fallback : Number(value);
  if (n === undefined || !Number.isSafeInteger(n) || n < min)
    throw new Error(
      "--" + name + " must be an integer of at least " + min + ".",
    );
  return n;
}

function csvCell(value: Cell | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function render(rows: Row[], format: string): string {
  if (format === "json") return JSON.stringify(rows, null, 2) + "\n";
  if (format === "jsonl")
    return rows.map((r) => JSON.stringify(r) + "\n").join("");
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") {
    if (!columns.length) return "";
    return (
      [columns, ...rows.map((r) => columns.map((c) => r[c]))]
        .map((r) => r.map(csvCell).join(","))
        .join("\n") + "\n"
    );
  }
  if (format === "table") {
    if (!rows.length) return "No results.\n";
    const table = [
      columns,
      ...rows.map((r) => columns.map((c) => String(r[c] ?? ""))),
    ];
    const widths = columns.map((_, i) =>
      Math.max(...table.map((r) => (r[i] ?? "").length)),
    );
    return (
      table
        .map((r) =>
          r
            .map((c, i) => c.padEnd(widths[i] ?? 0))
            .join("  ")
            .trimEnd(),
        )
        .join("\n") + "\n"
    );
  }
  throw new Error("Format must be table, json, jsonl or csv.");
}

const exchanges = [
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
type Exchange = (typeof exchanges)[number];
type Kind = "deposit" | "withdrawal";
type Status = "completed" | "pending" | "failed" | "cancelled";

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

interface Transfer {
  [key: string]: Cell;
  key: string;
  exchange: Exchange;
  type: Kind;
  time: string | null;
  asset: string;
  amount: string;
  network: string | null;
  address: string | null;
  txId: string | null;
  status: Status;
  exchangeStatus: string;
}

interface Query {
  start: number;
  end: number;
  pages: number;
  coinbaseAccounts: string[];
}

const DAY = 86_400_000;
const options = { timeout: 15_000 };
const text = (v: string | number | null | undefined): string | null =>
  v === null || v === undefined || v === "" ? null : String(v);

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Set " + name + ".");
  return value;
}

function timestamp(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "" || v === "0" || v === 0)
    return null;
  let n: number;
  if (typeof v === "number" || /^\d+(\.\d+)?$/.test(v)) {
    n = Number(v);
    if (n < 100_000_000_000) n *= 1000;
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) {
    n = Date.parse(v.replace(" ", "T") + "Z");
  } else n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
}

function statusOf(
  raw: string | number | undefined,
  completed: string[],
  failed: string[] = [],
  cancelled: string[] = [],
): Status {
  const s = String(raw ?? "");
  if (completed.includes(s)) return "completed";
  if (cancelled.includes(s)) return "cancelled";
  if (failed.includes(s)) return "failed";
  return "pending";
}

function transfer(
  exchange: Exchange,
  type: Kind,
  input: {
    id: string | number | null | undefined;
    time: string | number | null | undefined;
    asset: string | undefined;
    amount: string | number | undefined;
    network?: string | null;
    address?: string | null;
    txId?: string | null;
    status: Status;
    raw: string | number | undefined;
  },
): Transfer {
  const t = timestamp(input.time);
  const id =
    text(input.id) ??
    [
      input.txId ?? "",
      input.time ?? "",
      input.asset ?? "",
      input.amount ?? "",
    ].join(":");
  return {
    key: exchange + ":" + type + ":" + id,
    exchange,
    type,
    time: t === null ? null : new Date(t).toISOString(),
    asset: (input.asset ?? "").toUpperCase(),
    amount: String(input.amount ?? "0"),
    network: text(input.network),
    address: text(input.address),
    txId: text(input.txId),
    status: input.status,
    exchangeStatus: String(input.raw ?? ""),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function field(v: Record<string, unknown>, name: string): string | null {
  const x = v[name];
  return typeof x === "string" || typeof x === "number" ? String(x) : null;
}

async function fetchExchange(
  exchange: Exchange,
  q: Query,
): Promise<{ transfers: Transfer[]; warnings: string[] }> {
  const transfers: Transfer[] = [];
  const warnings: string[] = [];
  const kinds: Kind[] = ["deposit"];
  const limit = (kind: Kind): void => {
    warnings.push(
      exchange +
        " " +
        kind +
        ": page limit reached; increase --pages or shorten the date range.",
    );
  };
  const startS = String(q.start);
  const endS = String(q.end);

  if (exchange === "hyperliquid") {
    const client = new HyperliquidClient(undefined, options);
    const user = env("HYPERLIQUID_ACCOUNT_ADDRESS").toLowerCase();
    let cursor = q.start;
    const seen = new Set<string>();
    for (let page = 0; page < q.pages; page++) {
      const batch: UserNonFundingLedgerUpdate[] =
        await client.getUserNonFundingLedgerUpdates({
          user,
          startTime: cursor,
          endTime: q.end,
        });
      for (const e of batch) {
        const id = e.hash + ":" + e.time + ":" + JSON.stringify(e.delta);
        if (seen.has(id)) continue;
        seen.add(id);
        const d = e.delta;
        const base = {
          id: e.hash + ":" + e.time,
          time: e.time,
          status: "completed" as const,
          raw: "completed",
        };
        if (d.type === "deposit" || d.type === "withdraw") {
          transfers.push(
            transfer(
              exchange,
              d.type === "deposit" ? "deposit" : "withdrawal",
              {
                ...base,
                id: base.id + ":" + d.type,
                asset: "USDC",
                amount: d.usdc,
                network: "Arbitrum",
                address: user,
                txId: e.hash,
              },
            ),
          );
        } else if (
          d.type === "internalTransfer" ||
          d.type === "spotTransfer" ||
          d.type === "send"
        ) {
          const from = d.user.toLowerCase() === user;
          const to = d.destination.toLowerCase() === user;
          if (from === to) continue;
          const type: Kind = to ? "deposit" : "withdrawal";
          transfers.push(
            transfer(exchange, type, {
              ...base,
              id: base.id + ":" + d.type + ":" + type,
              asset: d.type === "internalTransfer" ? "USDC" : d.token,
              amount: d.type === "internalTransfer" ? d.usdc : d.amount,
              network: "Hyperliquid",
              address: to ? d.user : d.destination,
              txId: e.hash,
            }),
          );
        }
      }
      if (batch.length < 500) break;
      const last = Math.max(...batch.map((e) => e.time));
      if (page === q.pages - 1 || last <= cursor) {
        limit("deposit");
        break;
      }
      cursor = last;
    }
    return { transfers, warnings };
  }

  if (exchange === "binance") {
    const c = new BinanceClient(
      {
        api_key: env("BINANCE_API_KEY"),
        api_secret: env("BINANCE_API_SECRET"),
      },
      options,
    );
    for (const kind of kinds) {
      for (let page = 0; page < q.pages; page++) {
        const params = {
          startTime: q.start,
          endTime: q.end,
          offset: page * 1000,
          limit: 1000,
        };
        let count = 0;
        if (kind === "deposit") {
          const data = await c.getDepositHistory(params);
          count = data.length;
          for (const d of data)
            transfers.push(
              transfer(exchange, kind, {
                id: d.id,
                time: d.insertTime,
                asset: d.coin,
                amount: d.amount,
                network: d.network,
                address: d.address,
                txId: d.txId,
                status: statusOf(d.status, ["1", "6"], ["2", "7"]),
                raw: d.status,
              }),
            );
        } else {
          const data = await c.getWithdrawHistory(params);
          count = data.length;
          for (const d of data)
            transfers.push(
              transfer(exchange, kind, {
                id: d.id,
                time: d.applyTime,
                asset: d.coin,
                amount: d.amount,
                network: d.network,
                address: d.address,
                txId: d.txId,
                status: statusOf(Number(d.status), ["6"], ["3", "5"], ["1"]),
                raw: String(d.status),
              }),
            );
        }
        if (count < 1000) break;
        if (page === q.pages - 1) limit(kind);
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "bybit") {
    const c = new BybitClient(
      { key: env("BYBIT_API_KEY"), secret: env("BYBIT_API_SECRET") },
      options,
    );
    for (const kind of kinds) {
      // Bybit accepts less than 30 days per request; retain every window.
      const window = 29 * DAY;
      for (let from = q.start; from <= q.end; from += window + 1) {
        const to = Math.min(q.end, from + window);
        let cursor: string | undefined;
        for (let page = 0; page < q.pages; page++) {
          const params = {
            startTime: from,
            endTime: to,
            limit: 50,
            ...(cursor ? { cursor } : {}),
          };
          if (kind === "deposit") {
            const r = await c.getDepositRecords(params);
            if (r.retCode !== 0) throw new Error("Bybit: " + r.retMsg);
            for (const d of r.result.rows)
              transfers.push(
                transfer(exchange, kind, {
                  id: d.id,
                  time: d.successAt,
                  asset: d.coin,
                  amount: d.amount,
                  network: d.chain,
                  address: d.toAddress,
                  txId: d.txID,
                  status: statusOf(d.status, ["3", "70012"], ["4"]),
                  raw: d.status,
                }),
              );
            cursor = r.result.nextPageCursor || undefined;
          } else {
            const r = await c.getWithdrawalRecords(params);
            if (r.retCode !== 0) throw new Error("Bybit: " + r.retMsg);
            for (const d of r.result.rows)
              transfers.push(
                transfer(exchange, kind, {
                  id: d.withdrawId,
                  time: d.createTime,
                  asset: d.coin,
                  amount: d.amount,
                  network: d.chain,
                  address: d.toAddress,
                  txId: d.txID,
                  status: statusOf(
                    d.status,
                    ["success"],
                    ["Fail", "Reject"],
                    ["CancelByUser"],
                  ),
                  raw: d.status,
                }),
              );
            cursor = r.result.nextPageCursor || undefined;
          }
          if (!cursor) break;
          if (page === q.pages - 1) limit(kind);
        }
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "okx") {
    const c = new OkxClient(
      {
        apiKey: env("OKX_API_KEY"),
        apiSecret: env("OKX_API_SECRET"),
        apiPass: env("OKX_API_PASSPHRASE"),
      },
      options,
    );
    for (const kind of kinds) {
      let after: string | undefined;
      for (let page = 0; page < q.pages; page++) {
        const params = { limit: "100", ...(after ? { after } : {}) };
        const data: unknown[] =
          kind === "deposit"
            ? await c.getDepositHistory(params)
            : await c.getWithdrawalHistory(params);
        let oldest = Infinity;
        let lastId: string | null = null;
        for (const item of data) {
          if (!isRecord(item))
            throw new Error("OKX returned an unexpected transfer record.");
          const raw = field(item, "state") ?? "";
          const id = field(item, kind === "deposit" ? "depId" : "wdId");
          const ts = field(item, "ts");
          const t = timestamp(ts);
          if (t !== null) oldest = Math.min(oldest, t);
          lastId = id;
          transfers.push(
            transfer(exchange, kind, {
              id,
              time: ts,
              asset: field(item, "ccy") ?? "",
              amount: field(item, "amt") ?? "0",
              network: field(item, "chain"),
              address: field(item, kind === "deposit" ? "to" : "to"),
              txId: field(item, "txId"),
              status:
                kind === "deposit"
                  ? statusOf(raw, ["2", "12"], ["11", "13", "14"])
                  : statusOf(raw, ["2"], ["-2", "-1", "10"], ["-3"]),
              raw,
            }),
          );
        }
        if (data.length < 100 || oldest < q.start) break;
        if (!lastId || lastId === after) {
          limit(kind);
          break;
        }
        after = lastId;
        if (page === q.pages - 1) limit(kind);
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "bitget") {
    const c = new BitgetClient(
      {
        apiKey: env("BITGET_API_KEY"),
        apiSecret: env("BITGET_API_SECRET"),
        apiPass: env("BITGET_API_PASSPHRASE"),
      },
      options,
    );
    for (const kind of kinds) {
      let cursor: string | undefined;
      for (let page = 0; page < q.pages; page++) {
        const params = {
          startTime: startS,
          endTime: endS,
          limit: "100",
          ...(cursor ? { cursor } : {}),
        };
        const r =
          kind === "deposit"
            ? await c.getDepositRecords(params)
            : await c.getWithdrawRecords(params);
        if (r.code !== "00000") throw new Error("Bitget: " + r.msg);
        for (const d of r.data)
          transfers.push(
            transfer(exchange, kind, {
              id: d.orderId || d.recordId,
              time: d.createdTime,
              asset: d.coin,
              amount: d.size,
              network: d.chain,
              address: d.toAddress,
              status: statusOf(d.status, ["success"], ["fail"]),
              raw: d.status,
            }),
          );
        if (r.data.length < 100) break;
        const last = r.data[r.data.length - 1];
        const next = last?.recordId || last?.orderId;
        if (!next || next === cursor) {
          limit(kind);
          break;
        }
        cursor = next;
        if (page === q.pages - 1) limit(kind);
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "kucoin") {
    const c = new KucoinClient(
      {
        apiKey: env("KUCOIN_API_KEY"),
        apiSecret: env("KUCOIN_API_SECRET"),
        apiPassphrase: env("KUCOIN_API_PASSPHRASE"),
      },
      options,
    );
    for (const kind of kinds) {
      for (let page = 0; page < q.pages; page++) {
        const params = {
          startAt: q.start,
          endAt: q.end,
          currentPage: page + 1,
          pageSize: 50,
        };
        const r =
          kind === "deposit"
            ? await c.getDeposits(params)
            : await c.getWithdrawals(params);
        if (r.code !== "200000") throw new Error("KuCoin: " + r.code);
        for (const d of r.data.items)
          transfers.push(
            transfer(exchange, kind, {
              id: d.id,
              time: d.createdAt,
              asset: d.currency,
              amount: d.amount,
              network: d.chain,
              address: d.address,
              txId: d.walletTxId,
              status: statusOf(d.status, ["SUCCESS"], ["FAILURE"]),
              raw: d.status,
            }),
          );
        if (page + 1 >= r.data.totalPage) break;
        if (page === q.pages - 1) limit(kind);
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "gateio") {
    const c = new GateClient(
      { apiKey: env("GATEIO_API_KEY"), apiSecret: env("GATEIO_API_SECRET") },
      options,
    );
    for (const kind of kinds) {
      const window = 29 * DAY;
      for (let from = q.start; from <= q.end; from += window + 1) {
        const to = Math.min(q.end, from + window);
        for (let page = 0; page < q.pages; page++) {
          const params = {
            from: Math.floor(from / 1000),
            to: Math.floor(to / 1000),
            limit: 100,
            offset: page * 100,
          };
          const data =
            kind === "deposit"
              ? await c.getDepositRecords(params)
              : await c.getWithdrawalRecords(params);
          for (const d of data)
            transfers.push(
              transfer(exchange, kind, {
                id: d.id,
                time: d.timestamp,
                asset: d.currency,
                amount: d.amount,
                network: d.chain,
                address: d.address,
                txId: d.txid,
                status: statusOf(
                  d.status,
                  ["DONE"],
                  ["FAIL", "INVALID", "BLOCKED"],
                  ["CANCEL"],
                ),
                raw: d.status,
              }),
            );
          if (data.length < 100) break;
          if (page === q.pages - 1) limit(kind);
        }
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "coinbase") {
    const c = new CoinbaseClient(
      {
        apiKey: env("COINBASE_APP_API_KEY"),
        apiSecret: env("COINBASE_APP_API_SECRET"),
      },
      options,
    );
    let accounts = q.coinbaseAccounts;
    if (!accounts.length) {
      accounts = [];
      let next: string | null | undefined;
      for (let page = 0; page < q.pages; page++) {
        const r = await c.getAccounts(next ? { paginationURL: next } : {});
        for (const a of r.data) accounts.push(a.id);
        next = r.pagination.next_uri;
        if (!next) break;
        if (page === q.pages - 1)
          warnings.push(
            "coinbase: more accounts exist; specify COINBASE_APP_ACCOUNT_ID to select accounts.",
          );
      }
    }
    for (const account_id of accounts) {
      let next: string | null | undefined;
      for (let page = 0; page < q.pages; page++) {
        const r = await c.getTransactions({
          account_id,
          ...(next ? { paginationURL: next } : {}),
        });
        let oldest = Infinity;
        for (const d of r.data) {
          const t = timestamp(d.created_at);
          if (t !== null) oldest = Math.min(oldest, t);
          if (
            ![
              "send",
              "receive",
              "tx",
              "fiat_deposit",
              "fiat_withdrawal",
            ].includes(d.type)
          )
            continue;
          const amount = Number(d.amount.amount);
          const kind: Kind =
            d.type === "fiat_deposit"
              ? "deposit"
              : d.type === "fiat_withdrawal" || amount < 0
                ? "withdrawal"
                : "deposit";
          transfers.push(
            transfer(exchange, kind, {
              id: account_id + ":" + d.id,
              time: d.created_at,
              asset: d.amount.currency,
              amount: d.amount.amount.replace(/^-/, ""),
              network: d.network?.network_name ?? d.network?.name,
              address: d.to?.address,
              txId: d.network?.hash,
              status: statusOf(
                d.status,
                ["completed"],
                ["failed"],
                ["canceled", "cancelled"],
              ),
              raw: d.status,
            }),
          );
        }
        next = r.pagination.next_uri;
        if (!next || oldest < q.start) break;
        if (page === q.pages - 1)
          warnings.push(
            "coinbase account " +
              account_id +
              ": page limit reached; increase --pages.",
          );
      }
    }
    return { transfers, warnings };
  }

  if (exchange === "kraken") {
    const c = new KrakenClient(
      { apiKey: env("KRAKEN_API_KEY"), apiSecret: env("KRAKEN_API_SECRET") },
      options,
    );
    for (const kind of kinds) {
      let cursor: string | true = true;
      for (let page = 0; page < q.pages; page++) {
        const params = {
          start: String(Math.floor(q.start / 1000)),
          end: String(Math.ceil(q.end / 1000)),
          cursor,
          limit: 100,
        };
        const r =
          kind === "deposit"
            ? await c.getDepositsStatus(params)
            : await c.getWithdrawalsStatus(params);
        if (r.error.length) throw new Error("Kraken: " + r.error.join(", "));
        const result: unknown = r.result;
        let data: unknown[] = [];
        let next: string | undefined;
        if (Array.isArray(result)) data = result;
        else if (isRecord(result)) {
          const list = result[kind === "deposit" ? "deposits" : "withdrawals"];
          if (!Array.isArray(list))
            throw new Error("Kraken returned an unexpected transfer response.");
          data = list;
          next = field(result, "cursor") || undefined;
        }
        for (const d of data) {
          if (!isRecord(d))
            throw new Error("Kraken returned an unexpected transfer record.");
          const rawAsset = field(d, "asset") ?? "";
          const aliases: Record<string, string> = {
            XXBT: "BTC",
            XBT: "BTC",
            XETH: "ETH",
            XXRP: "XRP",
            XLTC: "LTC",
            ZUSD: "USD",
            ZEUR: "EUR",
          };
          const raw = field(d, "status") ?? "";
          transfers.push(
            transfer(exchange, kind, {
              id: field(d, "refid"),
              time: field(d, "time"),
              asset: aliases[rawAsset] ?? rawAsset,
              amount: field(d, "amount") ?? "0",
              network: field(d, "network") ?? field(d, "method"),
              address: field(d, "info"),
              txId: field(d, "txid"),
              status: statusOf(raw, ["Success"], ["Failure"]),
              raw,
            }),
          );
        }
        if (!next || !data.length) break;
        if (next === cursor) {
          limit(kind);
          break;
        }
        cursor = next;
        if (page === q.pages - 1) limit(kind);
      }
    }
    return { transfers, warnings };
  }

  const c = new HtxClient(
    { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") },
    options,
  );
  for (const kind of kinds) {
    let from: string | undefined;
    for (let page = 0; page < q.pages; page++) {
      const r = await c.getDepositWithdrawHistory({
        type: kind === "deposit" ? "deposit" : "withdraw",
        size: "100",
        ...(from ? { from, direct: "next" as const } : {}),
      });
      if (r.status !== "ok")
        throw new Error("HTX rejected the " + kind + " history request.");
      for (const d of r.data)
        transfers.push(
          transfer(exchange, kind, {
            id: d.id,
            time: d["created-at"],
            asset: d.currency,
            amount: d.amount,
            network: d.chain,
            address: d.address,
            txId: d["tx-hash"],
            status: statusOf(
              d.state,
              kind === "deposit" ? ["safe", "confirmed"] : ["confirmed"],
              ["failed", "reject", "wallet-reject"],
              ["canceled", "cancelled"],
            ),
            raw: d.state,
          }),
        );
      const last = r.data[r.data.length - 1];
      if (r.data.length < 100 || !last || last["created-at"] < q.start) break;
      const next = String(last.id);
      if (next === from) {
        limit(kind);
        break;
      }
      from = next;
      if (page === q.pages - 1) limit(kind);
    }
  }
  return { transfers, warnings };
}

function isExchange(s: string): s is Exchange {
  return (exchanges as readonly string[]).includes(s);
}

// Add decimal amounts exactly, preserving small token quantities.
function decimal(s: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) {
    const n = Number(s);
    if (!Number.isFinite(n)) throw new Error("Invalid amount: " + s);
    return decimal(n.toFixed(18));
  }
  const fraction = m[3] ?? "";
  if (fraction.length > 18 && /[1-9]/.test(fraction.slice(18)))
    throw new Error("Amount has more than 18 decimal places: " + s);
  const n =
    BigInt(m[2]!) * 10n ** 18n + BigInt(fraction.slice(0, 18).padEnd(18, "0"));
  return m[1] ? -n : n;
}
function plain(n: bigint): string {
  const negative = n < 0n;
  const s = (negative ? -n : n).toString().padStart(19, "0");
  const fraction = s.slice(-18).replace(/0+$/, "");
  return (
    (negative ? "-" : "") + s.slice(0, -18) + (fraction ? "." + fraction : "")
  );
}

type Numeric = string | number | null | undefined;
interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
}
function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === "string" || typeof value === "number"
    ? num(value)
    : null;
}
function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}
function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function krakenAsset(asset: string): string {
  if (asset === "BTC") return "XBT";
  if (asset === "DOGE") return "XDG";
  return asset;
}

// One ticker request per exchange, whatever the number of requested assets.
async function requestTickers(
  exchange: Exchange,
  assets: string[],
): Promise<Map<string, RawTicker>> {
  const wanted = new Map<string, string>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case "hyperliquid":
        return asset;
      case "okx":
      case "kucoin":
        return asset + "-USDT";
      case "gateio":
        return asset + "_USDT";
      case "coinbase":
        return asset + "-USD";
      case "kraken":
        return krakenAsset(asset) + "/USD";
      case "htx":
        return asset.toLowerCase() + "usdt";
      default:
        return asset + "USDT";
    }
  };
  for (const asset of assets) wanted.set(symbolFor(asset), asset);

  const result = new Map<string, RawTicker>();
  const add = (symbol: string, raw: Omit<RawTicker, "symbol">) => {
    const asset = wanted.get(symbol);
    if (asset !== undefined) result.set(asset, { symbol, ...raw });
  };

  switch (exchange) {
    case "hyperliquid": {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient().getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          quoteVolume: c.dayNtlVlm,
        });
      });
      break;
    }
    case "binance": {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: "FULL",
      });
      for (const t of tickers) {
        if (!("priceChangePercent" in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case "bybit": {
      const params: GetTickersParamsV5<"spot"> = { category: "spot" };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case "okx": {
      const tickers = await new OkxClient().getTickers({ instType: "SPOT" });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case "bitget": {
      const res = await new BitgetPriceClient().getSpotTicker();
      check(res.code === "00000", res.msg);
      for (const t of res.data) {
        add(t.symbol, {
          price: t.lastPr,
          open: t.open,
          high: t.high24h,
          low: t.low24h,
          volume: t.baseVolume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case "kucoin": {
      const res = await new KucoinClient().getTickers();
      check(res.code === "200000", res.code);
      for (const t of res.data.ticker) {
        add(t.symbol, {
          price: t.last,
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case "gateio": {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case "coinbase": {
      const params: GetAdvTradePublicProductsRequest = {
        product_type: "SPOT",
        product_ids: [...wanted.keys()],
      };
      const res = await new CoinbasePriceClient().getPublicProducts(params);
      for (const t of res.products) {
        if (t.quote_currency_id !== "USD") continue;
        add(t.product_id, {
          price: t.price,
          change: t.price_percentage_change_24h,
          high: extraNumber(t, "high_24h"),
          low: extraNumber(t, "low_24h"),
          volume: t.volume_24h,
          quoteVolume: t.approximate_quote_24h_volume,
        });
      }
      break;
    }
    case "kraken": {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || !wanted.has(pair.wsname)) continue;
        const asset = wanted.get(pair.wsname);
        if (asset === undefined) continue;
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(asset, {
          symbol: key,
          price: t.c[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case "htx": {
      const client = new HtxClient();
      const res = await client.getTickers();
      check(res.status === "ok", res.status);
      const listed = res.data.filter((t) => wanted.has(t.symbol));
      await Promise.all(
        listed.map(async ({ symbol }) => {
          const detail = await client.get24hMarketSummary({ symbol });
          check(detail.status === "ok", detail.status);
          const t = detail.tick;
          if (!t) return;
          add(symbol, {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
          });
        }),
      );
      break;
    }
  }
  return result;
}

const SCALE = 10n ** 18n;
export type InvoiceStatus =
  | "awaiting"
  | "pending"
  | "partial"
  | "paid"
  | "overpaid"
  | "expired"
  | "cancelled";

export interface Quote {
  exchange: Exchange;
  asset: string;
  usd: string;
  symbol: string;
  price: string;
  priceQuote: string;
  amount: string;
}

export interface InvoiceInput {
  reference: string;
  usd: string;
  asset: string;
  exchange?: string;
  network?: string;
  address?: string;
  memo?: string;
  payer?: string;
  description?: string;
  minutes?: number;
}

export interface Invoice {
  id: string;
  reference: string;
  description: string | null;
  exchange: Exchange;
  account: string;
  asset: string;
  network: string;
  address: string;
  memo: string | null;
  payer: string | null;
  usd: string;
  price: string;
  priceQuote: string;
  amount: string;
  createdAt: string;
  expiresAt: string;
  payments: string[];
  status: InvoiceStatus;
  paidAt: string | null;
}

export interface PaymentEvent {
  id: string;
  type: string;
  createdAt: string;
  invoiceId: string;
  reference: string;
  exchange: Exchange;
  asset: string;
  amount: string;
  received: string;
  status: InvoiceStatus;
  deliveredAt: string | null;
}

export interface PaymentStore {
  version: 1;
  invoices: Invoice[];
  deposits: Record<string, Transfer>;
  events: PaymentEvent[];
}

const emptyStore = (): PaymentStore => ({
  version: 1,
  invoices: [],
  deposits: {},
  events: [],
});

function exchangeValue(value: string | undefined): Exchange {
  const e = (value ?? "hyperliquid").toLowerCase();
  if (!isExchange(e)) throw new Error("Unknown exchange: " + e + ".");
  return e;
}

function assetValue(value: string): string {
  const a = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(a))
    throw new Error("Use an asset ticker such as USDC, BTC or ETH.");
  return a;
}

function positive(value: string, name: string): bigint {
  if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(value))
    throw new Error(name + " must be a positive decimal number.");
  const n = decimal(value);
  if (n <= 0n) throw new Error(name + " must be greater than zero.");
  return n;
}

function requiredText(value: unknown, name: string, max = 200): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw new Error(
      name + " must contain between 1 and " + max + " characters.",
    );
  return value.trim();
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

function fixed(n: number): string {
  if (!Number.isFinite(n) || n <= 0) throw new Error("Invalid price.");
  return plain(decimal(n.toFixed(18)));
}

async function deadline<T>(work: Promise<T>, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Request timed out.")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function precision(price: string): number {
  const p = Number(price);
  if (p >= 10_000) return 8;
  if (p >= 1_000) return 7;
  if (p >= 100) return 6;
  if (p >= 10) return 5;
  return 4;
}

function amountFor(usd: string, price: string): string {
  const unit = 10n ** BigInt(18 - precision(price));
  const raw = ceilDiv(decimal(usd) * SCALE, decimal(price));
  return plain(ceilDiv(raw, unit) * unit);
}

export async function getQuote(
  exchange: Exchange,
  assetInput: string,
  usd: string,
): Promise<Quote> {
  positive(usd, "USD amount");
  const asset = assetValue(assetInput);
  if (asset === "USDC" || asset === "USDT") {
    return {
      exchange,
      asset,
      usd: plain(decimal(usd)),
      symbol: asset + "/USD",
      price: "1",
      priceQuote: "USD reference",
      amount: amountFor(usd, "1"),
    };
  }
  const tickers = await deadline(requestTickers(exchange, [asset]));
  const t = tickers.get(asset);
  const n = num(t?.price);
  if (!t || n === null || n <= 0)
    throw new Error(exchange + " returned no price for " + asset + ".");
  const rawPrice = String(t.price);
  const price = /^\d+(?:\.\d{1,18})?$/.test(rawPrice)
    ? plain(decimal(rawPrice))
    : fixed(n);
  if (decimal(price) <= 0n) throw new Error("Price is too small.");
  return {
    exchange,
    asset,
    usd: plain(decimal(usd)),
    symbol: t.symbol,
    price,
    priceQuote:
      exchange === "hyperliquid"
        ? "USDC"
        : exchange === "coinbase" || exchange === "kraken"
          ? "USD"
          : "USDT",
    amount: amountFor(usd, price),
  };
}

function accountBinding(exchange: Exchange): string {
  const value = env(credentials[exchange][0]!);
  const normal = exchange === "hyperliquid" ? value.toLowerCase() : value;
  return createHash("sha256")
    .update(exchange + ":" + normal)
    .digest("hex");
}

function sameAddress(a: string, b: string): boolean {
  if (/^0x[0-9a-f]+$/i.test(a) && /^0x[0-9a-f]+$/i.test(b))
    return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function credited(
  store: PaymentStore,
  invoice: Invoice,
): {
  received: bigint;
  pending: bigint;
} {
  let received = 0n;
  let pending = 0n;
  for (const key of invoice.payments) {
    const d = store.deposits[key];
    if (!d) continue;
    if (d.status === "completed") received += decimal(d.amount);
    else if (d.status === "pending") pending += decimal(d.amount);
  }
  return { received, pending };
}

export function invoiceView(store: PaymentStore, invoice: Invoice) {
  const { received, pending } = credited(store, invoice);
  const due = decimal(invoice.amount);
  const { account: _account, payments, ...rest } = invoice;
  return {
    ...rest,
    received: plain(received),
    pending: plain(pending),
    remaining: plain(due > received ? due - received : 0n),
    excess: plain(received > due ? received - due : 0n),
    transactions: payments.map((key) => {
      const d = store.deposits[key]!;
      return {
        key,
        time: d.time,
        amount: d.amount,
        txId: d.txId,
        status: d.status,
      };
    }),
  };
}

function addInvoice(
  store: PaymentStore,
  input: InvoiceInput,
  quote: Quote,
  account: string,
  now = Date.now(),
): Invoice {
  const reference = requiredText(input.reference, "reference");
  if (store.invoices.some((i) => i.reference === reference))
    throw new Error(
      "An invoice already exists for reference " + reference + ".",
    );
  const exchange = quote.exchange;
  const asset = quote.asset;
  const network =
    exchange === "hyperliquid"
      ? requiredText(input.network ?? "Hyperliquid", "network", 80)
      : requiredText(input.network, "network", 80);
  let address: string;
  if (exchange === "hyperliquid") {
    const user = requiredText(
      process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
      "HYPERLIQUID_ACCOUNT_ADDRESS",
    );
    if (!/^0x[a-fA-F0-9]{40}$/.test(user))
      throw new Error("Invalid HYPERLIQUID_ACCOUNT_ADDRESS.");
    if (input.address !== undefined && !sameAddress(input.address, user))
      throw new Error(
        "The Hyperliquid receiving address must match HYPERLIQUID_ACCOUNT_ADDRESS.",
      );
    if (network !== "Hyperliquid")
      throw new Error(
        "Hyperliquid invoices accept transfers within Hyperliquid. Use network Hyperliquid.",
      );
    address = user;
  } else {
    address = requiredText(input.address, "address", 200);
  }
  const minutes = input.minutes ?? 30;
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
    throw new Error("minutes must be an integer from 1 to 1440.");
  const payer =
    input.payer === undefined ? null : requiredText(input.payer, "payer");
  if (payer !== null) {
    if (exchange !== "hyperliquid" || network !== "Hyperliquid")
      throw new Error(
        "payer is supported only for internal Hyperliquid transfers.",
      );
    if (!/^0x[a-fA-F0-9]{40}$/.test(payer))
      throw new Error("payer must be a Hyperliquid wallet address.");
  }
  const unit = 10n ** BigInt(18 - precision(quote.price));
  const used = new Set(
    store.invoices
      .filter((i) => i.exchange === exchange && i.asset === asset)
      .map((i) => plain(decimal(i.amount))),
  );
  let amount: string | undefined;
  for (let i = 1; i <= 9999; i++) {
    const candidate = plain(decimal(quote.amount) + BigInt(i) * unit);
    if (!used.has(candidate)) {
      amount = candidate;
      break;
    }
  }
  if (!amount) throw new Error("No unique payment amount is available.");
  const invoice: Invoice = {
    id: randomUUID(),
    reference,
    description:
      input.description === undefined
        ? null
        : requiredText(input.description, "description", 300),
    exchange,
    account,
    asset,
    network,
    address,
    memo: input.memo === undefined ? null : requiredText(input.memo, "memo"),
    payer,
    usd: quote.usd,
    price: quote.price,
    priceQuote: quote.priceQuote,
    amount,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + minutes * 60_000).toISOString(),
    payments: [],
    status: "awaiting",
    paidAt: null,
  };
  store.invoices.push(invoice);
  return invoice;
}

export async function createInvoice(
  file: string,
  input: InvoiceInput,
): Promise<ReturnType<typeof invoiceView>> {
  const exchange = exchangeValue(input.exchange);
  for (const name of credentials[exchange]) env(name);
  const account = accountBinding(exchange);
  const reference = requiredText(input.reference, "reference");
  const quote = await getQuote(
    exchange,
    requiredText(input.asset, "asset", 20),
    input.usd,
  );
  return withStore(file, (store) => {
    if (store.invoices.some((i) => i.reference === reference))
      throw new Error(
        "An invoice already exists for reference " + reference + ".",
      );
    const invoice = addInvoice(store, input, quote, account);
    return invoiceView(store, invoice);
  });
}

function compatible(invoice: Invoice, d: Transfer): boolean {
  if (
    d.type !== "deposit" ||
    d.exchange !== invoice.exchange ||
    d.asset !== invoice.asset ||
    d.status === "failed" ||
    d.status === "cancelled"
  )
    return false;
  if (d.network && d.network.toLowerCase() !== invoice.network.toLowerCase())
    return false;
  if (invoice.exchange === "hyperliquid") {
    if (invoice.payer && (!d.address || !sameAddress(d.address, invoice.payer)))
      return false;
  } else if (
    invoice.exchange !== "kraken" &&
    d.address &&
    !sameAddress(d.address, invoice.address)
  ) {
    return false;
  }
  if (!d.time) return false;
  const start = Math.floor(Date.parse(invoice.createdAt) / 1000) * 1000;
  return Date.parse(d.time) >= start;
}

function findInvoice(store: PaymentStore, id: string): Invoice {
  const invoice = store.invoices.find((i) => i.id === id || i.reference === id);
  if (!invoice) throw new Error("Invoice not found: " + id + ".");
  return invoice;
}

function settled(status: InvoiceStatus): boolean {
  return status === "paid" || status === "overpaid";
}

function recalculate(store: PaymentStore, now = Date.now()): void {
  for (const invoice of store.invoices) {
    if (invoice.status === "cancelled") continue;
    const { received, pending } = credited(store, invoice);
    const due = decimal(invoice.amount);
    let status: InvoiceStatus;
    if (received > due) status = "overpaid";
    else if (received === due) status = "paid";
    else if (now > Date.parse(invoice.expiresAt)) status = "expired";
    else if (pending > 0n) status = "pending";
    else if (received > 0n) status = "partial";
    else status = "awaiting";
    if (status === invoice.status) continue;
    invoice.status = status;
    invoice.paidAt = settled(status) ? new Date(now).toISOString() : null;
    recordEvent(store, invoice, now);
  }
}

function recordEvent(store: PaymentStore, invoice: Invoice, now: number): void {
  if (!process.env.PAYMENT_WEBHOOK_URL) return;
  store.events.push({
    id: randomUUID(),
    type: "invoice." + invoice.status,
    createdAt: new Date(now).toISOString(),
    invoiceId: invoice.id,
    reference: invoice.reference,
    exchange: invoice.exchange,
    asset: invoice.asset,
    amount: invoice.amount,
    received: plain(credited(store, invoice).received),
    status: invoice.status,
    deliveredAt: null,
  });
}

function assigned(store: PaymentStore): Map<string, string> {
  const result = new Map<string, string>();
  for (const i of store.invoices)
    for (const key of i.payments) result.set(key, i.id);
  return result;
}

export function reconcile(
  store: PaymentStore,
  deposits: Transfer[],
  now = Date.now(),
): void {
  for (const d of deposits) {
    if (d.type !== "deposit") continue;
    const amount = decimal(d.amount);
    if (amount <= 0n) continue;
    if (
      store.invoices.some(
        (i) =>
          i.exchange === d.exchange &&
          i.asset === d.asset &&
          (!d.time ||
            Date.parse(d.time) >=
              Math.floor(Date.parse(i.createdAt) / 1000) * 1000),
      )
    )
      store.deposits[d.key] = d;
  }
  const used = assigned(store);
  const ordered = Object.values(store.deposits).sort((a, b) =>
    (a.time ?? "").localeCompare(b.time ?? ""),
  );
  for (const d of ordered) {
    if (used.has(d.key) || !d.time) continue;
    const invoice = store.invoices.find(
      (i) =>
        i.status !== "cancelled" &&
        !settled(i.status) &&
        compatible(i, d) &&
        Date.parse(d.time!) <= Date.parse(i.expiresAt) &&
        decimal(d.amount) === decimal(i.amount),
    );
    if (invoice) {
      invoice.payments.push(d.key);
      used.set(d.key, invoice.id);
    }
  }
  recalculate(store, now);
}

export function assignDeposit(
  store: PaymentStore,
  id: string,
  key: string,
  allowLate = false,
  now = Date.now(),
): void {
  const invoice = findInvoice(store, id);
  const d = store.deposits[key];
  if (!d) throw new Error("Deposit not found. Run check first.");
  if (invoice.status === "cancelled")
    throw new Error("Cannot assign a deposit to a cancelled invoice.");
  if (assigned(store).has(key))
    throw new Error("This deposit is already assigned to an invoice.");
  if (!compatible(invoice, d))
    throw new Error(
      "The deposit does not match the invoice exchange, asset, network, address or creation time.",
    );
  if (Date.parse(d.time!) > Date.parse(invoice.expiresAt) && !allowLate)
    throw new Error(
      "The deposit arrived after expiry. Use --allow-late to assign it.",
    );
  invoice.payments.push(key);
  recalculate(store, now);
}

function unmatched(store: PaymentStore): Row[] {
  const used = assigned(store);
  return Object.values(store.deposits)
    .filter((d) => !used.has(d.key))
    .map((d) => {
      const late = store.invoices.find(
        (i) =>
          compatible(i, d) &&
          d.time !== null &&
          Date.parse(d.time) > Date.parse(i.expiresAt) &&
          decimal(d.amount) === decimal(i.amount),
      );
      return {
        deposit: d.key,
        exchange: d.exchange,
        time: d.time,
        asset: d.asset,
        amount: d.amount,
        network: d.network,
        status: d.status,
        lateInvoice: late?.reference ?? null,
      };
    });
}

async function loadStore(file: string): Promise<PaymentStore> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (
      !isRecord(value) ||
      value.version !== 1 ||
      !Array.isArray(value.invoices) ||
      !isRecord(value.deposits) ||
      !Array.isArray(value.events)
    )
      throw new Error("Invalid payment store: " + file);
    return value as unknown as PaymentStore;
  } catch (e) {
    if (isRecordError(e) && e.code === "ENOENT") return emptyStore();
    throw e;
  }
}
function isRecordError(e: unknown): e is NodeJS.ErrnoException {
  return e instanceof Error;
}

export async function withStore<T>(
  file: string,
  action: (store: PaymentStore) => Promise<T> | T,
): Promise<T> {
  await mkdir(dirname(resolve(file)), { recursive: true, mode: 0o700 });
  const lock = file + ".lock";
  let acquired = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const handle = await open(lock, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      acquired = true;
      break;
    } catch (e) {
      if (!isRecordError(e) || e.code !== "EEXIST") throw e;
      await sleep(250);
    }
  }
  if (!acquired)
    throw new Error(
      "Payment store is locked: " +
        lock +
        ". If no process is using it, remove this lock file.",
    );
  try {
    const store = await loadStore(file);
    const result = await action(store);
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temp, JSON.stringify(store, null, 2) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temp, file);
    } catch (e) {
      await unlink(temp).catch(() => undefined);
      throw e;
    }
    return result;
  } finally {
    await unlink(lock);
  }
}

export async function checkPayments(
  file: string,
  selected?: Exchange,
  pages = 5,
): Promise<{ invoices: ReturnType<typeof invoiceView>[]; errors: string[] }> {
  return withStore(file, async (store) => {
    const now = Date.now();
    const errors: string[] = [];
    for (const exchange of exchanges) {
      if (selected && exchange !== selected) continue;
      const invoices = store.invoices.filter(
        (i) =>
          i.exchange === exchange &&
          i.status !== "cancelled" &&
          (!settled(i.status) ||
            i.payments.some(
              (key) => store.deposits[key]?.status === "pending",
            )) &&
          (i.status !== "expired" || now - Date.parse(i.expiresAt) <= 7 * DAY),
      );
      if (!invoices.length) continue;
      try {
        const binding = accountBinding(exchange);
        if (invoices.some((i) => i.account !== binding))
          throw new Error(
            "The configured account differs from the account used to create these invoices.",
          );
        const start =
          Math.floor(
            Math.min(...invoices.map((i) => Date.parse(i.createdAt))) / 1000,
          ) * 1000;
        if (now - start > 365 * DAY)
          throw new Error(
            "An unsettled invoice is older than 365 days. Cancel it or use a new payment store.",
          );
        const result = await fetchExchange(exchange, {
          start,
          end: now,
          pages,
          coinbaseAccounts: (process.env.COINBASE_APP_ACCOUNT_ID ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        });
        if (result.warnings.length) throw new Error(result.warnings.join(" "));
        // Work on a copy so a malformed deposit cannot leave partial changes.
        const copy = structuredClone(store);
        reconcile(copy, result.transfers, Date.now());
        Object.assign(store, copy);
      } catch (e) {
        errors.push(exchange + ": " + errorText(e));
      }
    }
    // Do not expire invoices when an exchange could not be checked.
    const failed = new Set(errors.map((e) => e.split(":")[0]));
    const held = store.invoices.filter(
      (i) => failed.has(i.exchange) && !settled(i.status),
    );
    const heldStates = held.map((i) => ({ i, status: i.status }));
    const eventCount = store.events.length;
    recalculate(store, Date.now());
    if (held.length) {
      const ids = new Set(held.map((i) => i.id));
      const added = store.events.splice(eventCount);
      store.events.push(...added.filter((e) => !ids.has(e.invoiceId)));
      for (const h of heldStates) {
        h.i.status = h.status;
        h.i.paidAt = null;
      }
    }
    return {
      invoices: store.invoices
        .filter((i) => !selected || i.exchange === selected)
        .map((i) => invoiceView(store, i)),
      errors,
    };
  });
}

export function signWebhook(
  secret: string,
  timestampValue: string,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(timestampValue + "." + body)
    .digest("hex");
}

export function verifyWebhook(
  secret: string,
  timestampValue: string,
  body: string,
  signature: string,
  now = Date.now(),
): boolean {
  if (!/^\d+$/.test(timestampValue) || !/^[a-f0-9]{64}$/.test(signature))
    return false;
  if (Math.abs(now - Number(timestampValue) * 1000) > 5 * 60_000) return false;
  return timingSafeEqual(
    Buffer.from(signWebhook(secret, timestampValue, body), "hex"),
    Buffer.from(signature, "hex"),
  );
}

function webhookConfig(): { url: string; secret: string } | null {
  if (!process.env.PAYMENT_WEBHOOK_URL) return null;
  const url = new URL(process.env.PAYMENT_WEBHOOK_URL);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("PAYMENT_WEBHOOK_URL must use HTTPS or HTTP.");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && !local)
    throw new Error("Use HTTPS for a remote payment webhook.");
  const secret = env("PAYMENT_WEBHOOK_SECRET");
  if (secret.length < 24)
    throw new Error(
      "PAYMENT_WEBHOOK_SECRET must contain at least 24 characters.",
    );
  return { url: url.toString(), secret };
}

export async function deliverWebhooks(file: string): Promise<string[]> {
  const config = webhookConfig();
  if (!config) return [];
  return withStore(file, async (store) => {
    const errors: string[] = [];
    for (const event of store.events.filter((e) => !e.deliveredAt)) {
      const { deliveredAt: _deliveredAt, ...payload } = event;
      const body = JSON.stringify(payload);
      const ts = String(Math.floor(Date.now() / 1000));
      try {
        const response = await fetch(config.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-payment-timestamp": ts,
            "x-payment-signature": signWebhook(config.secret, ts, body),
          },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        await response.arrayBuffer();
        if (!response.ok) throw new Error("HTTP " + response.status);
        event.deliveredAt = new Date().toISOString();
      } catch (e) {
        errors.push("Webhook " + event.id + ": " + errorText(e));
        break;
      }
    }
    return errors;
  });
}

function rows(store: PaymentStore): Row[] {
  return store.invoices.map((i) => {
    const v = invoiceView(store, i);
    return {
      reference: i.reference,
      id: i.id,
      exchange: i.exchange,
      asset: i.asset,
      network: i.network,
      usd: i.usd,
      amount: i.amount,
      received: v.received,
      pending: v.pending,
      remaining: v.remaining,
      status: i.status,
      createdAt: i.createdAt,
      expiresAt: i.expiresAt,
    };
  });
}

function cancelInvoice(store: PaymentStore, id: string) {
  const invoice = findInvoice(store, id);
  if (settled(invoice.status))
    throw new Error("A paid invoice cannot be cancelled.");
  if (invoice.payments.length)
    throw new Error(
      "This invoice has assigned deposits. Review it before taking further action.",
    );
  if (invoice.status !== "cancelled") {
    invoice.status = "cancelled";
    recordEvent(store, invoice, Date.now());
  }
  return invoiceView(store, invoice);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > 16_384) throw new HttpError(413, "Request body is too large.");
    chunks.push(b);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isRecord(value)) throw new Error("Expected an object.");
    return value;
  } catch {
    throw new HttpError(400, "Send a JSON object.");
  }
}

function parseInvoice(value: Record<string, unknown>): InvoiceInput {
  const allowed = [
    "reference",
    "usd",
    "asset",
    "exchange",
    "network",
    "address",
    "memo",
    "payer",
    "description",
    "minutes",
  ];
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new HttpError(400, "Unknown field: " + key);
  const opt = (name: string): string | undefined => {
    const v = value[name];
    if (v === undefined) return undefined;
    return requiredText(v, name, name === "description" ? 300 : 200);
  };
  const input: InvoiceInput = {
    reference: requiredText(value.reference, "reference"),
    usd: requiredText(value.usd, "usd"),
    asset: assetValue(requiredText(value.asset, "asset", 20)),
  };
  for (const name of [
    "exchange",
    "network",
    "address",
    "memo",
    "payer",
    "description",
  ] as const) {
    const v = opt(name);
    if (v !== undefined) input[name] = v;
  }
  if (value.minutes !== undefined) {
    if (typeof value.minutes !== "number")
      throw new HttpError(400, "minutes must be a number.");
    input.minutes = value.minutes;
  }
  return input;
}

function authorised(req: IncomingMessage, token: string): boolean {
  const supplied = req.headers.authorization ?? "";
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(supplied), hash("Bearer " + token));
}

export async function startServer(file: string, port = 8787) {
  const token = env("PAYMENTS_API_TOKEN");
  if (token.length < 24)
    throw new Error("PAYMENTS_API_TOKEN must contain at least 24 characters.");
  webhookConfig();

  const send = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify(data, null, 2));
  };

  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    );
    try {
      const address = server.address();
      const actualPort =
        address && typeof address === "object" ? address.port : port;
      const host = req.headers.host;
      if (
        host !== "127.0.0.1:" + actualPort &&
        host !== "localhost:" + actualPort
      )
        throw new HttpError(403, "Unexpected host.");
      const url = new URL(req.url ?? "/", "http://" + host);
      const path = url.pathname;

      const checkout = /^\/(pay|api\/checkout)\/([a-f0-9-]{36})$/.exec(path);
      if (req.method === "GET" && checkout) {
        const store = await loadStore(file);
        const invoice = store.invoices.find((i) => i.id === checkout[2]);
        if (!invoice) throw new HttpError(404, "Invoice not found.");
        const v = invoiceView(store, invoice);
        const status =
          !settled(v.status) &&
          v.status !== "cancelled" &&
          Date.now() > Date.parse(v.expiresAt)
            ? "expired"
            : v.status;
        const publicView = {
          id: v.id,
          description: v.description,
          exchange: v.exchange,
          asset: v.asset,
          network: v.network,
          address: v.address,
          memo: v.memo,
          payer: v.payer,
          usd: v.usd,
          amount: v.amount,
          received: v.received,
          pending: v.pending,
          remaining: v.remaining,
          status,
          expiresAt: v.expiresAt,
        };
        if (checkout[1] === "api/checkout") {
          send(res, 200, publicView);
          return;
        }
        const openForPayment =
          status === "awaiting" || status === "pending" || status === "partial";
        const details: [string, unknown][] = [
          ["Invoice value", "$" + v.usd],
          ["Status", status],
          ["Received", v.received + " " + v.asset],
          ["Expires (UTC)", v.expiresAt],
        ];
        if (openForPayment) {
          details.push(
            ["Amount for this invoice", v.amount + " " + v.asset],
            ["Network", v.network],
            ["Receiving address", v.address],
          );
          if (v.memo) details.push(["Required memo or tag", v.memo]);
          if (v.payer) details.push(["Send from wallet", v.payer]);
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><title>Crypto payment</title><style>body{font:17px system-ui;max-width:640px;margin:40px auto;padding:0 20px;line-height:1.5}dt{font-weight:600;margin-top:14px}dd{margin:0;overflow-wrap:anywhere}</style><h1>Crypto payment</h1>' +
            (v.description ? "<p>" + escapeHtml(v.description) + "</p>" : "") +
            "<dl>" +
            details
              .map(
                ([k, val]) =>
                  "<dt>" +
                  escapeHtml(k) +
                  "</dt><dd>" +
                  escapeHtml(val) +
                  "</dd>",
              )
              .join("") +
            "</dl>" +
            (openForPayment
              ? "<p>Send the exact amount using the network shown above. The invoice changes to paid when the merchant receives the full amount and the exchange marks the deposit as completed.</p>"
              : "") +
            "</html>",
        );
        return;
      }

      if (!authorised(req, token)) throw new HttpError(401, "Unauthorised.");
      if (req.method === "GET" && path === "/invoices") {
        const store = await loadStore(file);
        send(
          res,
          200,
          store.invoices.map((i) => invoiceView(store, i)),
        );
        return;
      }
      if (req.method === "POST" && path === "/invoices") {
        const input = parseInvoice(await readBody(req));
        const invoice = await createInvoice(file, input);
        send(res, 201, {
          ...invoice,
          checkoutUrl: "http://" + host + "/pay/" + invoice.id,
        });
        return;
      }
      if (req.method === "GET" && path === "/quotes") {
        const exchange = exchangeValue(
          url.searchParams.get("exchange") ?? undefined,
        );
        send(
          res,
          200,
          await getQuote(
            exchange,
            url.searchParams.get("asset") ?? "USDC",
            url.searchParams.get("usd") ?? "10",
          ),
        );
        return;
      }
      if (req.method === "POST" && path === "/check") {
        const selected = url.searchParams.get("exchange");
        const result = await checkPayments(
          file,
          selected ? exchangeValue(selected) : undefined,
        );
        const webhookErrors = await deliverWebhooks(file);
        send(res, result.errors.length || webhookErrors.length ? 502 : 200, {
          ...result,
          webhookErrors,
        });
        return;
      }
      const cancel = /^\/invoices\/([a-f0-9-]{36})\/cancel$/.exec(path);
      if (req.method === "POST" && cancel) {
        const result = await withStore(file, (store) =>
          cancelInvoice(store, cancel[1]!),
        );
        const webhookErrors = await deliverWebhooks(file);
        send(res, 200, { invoice: result, webhookErrors });
        return;
      }
      throw new HttpError(404, "Not found.");
    } catch (e) {
      if (!res.headersSent)
        send(res, e instanceof HttpError ? e.status : 400, {
          error: errorText(e),
        });
      else res.end();
    }
  });
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      done();
    });
  });
  return server;
}

function print(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function demo(): Row[] {
  const store = emptyStore();
  const previous = process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
  const previousWebhook = process.env.PAYMENT_WEBHOOK_URL;
  delete process.env.PAYMENT_WEBHOOK_URL;
  process.env.HYPERLIQUID_ACCOUNT_ADDRESS =
    "0x1111111111111111111111111111111111111111";
  try {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const names = ["exact", "partial", "pending", "late", "unpaid"];
    const invoices = names.map((name) =>
      addInvoice(
        store,
        { reference: "demo-" + name, usd: "25", asset: "USDC", minutes: 30 },
        {
          exchange: "hyperliquid",
          asset: "USDC",
          usd: "25",
          symbol: "USDC/USD",
          price: "1",
          priceQuote: "USD reference",
          amount: "25",
        },
        "demo",
        now,
      ),
    );
    const deposits = invoices.slice(0, 4).map((i, index) =>
      transfer("hyperliquid", "deposit", {
        id: "demo-" + index,
        time: names[index] === "late" ? now + 31 * 60_000 : now + 5 * 60_000,
        asset: "USDC",
        amount: names[index] === "partial" ? "10" : i.amount,
        network: "Hyperliquid",
        txId: "demo-transaction-" + index,
        status: names[index] === "pending" ? "pending" : "completed",
        raw: names[index] === "pending" ? "pending" : "completed",
      }),
    );
    reconcile(store, deposits, now + 10 * 60_000);
    assignDeposit(
      store,
      invoices[1]!.id,
      deposits[1]!.key,
      false,
      now + 10 * 60_000,
    );
    const result = rows(store);
    reconcile(store, [], now + 32 * 60_000);
    return result.map((r, index) => ({
      reference: r.reference!,
      amount: r.amount!,
      receivedAfter10Minutes: r.received!,
      statusAfter10Minutes: r.status!,
      statusAfter32Minutes: store.invoices[index]!.status,
    }));
  } finally {
    if (previous === undefined) delete process.env.HYPERLIQUID_ACCOUNT_ADDRESS;
    else process.env.HYPERLIQUID_ACCOUNT_ADDRESS = previous;
    if (previousWebhook !== undefined)
      process.env.PAYMENT_WEBHOOK_URL = previousWebhook;
  }
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      store: { type: "string", default: "payments/invoices.json" },
      exchange: { type: "string" },
      asset: { type: "string" },
      usd: { type: "string" },
      reference: { type: "string" },
      network: { type: "string" },
      address: { type: "string" },
      memo: { type: "string" },
      payer: { type: "string" },
      description: { type: "string" },
      minutes: { type: "string" },
      id: { type: "string" },
      deposit: { type: "string" },
      "allow-late": { type: "boolean", default: false },
      pages: { type: "string" },
      format: { type: "string", default: "table" },
      out: { type: "string" },
      port: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
    },
  });
  const command = positionals[0] ?? "help";
  if (positionals.length > 1)
    throw new Error("Unexpected argument: " + positionals[1]);
  const file = resolve(v.store);
  const pages = integer(v.pages, "pages", 5, 1);
  const output = async (data: Row[], fallback = "table") => {
    const format =
      v.format === "table" && command === "export" && v.out
        ? v.out.endsWith(".csv")
          ? "csv"
          : v.out.endsWith(".json")
            ? "json"
            : fallback
        : v.format === "table"
          ? fallback
          : v.format;
    const content = render(data, format);
    if (v.out) {
      await mkdir(dirname(resolve(v.out)), { recursive: true, mode: 0o700 });
      await writeFile(v.out, content, { mode: 0o600, flag: "wx" });
      console.log("Saved " + v.out);
    } else process.stdout.write(content);
  };
  const deliver = async () => {
    const errors = await deliverWebhooks(file);
    for (const e of errors) console.error(e);
    if (errors.length) process.exitCode = 1;
  };

  if (command === "config") {
    await output(
      exchanges.map((exchange) => ({
        exchange,
        variables: credentials[exchange].join(", "),
        configured: credentials[exchange].every((name) =>
          Boolean(process.env[name]),
        ),
      })),
    );
  } else if (command === "demo") {
    await output(demo());
  } else if (command === "quote") {
    const selected =
      v.exchange && v.exchange !== "all"
        ? [exchangeValue(v.exchange)]
        : [...exchanges];
    const asset = assetValue(v.asset ?? "BTC");
    const usd = v.usd ?? "25";
    positive(usd, "USD amount");
    const result = await Promise.all(
      selected.map(async (exchange): Promise<Row> => {
        try {
          const q = await getQuote(exchange, asset, usd);
          return {
            exchange,
            asset: q.asset,
            usd: q.usd,
            price: q.price,
            priceQuote: q.priceQuote,
            amount: q.amount,
            error: null,
          };
        } catch (e) {
          return {
            exchange,
            asset,
            usd,
            price: null,
            priceQuote: null,
            amount: null,
            error: errorText(e),
          };
        }
      }),
    );
    await output(result);
    if (result.every((r) => r.error)) process.exitCode = 1;
  } else if (command === "create") {
    webhookConfig();
    const input: InvoiceInput = {
      reference: requiredText(v.reference, "--reference"),
      usd: requiredText(v.usd, "--usd"),
      asset: assetValue(v.asset ?? "USDC"),
      exchange: exchangeValue(v.exchange),
    };
    for (const name of [
      "network",
      "address",
      "memo",
      "payer",
      "description",
    ] as const) {
      if (v[name] !== undefined) input[name] = v[name];
    }
    if (v.minutes !== undefined)
      input.minutes = integer(v.minutes, "minutes", 30, 1);
    print(await createInvoice(file, input));
  } else if (command === "list" || command === "export") {
    const store = await loadStore(file);
    const exchange = v.exchange ? exchangeValue(v.exchange) : undefined;
    const data = rows(store).filter(
      (r) => !exchange || r.exchange === exchange,
    );
    await output(data, command === "export" ? "csv" : "table");
  } else if (command === "show") {
    const store = await loadStore(file);
    print(invoiceView(store, findInvoice(store, requiredText(v.id, "--id"))));
  } else if (command === "unmatched") {
    await output(unmatched(await loadStore(file)));
  } else if (command === "check" || command === "watch") {
    webhookConfig();
    const samples =
      command === "watch" ? integer(v.samples, "samples", 20, 1) : 1;
    const every = integer(v.every, "every", 60, 30);
    for (let n = 0; n < samples; n++) {
      const result = await checkPayments(
        file,
        v.exchange ? exchangeValue(v.exchange) : undefined,
        pages,
      );
      await output(
        rows(await loadStore(file)).filter(
          (r) => !v.exchange || r.exchange === exchangeValue(v.exchange),
        ),
      );
      for (const e of result.errors) {
        console.error(e);
        process.exitCode = 1;
      }
      await deliver();
      if (n + 1 < samples) await sleep(every * 1000);
    }
  } else if (command === "assign") {
    webhookConfig();
    print(
      await withStore(file, (store) => {
        const id = requiredText(v.id, "--id");
        assignDeposit(
          store,
          id,
          requiredText(v.deposit, "--deposit"),
          v["allow-late"],
        );
        return invoiceView(store, findInvoice(store, id));
      }),
    );
    await deliver();
  } else if (command === "cancel") {
    webhookConfig();
    print(
      await withStore(file, (store) =>
        cancelInvoice(store, requiredText(v.id, "--id")),
      ),
    );
    await deliver();
  } else if (command === "notify") {
    if (!webhookConfig()) throw new Error("Set PAYMENT_WEBHOOK_URL.");
    await deliver();
    console.log(
      (await loadStore(file)).events.filter((e) => !e.deliveredAt).length +
        " webhook events remain undelivered.",
    );
  } else if (command === "serve") {
    const port = integer(v.port, "port", 8787, 1);
    if (port > 65535) throw new Error("--port must be at most 65535.");
    const server = await startServer(file, port);
    console.log("Payment server listening on http://127.0.0.1:" + port);
    if (v.every !== undefined) {
      const every = integer(v.every, "every", 60, 30);
      let running = false;
      const timer = setInterval(() => {
        if (running) return;
        running = true;
        void (async () => {
          try {
            const result = await checkPayments(file, undefined, pages);
            for (const e of result.errors) console.error(e);
            await deliver();
          } catch (e) {
            console.error(errorText(e));
          } finally {
            running = false;
          }
        })();
      }, every * 1000);
      server.on("close", () => clearInterval(timer));
    }
    const stop = () => server.close();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } else {
    console.log(
      "Usage: node crypto-payment-api.mts <config|demo|quote|create|list|show|check|watch|unmatched|assign|cancel|export|notify|serve> [options]",
    );
    if (command !== "help") process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e: unknown) => {
    console.error(errorText(e));
    process.exitCode = 1;
  });
}

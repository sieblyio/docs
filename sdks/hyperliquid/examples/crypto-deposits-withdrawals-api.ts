import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type UserNonFundingLedgerUpdate,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV3 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAppClient as CoinbaseClient } from "coinbase-api";
import { SpotClient as KrakenClient } from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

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
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function need(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "")
    throw new Error("Missing --" + name + ".");
  return value.trim();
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
  const kinds: Kind[] = ["deposit", "withdrawal"];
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
            "coinbase: more accounts exist; specify --coinbaseAccount to select accounts.",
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

function sortTransfers(rows: Transfer[]): Transfer[] {
  return [...rows].sort((a, b) => (b.time ?? "").localeCompare(a.time ?? ""));
}

function unique(rows: Transfer[]): Transfer[] {
  return sortTransfers([...new Map(rows.map((r) => [r.key, r])).values()]);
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

function summary(rows: Transfer[], group: string): Row[] {
  if (!["asset", "exchange", "day"].includes(group))
    throw new Error("--group must be asset, exchange or day.");
  const groups = new Map<
    string,
    {
      group: string;
      asset: string;
      deposits: bigint;
      withdrawals: bigint;
      completed: number;
      pending: number;
      other: number;
    }
  >();
  for (const r of rows) {
    const name =
      group === "exchange"
        ? r.exchange
        : group === "day"
          ? r.time?.slice(0, 10) ?? "unknown"
          : "all";
    const key = JSON.stringify([name, r.asset]);
    let g = groups.get(key);
    if (!g) {
      g = {
        group: name,
        asset: r.asset,
        deposits: 0n,
        withdrawals: 0n,
        completed: 0,
        pending: 0,
        other: 0,
      };
      groups.set(key, g);
    }
    if (r.status === "completed") {
      if (r.type === "deposit") g.deposits += decimal(r.amount);
      else g.withdrawals += decimal(r.amount);
      g.completed++;
    } else if (r.status === "pending") g.pending++;
    else g.other++;
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.group.localeCompare(b.group) || a.asset.localeCompare(b.asset),
    )
    .map((g) => ({
      group: g.group,
      asset: g.asset,
      completedDeposits: plain(g.deposits),
      completedWithdrawals: plain(g.withdrawals),
      netInflow: plain(g.deposits - g.withdrawals),
      completed: g.completed,
      pending: g.pending,
      failedOrCancelled: g.other,
    }));
}

function txKey(id: string): string {
  const base = id.split(":")[0] ?? id;
  return /^0x/i.test(base) ? base.toLowerCase() : base;
}

function matchTransfers(rows: Transfer[]): Row[] {
  const deposits = new Map<string, Transfer[]>();
  for (const r of rows) {
    if (r.type !== "deposit" || !r.txId) continue;
    const key = r.asset + ":" + txKey(r.txId);
    const list = deposits.get(key) ?? [];
    list.push(r);
    deposits.set(key, list);
  }
  const result: Row[] = [];
  const used = new Set<string>();
  for (const w of rows) {
    if (w.type !== "withdrawal") continue;
    const candidates = w.txId
      ? (deposits.get(w.asset + ":" + txKey(w.txId)) ?? []).filter(
          (d) => d.exchange !== w.exchange,
        )
      : [];
    if (!candidates.length) {
      result.push({
        match: "unmatched withdrawal",
        from: w.exchange,
        to: null,
        asset: w.asset,
        withdrawn: w.amount,
        deposited: null,
        difference: null,
        txId: w.txId,
        withdrawalStatus: w.status,
        depositStatus: null,
      });
      continue;
    }
    for (const d of candidates) {
      used.add(d.key);
      result.push({
        match: candidates.length === 1 ? "matched" : "multiple matches",
        from: w.exchange,
        to: d.exchange,
        asset: w.asset,
        withdrawn: w.amount,
        deposited: d.amount,
        difference: plain(decimal(w.amount) - decimal(d.amount)),
        txId: w.txId,
        withdrawalStatus: w.status,
        depositStatus: d.status,
      });
    }
  }
  for (const d of rows)
    if (d.type === "deposit" && !used.has(d.key))
      result.push({
        match: "unmatched deposit",
        from: null,
        to: d.exchange,
        asset: d.asset,
        withdrawn: null,
        deposited: d.amount,
        difference: null,
        txId: d.txId,
        withdrawalStatus: null,
        depositStatus: d.status,
      });
  return result;
}

async function readSaved(path: string): Promise<Transfer[]> {
  const data: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(data))
    throw new Error("Expected a JSON history export created by this program.");
  const rows: Transfer[] = [];
  for (const item of data) {
    if (
      !isRecord(item) ||
      typeof item.key !== "string" ||
      typeof item.exchange !== "string" ||
      !isExchange(item.exchange) ||
      (item.type !== "deposit" && item.type !== "withdrawal") ||
      typeof item.asset !== "string" ||
      typeof item.amount !== "string" ||
      !["completed", "pending", "failed", "cancelled"].includes(
        String(item.status),
      ) ||
      !(item.time === null || typeof item.time === "string")
    )
      throw new Error("Invalid transfer in " + path + ".");
    rows.push({
      key: item.key,
      exchange: item.exchange,
      type: item.type,
      time: item.time,
      asset: item.asset,
      amount: item.amount,
      network: field(item, "network"),
      address: field(item, "address"),
      txId: field(item, "txId"),
      status: statusOf(
        String(item.status),
        ["completed"],
        ["failed"],
        ["cancelled"],
      ),
      exchangeStatus: field(item, "exchangeStatus") ?? "",
    });
  }
  return rows;
}

function dateInput(value: string, name: string): number {
  const n = Date.parse(value);
  if (!Number.isFinite(n))
    throw new Error("--" + name + " must be an ISO date or timestamp.");
  return n;
}

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchange: { type: "string" },
      type: { type: "string" },
      asset: { type: "string" },
      status: { type: "string" },
      tx: { type: "string" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      pages: { type: "string" },
      coinbaseAccount: { type: "string" },
      group: { type: "string" },
      input: { type: "string" },
      archive: { type: "string" },
      hideAddresses: { type: "boolean" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  const usage =
    "Usage: node crypto-deposits-withdrawals-api.mts <config|history|summary|match|archive|watch|serve> [options]";
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const format =
    v.format ??
    (v.out
      ? extname(v.out) === ".csv"
        ? "csv"
        : extname(v.out) === ".jsonl"
          ? "jsonl"
          : "json"
      : "table");
  render([], format);

  if (command === "config") {
    const configured = exchanges.map((exchange) => ({
      exchange,
      configured: credentials[exchange].every((name) =>
        Boolean(process.env[name]),
      ),
      environmentVariables: credentials[exchange].join(", "),
    }));
    process.stdout.write(render(configured, format));
    return;
  }

  const selected: Exchange[] = [];
  if (v.exchange) {
    for (const raw of v.exchange.split(",")) {
      const name = raw.trim().toLowerCase();
      if (!isExchange(name)) throw new Error("Unknown exchange: " + name);
      if (!selected.includes(name)) selected.push(name);
    }
  } else {
    selected.push(
      ...exchanges.filter((e) =>
        credentials[e].every((name) => Boolean(process.env[name])),
      ),
    );
  }
  if (!selected.length && !v.input)
    throw new Error(
      "Configure at least one exchange. Run config to see the required environment variables.",
    );

  if (v.type && v.type !== "deposit" && v.type !== "withdrawal")
    throw new Error("--type must be deposit or withdrawal.");
  if (
    v.status &&
    !["completed", "pending", "failed", "cancelled"].includes(v.status)
  )
    throw new Error(
      "--status must be completed, pending, failed or cancelled.",
    );
  const days = integer(v.days, "days", 30, 1);
  if (days > 365) throw new Error("--days must be at most 365.");
  const pages = integer(v.pages, "pages", 5, 1);
  if (pages > 100) throw new Error("--pages must be at most 100.");
  const fixedEnd = v.to ? dateInput(v.to, "to") : undefined;
  const fixedStart = v.from ? dateInput(v.from, "from") : undefined;
  if ((fixedStart ?? 0) > (fixedEnd ?? Date.now()))
    throw new Error("--from must be before --to.");
  if (
    fixedStart !== undefined &&
    (fixedEnd ?? Date.now()) - fixedStart > 365 * DAY
  )
    throw new Error("The date range must be at most 365 days.");

  const assets = new Set(
    (v.asset ?? "")
      .split(",")
      .map((a) => a.trim().toUpperCase())
      .filter(Boolean),
  );
  const filter = (rows: Transfer[]): Transfer[] =>
    unique(rows).filter(
      (r) =>
        (!v.type || r.type === v.type) &&
        (!assets.size || assets.has(r.asset)) &&
        (!v.status || r.status === v.status) &&
        (!v.tx || (r.txId !== null && txKey(r.txId) === txKey(v.tx))),
    );

  const collect = async (): Promise<{
    rows: Transfer[];
    warnings: string[];
    failed: number;
  }> => {
    if (v.input) {
      return {
        rows: filter(await readSaved(v.input)),
        warnings: [],
        failed: 0,
      };
    }
    const end = fixedEnd ?? Date.now();
    const start = fixedStart ?? end - days * DAY;
    const accountInput =
      v.coinbaseAccount ?? process.env.COINBASE_APP_ACCOUNT_ID ?? "";
    const q: Query = {
      start,
      end,
      pages,
      coinbaseAccounts: accountInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const results = await Promise.allSettled(
      selected.map((e) => fetchExchange(e, q)),
    );
    const rows: Transfer[] = [];
    const warnings: string[] = [];
    let failed = 0;
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        rows.push(
          ...r.value.transfers.filter((t) => {
            if (t.time === null) return true;
            const n = Date.parse(t.time);
            return n >= start && n <= end;
          }),
        );
        warnings.push(...r.value.warnings);
      } else {
        failed++;
        warnings.push(selected[i] + ": " + errorText(r.reason));
      }
    });
    return { rows: filter(rows), warnings, failed };
  };

  const hide = (rows: Transfer[]): Transfer[] =>
    v.hideAddresses ? rows.map((r) => ({ ...r, address: null })) : rows;

  if (command === "watch") {
    const samples = integer(v.samples, "samples", 10, 1);
    const every = integer(v.every, "every", 60, 30);
    if (format !== "jsonl" && format !== "table")
      throw new Error("watch supports table or jsonl output.");
    if (v.out) await mkdir(dirname(v.out), { recursive: true });
    let previous: Map<string, Transfer> | undefined;
    for (let i = 0; i < samples; i++) {
      const result = await collect();
      for (const w of result.warnings) console.error(w);
      const current = new Map(previous ?? []);
      const changes: Row[] = [];
      for (const r of result.rows) {
        const before = previous?.get(r.key);
        if (!previous || !before || before.status !== r.status) {
          changes.push({
            observedAt: new Date().toISOString(),
            event: !previous ? "initial" : before ? "status changed" : "new",
            previousStatus: before?.status ?? null,
            ...hide([r])[0]!,
          });
        }
        current.set(r.key, r);
      }
      if (changes.length) {
        const output = render(changes, format);
        if (v.out) await appendFile(v.out, output);
        else process.stdout.write(output);
      }
      previous = current;
      if (result.failed === selected.length && selected.length > 0)
        process.exitCode = 1;
      if (i + 1 < samples) await sleep(every * 1000);
    }
    return;
  }

  if (command === "serve") {
    const port = integer(v.port, "port", 3000, 1);
    if (port > 65535) throw new Error("Invalid port.");
    let cache: { time: number; data: ReturnType<typeof collect> } | undefined;
    const allowedHosts = new Set(["127.0.0.1:" + port, "localhost:" + port]);
    const server = createServer(async (req, res) => {
      try {
        if (!allowedHosts.has(req.headers.host ?? "")) {
          res.writeHead(403).end("Forbidden host");
          return;
        }
        if (req.method !== "GET") {
          res.writeHead(405).end("Method not allowed");
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/") {
          res
            .writeHead(200, { "content-type": "text/html; charset=utf-8" })
            .end(dashboard);
          return;
        }
        if (url.pathname !== "/api/data") {
          res.writeHead(404).end("Not found");
          return;
        }
        if (!cache || Date.now() - cache.time > 60_000)
          cache = { time: Date.now(), data: collect() };
        const result = await cache.data;
        const exchange = url.searchParams.get("exchange");
        const rows = hide(
          result.rows.filter((r) => !exchange || r.exchange === exchange),
        );
        const view = url.searchParams.get("view") ?? "history";
        let data: Row[];
        if (view === "history") data = rows;
        else if (view === "summary") data = summary(rows, v.group ?? "asset");
        else if (view === "match") data = matchTransfers(rows);
        else {
          res.writeHead(400).end("Unknown view");
          return;
        }
        const csv = url.searchParams.get("format") === "csv";
        res
          .writeHead(200, {
            "content-type": csv
              ? "text/csv; charset=utf-8"
              : "application/json",
            "cache-control": "no-store",
          })
          .end(
            csv
              ? render(data, "csv")
              : JSON.stringify({ data, warnings: result.warnings }),
          );
      } catch (e) {
        res
          .writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          .end(errorText(e));
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.error("Dashboard: http://127.0.0.1:" + port),
    );
    return;
  }

  if (!["history", "summary", "match", "archive"].includes(command))
    throw new Error(usage);
  const result = await collect();
  for (const w of result.warnings) console.error(w);
  if (result.failed) process.exitCode = 1;

  let rows: Row[];
  if (command === "history") rows = hide(result.rows);
  else if (command === "summary")
    rows = summary(result.rows, v.group ?? "asset");
  else if (command === "match") rows = matchTransfers(result.rows);
  else {
    const archive = need(v.archive, "archive");
    let saved: Transfer[] = [];
    try {
      saved = await readSaved(archive);
    } catch (e) {
      if (!(isRecord(e) && "code" in e && e.code === "ENOENT")) throw e;
    }
    const previous = new Map(saved.map((r) => [r.key, r]));
    let added = 0;
    let changed = 0;
    for (const r of result.rows) {
      const before = previous.get(r.key);
      if (!before) added++;
      else if (JSON.stringify(before) !== JSON.stringify(r)) changed++;
      previous.set(r.key, r);
    }
    const merged = sortTransfers([...previous.values()]);
    await mkdir(dirname(archive), { recursive: true });
    await writeFile(archive, JSON.stringify(merged, null, 2) + "\n", {
      mode: 0o600,
    });
    rows = [
      {
        archive,
        added,
        changed,
        total: merged.length,
        complete: result.warnings.length === 0,
      },
    ];
  }
  const output = render(rows, format);
  if (v.out) {
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, output, { mode: 0o600 });
  } else process.stdout.write(output);
}

const dashboard =
  '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crypto deposits and withdrawals</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.5rem;border-bottom:1px solid #ddd;text-align:left}main{overflow:auto}</style><h1>Crypto deposits and withdrawals</h1><p><select id="view" aria-label="View"><option value="history">History</option><option value="summary">Summary</option><option value="match">Match transfers</option></select> <select id="exchange" aria-label="Exchange"><option value="">All exchanges</option>' +
  exchanges.map((e) => "<option>" + e + "</option>").join("") +
  '</select> <a id="csv" href="/api/data?format=csv">Download CSV</a></p><main><table><thead></thead><tbody></tbody></table></main><pre id="errors"></pre><script>const view=document.getElementById("view"),exchange=document.getElementById("exchange");async function load(){try{const q="/api/data?view="+encodeURIComponent(view.value)+"&exchange="+encodeURIComponent(exchange.value);document.getElementById("csv").href=q+"&format=csv";const r=await fetch(q);if(!r.ok)throw new Error(await r.text());const body=await r.json();const rows=body.data;const cols=rows.length?Object.keys(rows[0]):[];for(const [target,items,tag] of [[document.querySelector("thead"),[cols],"th"],[document.querySelector("tbody"),rows.map(r=>cols.map(k=>r[k])),"td"]]){target.replaceChildren();for(const item of items){const tr=document.createElement("tr");for(const value of item){const cell=document.createElement(tag);cell.textContent=value??"";tr.append(cell)}target.append(tr)}}document.getElementById("errors").textContent=body.warnings.join(String.fromCharCode(10))}catch(e){document.getElementById("errors").textContent=String(e)}}view.addEventListener("change",load);exchange.addEventListener("change",load);load();setInterval(load,60000);</script></html>';

if (
  /^crypto-deposits-withdrawals-api\.(ts|mts|js|mjs)$/.test(
    (process.argv[1] ?? "").split(/[\\/]/).pop() ?? "",
  )
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}

import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import {
  RestClient,
  type ExtraAgent,
  type MultiSigSigners,
  type PerpAccountSummaryResponse,
  type UserAbstraction,
  type UserRoleResponse,
} from "@siebly/hyperliquid-api";

type Row = Record<string, string | number | boolean | null>;

interface Holding {
  key: string;
  wallet: string;
  source: string;
  asset: string;
  amount: number;
  held: number | null;
  unit: string;
  value: number | null;
}

interface WalletData {
  wallet: string;
  name: string;
  abstraction: UserAbstraction | null;
  agents: ExtraAgent[];
  multiSig: MultiSigSigners | null;
  holdings: Holding[];
  positions: Row[];
  orders: Row[];
}

interface Snapshot {
  kind: "hyperliquid-wallet";
  network: "mainnet" | "testnet";
  capturedAt: string;
  requested: string;
  role: UserRoleResponse;
  account: string;
  dexes: string[];
  includesSubaccounts: boolean;
  wallets: WalletData[];
  errors: string[];
}

const usage = `Usage:
  node hyperliquid-wallet-api.mts identify --wallet ADDRESS
  node hyperliquid-wallet-api.mts snapshot --wallet ADDRESS [options]
  node hyperliquid-wallet-api.mts diff --input BEFORE.json --against AFTER.json
  node hyperliquid-wallet-api.mts serve --wallet ADDRESS [options]

Options:
  --dexes xyz       Comma-separated HIP-3 DEXs, or all. Default: xyz
  --subaccounts     Include the account's subaccounts
  --view VIEW       holdings, positions, orders or summary. Default: holdings
  --format FORMAT   json, csv or table. Default: json
  --out FILE        Save to a new file
  --input FILE      Open a saved snapshot without network requests
  --testnet         Use Hyperliquid Testnet
  --port PORT       Local dashboard port. Default: 8799
  --interval N      Dashboard refresh interval in seconds. Default: 60
  --seconds N       Dashboard duration in seconds. Default: 600`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    wallet: { type: "string" },
    dexes: { type: "string" },
    subaccounts: { type: "boolean", default: false },
    view: { type: "string", default: "holdings" },
    format: { type: "string", default: "json" },
    out: { type: "string" },
    input: { type: "string" },
    against: { type: "string" },
    testnet: { type: "boolean", default: false },
    port: { type: "string", default: "8799" },
    interval: { type: "string" },
    seconds: { type: "string", default: "600" },
    help: { type: "boolean", default: false },
  },
});

function address(value: string | undefined): string {
  if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(
      "Pass a public address: 0x followed by 40 hexadecimal characters",
    );
  }
  return value.toLowerCase();
}

function num(value: string | number): number {
  const n = Number(value);
  if (value === "" || !Number.isFinite(n)) {
    throw new Error("Hyperliquid returned an invalid number");
  }
  return n;
}

function integer(
  name: string,
  value: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(
      "--" + name + " must be an integer from " + min + " to " + max,
    );
  }
  return n;
}

const client = new RestClient({ testnet: v.testnet ?? false });
const metadataCache = new Map<
  string,
  ReturnType<RestClient["getPerpMetadata"]>
>();

function perpMetadata(dex: string): ReturnType<RestClient["getPerpMetadata"]> {
  let request = metadataCache.get(dex);
  if (!request) {
    request = client.getPerpMetadata(dex === "" ? undefined : { dex });
    metadataCache.set(dex, request);
    request.catch(() => metadataCache.delete(dex));
  }
  return request;
}

async function identify(requested: string) {
  const role = await client.getUserRole({ user: requested });
  if (role.role === "agent") {
    return { requested, role, account: address(role.data.user) };
  }
  return { requested, role, account: requested };
}

async function readWallet(
  user: string,
  name: string,
  dexes: string[],
  prices: Map<number, number>,
  tokens: Map<number, string>,
  hype: number | undefined,
  errors: string[],
): Promise<WalletData> {
  const data: WalletData = {
    wallet: user,
    name,
    abstraction: null,
    agents: [],
    multiSig: null,
    holdings: [],
    positions: [],
    orders: [],
  };

  async function read<T>(
    label: string,
    request: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await request();
    } catch (error) {
      errors.push(
        user +
          " " +
          label +
          ": " +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  function add(
    source: string,
    asset: string,
    amount: number,
    unit: string,
    value: number | null,
    held: number | null = null,
    id: string = asset,
  ) {
    data.holdings.push({
      key: [user, source, id].join(":"),
      wallet: user,
      source,
      asset,
      amount,
      held,
      unit,
      value,
    });
  }

  const valued = (amount: number, token: number): number | null => {
    const price = prices.get(token);
    return price === undefined ? null : amount * price;
  };

  const [abstraction, spot, staking, vaults, agents, multiSig] =
    await Promise.all([
      read("account mode", () => client.getUserAbstraction({ user })),
      read("Spot balances", () => client.getSpotBalances({ user })),
      read("staking", () => client.getStakingSummary({ user })),
      read("vault deposits", () => client.getUserVaultDeposits({ user })),
      read("API wallets", () => client.getExtraAgents({ user })),
      read("multi-signature settings", () =>
        client.getMultiSigSigners({ user }),
      ),
    ]);
  data.abstraction = abstraction;
  data.agents = agents ?? [];
  data.multiSig = multiSig;

  for (const b of spot?.balances ?? []) {
    const amount = num(b.total);
    const held = num(b.hold);
    if (amount === 0 && held === 0) continue;
    add(
      "spot",
      b.coin,
      amount,
      b.coin,
      valued(amount, b.token),
      held,
      String(b.token),
    );
  }

  if (staking) {
    const parts: [string, string][] = [
      ["staked", staking.delegated],
      ["staked but not delegated", staking.undelegated],
      ["staking withdrawal pending", staking.totalPendingWithdrawal],
    ];
    for (const [source, amountText] of parts) {
      const amount = num(amountText);
      if (amount !== 0) {
        add(
          "staking",
          "HYPE",
          amount,
          "HYPE",
          hype === undefined ? null : valued(amount, hype),
          null,
          source,
        );
        const last = data.holdings.at(-1);
        if (last) last.source = source;
      }
    }
  }

  for (const vault of vaults ?? []) {
    const equity = num(vault.equity);
    add("vault", vault.vaultAddress, equity, "USDC", equity);
  }

  for (const dex of ["", ...dexes]) {
    const label = dex === "" ? "native" : dex;
    const params = dex === "" ? { user } : { user, dex };
    const [summary, orders, metadata] = await Promise.all([
      read<PerpAccountSummaryResponse>(label + " perpetuals", () =>
        client.getPerpAccountSummary(params),
      ),
      read(label + " open orders", () => client.getFrontendOpenOrders(params)),
      read(label + " metadata", () => perpMetadata(dex)),
    ]);
    if (summary) {
      const amount = num(summary.marginSummary.accountValue);
      const collateral = metadata?.collateralToken;
      if (amount !== 0 || summary.assetPositions.length > 0) {
        add(
          "perpetuals " + label,
          "account value",
          amount,
          collateral === undefined
            ? "unknown"
            : tokens.get(collateral) ?? "unknown",
          collateral === undefined ? null : valued(amount, collateral),
        );
      }
      for (const { position: p } of summary.assetPositions) {
        const size = num(p.szi);
        data.positions.push({
          key: [user, label, p.coin].join(":"),
          wallet: user,
          dex: label,
          coin: p.coin,
          side: size < 0 ? "short" : "long",
          size,
          entryPrice: p.entryPx === null ? null : num(p.entryPx),
          positionValue: num(p.positionValue),
          unrealisedPnl: num(p.unrealizedPnl),
          leverage: p.leverage.value,
          marginMode: p.leverage.type,
          liquidationPrice:
            p.liquidationPx === null ? null : num(p.liquidationPx),
        });
      }
    }
    for (const o of orders ?? []) {
      data.orders.push({
        wallet: user,
        dex: label,
        coin: o.coin,
        orderId: o.oid,
        side: o.side === "B" ? "buy" : "sell",
        type: o.orderType,
        price: num(o.limitPx),
        remaining: num(o.sz),
        reduceOnly: o.reduceOnly,
        time: new Date(o.timestamp).toISOString(),
      });
    }
  }
  return data;
}

async function capture(requested: string): Promise<Snapshot> {
  metadataCache.clear();
  const id = await identify(requested);
  const user = id.account;
  const errors: string[] = [];
  const [[meta, contexts], availableDexes] = await Promise.all([
    client.getSpotAssetContexts(),
    client.getPerpDexs(),
  ]);
  const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const knownDexes = availableDexes.flatMap((d) => (d ? [d.name] : []));
  const requestedDexes = v.dexes ?? "xyz";
  const dexes =
    requestedDexes === "all"
      ? knownDexes
      : requestedDexes === "none"
        ? []
        : [
            ...new Set(
              requestedDexes
                .split(",")
                .map((d) => d.trim())
                .filter(Boolean),
            ),
          ];
  for (const dex of dexes) {
    if (knownDexes.includes(dex)) continue;
    if (v.testnet && v.dexes === undefined) {
      continue;
    }
    throw new Error(
      "Unknown HIP-3 DEX: " + dex + ". Available: " + knownDexes.join(", "),
    );
  }

  const byCoin = new Map(contexts.map((c) => [c.coin, c]));
  const prices = new Map<number, number>([[0, 1]]);
  const volumes = new Map<number, number>();
  for (const pair of meta.universe) {
    const [base, quote] = pair.tokens;
    if (quote !== 0) continue;
    const c = byCoin.get(pair.name);
    if (!c) continue;
    const price = num(c.markPx);
    const volume = num(c.dayNtlVlm);
    if (
      price > 0 &&
      (!prices.has(base) || volume > (volumes.get(base) ?? -1))
    ) {
      prices.set(base, price);
      volumes.set(base, volume);
    }
  }
  // Convert tokens that trade against another priced Spot token.
  for (let pass = 0; pass < 3; pass++) {
    for (const pair of meta.universe) {
      const [base, quote] = pair.tokens;
      if (prices.has(base)) continue;
      const quotePrice = prices.get(quote);
      const c = byCoin.get(pair.name);
      if (c && quotePrice !== undefined && num(c.markPx) > 0) {
        prices.set(base, num(c.markPx) * quotePrice);
      }
    }
  }
  const hype = meta.tokens.find((t) => t.name === "HYPE")?.index;

  const accounts = [{ user, name: "account" }];
  if (v.subaccounts) {
    const subs = await client.getSubAccounts({ user });
    for (const s of subs ?? []) {
      accounts.push({ user: address(s.subAccountUser), name: s.name });
    }
  }
  const selectedDexes = dexes.filter((d) => knownDexes.includes(d));
  const wallets: WalletData[] = [];
  for (let i = 0; i < accounts.length; i += 3) {
    const batch = await Promise.all(
      accounts
        .slice(i, i + 3)
        .map((a) =>
          readWallet(
            a.user,
            a.name,
            selectedDexes,
            prices,
            tokens,
            hype,
            errors,
          ),
        ),
    );
    wallets.push(...batch);
  }
  return {
    kind: "hyperliquid-wallet",
    network: v.testnet ? "testnet" : "mainnet",
    capturedAt: new Date().toISOString(),
    requested,
    role: id.role,
    account: user,
    dexes: selectedDexes,
    includesSubaccounts: v.subaccounts ?? false,
    wallets,
    errors,
  };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function scalar(x: unknown): x is string | number | boolean | null {
  return x === null || ["string", "number", "boolean"].includes(typeof x);
}

function parseRows(x: unknown): Row[] {
  if (!Array.isArray(x)) throw new Error("Invalid snapshot rows");
  return x.map((r: unknown) => {
    if (!isRecord(r)) throw new Error("Invalid snapshot row");
    const out: Row = {};
    for (const [k, value] of Object.entries(r)) {
      if (!scalar(value)) throw new Error("Invalid snapshot value");
      out[k] = value;
    }
    return out;
  });
}

interface SavedSnapshot {
  network: string;
  capturedAt: string;
  account: string;
  dexes: string[];
  includesSubaccounts: boolean;
  wallets: {
    wallet: string;
    holdings: Holding[];
    positions: Row[];
    orders: Row[];
  }[];
  errors: string[];
  original: Record<string, unknown>;
}

function requiredString(x: unknown): string {
  if (typeof x !== "string") throw new Error("Invalid snapshot text");
  return x;
}

function requiredNumber(x: unknown): number {
  if (typeof x !== "number" || !Number.isFinite(x)) {
    throw new Error("Invalid snapshot number");
  }
  return x;
}

function strings(x: unknown): string[] {
  if (!Array.isArray(x)) throw new Error("Invalid snapshot list");
  return x.map(requiredString);
}

async function load(path: string): Promise<SavedSnapshot> {
  const x: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    !isRecord(x) ||
    x.kind !== "hyperliquid-wallet" ||
    !Array.isArray(x.wallets)
  ) {
    throw new Error(path + " is not a complete JSON wallet snapshot");
  }
  const wallets = x.wallets.map((w: unknown) => {
    if (!isRecord(w)) throw new Error("Invalid snapshot wallet");
    const holdings = parseRows(w.holdings).map(
      (h): Holding => ({
        key: requiredString(h.key),
        wallet: requiredString(h.wallet),
        source: requiredString(h.source),
        asset: requiredString(h.asset),
        amount: requiredNumber(h.amount),
        held: h.held === null ? null : requiredNumber(h.held),
        unit: requiredString(h.unit),
        value: h.value === null ? null : requiredNumber(h.value),
      }),
    );
    return {
      wallet: requiredString(w.wallet),
      holdings,
      positions: parseRows(w.positions),
      orders: parseRows(w.orders),
    };
  });
  return {
    network: requiredString(x.network),
    capturedAt: requiredString(x.capturedAt),
    account: requiredString(x.account),
    dexes: strings(x.dexes),
    includesSubaccounts: x.includesSubaccounts === true,
    wallets,
    errors: strings(x.errors),
    original: x,
  };
}

function summary(s: Pick<SavedSnapshot, "wallets">): Row[] {
  return s.wallets.flatMap((w) => {
    const groups = new Map<string, Holding[]>();
    for (const h of w.holdings) {
      const group = groups.get(h.source) ?? [];
      group.push(h);
      groups.set(h.source, group);
    }
    return [...groups].map(([source, items]) => ({
      wallet: w.wallet,
      source,
      estimatedUSDC: items.reduce((sum, h) => sum + (h.value ?? 0), 0),
      unpricedItems: items.filter((h) => h.value === null).length,
    }));
  });
}

function viewRows(s: Pick<SavedSnapshot, "wallets">, view: string): Row[] {
  switch (view) {
    case "holdings":
      return s.wallets.flatMap((w) => w.holdings.map((h): Row => ({ ...h })));
    case "positions":
      return s.wallets.flatMap((w) => w.positions);
    case "orders":
      return s.wallets.flatMap((w) => w.orders);
    case "summary":
      return summary(s);
    default:
      throw new Error("--view must be holdings, positions, orders or summary");
  }
}

function differences(before: SavedSnapshot, after: SavedSnapshot): Row[] {
  if (before.network !== after.network || before.account !== after.account) {
    throw new Error("Compare snapshots of the same account and network");
  }
  if (before.errors.length || after.errors.length) {
    throw new Error("Cannot compare snapshots with failed requests");
  }
  if (
    before.includesSubaccounts !== after.includesSubaccounts ||
    [...before.dexes].sort().join(",") !== [...after.dexes].sort().join(",")
  ) {
    throw new Error(
      "Compare snapshots captured with the same DEXs and subaccount settings",
    );
  }
  const result: Row[] = [];
  function compare(
    type: string,
    a: Map<string, { wallet: string; name: string; value: number }>,
    b: Map<string, { wallet: string; name: string; value: number }>,
  ) {
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const left = a.get(key);
      const right = b.get(key);
      const item = right ?? left;
      if (!item) continue;
      const previous = left?.value ?? 0;
      const current = right?.value ?? 0;
      if (previous !== current) {
        result.push({
          type,
          wallet: item.wallet,
          asset: item.name,
          before: previous,
          after: current,
          change: current - previous,
        });
      }
    }
  }
  const holdings = (s: SavedSnapshot) =>
    new Map(
      s.wallets.flatMap((w) =>
        w.holdings.map(
          (h) =>
            [
              h.key,
              {
                wallet: w.wallet,
                name: h.source + " " + h.asset,
                value: h.amount,
              },
            ] as const,
        ),
      ),
    );
  const positions = (s: SavedSnapshot) =>
    new Map(
      s.wallets.flatMap((w) =>
        w.positions.map(
          (p) =>
            [
              requiredString(p.key),
              {
                wallet: w.wallet,
                name: requiredString(p.coin),
                value: requiredNumber(p.size),
              },
            ] as const,
        ),
      ),
    );
  compare("holding", holdings(before), holdings(after));
  compare("position", positions(before), positions(after));
  return result;
}

function csv(rows: Row[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (columns.length === 0) return "";
  const escape = (
    value: string | number | boolean | null | undefined,
  ): string => {
    let text = value === null || value === undefined ? "" : String(value);
    if (typeof value === "string" && /^[=+@\-\t\r]/.test(text))
      text = "'" + text;
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return (
    [
      columns.map(escape).join(","),
      ...rows.map((r) => columns.map((c) => escape(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function html(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function table(rows: Row[]): string {
  if (!rows.length) return "<p>No data</p>";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter(
    (c) => c !== "key",
  );
  return (
    "<table><thead><tr>" +
    columns.map((c) => "<th>" + html(c) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          columns.map((c) => "<td>" + html(r[c]) + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}

async function serve(requested: string): Promise<void> {
  const port = integer("port", v.port ?? "8799", 1, 65535);
  const interval = integer("interval", v.interval ?? "60", 15, 3600);
  const seconds = integer("seconds", v.seconds ?? "600", 1, 86400);
  let current = await capture(requested);
  let busy = false;
  if (current.errors.length) process.exitCode = 1;

  const server = createServer((req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/api/snapshot") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(current));
    } else if (url.pathname === "/api/wallet.csv") {
      try {
        const body = csv(
          viewRows(current, url.searchParams.get("view") ?? "holdings"),
        );
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition":
            'attachment; filename="hyperliquid-wallet.csv"',
        });
        res.end(body);
      } catch {
        res.writeHead(400).end("Unknown view");
      }
    } else if (url.pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      });
      res.end(
        '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<meta http-equiv="refresh" content="' +
          interval +
          '">' +
          "<title>Hyperliquid wallet</title><style>body{font-family:system-ui;margin:2rem}" +
          "table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.4rem}" +
          "section{overflow:auto}</style></head><body><h1>Hyperliquid wallet</h1><p>" +
          html(current.account) +
          " | " +
          html(current.network) +
          " | " +
          html(current.capturedAt) +
          "</p><p>Values are separate readings for each source. " +
          "Unified accounts can show the same collateral in Spot and perpetual accounts.</p>" +
          (current.errors.length
            ? "<ul>" +
              current.errors.map((e) => "<li>" + html(e) + "</li>").join("") +
              "</ul>"
            : "") +
          ["summary", "holdings", "positions", "orders"]
            .map(
              (name) =>
                "<section><h2>" +
                name +
                '</h2><p><a href="/api/wallet.csv?view=' +
                name +
                '">Download CSV</a></p>' +
                table(viewRows(current, name)) +
                "</section>",
            )
            .join("") +
          "</body></html>",
      );
    } else {
      res.writeHead(404).end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    const refresh = setInterval(() => {
      if (busy) return;
      busy = true;
      capture(requested)
        .then((next) => {
          current = next;
          if (next.errors.length) {
            process.exitCode = 1;
            for (const e of next.errors) console.error(e);
          }
        })
        .catch((error: unknown) => {
          process.exitCode = 1;
          console.error(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          busy = false;
        });
    }, interval * 1000);
    const stop = () => {
      clearInterval(refresh);
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      server.close();
      server.closeAllConnections();
      resolve();
    };
    const timer = setTimeout(stop, seconds * 1000);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    server.once("error", (error) => {
      clearInterval(refresh);
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      reject(error);
    });
    server.listen(port, "127.0.0.1", () => {
      console.error("Dashboard: http://127.0.0.1:" + port);
    });
  });
}

async function output(rows: Row[], complete: unknown): Promise<void> {
  const format = v.format ?? "json";
  if (!["json", "csv", "table"].includes(format)) {
    throw new Error("--format must be json, csv or table");
  }
  if (format === "table" && !v.out) {
    console.table(rows);
    return;
  }
  const text =
    format === "json" ? JSON.stringify(complete, null, 2) + "\n" : csv(rows);
  if (v.out) {
    await writeFile(v.out, text, { flag: "wx" });
    console.error("Saved " + v.out);
  } else {
    process.stdout.write(text);
  }
}

async function main(): Promise<void> {
  const command = positionals[0];
  if (v.help || !command) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);

  if (command === "diff") {
    if (!v.input || !v.against)
      throw new Error("diff needs --input and --against");
    const rows = differences(await load(v.input), await load(v.against));
    await output(rows, rows);
    return;
  }
  if (command === "identify") {
    const id = await identify(address(v.wallet));
    const user = id.account;
    const [agents, multiSig, subs] = await Promise.all([
      client.getExtraAgents({ user }),
      client.getMultiSigSigners({ user }),
      client.getSubAccounts({ user }),
    ]);
    const result = {
      ...id,
      master: id.role.role === "subAccount" ? id.role.data.master : null,
      apiWallets: agents.map((a) => ({
        ...a,
        expires:
          a.validUntil === null ? null : new Date(a.validUntil).toISOString(),
      })),
      multiSig,
      subaccounts: (subs ?? []).map((s) => ({
        name: s.name,
        wallet: s.subAccountUser,
      })),
    };
    if ((v.format ?? "json") !== "json") {
      throw new Error("identify returns JSON");
    }
    await output([], result);
    return;
  }
  if (command === "serve") {
    await serve(address(v.wallet));
    return;
  }
  if (command !== "snapshot") throw new Error(usage);

  const format = v.format ?? "json";
  if (format === "table" && v.out) {
    throw new Error("Use --format json or --format csv with --out");
  }
  let snapshot: Pick<SavedSnapshot, "wallets" | "errors">;
  let complete: unknown;
  if (v.input) {
    const saved = await load(v.input);
    snapshot = saved;
    complete = saved.original;
  } else {
    const captured = await capture(address(v.wallet));
    snapshot = captured;
    complete = captured;
  }
  await output(viewRows(snapshot, v.view ?? "holdings"), complete);
  for (const e of snapshot.errors) console.error(e);
  if (snapshot.errors.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

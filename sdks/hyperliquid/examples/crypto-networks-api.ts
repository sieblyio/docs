import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient as HyperliquidClient,
  type SpotToken,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV3 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import {
  CBAppClient as CoinbaseAppClient,
  CBExchangeClient as CoinbaseClient,
} from "coinbase-api";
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

export const credentials: Record<Exchange, string[]> = {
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
const privateNetworks: readonly Exchange[] = [
  "binance",
  "bybit",
  "okx",
  "kraken",
];

export interface Network {
  exchange: Exchange;
  asset: string;
  network: string;
  exchangeNetwork: string;
  networkName: string;
  depositEnabled: boolean | null;
  withdrawEnabled: boolean | null;
  minDeposit: number | null;
  minWithdrawal: number | null;
  maxWithdrawal: number | null;
  confirmations: number | null;
  requiresMemo: boolean | null;
  contractAddress: string | null;
  identifier: string | null;
}
export interface DepositAddress {
  exchange: Exchange;
  asset: string;
  network: string;
  exchangeNetwork: string;
  address: string;
  memo: string | null;
  requiresMemo: boolean | null;
}
export interface Failure {
  exchange: Exchange;
  asset: string;
  error: string;
}
export interface Settings {
  exchanges: Exchange[];
  assets: string[];
  network: string | null;
  testnet: boolean;
  skipped: Exchange[];
}
export interface Report {
  capturedAt: string;
  environment: "mainnet" | "testnet";
  networks: Network[];
  missing: { exchange: Exchange; asset: string }[];
  skipped: Exchange[];
  errors: Failure[];
  partial: boolean;
}

const networkAliases: Record<string, string[]> = {
  ethereum: ["ETH", "ERC20", "Ethereum", "Ethereum(ERC20)"],
  tron: ["TRX", "TRC20", "TRON", "Tron(TRC20)"],
  bnb: [
    "BSC",
    "BEP20",
    "BNB",
    "BNB Smart Chain",
    "BNB Smart Chain(BEP20)",
    "BSC(BEP20)",
  ],
  arbitrum: [
    "ARB",
    "ARBITRUM",
    "ARBEVM",
    "ArbitrumOne",
    "Arbitrum One",
    "Arbitrum One Network",
  ],
  base: ["BASE", "BASEEVM", "Base Network"],
  optimism: ["OP", "OPETH", "Optimism", "Optimism(OP)", "Optimism Mainnet"],
  polygon: ["MATIC", "POLYGON", "POL", "Polygon POS", "Polygon(MATIC)"],
  solana: ["SOL", "Solana", "SPL"],
  avalanche: [
    "AVAXC",
    "AVAXC-Chain",
    "AVAX_C",
    "AVAXCCHAIN",
    "avacchain",
    "Avalanche C-Chain",
    "AVAX C-Chain",
  ],
  bitcoin: ["BTC", "Bitcoin"],
  lightning: ["LIGHTNING", "Bitcoin Lightning", "Lightning Network"],
  hypercore: ["HyperCore", "Hyperliquid Core", "Hyperliquid L1"],
  hyperevm: ["HyperEVM", "HYPEEVM"],
  aptos: ["APT", "APTOS"],
  sui: ["SUI"],
  near: ["NEAR", "NEAR Protocol"],
  xrp: ["XRP", "XRPL", "Ripple", "XRP Ledger", "XRP Ledger (Ripple)"],
  dogecoin: ["DOGE", "Dogecoin"],
  litecoin: ["LTC", "Litecoin"],
  ton: [
    "TON",
    "The Open Network",
    "The Open Network (TON)",
    "The Open Network (TON memo)",
  ],
  cosmos: ["ATOM", "Cosmos", "Cosmos Hub"],
  cardano: ["ADA", "Cardano"],
  polkadot: ["DOT", "Polkadot"],
  algorand: ["ALGO", "Algorand"],
  sonic: ["SONIC", "S"],
  plasma: ["PLASMA", "XPL"],
};
function key(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}
const aliases = new Map<string, string>();
for (const [canonical, names] of Object.entries(networkAliases)) {
  for (const name of [canonical, ...names]) aliases.set(key(name), canonical);
}

export function normaliseNetwork(
  exchange: Exchange,
  identifier: string,
  name = "",
  fallback = "",
): string {
  if (exchange === "coinbase" && identifier.toLowerCase() === "hyperliquid") {
    const named = aliases.get(key(name));
    return named ?? "hyperliquid";
  }
  if (exchange === "gateio" && identifier.toUpperCase() === "HYPE")
    return "hypercore";
  if (exchange === "kucoin" && identifier.toLowerCase() === "hype")
    return "hypercore";
  for (const candidate of [identifier, name, fallback]) {
    const found = aliases.get(key(candidate));
    if (found) return found;
  }
  // Kraken method names can include the network in brackets, such as "USD Coin (Arbitrum One)".
  const bracket = name.match(/\(([^)]+)\)/);
  if (bracket?.[1]) {
    const found = aliases.get(key(bracket[1]));
    if (found) return found;
  }
  return key(name || identifier || fallback);
}

class InputError extends Error {}
function input(ok: boolean, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}
function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}
export function errorText(e: unknown): string {
  let text: string;
  if (e instanceof Error) text = e.message;
  else if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const m = [o.message, o.msg, o.retMsg].find((v) => typeof v === "string");
    text = typeof m === "string" ? m : "Exchange request failed.";
  } else text = typeof e === "string" ? e : "Exchange request failed.";
  for (const names of Object.values(credentials)) {
    for (const name of names) {
      const secret = process.env[name];
      if (secret && secret.length >= 6)
        text = text.split(secret).join("[redacted]");
    }
  }
  return text;
}
type Numeric = string | number | null | undefined;
function num(v: Numeric): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function str(v: string | null | undefined): string | null {
  return v === null || v === undefined || v === "" ? null : v;
}
function bool(v: string | boolean | null | undefined): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "1" || v === "allowed") return true;
  if (v === "false" || v === "0" || v === "prohibited") return false;
  return null;
}
function both(...values: (boolean | null | undefined)[]): boolean | null {
  if (values.some((v) => v === false)) return false;
  if (values.every((v) => v === true)) return true;
  return null;
}
function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new InputError("Set " + name + ".");
  return v;
}
function configured(exchange: Exchange): boolean {
  return credentials[exchange].every((name) => Boolean(process.env[name]));
}
function row(
  exchange: Exchange,
  asset: string,
  identifier: string,
  name: string,
  fields: Partial<Network> = {},
  fallback = "",
): Network {
  return {
    exchange,
    asset,
    network: normaliseNetwork(exchange, identifier, name, fallback),
    exchangeNetwork: identifier,
    networkName: name || identifier,
    depositEnabled: null,
    withdrawEnabled: null,
    minDeposit: null,
    minWithdrawal: null,
    maxWithdrawal: null,
    confirmations: null,
    requiresMemo: null,
    contractAddress: null,
    identifier: null,
    ...fields,
  };
}

const timeout = { timeout: 15_000 };
const clients = new Map<string, unknown>();
function cached<T>(name: string, create: () => T): T {
  if (!clients.has(name)) clients.set(name, create());
  return clients.get(name) as T;
}
const hl = (testnet = false) =>
  cached(
    "hyperliquid-" + testnet,
    () => new HyperliquidClient({ testnet }, timeout),
  );
const bn = () =>
  cached(
    "binance",
    () =>
      new BinanceClient(
        {
          api_key: env("BINANCE_API_KEY"),
          api_secret: env("BINANCE_API_SECRET"),
        },
        timeout,
      ),
  );
const by = () =>
  cached(
    "bybit",
    () =>
      new BybitClient(
        { key: env("BYBIT_API_KEY"), secret: env("BYBIT_API_SECRET") },
        timeout,
      ),
  );
const okx = () =>
  cached(
    "okx",
    () =>
      new OkxClient(
        {
          apiKey: env("OKX_API_KEY"),
          apiSecret: env("OKX_API_SECRET"),
          apiPass: env("OKX_API_PASSPHRASE"),
        },
        timeout,
      ),
  );
const bg = (privateAccess = false) =>
  cached(
    "bitget-" + privateAccess,
    () =>
      new BitgetClient(
        privateAccess
          ? {
              apiKey: env("BITGET_API_KEY"),
              apiSecret: env("BITGET_API_SECRET"),
              apiPass: env("BITGET_API_PASSPHRASE"),
            }
          : {},
        timeout,
      ),
  );
const kc = (privateAccess = false) =>
  cached(
    "kucoin-" + privateAccess,
    () =>
      new KucoinClient(
        privateAccess
          ? {
              apiKey: env("KUCOIN_API_KEY"),
              apiSecret: env("KUCOIN_API_SECRET"),
              apiPassphrase: env("KUCOIN_API_PASSPHRASE"),
            }
          : {},
        timeout,
      ),
  );
const gt = (privateAccess = false) =>
  cached(
    "gateio-" + privateAccess,
    () =>
      new GateClient(
        privateAccess
          ? {
              apiKey: env("GATEIO_API_KEY"),
              apiSecret: env("GATEIO_API_SECRET"),
            }
          : {},
        timeout,
      ),
  );
const cb = () => cached("coinbase", () => new CoinbaseClient());
const cbApp = () =>
  cached(
    "coinbase-app",
    () =>
      new CoinbaseAppClient({
        apiKey: env("COINBASE_APP_API_KEY"),
        apiSecret: env("COINBASE_APP_API_SECRET").replace(/\\n/g, "\n"),
      }),
  );
const kr = () =>
  cached(
    "kraken",
    () =>
      new KrakenClient(
        { apiKey: env("KRAKEN_API_KEY"), apiSecret: env("KRAKEN_API_SECRET") },
        timeout,
      ),
  );
const hx = (privateAccess = false) =>
  cached(
    "htx-" + privateAccess,
    () =>
      new HtxClient(
        privateAccess
          ? { apiKey: env("HTX_API_KEY"), apiSecret: env("HTX_API_SECRET") }
          : {},
        timeout,
      ),
  );

interface CoinbaseNetwork {
  id: string;
  name?: string;
  status?: string;
  contract_address?: string | null;
  network_confirmations?: number | null;
  min_withdrawal_amount?: number | string | null;
  max_withdrawal_amount?: number | string | null;
  destination_tag_regex?: string | null;
}
interface CoinbaseCurrency {
  id: string;
  status?: string;
  supported_networks?: CoinbaseNetwork[];
}

export function hyperliquidNetworks(
  token: SpotToken,
  asset = token.name,
): Network[] {
  const identifier = token.name + ":" + token.tokenId;
  const result = [
    row("hyperliquid", asset, "HyperCore", "HyperCore", {
      identifier,
      contractAddress: identifier,
    }),
  ];
  if (token.evmContract) {
    result.push(
      row("hyperliquid", asset, "HyperEVM", "HyperEVM", {
        identifier,
        contractAddress: token.evmContract.address,
      }),
    );
  }
  return result;
}

export async function fetchAsset(
  exchange: Exchange,
  asset: string,
  testnet = false,
): Promise<Network[]> {
  switch (exchange) {
    case "hyperliquid": {
      const meta = await hl(testnet).getSpotMetadata();
      return meta.tokens
        .filter(
          (t) =>
            t.name.toUpperCase() === asset ||
            t.name + ":" + t.tokenId === asset,
        )
        .flatMap((t) => hyperliquidNetworks(t, asset));
    }
    case "binance": {
      const coins = await bn().getBalances();
      return coins
        .filter((c) => c.coin.toUpperCase() === asset)
        .flatMap((c) =>
          c.networkList.map((n) =>
            row(exchange, asset, n.network, n.name, {
              depositEnabled: both(c.depositAllEnable, n.depositEnable),
              withdrawEnabled: both(c.withdrawAllEnable, n.withdrawEnable),
              minWithdrawal: num(n.withdrawMin),
              maxWithdrawal: num(n.withdrawMax),
              confirmations: num(n.minConfirm),
              requiresMemo:
                typeof n.withdrawTag === "boolean" ? n.withdrawTag : null,
              contractAddress: str(n.contractAddress),
            }),
          ),
        );
    }
    case "bybit": {
      const r = await by().getCoinInfo(asset);
      check(r.retCode === 0, r.retMsg);
      return r.result.rows
        .filter((c) => c.coin.toUpperCase() === asset)
        .flatMap((c) =>
          c.chains.map((n) =>
            row(exchange, asset, n.chain, n.chainType, {
              depositEnabled: bool(n.chainDeposit),
              withdrawEnabled: bool(n.chainWithdraw),
              minDeposit: num(n.depositMin),
              minWithdrawal: num(n.withdrawMin),
              maxWithdrawal: num(n.withdrawMax),
              confirmations: num(n.confirmation),
              contractAddress: str(n.contractAddress),
            }),
          ),
        );
    }
    case "okx": {
      const currencies = await okx().getCurrencies({ ccy: asset });
      return currencies
        .filter((c) => c.ccy.toUpperCase() === asset)
        .map((n) => {
          const name = n.chain.startsWith(n.ccy + "-")
            ? n.chain.slice(n.ccy.length + 1)
            : n.chain;
          return row(exchange, asset, n.chain, name, {
            network: normaliseNetwork(exchange, name),
            depositEnabled: n.canDep,
            withdrawEnabled: n.canWd,
            minDeposit: num(n.minDep),
            minWithdrawal: num(n.minWd),
            maxWithdrawal: num(n.maxWd),
            confirmations: num(n.minDepArrivalConfirm),
            requiresMemo: n.needTag,
            contractAddress: str(n.ctAddr),
          });
        });
    }
    case "bitget": {
      const r = await bg().getCoins({ coin: asset });
      check(r.code === "00000", r.msg);
      return (r.data ?? [])
        .filter((c) => c.coin.toUpperCase() === asset)
        .flatMap((c) =>
          (c.chains ?? []).map((n) =>
            row(exchange, asset, n.chain, n.chain, {
              depositEnabled: bool(n.rechargeable),
              withdrawEnabled: bool(n.withdrawable),
              minDeposit: num(n.minDepositAmount),
              minWithdrawal: num(n.minWithdrawAmount),
              confirmations: num(n.depositConfirm),
              requiresMemo: bool(n.needTag),
              contractAddress: str(n.contractAddress),
            }),
          ),
        );
    }
    case "kucoin": {
      const r = await kc().getCurrency({ currency: asset });
      check(r.code === "200000", r.code);
      if (!r.data) return [];
      return (r.data.chains ?? []).map((n) =>
        row(exchange, asset, n.chainId, n.chainName, {
          depositEnabled: n.isDepositEnabled,
          withdrawEnabled: n.isWithdrawEnabled,
          minDeposit: num(n.depositMinSize),
          minWithdrawal: num(n.withdrawalMinSize),
          maxWithdrawal: num(n.maxWithdraw),
          confirmations: num(n.confirms),
          requiresMemo: n.needTag,
          contractAddress: str(n.contractAddress),
        }),
      );
    }
    case "gateio": {
      const [currency, chains] = await Promise.all([
        gt().getSpotCurrency({ currency: asset }),
        gt().getCurrencyChains({ currency: asset }),
      ]);
      return chains.map((n) => {
        const extended = n as typeof n & {
          is_tag?: number;
          withdraw_amount_min?: string;
        };
        const match = currency.chains?.find((c) => c.name === n.chain);
        return row(exchange, asset, n.chain, n.name_en || n.chain, {
          depositEnabled:
            !currency.delisted &&
            !currency.deposit_disabled &&
            n.is_disabled === 0 &&
            n.is_deposit_disabled === 0 &&
            !match?.deposit_disabled,
          withdrawEnabled:
            !currency.delisted &&
            !currency.withdraw_disabled &&
            n.is_disabled === 0 &&
            n.is_withdraw_disabled === 0 &&
            !match?.withdraw_disabled,
          minWithdrawal: num(extended.withdraw_amount_min),
          requiresMemo:
            extended.is_tag === undefined ? null : extended.is_tag === 1,
          contractAddress: str(n.contract_address || match?.addr),
        });
      });
    }
    case "coinbase": {
      const data = (await cb().getCurrency(asset)) as CoinbaseCurrency;
      check(
        Boolean(data && Array.isArray(data.supported_networks)),
        "Coinbase returned no network list.",
      );
      return data.supported_networks!.map((n) => {
        const online =
          data.status && n.status
            ? data.status === "online" && n.status === "online"
            : null;
        return row(exchange, asset, n.id, n.name || n.id, {
          depositEnabled: online,
          withdrawEnabled: online,
          minWithdrawal: num(n.min_withdrawal_amount),
          maxWithdrawal: num(n.max_withdrawal_amount),
          confirmations: num(n.network_confirmations),
          requiresMemo: n.destination_tag_regex ? true : null,
          contractAddress: str(n.contract_address),
        });
      });
    }
    case "kraken": {
      const [deposits, withdrawals] = await Promise.all([
        kr().getDepositMethods({ asset }),
        kr().getWithdrawalMethods({ asset }),
      ]);
      check(!deposits.error?.length, deposits.error?.join(", "));
      check(!withdrawals.error?.length, withdrawals.error?.join(", "));
      const wd = withdrawals.result ?? [];
      const dp = deposits.result ?? [];
      const methods = [
        ...new Set([...dp.map((d) => d.method), ...wd.map((w) => w.method)]),
      ];
      return methods.map((method) => {
        const d = dp.find((v) => v.method === method);
        const w = wd.find((v) => v.method === method);
        return row(exchange, asset, method, method, {
          network: w?.network
            ? normaliseNetwork(exchange, w.network, method)
            : normaliseNetwork(exchange, method),
          depositEnabled: d ? true : null,
          withdrawEnabled: w ? true : null,
          minDeposit: num(d?.minimum),
          minWithdrawal: num(w?.minimum),
        });
      });
    }
    case "htx": {
      const r = await hx().getReferenceCurrencies({
        currency: asset.toLowerCase(),
      });
      check(
        r.status === "ok" || r.success === true || String(r.code) === "200",
        "HTX returned status " + r.status,
      );
      return (r.data ?? [])
        .filter((c) => c.currency?.toUpperCase() === asset)
        .flatMap((c) =>
          (c.chains ?? []).map((n) => {
            const extended = n as typeof n & {
              contractAddress?: string;
              addrDepositTag?: boolean;
            };
            return row(
              exchange,
              asset,
              n.chain ?? "",
              n.displayName ?? n.chain ?? "",
              {
                network: normaliseNetwork(
                  exchange,
                  n.displayName ?? "",
                  n.baseChain ?? "",
                  n.chain ?? "",
                ),
                depositEnabled: both(
                  bool(n.depositStatus),
                  c.instStatus === undefined ? true : c.instStatus === "normal",
                ),
                withdrawEnabled: both(
                  bool(n.withdrawStatus),
                  c.instStatus === undefined ? true : c.instStatus === "normal",
                ),
                minDeposit: num(n.minDepositAmt),
                minWithdrawal: num(n.minWithdrawAmt),
                maxWithdrawal: num(n.maxWithdrawAmt),
                confirmations: num(n.numOfConfirmations),
                requiresMemo:
                  typeof extended.addrDepositTag === "boolean"
                    ? extended.addrDepositTag
                    : null,
                contractAddress: str(extended.contractAddress),
              },
            );
          }),
        );
    }
  }
}

async function timed<T>(work: Promise<T>, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Exchange request timed out.")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function assetList(value: string): string[] {
  const values = value.split(",").map((v) => {
    const t = v.trim();
    // Hyperliquid token identifiers are name:0x...; preserve the suffix.
    const parts = t.split(":");
    return parts.length === 2
      ? parts[0]!.toUpperCase() + ":" + parts[1]!
      : t.toUpperCase();
  });
  input(
    values.length > 0 &&
      values.length <= 10 &&
      values.every((v) =>
        /^[A-Z0-9][A-Z0-9.\-]{0,29}(:0x[a-fA-F0-9]{32})?$/.test(v),
      ),
    "Use 1 to 10 comma-separated asset symbols, such as USDT,USDC.",
  );
  return [...new Set(values)];
}
export function exchangeName(value: string): Exchange {
  const e = value.trim().toLowerCase();
  input(
    (exchanges as readonly string[]).includes(e),
    "Unknown exchange: " + value,
  );
  return e as Exchange;
}
function canReadNetworks(exchange: Exchange): boolean {
  return !privateNetworks.includes(exchange) || configured(exchange);
}
export function selectExchanges(
  value: string | undefined,
  testnet = false,
): Pick<Settings, "exchanges" | "skipped"> {
  if (testnet) {
    input(
      value === undefined || value === "hyperliquid",
      "Testnet supports only Hyperliquid.",
    );
    return { exchanges: ["hyperliquid"], skipped: [] };
  }
  if (value !== undefined) {
    const selected = [...new Set(value.split(",").map(exchangeName))];
    for (const e of selected) {
      if (!canReadNetworks(e)) {
        for (const name of credentials[e]) env(name);
      }
    }
    return { exchanges: selected, skipped: [] };
  }
  return {
    exchanges: exchanges.filter(canReadNetworks),
    skipped: exchanges.filter((e) => !canReadNetworks(e)),
  };
}

function matchesNetwork(n: Network, filter: string | null): boolean {
  if (filter === null) return true;
  const canonical = aliases.get(key(filter));
  return (
    n.network === canonical ||
    n.network.toLowerCase() === filter.toLowerCase() ||
    n.exchangeNetwork.toLowerCase() === filter.toLowerCase()
  );
}

export async function collect(s: Settings): Promise<Report> {
  const report: Report = {
    capturedAt: new Date().toISOString(),
    environment: s.testnet ? "testnet" : "mainnet",
    networks: [],
    missing: [],
    skipped: s.skipped,
    errors: [],
    partial: false,
  };
  await Promise.all(
    s.exchanges.map(async (exchange) => {
      const local: Network[] = [];
      for (const asset of s.assets) {
        try {
          if (asset.includes(":") && exchange !== "hyperliquid") {
            report.missing.push({ exchange, asset });
            continue;
          }
          const rows = await timed(fetchAsset(exchange, asset, s.testnet));
          if (!rows.length) report.missing.push({ exchange, asset });
          local.push(...rows.filter((n) => matchesNetwork(n, s.network)));
        } catch (e) {
          report.errors.push({ exchange, asset, error: errorText(e) });
        }
      }
      report.networks.push(...local);
    }),
  );
  report.networks.sort(
    (a, b) =>
      exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
      a.asset.localeCompare(b.asset) ||
      a.network.localeCompare(b.network),
  );
  report.missing.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  report.errors.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );
  report.partial = report.errors.length > 0;
  return report;
}

interface OkxDepositAddress {
  ccy: string;
  chain: string;
  addr: string;
  tag?: string;
  memo?: string;
  pmtId?: string;
  addrEx?: Record<string, string>;
  selected?: boolean;
}
type RawAddress = Omit<
  DepositAddress,
  "exchange" | "asset" | "network" | "requiresMemo"
>;

export async function fetchAddresses(
  n: Network,
  account?: string,
): Promise<DepositAddress[]> {
  const { exchange, asset } = n;
  let raw: RawAddress[] = [];
  const add = (
    exchangeNetwork: string,
    address: string,
    memo?: string | null,
  ) => {
    if (address) raw.push({ exchangeNetwork, address, memo: str(memo) });
  };
  switch (exchange) {
    case "hyperliquid": {
      const user = account ?? env("HYPERLIQUID_ACCOUNT_ADDRESS");
      input(
        /^0x[a-fA-F0-9]{40}$/.test(user),
        "Use a Hyperliquid account address with 0x followed by 40 hexadecimal characters.",
      );
      if (n.network === "hypercore") add(n.exchangeNetwork, user);
      break;
    }
    case "binance": {
      const r = await bn().getDepositAddress({
        coin: asset,
        network: n.exchangeNetwork,
      });
      if (r.coin.toUpperCase() === asset)
        add(n.exchangeNetwork, r.address, r.tag);
      break;
    }
    case "bybit": {
      const r = await by().getMasterDepositAddress(asset, n.networkName);
      check(r.retCode === 0, r.retMsg);
      for (const a of r.result.chains) {
        if (r.result.coin.toUpperCase() === asset)
          add(a.chain, a.addressDeposit, a.tagDeposit);
      }
      break;
    }
    case "okx": {
      const r = (await okx().getDepositAddress({
        ccy: asset,
      })) as OkxDepositAddress[];
      for (const a of r) {
        if (a.ccy.toUpperCase() !== asset) continue;
        const extra = a.addrEx
          ? Object.values(a.addrEx).filter(Boolean).join(", ")
          : "";
        add(a.chain, a.addr, a.memo || a.tag || a.pmtId || extra);
      }
      break;
    }
    case "bitget": {
      const r = await bg(true).getDepositAddress({
        coin: asset,
        chain: n.exchangeNetwork,
      });
      check(r.code === "00000", r.msg);
      if (r.data && r.data.coin.toUpperCase() === asset)
        add(r.data.chain, r.data.address, r.data.tag);
      break;
    }
    case "kucoin": {
      const r = await kc(true).getDepositAddressesV3({
        currency: asset,
        chain: n.exchangeNetwork,
      });
      check(r.code === "200000", r.code);
      for (const a of r.data ?? []) {
        if (
          a.currency.toUpperCase() === asset &&
          (!a.expirationDate || a.expirationDate > Date.now())
        )
          add(a.chainId, a.address, a.memo);
      }
      break;
    }
    case "gateio": {
      const r = await gt(true).createDepositAddress({ currency: asset });
      check(
        r.currency.toUpperCase() === asset,
        "Gate.io returned another currency.",
      );
      for (const a of r.multichain_addresses ?? []) {
        if (a.obtain_failed === 0) add(a.chain, a.address, a.payment_id);
      }
      break;
    }
    case "coinbase": {
      const c = cbApp();
      const wallet = (await c.getAccount({ account_id: account ?? asset }))
        .data;
      input(
        wallet.currency.code.toUpperCase() === asset,
        "The Coinbase account does not hold " + asset + ".",
      );
      const accountId = wallet.id;
      let paginationURL: string | undefined;
      for (let page = 0; page < 5; page++) {
        const r = await c.getAddresses({
          account_id: accountId,
          ...(paginationURL ? { paginationURL } : {}),
        });
        for (const a of r.data) add(a.network, a.address);
        const next = r.pagination?.next_uri;
        if (!next) break;
        if (page === 4)
          throw new Error(
            "Coinbase returned more than five pages of addresses.",
          );
        paginationURL = next;
      }
      break;
    }
    case "kraken": {
      const r = await kr().getDepositAddresses({
        asset,
        method: n.exchangeNetwork,
        new: false,
      });
      check(!r.error?.length, r.error?.join(", "));
      for (const a of r.result ?? []) add(n.exchangeNetwork, a.address, a.tag);
      break;
    }
    case "htx": {
      const r = await hx(true).getDepositAddress({
        currency: asset.toLowerCase(),
        chain: n.exchangeNetwork,
      });
      check(
        r.status === "ok" || r.success === true || String(r.code) === "200",
        "HTX returned status " + r.status,
      );
      for (const a of r.data ?? []) {
        if (a.currency.toUpperCase() === asset)
          add(a.chain, a.address, a.addressTag);
      }
      break;
    }
  }
  raw = raw.filter((a) => {
    if (exchange === "coinbase") {
      return (
        normaliseNetwork(
          "coinbase",
          a.exchangeNetwork,
          a.exchangeNetwork.toLowerCase() === "hyperliquid"
            ? n.networkName
            : a.exchangeNetwork,
        ) === n.network
      );
    }
    return a.exchangeNetwork.toLowerCase() === n.exchangeNetwork.toLowerCase();
  });
  return raw.map((a) => ({
    exchange,
    asset,
    network: n.network,
    ...a,
    requiresMemo: n.requiresMemo ?? (a.memo ? true : null),
  }));
}

export async function findAddress(
  exchange: Exchange,
  asset: string,
  network: string,
  account?: string,
  testnet = false,
): Promise<DepositAddress[]> {
  const rows = await timed(fetchAsset(exchange, asset, testnet));
  const matches = rows.filter((n) => matchesNetwork(n, network));
  input(
    matches.length > 0,
    exchange + " has no matching network for " + asset + ".",
  );
  input(
    matches.length === 1,
    "More than one network matches. Use the exchange's network identifier: " +
      matches.map((n) => n.exchangeNetwork).join(", "),
  );
  const n = matches[0]!;
  input(
    n.depositEnabled !== false,
    exchange + " has disabled deposits for " + asset + " on " + n.network + ".",
  );
  const addresses = await timed(fetchAddresses(n, account));
  for (const a of addresses) {
    input(
      !(a.requiresMemo && !a.memo),
      "The exchange requires a memo for this network but did not return one.",
    );
  }
  return addresses;
}

export interface Route {
  asset: string;
  network: string;
  from: Exchange;
  to: Exchange;
  fromNetwork: string;
  toNetwork: string;
  status: "available" | "blocked" | "verify";
  reasons: string[];
  minWithdrawal: number | null;
  minDeposit: number | null;
  maxWithdrawal: number | null;
  destinationAddresses: DepositAddress[];
}

function sameContract(a: string, b: string): boolean {
  if (/^0x[0-9a-fA-F]+$/.test(a) && /^0x[0-9a-fA-F]+$/.test(b))
    return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

export function calculateRoutes(
  networks: Network[],
  from: Exchange,
  to: Exchange,
  amount?: number,
): Route[] {
  input(from !== to, "Choose different source and destination exchanges.");
  const routes: Route[] = [];
  for (const a of networks.filter((n) => n.exchange === from)) {
    for (const b of networks.filter(
      (n) =>
        n.exchange === to && n.asset === a.asset && n.network === a.network,
    )) {
      const blocked: string[] = [];
      const verify: string[] = [];
      if (a.withdrawEnabled === false)
        blocked.push("Source withdrawals are disabled.");
      if (a.withdrawEnabled === null)
        verify.push("Source withdrawal status is unknown.");
      if (b.depositEnabled === false)
        blocked.push("Destination deposits are disabled.");
      if (b.depositEnabled === null)
        verify.push("Destination deposit status is unknown.");

      if (a.contractAddress && b.contractAddress) {
        if (!sameContract(a.contractAddress, b.contractAddress))
          blocked.push(
            "The exchanges report different token contract addresses.",
          );
      } else if (
        from === "hyperliquid" ||
        to === "hyperliquid" ||
        a.contractAddress ||
        b.contractAddress
      ) {
        verify.push(
          "A token contract address is missing from one or both exchanges.",
        );
      }
      if (amount !== undefined) {
        if (a.minWithdrawal !== null && amount < a.minWithdrawal)
          blocked.push("Amount is below the source withdrawal minimum.");
        if (a.maxWithdrawal !== null && amount > a.maxWithdrawal)
          blocked.push("Amount is above the source withdrawal maximum.");
        if (b.minDeposit !== null && amount < b.minDeposit)
          blocked.push("Amount is below the destination deposit minimum.");
      }
      routes.push({
        asset: a.asset,
        network: a.network,
        from,
        to,
        fromNetwork: a.exchangeNetwork,
        toNetwork: b.exchangeNetwork,
        status: blocked.length
          ? "blocked"
          : verify.length
            ? "verify"
            : "available",
        reasons: [...blocked, ...verify],
        minWithdrawal: a.minWithdrawal,
        minDeposit: b.minDeposit,
        maxWithdrawal: a.maxWithdrawal,
        destinationAddresses: [],
      });
    }
  }
  const order = { available: 0, verify: 1, blocked: 2 };
  return routes.sort((a, b) => order[a.status] - order[b.status]);
}

export interface NetworkChange {
  exchange: Exchange;
  asset: string;
  exchangeNetwork: string;
  network: string;
  type: "added" | "removed" | "changed";
  before: Pick<
    Network,
    "depositEnabled" | "withdrawEnabled" | "contractAddress"
  > | null;
  after: Pick<
    Network,
    "depositEnabled" | "withdrawEnabled" | "contractAddress"
  > | null;
}
function state(n: Network) {
  return {
    depositEnabled: n.depositEnabled,
    withdrawEnabled: n.withdrawEnabled,
    contractAddress: n.contractAddress,
  };
}
function monitorKey(exchange: Exchange, asset: string): string {
  return exchange + "|" + asset;
}

export class NetworkMonitor {
  private previous = new Map<string, Map<string, Network>>();
  private settings: Settings;
  constructor(settings: Settings) {
    this.settings = settings;
  }

  update(report: Report): NetworkChange[] {
    const changes: NetworkChange[] = [];
    for (const exchange of this.settings.exchanges) {
      for (const asset of this.settings.assets) {
        if (
          report.errors.some(
            (e) => e.exchange === exchange && e.asset === asset,
          )
        )
          continue;
        const current = new Map(
          report.networks
            .filter((n) => n.exchange === exchange && n.asset === asset)
            .map((n) => [n.exchangeNetwork, n]),
        );
        const id = monitorKey(exchange, asset);
        const before = this.previous.get(id);
        if (before) {
          for (const name of new Set([...before.keys(), ...current.keys()])) {
            const a = before.get(name);
            const b = current.get(name);
            const n = (b ?? a)!;
            const type = !a
              ? "added"
              : !b
                ? "removed"
                : JSON.stringify(state(a)) !== JSON.stringify(state(b))
                  ? "changed"
                  : null;
            if (type)
              changes.push({
                exchange,
                asset,
                exchangeNetwork: name,
                network: n.network,
                type,
                before: a ? state(a) : null,
                after: b ? state(b) : null,
              });
          }
        }
        this.previous.set(id, current);
      }
    }
    return changes;
  }
}

type Scalar = string | number | boolean | null;
const columns = [
  "exchange",
  "asset",
  "network",
  "exchangeNetwork",
  "networkName",
  "depositEnabled",
  "withdrawEnabled",
  "minDeposit",
  "minWithdrawal",
  "maxWithdrawal",
  "confirmations",
  "requiresMemo",
  "contractAddress",
  "identifier",
] as const;

export function toCsv(rows: Network[]): string {
  const cell = (v: Scalar): string => {
    if (v === null) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [
      columns.join(","),
      ...rows.map((r) => columns.map((c) => cell(r[c])).join(",")),
    ].join("\n") + "\n"
  );
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
function formatRows(rows: object[], format: string): string {
  if (
    format === "csv" &&
    rows.every((r) => "exchange" in r && "network" in r)
  ) {
    return toCsv(rows as Network[]);
  }
  if (format === "table") {
    if (!rows.length) return "No matching records.\n";
    const table = rows.map((r) => {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        if (Array.isArray(v)) {
          o[k] =
            k === "destinationAddresses"
              ? v
                  .map(
                    (a: DepositAddress) =>
                      a.address + (a.memo ? " memo " + a.memo : ""),
                  )
                  .join("; ")
              : v.join("; ");
        } else o[k] = v ?? "unknown";
      }
      return o;
    });
    const keys =
      table[0] && "exchangeNetwork" in table[0] && "depositEnabled" in table[0]
        ? [
            "exchange",
            "asset",
            "network",
            "exchangeNetwork",
            "depositEnabled",
            "withdrawEnabled",
            "minWithdrawal",
            "requiresMemo",
            "contractAddress",
          ]
        : Object.keys(table[0]!);
    const widths = keys.map((k) =>
      Math.max(k.length, ...table.map((r) => String(r[k]).length)),
    );
    return (
      [
        keys.map((k, i) => k.padEnd(widths[i]!)).join("  "),
        ...table.map((r) =>
          keys.map((k, i) => String(r[k]).padEnd(widths[i]!)).join("  "),
        ),
      ]
        .map((l) => l.trimEnd())
        .join("\n") + "\n"
    );
  }
  return json(rows);
}

async function save(file: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(file, content, { flag: "wx", mode: 0o600 });
}
function integer(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  const n = value === undefined ? fallback : Number(value);
  input(
    (value === undefined || /^\d+$/.test(value)) &&
      Number.isInteger(n) &&
      n >= min &&
      n <= max,
    name + " must be an integer from " + min + " to " + max + ".",
  );
  return n;
}

export function publicSettings(params: URLSearchParams): Settings {
  const allowed = ["assets", "exchanges", "network", "format", "testnet"];
  for (const name of params.keys()) {
    input(allowed.includes(name), "Unknown parameter: " + name);
    input(params.getAll(name).length === 1, "Repeated parameter: " + name);
  }
  const test = params.get("testnet") ?? "false";
  input(test === "true" || test === "false", "testnet must be true or false.");
  const testnet = test === "true";
  const publicExchanges = exchanges.filter((e) => !privateNetworks.includes(e));
  let selected: Exchange[];
  if (params.has("exchanges")) {
    selected = [
      ...new Set(params.get("exchanges")!.split(",").map(exchangeName)),
    ];
    input(
      selected.every((e) => publicExchanges.includes(e)),
      "The local REST API serves public network data only.",
    );
    input(
      !testnet || selected.every((e) => e === "hyperliquid"),
      "Testnet supports only Hyperliquid.",
    );
  } else selected = testnet ? ["hyperliquid"] : publicExchanges;
  const network = params.get("network");
  input(
    network === null || (network.length > 0 && network.length <= 80),
    "Invalid network.",
  );
  return {
    exchanges: selected,
    skipped: [],
    assets: assetList(params.get("assets") ?? "USDT"),
    network,
    testnet,
  };
}

export async function startServer(port: number) {
  const cache = new Map<string, { expires: number; value: Promise<Report> }>();
  let active = 0;
  const get = (s: Settings): Promise<Report> => {
    const k = JSON.stringify(s);
    const now = Date.now();
    const hit = cache.get(k);
    if (hit && hit.expires > now) return hit.value;
    for (const [name, entry] of cache) {
      if (entry.expires <= now) cache.delete(name);
    }
    if (cache.size >= 100) cache.delete(cache.keys().next().value!);
    const value = collect(s);
    cache.set(k, { expires: now + 30_000, value });
    value.then(
      (r) => {
        if (r.partial) cache.delete(k);
      },
      () => cache.delete(k),
    );
    return value;
  };
  const server = createServer(async (req, res) => {
    const send = (
      status: number,
      body: string,
      type = "application/json; charset=utf-8",
    ) => {
      res.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      send(405, json({ error: "Use GET or HEAD." }));
      return;
    }
    if (active >= 10) {
      send(503, json({ error: "Too many concurrent requests." }));
      return;
    }
    active++;
    try {
      const base = "http://127.0.0.1";
      const url = new URL(req.url ?? "/", base);
      if (url.pathname !== "/networks" && url.pathname !== "/routes") {
        send(404, json({ error: "Unknown endpoint." }));
        return;
      }
      const params = new URLSearchParams(url.search);
      let from: Exchange | undefined;
      let to: Exchange | undefined;
      if (url.pathname === "/routes") {
        input(
          params.getAll("from").length === 1 &&
            params.getAll("to").length === 1,
          "Set from and to once each.",
        );
        input(
          !params.has("exchanges"),
          "Use from and to instead of exchanges.",
        );
        from = exchangeName(params.get("from")!);
        to = exchangeName(params.get("to")!);
        input(
          from !== to,
          "Choose different source and destination exchanges.",
        );
        params.delete("from");
        params.delete("to");
        params.set("exchanges", from + "," + to);
      }
      const settings = publicSettings(params);
      const format = params.get("format") ?? "json";
      input(
        format === "json" || (format === "csv" && url.pathname === "/networks"),
        "Unsupported format.",
      );
      const report = await get(settings);
      const failedAll =
        report.errors.length ===
        settings.exchanges.length * settings.assets.length;
      if (failedAll) {
        send(
          502,
          json({
            error: "No selected exchange returned network data.",
            errors: report.errors,
          }),
        );
        return;
      }
      if (from && to) {
        send(
          200,
          json({
            capturedAt: report.capturedAt,
            routes: calculateRoutes(report.networks, from, to),
            errors: report.errors,
            partial: report.partial,
          }),
        );
      } else if (format === "csv") {
        if (report.partial) res.setHeader("x-partial-data", "true");
        send(200, toCsv(report.networks), "text/csv; charset=utf-8");
      } else send(200, json(report));
    } catch (e) {
      send(e instanceof InputError ? 400 : 500, json({ error: errorText(e) }));
    } finally {
      active--;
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

const help = [
  "Usage: node crypto-networks-api.mts <command> [options]",
  "",
  "Commands:",
  "  list       List networks and deposit and withdrawal status",
  "  routes     Find networks connecting --from and --to",
  "  address    Read a deposit address for --exchange, --assets and --network",
  "  monitor    Report changes to network availability",
  "  serve      Serve public network data on 127.0.0.1",
  "",
  "Options:",
  "  --assets USDT,USDC    Assets (default USDT)",
  "  --exchanges LIST      Comma-separated exchanges",
  "  --network NAME        Network name or exchange identifier",
  "  --from EXCHANGE       Source exchange for routes",
  "  --to EXCHANGE         Destination exchange for routes",
  "  --amount NUMBER       Amount to compare with transfer limits",
  "  --include-address     Add destination deposit addresses to routes",
  "  --exchange EXCHANGE   Exchange for address",
  "  --account ADDRESS     Hyperliquid account or Coinbase account ID",
  "  --format FORMAT       json, csv or table",
  "  --out FILE            Save output to a new file",
  "  --samples NUMBER      Monitoring samples (default 10)",
  "  --every SECONDS       Seconds between samples (default 300)",
  "  --port NUMBER         Local server port (default 8798)",
  "  --testnet             Read Hyperliquid Testnet",
  "  --help                Show this help",
  "",
].join("\n");

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      assets: { type: "string" },
      exchanges: { type: "string" },
      network: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      amount: { type: "string" },
      "include-address": { type: "boolean" },
      exchange: { type: "string" },
      account: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      samples: { type: "string" },
      every: { type: "string" },
      port: { type: "string" },
      testnet: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !positionals.length) {
    process.stdout.write(help);
    return;
  }
  input(positionals.length === 1, "Specify one command.");
  const command = positionals[0]!;
  const common = ["assets", "network", "format", "out", "testnet"];
  const allowed: Record<string, string[]> = {
    list: [...common, "exchanges"],
    routes: [...common, "from", "to", "amount", "include-address", "account"],
    address: [...common, "exchange", "account"],
    monitor: [
      "assets",
      "network",
      "exchanges",
      "out",
      "testnet",
      "samples",
      "every",
    ],
    serve: ["port"],
  };
  input(Object.hasOwn(allowed, command), "Unknown command: " + command);
  for (const name of Object.keys(v)) {
    input(
      allowed[command]!.includes(name),
      "--" + name + " is not supported by " + command + ".",
    );
  }
  if (command === "serve") {
    const port = integer(v.port, 8798, "--port", 1, 65535);
    const server = await startServer(port);
    console.error("Listening on http://127.0.0.1:" + port);
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => server.close());
    return;
  }

  const format = v.format ?? "json";
  input(
    ["json", "csv", "table"].includes(format),
    "Use --format json, csv or table.",
  );
  input(
    format !== "csv" || command === "list",
    "CSV output is supported by list.",
  );
  const assets = assetList(v.assets ?? "USDT");
  const testnet = v.testnet ?? false;
  const network = v.network ?? null;
  input(
    network === null || network.trim().length > 0,
    "--network cannot be empty.",
  );

  if (command === "address") {
    input(Boolean(v.exchange && network), "Set --exchange and --network.");
    input(
      assets.length === 1,
      "Read a deposit address for one asset at a time.",
    );
    const exchange = exchangeName(v.exchange!);
    input(
      !testnet || exchange === "hyperliquid",
      "Testnet supports only Hyperliquid.",
    );
    input(
      !v.account || exchange === "hyperliquid" || exchange === "coinbase",
      "--account is supported for Hyperliquid and Coinbase.",
    );
    const addresses = await findAddress(
      exchange,
      assets[0]!,
      network!,
      v.account,
      testnet,
    );
    const content = formatRows(addresses, format);
    if (v.out) await save(v.out, content);
    process.stdout.write(content);
    if (!addresses.length) process.exitCode = 1;
    return;
  }

  let from: Exchange | undefined;
  let to: Exchange | undefined;
  let amount: number | undefined;
  if (command === "routes") {
    input(Boolean(v.from && v.to), "Set --from and --to.");
    from = exchangeName(v.from!);
    to = exchangeName(v.to!);
    input(from !== to, "Choose different source and destination exchanges.");
    if (v.amount !== undefined) {
      amount = Number(v.amount);
      input(
        /^\d+(\.\d+)?$/.test(v.amount) && Number.isFinite(amount) && amount > 0,
        "--amount must be a positive number.",
      );
    }
    input(
      !v.account ||
        Boolean(
          v["include-address"] && (to === "hyperliquid" || to === "coinbase"),
        ),
      "--account requires --include-address and a Hyperliquid or Coinbase destination.",
    );
  }
  const selection = selectExchanges(
    from && to ? from + "," + to : v.exchanges,
    testnet,
  );
  const settings: Settings = { ...selection, assets, network, testnet };

  if (command === "monitor") {
    const samples = integer(v.samples, 10, "--samples", 1, 10000);
    const every = integer(v.every, 300, "--every", 30, 86400);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (v.out) await save(v.out, "");
    const monitor = new NetworkMonitor(settings);
    try {
      for (let i = 0; i < samples && !controller.signal.aborted; i++) {
        const report = await collect(settings);
        const record =
          JSON.stringify({
            capturedAt: report.capturedAt,
            initial: i === 0,
            observedNetworks: report.networks.length,
            changes: monitor.update(report),
            skipped: report.skipped,
            errors: report.errors,
          }) + "\n";
        process.stdout.write(record);
        if (v.out) await appendFile(v.out, record);
        if (report.partial) process.exitCode = 1;
        if (i < samples - 1) {
          try {
            await sleep(every * 1000, undefined, { signal: controller.signal });
          } catch (e) {
            if (!controller.signal.aborted) throw e;
          }
        }
      }
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  }

  const report = await collect(settings);
  let content: string;
  if (command === "routes" && from && to) {
    const routes = calculateRoutes(report.networks, from, to, amount);
    if (v["include-address"]) {
      for (const route of routes) {
        if (route.status === "blocked") continue;
        const destination = report.networks.find(
          (n) =>
            n.exchange === to &&
            n.asset === route.asset &&
            n.exchangeNetwork === route.toNetwork,
        )!;
        try {
          route.destinationAddresses = await timed(
            fetchAddresses(destination, v.account),
          );
          if (!route.destinationAddresses.length)
            route.reasons.push("No destination deposit address was returned.");
          if (
            route.destinationAddresses.some((a) => a.requiresMemo && !a.memo)
          ) {
            route.destinationAddresses = [];
            route.reasons.push(
              "The destination did not return the required memo.",
            );
          }
          if (!route.destinationAddresses.length) route.status = "verify";
        } catch (e) {
          route.status = "verify";
          route.reasons.push(
            "Destination address request failed: " + errorText(e),
          );
          report.errors.push({
            exchange: to,
            asset: route.asset,
            error: errorText(e),
          });
          report.partial = true;
        }
      }
    }
    content =
      format === "json"
        ? json({
            capturedAt: report.capturedAt,
            environment: report.environment,
            routes,
            missing: report.missing,
            errors: report.errors,
            partial: report.partial,
          })
        : formatRows(routes, format);
    if (format !== "json" && report.errors.length)
      console.error(json({ errors: report.errors }).trimEnd());
    if (report.partial) process.exitCode = 1;
  } else {
    content =
      format === "json" ? json(report) : formatRows(report.networks, format);
    if (report.skipped.length)
      console.error(
        "Skipped exchanges without API credentials: " +
          report.skipped.join(", "),
      );
    if (format !== "json" && report.errors.length)
      console.error(json({ errors: report.errors }).trimEnd());
    if (report.partial) process.exitCode = 1;
  }
  if (v.out) await save(v.out, content);
  process.stdout.write(content);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((e) => {
    console.error(errorText(e));
    process.exitCode = 1;
  });
}

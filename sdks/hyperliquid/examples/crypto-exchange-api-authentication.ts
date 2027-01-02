import { writeFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type ExtraAgent,
} from '@siebly/hyperliquid-api';
import {
  MainClient as BinanceClient,
  type APIPermissions as BinancePermissions,
} from 'binance';
import {
  RestClientV5 as BybitClient,
  type ApiKeyInfoV5 as BybitKey,
} from 'bybit-api';
import {
  RestClient as OkxClient,
  type AccountConfiguration as OkxAccount,
} from 'okx-api';
import {
  RestClientV3 as BitgetClient,
  type AccountInfoV3 as BitgetAccount,
} from 'bitget-api';
import {
  SpotClient as KucoinClient,
  type ApiKeyInfo as KucoinKey,
} from 'kucoin-api';
import {
  RestClient as GateClient,
  type AccountMainKey as GateKey,
} from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import {
  SpotClient as KrakenClient,
  type SpotApiKeyInfo as KrakenKey,
} from '@siebly/kraken-api';
import {
  SpotClient as HtxClient,
  type SpotSubUserApiKey as HtxKey,
} from '@siebly/htx-api';

const required = {
  hyperliquid: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
  binance: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  bybit: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  okx: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  bitget: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  kucoin: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  gateio: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  coinbase: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
  kraken: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'],
  htx: ['HTX_API_KEY', 'HTX_API_SECRET'],
} as const;

export type Exchange = keyof typeof required;
export type Profile = 'read-only' | 'trade';
type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;
type CoinbasePermissions = Awaited<
  ReturnType<CoinbaseClient['getApiKeyPermissions']>
>;

export class CheckError extends Error {}

function isExchange(value: string): value is Exchange {
  return Object.hasOwn(required, value);
}
export const exchanges: Exchange[] = Object.keys(required).filter(isExchange);
const http = { timeout: 10_000 };
const day = 24 * 60 * 60 * 1000;

function obj(value: unknown): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CheckError('The exchange returned an unexpected response.');
  }
  return value as Obj;
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new CheckError('The exchange returned an unexpected list.');
  }
  return [...value] as string[];
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new CheckError(
      'The exchange returned an unexpected permission value.',
    );
  }
  return value;
}
function split(value: unknown): string[] {
  if (typeof value !== 'string') {
    throw new CheckError(
      'The exchange returned an unexpected permission list.',
    );
  }
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export interface Access {
  read: string[];
  trading: string[];
  funds: string[];
  unknown: string[];
  canRead: boolean;
  ipRestricted: boolean | null;
  expiresAt: string | null;
  permissionsKnown: boolean;
  problems: string[];
  notices: string[];
}

export interface Report {
  exchange: Exchange;
  credentials: 'current' | 'replacement';
  status: 'pass' | 'review' | 'error';
  requestSucceeded: boolean;
  access: Access | null;
  error: string | null;
}

export interface Audit {
  version: 1;
  checkedAt: string;
  profile: Profile;
  hyperliquidNetwork: 'mainnet' | 'testnet';
  reports: Report[];
}

function emptyAccess(): Access {
  return {
    read: [],
    trading: [],
    funds: [],
    unknown: [],
    canRead: true,
    ipRestricted: null,
    expiresAt: null,
    permissionsKnown: true,
    problems: [],
    notices: [],
  };
}

function classify(
  a: Access,
  permissions: string[],
  read: string[],
  trading: string[],
  funds: string[],
) {
  for (const p of new Set(permissions)) {
    if (read.includes(p)) a.read.push(p);
    else if (trading.includes(p)) a.trading.push(p);
    else if (funds.includes(p)) a.funds.push(p);
    // Unknown values are not copied into the report.
    else a.unknown.push('unrecognised permission');
  }
  a.unknown = [...new Set(a.unknown)];
}

function whitelist(a: Access, value: unknown) {
  const ips =
    typeof value === 'string'
      ? split(value)
      : value == null
        ? []
        : strings(value);
  a.ipRestricted =
    ips.length > 0 &&
    ips.every(
      (ip) =>
        ip.trim() !== '' &&
        !['*', '0.0.0.0', '0.0.0.0/0', '::', '::/0'].includes(ip.trim()),
    );
}

function expiry(a: Access, value: unknown, seconds = false) {
  if (value === undefined || value === null || value === '' || value === 0)
    return;
  let time: number;
  if (typeof value === 'number') time = seconds ? value * 1000 : value;
  else if (typeof value === 'string') {
    time = /^\d+$/.test(value)
      ? Number(value) * (seconds ? 1000 : 1)
      : Date.parse(value);
  } else time = NaN;
  if (!Number.isFinite(time) || Number.isNaN(new Date(time).getTime())) {
    a.notices.push(
      'The exchange returned an expiry value that could not be read.',
    );
    return;
  }
  if (time <= 0) return;
  a.expiresAt = new Date(time).toISOString();
}

export function binanceAccess(info: BinancePermissions): Access {
  const a = emptyAccess();
  const data = obj(info);
  a.canRead = bool(info.enableReading);
  a.ipRestricted = bool(info.ipRestrict);
  const enabled: string[] = [];
  for (const [name, value] of Object.entries(data)) {
    if (!/^(enable|permits|can)/.test(name) || value === undefined) continue;
    if (bool(value)) enabled.push(name);
  }
  classify(
    a,
    enabled,
    ['enableReading', 'enableFixReadOnly'],
    [
      'enableSpotAndMarginTrading',
      'enableMargin',
      'enableFutures',
      'enableVanillaOptions',
      'enableFixApiTrade',
      'enablePortfolioMarginTrading',
    ],
    ['enableWithdrawals', 'enableInternalTransfer', 'permitsUniversalTransfer'],
  );
  return a;
}

export function bybitAccess(info: BybitKey): Access {
  const a = emptyAccess();
  obj(info);
  if (info.readOnly !== 0 && info.readOnly !== 1) {
    throw new CheckError('Bybit returned an unknown read-only setting.');
  }
  whitelist(a, strings(info.ips));
  const permissions = obj(info.permissions);
  for (const [group, value] of Object.entries(permissions)) {
    if (value === undefined) continue;
    for (const permission of strings(value)) {
      const funds =
        (group === 'Wallet' &&
          !['AccountTransferRead', 'QueryWithdraw', 'WithdrawRead'].includes(
            permission,
          )) ||
        group === 'FiatP2P';
      if (funds) a.funds.push(group + '.' + permission);
      else if (info.readOnly === 1) a.read.push(group + '.' + permission);
      else if (
        [
          'ContractTrade',
          'Spot',
          'Options',
          'Derivatives',
          'CopyTrading',
          'BlockTrade',
        ].includes(group)
      )
        a.trading.push(group + '.' + permission);
      else a.unknown.push('unrecognised permission');
    }
  }
  a.unknown = [...new Set(a.unknown)];
  a.canRead =
    a.read.length + a.trading.length + a.funds.length + a.unknown.length > 0;
  expiry(a, info.expiredAt);
  return a;
}

export function okxAccess(info: OkxAccount): Access {
  const a = emptyAccess();
  obj(info);
  const p = split(info.perm);
  a.canRead = p.includes('read_only');
  classify(a, p, ['read_only'], ['trade'], ['withdraw']);
  whitelist(a, info.ip);
  return a;
}

export function bitgetAccess(info: BitgetAccount): Access {
  const a = emptyAccess();
  obj(info);
  const mode = String(info.permType).replace(/[_-]/g, '');
  if (mode !== 'readonly' && mode !== 'readandwrite') {
    throw new CheckError('Bitget returned an unrecognised permission mode.');
  }
  whitelist(a, info.ips);
  for (const p of strings(info.permissions)) {
    if (p === 'withdraw') a.funds.push(p);
    else if (p === 'uta_trade' || p === 'uta_mgt') {
      if (mode === 'readonly') a.read.push(p);
      else a.trading.push(p);
    } else if (p === 'copy_futures_position' || p === 'copy_futures_order') {
      if (mode === 'readonly') a.read.push(p);
      else a.trading.push(p);
    } else a.unknown.push('unrecognised permission');
  }
  a.unknown = [...new Set(a.unknown)];
  return a;
}

export function kucoinAccess(info: KucoinKey): Access {
  const a = emptyAccess();
  obj(info);
  const p = split(info.permission);
  a.canRead = p.includes('General');
  classify(
    a,
    p,
    ['General'],
    ['Spot', 'Margin', 'Futures', 'Unified'],
    ['Transfer', 'Withdrawal', 'InnerTransfer', 'Withdraw'],
  );
  whitelist(a, info.ipWhitelist);
  expiry(a, info.expiredAt);
  return a;
}

export function gateAccess(info: GateKey): Access {
  const a = emptyAccess();
  obj(info);
  whitelist(a, strings(info.ip_whitelist ?? []));
  if (info.state !== 1) {
    a.notices.push('Check the key status in Gate.io API Management.');
  }
  if (!Array.isArray(info.perms)) {
    throw new CheckError('Gate.io returned an unexpected permission list.');
  }
  const funds = ['withdraw', 'withdrawal', 'transfer', 'wallet'];
  for (const p of info.perms) {
    obj(p);
    if (typeof p.name !== 'string') {
      throw new CheckError('Gate.io returned an unexpected permission.');
    }
    if (bool(p.read_only)) a.read.push(p.name + ':read');
    else if (funds.includes(p.name)) a.funds.push(p.name + ':write');
    else if (
      [
        'spot',
        'margin',
        'futures',
        'delivery',
        'options',
        'unified',
        'account',
      ].includes(p.name)
    )
      a.trading.push(p.name + ':write');
    else a.unknown.push('unrecognised permission');
  }
  a.unknown = [...new Set(a.unknown)];
  a.canRead =
    a.read.length + a.trading.length + a.funds.length + a.unknown.length > 0;
  return a;
}

export function coinbaseAccess(info: CoinbasePermissions): Access {
  const a = emptyAccess();
  obj(info);
  a.canRead = bool(info.can_view);
  if (a.canRead) a.read.push('can_view');
  if (bool(info.can_trade)) a.trading.push('can_trade');
  if (bool(info.can_transfer)) a.funds.push('can_transfer');
  const receive = obj(info).can_receive;
  if (receive !== undefined && bool(receive)) a.funds.push('can_receive');
  a.notices.push(
    'This Coinbase response does not include the IP allowlist. Check it in Coinbase Developer Platform.',
  );
  return a;
}

export function krakenAccess(info: KrakenKey): Access {
  const a = emptyAccess();
  obj(info);
  const p = strings(info.permissions);
  classify(
    a,
    p,
    [
      'query-funds',
      'query-open-trades',
      'query-closed-trades',
      'query-ledger',
      'create-ws-token',
    ],
    ['modify-trades', 'close-trades'],
    [
      'add-funds',
      'withdraw-funds',
      'add-withdraw-address',
      'update-withdraw-address',
    ],
  );
  a.canRead = a.read.length > 0;
  whitelist(a, strings(info.ip_allowlist));
  expiry(a, info.valid_until, true);
  return a;
}

export function htxAccess(info: HtxKey): Access {
  const a = emptyAccess();
  obj(info);
  const p = split(info.permission);
  a.canRead = p.includes('readOnly');
  classify(a, p, ['readOnly'], ['trade'], ['withdraw']);
  whitelist(a, info.ipAddresses);
  if (info.status !== 'normal') {
    a.problems.push('HTX reports that this API key is not in normal status.');
  }
  return a;
}

export function evaluate(
  a: Access,
  profile: Profile,
  now = Date.now(),
): Access {
  if (!a.canRead) a.problems.push('The credentials cannot read account data.');
  if (a.funds.length) {
    a.problems.push(
      'Disable withdrawal, transfer and other fund movement permissions: ' +
        a.funds.join(', ') +
        '.',
    );
  }
  if (profile === 'read-only' && a.trading.length) {
    a.problems.push(
      'Use a read-only key. This key has trading or management permissions.',
    );
  }
  if (profile === 'trade' && a.permissionsKnown && !a.trading.length) {
    a.problems.push('The trade profile requires a trading permission.');
  }
  if (a.unknown.length) {
    a.problems.push('Review the additional permissions on the exchange.');
  }
  if (a.ipRestricted === false) {
    a.problems.push(
      'Set a strict IP whitelist containing only the outbound addresses of your server.',
    );
  }
  if (!a.permissionsKnown) {
    a.problems.push('The key permissions could not be verified.');
  }
  if (a.expiresAt) {
    const remaining = Date.parse(a.expiresAt) - now;
    if (remaining <= 0) a.problems.push('The credentials have expired.');
    else if (remaining <= 14 * day) {
      a.notices.push('The credentials expire within 14 days.');
    }
  }
  return a;
}

function variable(name: string, replacement: boolean): string {
  return replacement ? 'NEW_' + name : name;
}

export function loadCredentials(
  exchange: Exchange,
  env: Env,
  replacement = false,
): string[] {
  return required[exchange].map((name) => {
    const key = variable(name, replacement);
    const value = env[key];
    if (!value) throw new CheckError('Set ' + key + '.');
    if (exchange === 'coinbase' && name === 'COINBASE_API_SECRET') {
      return value.replace(/\\n/g, '\n').trim();
    }
    if (value !== value.trim()) {
      throw new CheckError(
        'Remove leading or trailing whitespace from ' + key + '.',
      );
    }
    return value;
  });
}

async function limited<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CheckError('The request timed out.')),
          15_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function matchesKey(returned: string, configured: string): boolean {
  if (returned === configured) return true;
  const match = /^([A-Za-z0-9]{4,})\*+([A-Za-z0-9]*)$/.exec(returned);
  if (!match) return false;
  const start = match[1]!;
  const end = match[2]!;
  return (
    configured.length > start.length + end.length &&
    configured.startsWith(start) &&
    configured.endsWith(end)
  );
}

function unknownPermissions(a: Access, message: string): Access {
  a.permissionsKnown = false;
  a.notices.push(message);
  return a;
}

export function hyperliquidAccess(
  agents: ExtraAgent[],
  profile: Profile,
  apiWallet?: string,
  now = Date.now(),
): Access {
  if (!Array.isArray(agents)) {
    throw new CheckError('Hyperliquid returned an unexpected API wallet list.');
  }
  const a = emptyAccess();
  a.read.push('public account data');
  a.notices.push(
    'Hyperliquid account queries use a public address. This check does not load a private key.',
  );
  const active = agents.filter((agent) => {
    obj(agent);
    if (typeof agent.address !== 'string') {
      throw new CheckError('Hyperliquid returned an unexpected API wallet.');
    }
    return agent.validUntil === null || agent.validUntil > now;
  });
  a.notices.push('Active API wallets on this account: ' + active.length + '.');
  if (apiWallet) {
    const selected = agents.find(
      (agent) => agent.address.toLowerCase() === apiWallet.toLowerCase(),
    );
    if (!selected) {
      throw new CheckError(
        'The selected API wallet is not listed for this Hyperliquid account.',
      );
    }
    a.trading.push('API wallet trading');
    expiry(a, selected.validUntil);
  } else if (profile === 'trade') {
    a.problems.push(
      'Set the public address of the API wallet to check a specific trading wallet.',
    );
  } else if (active.length) {
    a.notices.push(
      'Other applications may use the API wallets listed for this account. Review them with the Hyperliquid account permissions guide.',
    );
  }
  return a;
}

export async function readAccess(
  exchange: Exchange,
  env: Env,
  profile: Profile,
  replacement = false,
  testnet = false,
): Promise<Access> {
  const [key = '', secret = '', passphrase = ''] = loadCredentials(
    exchange,
    env,
    replacement,
  );
  switch (exchange) {
    case 'hyperliquid': {
      if (!/^0x[0-9a-fA-F]{40}$/.test(key)) {
        throw new CheckError(
          'Use a public Hyperliquid address starting with 0x.',
        );
      }
      const wallet =
        env[variable('HYPERLIQUID_API_WALLET_ADDRESS', replacement)];
      if (wallet && !/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
        throw new CheckError(
          'Use the public address of the Hyperliquid API wallet, not its private key.',
        );
      }
      const client = new HyperliquidClient({ testnet }, http);
      const [role, agents] = await limited(
        Promise.all([
          client.getUserRole({ user: key }),
          client.getExtraAgents({ user: key }),
        ]),
      );
      if (role.role === 'missing') {
        throw new CheckError(
          'Hyperliquid did not find this account on the selected network.',
        );
      }
      if (role.role === 'agent') {
        throw new CheckError(
          'Use the main account address as the account address. Put the API wallet address in HYPERLIQUID_API_WALLET_ADDRESS.',
        );
      }
      if (wallet) {
        const walletRole = await limited(client.getUserRole({ user: wallet }));
        if (
          walletRole.role !== 'agent' ||
          walletRole.data.user.toLowerCase() !== key.toLowerCase()
        ) {
          throw new CheckError(
            'The selected Hyperliquid API wallet is not approved for this account.',
          );
        }
      }
      return hyperliquidAccess(agents, profile, wallet || undefined);
    }
    case 'binance':
      return binanceAccess(
        await limited(
          new BinanceClient(
            { api_key: key, api_secret: secret },
            http,
          ).getApiKeyPermissions(),
        ),
      );
    case 'bybit': {
      const r = await limited(
        new BybitClient({ key, secret }, http).getQueryApiKey(),
      );
      if (r.retCode !== 0)
        throw new CheckError('Bybit rejected the API key request.');
      return bybitAccess(r.result);
    }
    case 'okx': {
      const r = await limited(
        new OkxClient(
          { apiKey: key, apiSecret: secret, apiPass: passphrase },
          http,
        ).getAccountConfiguration(),
      );
      if (!Array.isArray(r) || !r[0]) {
        throw new CheckError('OKX returned no account configuration.');
      }
      return okxAccess(r[0]);
    }
    case 'bitget': {
      const r = await limited(
        new BitgetClient(
          { apiKey: key, apiSecret: secret, apiPass: passphrase },
          http,
        ).getAccountInfo(),
      );
      if (r.code !== '00000')
        throw new CheckError('Bitget rejected the account request.');
      return bitgetAccess(r.data);
    }
    case 'kucoin': {
      const r = await limited(
        new KucoinClient(
          { apiKey: key, apiSecret: secret, apiPassphrase: passphrase },
          http,
        ).getApikeyInfo(),
      );
      if (r.code !== '200000')
        throw new CheckError('KuCoin rejected the API key request.');
      return kucoinAccess(r.data);
    }
    case 'gateio': {
      const client = new GateClient({ apiKey: key, apiSecret: secret }, http);
      const detail = await limited(client.getAccountDetail());
      obj(detail);
      try {
        const keys = await limited(client.getAccountMainKeys());
        if (!Array.isArray(keys)) {
          throw new CheckError('Gate.io returned an unexpected key list.');
        }
        const matches = keys.filter(
          (k) =>
            typeof k.key === 'string' &&
            matchesKey(k.key, key) &&
            k.user_id === detail.user_id,
        );
        if (matches.length === 1 && matches[0]) return gateAccess(matches[0]);
      } catch {
        // The signed account request succeeded, but the key list may be unavailable.
      }
      const a = unknownPermissions(
        emptyAccess(),
        'Gate.io accepted the account request. Check this key in Gate.io API Management if it is a subaccount key or the key list is unavailable.',
      );
      whitelist(a, detail.ip_whitelist);
      return a;
    }
    case 'coinbase':
      return coinbaseAccess(
        await limited(
          new CoinbaseClient(
            { apiKey: key, apiSecret: secret },
            http,
          ).getApiKeyPermissions(),
        ),
      );
    case 'kraken': {
      const r = await limited(
        new KrakenClient(
          { apiKey: key, apiSecret: secret },
          http,
        ).getApiKeyInfo(),
      );
      if (!Array.isArray(r.error) || r.error.length) {
        throw new CheckError('Kraken rejected the API key request.');
      }
      return krakenAccess(r.result);
    }
    case 'htx': {
      const client = new HtxClient({ apiKey: key, apiSecret: secret }, http);
      const uid = await limited(client.getUserUid());
      if (
        uid.status !== 'ok' ||
        !Number.isSafeInteger(uid.data) ||
        uid.data <= 0
      ) {
        throw new CheckError('HTX rejected the account request.');
      }
      try {
        const r = await limited(
          client.getSubUserApiKey({ uid: uid.data, accessKey: key }),
        );
        if (r.status === 'ok' && Array.isArray(r.data)) {
          const matches = r.data.filter((k) => k.accessKey === key);
          if (matches.length === 1 && matches[0]) return htxAccess(matches[0]);
        }
      } catch {
        // HTX subaccount keys may not be able to list their own permissions.
      }
      return unknownPermissions(
        emptyAccess(),
        'HTX accepted the account request, but did not return this key. Check subaccount keys through the HTX main account.',
      );
    }
  }
}

function httpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const e = error as Obj;
  const candidates: unknown[] = [e.status, e.statusCode, e.code];
  if (typeof e.response === 'object' && e.response !== null) {
    candidates.push((e.response as Obj).status);
  }
  for (const value of candidates) {
    if (
      typeof value === 'number' &&
      [400, 401, 403, 404, 429, 500, 502, 503, 504].includes(value)
    )
      return value;
  }
  return null;
}

export function safeError(error: unknown): string {
  if (error instanceof CheckError) return error.message;
  const status = httpStatus(error);
  if (status === 429)
    return 'HTTP 429: rate limited. Wait before running the check again.';
  if (status !== null && status >= 500) {
    return 'HTTP ' + status + ': exchange server error. Try again later.';
  }
  return (
    (status === null ? '' : 'HTTP ' + status + ': ') +
    'The exchange request failed. Check the credentials, environment, permissions, IP whitelist and server clock.'
  );
}

export async function checkExchange(
  exchange: Exchange,
  env: Env,
  profile: Profile,
  replacement = false,
  testnet = false,
): Promise<Report> {
  const credentials = replacement ? 'replacement' : 'current';
  try {
    const access = evaluate(
      await readAccess(exchange, env, profile, replacement, testnet),
      profile,
    );
    return {
      exchange,
      credentials,
      status: access.problems.length ? 'review' : 'pass',
      requestSucceeded: true,
      access,
      error: null,
    };
  } catch (error) {
    return {
      exchange,
      credentials,
      status: 'error',
      requestSucceeded: false,
      access: null,
      error: safeError(error),
    };
  }
}

async function serverTime(exchange: Exchange): Promise<number | null> {
  switch (exchange) {
    case 'hyperliquid':
      return null;
    case 'binance':
      return new BinanceClient(undefined, http).getServerTime();
    case 'bybit': {
      const r = await new BybitClient(undefined, http).getServerTime();
      if (r.retCode !== 0) throw new CheckError('Bybit returned a time error.');
      return Number(r.result.timeNano) / 1_000_000;
    }
    case 'okx':
      return new OkxClient(undefined, http).getServerTime();
    case 'bitget': {
      const r = await new BitgetClient(undefined, http).getServerTime();
      if (r.code !== '00000')
        throw new CheckError('Bitget returned a time error.');
      return Number(r.data.serverTime);
    }
    case 'kucoin': {
      const r = await new KucoinClient(undefined, http).getServerTime();
      if (r.code !== '200000')
        throw new CheckError('KuCoin returned a time error.');
      return Number(r.data);
    }
    case 'gateio':
      return (await new GateClient(undefined, http).getServerTime())
        .server_time;
    case 'coinbase':
      return Number(
        (await new CoinbaseClient(undefined, http).getServerTime()).epochMillis,
      );
    case 'kraken': {
      const r = await new KrakenClient(undefined, http).getServerTime();
      if (r.error.length) throw new CheckError('Kraken returned a time error.');
      return r.result.unixtime * 1000;
    }
    case 'htx': {
      const r = await new HtxClient(undefined, http).getTimestamp();
      if (r.status !== 'ok') throw new CheckError('HTX returned a time error.');
      return r.data;
    }
  }
}

export async function checkClocks(selected: Exchange[]) {
  return Promise.all(
    selected.map(async (exchange) => {
      const before = Date.now();
      try {
        if (exchange === 'hyperliquid') {
          return {
            exchange,
            offsetMs: null,
            roundTripMs: null,
            status: 'not checked',
          };
        }
        const server = await limited(serverTime(exchange));
        const after = Date.now();
        if (server === null || !Number.isFinite(server) || server <= 0) {
          throw new CheckError('Invalid server time.');
        }
        const offsetMs = Math.round(server - (before + after) / 2);
        return {
          exchange,
          offsetMs,
          roundTripMs: after - before,
          status: Math.abs(offsetMs) > 5000 ? 'synchronise clock' : 'pass',
        };
      } catch {
        return {
          exchange,
          offsetMs: null,
          roundTripMs: null,
          status: 'error',
        };
      }
    }),
  );
}

function compared(a: Access) {
  return {
    read: [...a.read].sort(),
    trading: [...a.trading].sort(),
    funds: [...a.funds].sort(),
    unknown: [...a.unknown].sort(),
    canRead: a.canRead,
    ipRestricted: a.ipRestricted,
    expiresAt: a.expiresAt,
    permissionsKnown: a.permissionsKnown,
  };
}

export function compareReports(before: Audit, after: Audit) {
  if (
    !before ||
    before.version !== 1 ||
    !Array.isArray(before.reports) ||
    before.hyperliquidNetwork !== after.hyperliquidNetwork
  ) {
    throw new CheckError(
      'Use a saved audit from this program and the same Hyperliquid network.',
    );
  }
  const changes: {
    exchange: Exchange;
    change: string;
    before?: unknown;
    after?: unknown;
  }[] = [];
  for (const exchange of exchanges) {
    const old = before.reports.find(
      (r) => r.exchange === exchange && r.credentials === 'current',
    );
    const current = after.reports.find(
      (r) => r.exchange === exchange && r.credentials === 'current',
    );
    if (!old && current) changes.push({ exchange, change: 'added' });
    else if (old && !current) changes.push({ exchange, change: 'removed' });
    else if (old && current) {
      if (!old.access || !current.access) {
        if (old.status !== current.status || !current.access) {
          changes.push({
            exchange,
            change: 'check unavailable or changed',
            before: old.status,
            after: current.status,
          });
        }
      } else if (
        JSON.stringify(compared(old.access)) !==
        JSON.stringify(compared(current.access))
      ) {
        changes.push({
          exchange,
          change: 'permissions changed',
          before: compared(old.access),
          after: compared(current.access),
        });
      }
    }
  }
  return changes;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      exchanges: { type: 'string' },
      profile: { type: 'string', default: 'read-only' },
      output: { type: 'string' },
      compare: { type: 'string' },
      testnet: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'check';
  if (values.help) {
    console.log(
      'Usage: crypto-exchange-api-authentication.mts [env|check|clock|rotate] [--exchanges hyperliquid,binance] [--profile read-only|trade] [--output report.json] [--compare previous.json] [--testnet] [--json]',
    );
    return;
  }
  if (
    positionals.length > 1 ||
    !['env', 'check', 'clock', 'rotate'].includes(command)
  ) {
    throw new CheckError('Choose env, check, clock or rotate.');
  }
  if (values.profile !== 'read-only' && values.profile !== 'trade') {
    throw new CheckError('Profile must be read-only or trade.');
  }
  const profile: Profile = values.profile;
  if (command === 'env') {
    for (const exchange of exchanges) {
      console.log(exchange + ': ' + required[exchange].join(', '));
    }
    return;
  }

  const env = process.env;
  let selected: Exchange[];
  if (values.exchanges !== undefined) {
    selected = [
      ...new Set(
        values.exchanges.split(',').map((value) => {
          const name = value.trim().toLowerCase();
          if (!isExchange(name)) throw new CheckError('Unknown exchange name.');
          return name;
        }),
      ),
    ];
  } else if (command === 'clock') {
    selected = exchanges;
  } else {
    selected = exchanges.filter((exchange) =>
      required[exchange].some(
        (name) => env[variable(name, command === 'rotate')] !== undefined,
      ),
    );
  }
  if (!selected.length) {
    throw new CheckError(
      'No exchange credentials found. Run the env command for the variable names.',
    );
  }
  if (
    values.testnet &&
    (command === 'clock' || selected.some((e) => e !== 'hyperliquid'))
  ) {
    throw new CheckError(
      '--testnet is available only with --exchanges hyperliquid for check or rotate.',
    );
  }

  if (command === 'clock') {
    if (values.output || values.compare) {
      throw new CheckError('--output and --compare apply to check or rotate.');
    }
    const clocks = await checkClocks(selected);
    if (values.json) console.log(JSON.stringify(clocks, null, 2));
    else console.table(clocks);
    if (
      clocks.some(
        (c) => c.status === 'error' || c.status === 'synchronise clock',
      )
    ) {
      process.exitCode = 1;
    }
    return;
  }

  let previous: Audit | undefined;
  if (values.compare) {
    try {
      previous = JSON.parse(await readFile(values.compare, 'utf8')) as Audit;
    } catch {
      throw new CheckError('Could not read the previous audit JSON file.');
    }
  }

  const groups = await Promise.all(
    selected.map(async (exchange): Promise<Report[]> => {
      if (command !== 'rotate') {
        return [
          await checkExchange(exchange, env, profile, false, values.testnet),
        ];
      }
      const [current, replacement] = await Promise.all([
        checkExchange(exchange, env, profile, false, values.testnet),
        checkExchange(exchange, env, profile, true, values.testnet),
      ]);
      try {
        const old = loadCredentials(exchange, env, false);
        const next = loadCredentials(exchange, env, true);
        const same =
          exchange === 'hyperliquid'
            ? Boolean(env.HYPERLIQUID_API_WALLET_ADDRESS) &&
              env.HYPERLIQUID_API_WALLET_ADDRESS?.toLowerCase() ===
                env.NEW_HYPERLIQUID_API_WALLET_ADDRESS?.toLowerCase()
            : old[0] === next[0] || old[1] === next[1];
        if (same && replacement.access) {
          replacement.access.problems.push(
            'The replacement reuses the current credentials.',
          );
          replacement.status = 'review';
        }
        if (
          exchange === 'hyperliquid' &&
          old[0]?.toLowerCase() !== next[0]?.toLowerCase() &&
          replacement.access
        ) {
          replacement.access.problems.push(
            'The replacement belongs to a different Hyperliquid account.',
          );
          replacement.status = 'review';
        }
      } catch {
        // Missing current credentials do not prevent checking the replacement.
      }
      return [current, replacement];
    }),
  );

  const audit: Audit = {
    version: 1,
    checkedAt: new Date().toISOString(),
    profile,
    hyperliquidNetwork: values.testnet ? 'testnet' : 'mainnet',
    reports: groups.flat(),
  };
  const changes = previous ? compareReports(previous, audit) : undefined;
  const result = changes ? { ...audit, changes } : audit;
  if (values.output) {
    try {
      await writeFile(values.output, JSON.stringify(result, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
    } catch {
      throw new CheckError(
        'Could not create the output file. Choose a new file name.',
      );
    }
  }
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.table(
      audit.reports.map((r) => ({
        exchange: r.exchange,
        credentials: r.credentials,
        status: r.status,
        read: r.access?.read.length ?? '',
        trading: r.access?.trading.length ?? '',
        funds: r.access?.funds.length ?? '',
        ipRestricted:
          r.access?.ipRestricted == null
            ? 'not reported'
            : r.access.ipRestricted
              ? 'yes'
              : 'no',
      })),
    );
    for (const r of audit.reports) {
      for (const message of [
        ...(r.error ? [r.error] : []),
        ...(r.access?.problems ?? []),
        ...(r.access?.notices ?? []),
      ]) {
        console.log(r.exchange + ' (' + r.credentials + '): ' + message);
      }
    }
    if (changes) {
      console.log(
        changes.length
          ? JSON.stringify(changes, null, 2)
          : 'No permission changes since the previous audit.',
      );
    }
  }
  const requiredReports =
    command === 'rotate'
      ? audit.reports.filter((r) => r.credentials === 'replacement')
      : audit.reports;
  if (requiredReports.some((r) => r.status !== 'pass')) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof CheckError
        ? error.message
        : 'Unable to run the authentication check. Run with --help to see the options.',
    );
    process.exitCode = 1;
  });
}

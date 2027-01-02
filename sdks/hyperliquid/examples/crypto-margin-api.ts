import { unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type ActiveAssetData,
  type UpdateLeverageRequest,
} from '@siebly/hyperliquid-api';
import { USDMClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { FuturesClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type PreviewAdvTradeOrderRequest,
} from 'coinbase-api';
import { DerivativesClient as KrakenClient } from '@siebly/kraken-api';
import { FuturesClient as HtxClient } from '@siebly/htx-api';

export const exchanges = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gateio',
  'coinbase',
  'kraken',
  'htx',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Margin = 'cross' | 'isolated';

export interface Setting {
  exchange: Exchange;
  symbol: string;
  side: string;
  leverage: number | null;
  marginMode: string | null;
  maxLeverage: number | null;
}

export interface Change {
  leverage?: number;
  margin?: Margin;
}

export interface Adapter {
  exchange: Exchange;
  symbol: string;
  read(): Promise<Setting[]>;
  prepare(
    current: Setting[],
    change: Change,
    execute?: boolean,
  ): Promise<() => Promise<void>>;
}

export const credentials: Record<Exchange, string[]> = {
  hyperliquid: ['HYPERLIQUID_ACCOUNT_ADDRESS'],
  binance: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  bybit: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  okx: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  bitget: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  kucoin: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  gateio: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  coinbase: [
    'COINBASE_API_KEY',
    'COINBASE_API_SECRET',
    'COINBASE_PERPETUALS_PORTFOLIO',
  ],
  kraken: ['KRAKEN_FUTURES_API_KEY', 'KRAKEN_FUTURES_API_SECRET'],
  htx: ['HTX_API_KEY', 'HTX_API_SECRET'],
};

const options = { timeout: 15_000 };
const bothMargins: Margin[] = ['cross', 'isolated'];

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok) throw new Error(String(message || 'Exchange request failed.'));
}

function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function marginName(value: string | null | undefined): string | null {
  if (!value) return null;
  switch (value.toLowerCase()) {
    case 'cross':
    case 'crossed':
    case 'regular_margin':
    case 'margin_type_cross':
      return 'cross';
    case 'isolated':
    case 'isolated_margin':
    case 'margin_type_isolated':
      return 'isolated';
    case 'portfolio_margin':
      return 'portfolio';
    default:
      return value;
  }
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>;
    for (const key of ['message', 'msg', 'retMsg', 'error']) {
      if (typeof o[key] === 'string') return o[key];
    }
    return 'Exchange request failed.';
  }
  return String(e);
}

export function symbolFor(exchange: Exchange, asset: string): string {
  switch (exchange) {
    case 'hyperliquid':
      return asset;
    case 'binance':
    case 'bybit':
    case 'bitget':
      return asset + 'USDT';
    case 'okx':
      return asset + '-USDT-SWAP';
    case 'kucoin':
      return (asset === 'BTC' ? 'XBT' : asset) + 'USDTM';
    case 'gateio':
      return asset + '_USDT';
    case 'coinbase':
      return asset;
    case 'kraken':
      return 'PF_' + (asset === 'BTC' ? 'XBT' : asset) + 'USD';
    case 'htx':
      return asset + '-USDT';
  }
}

function row(
  exchange: Exchange,
  symbol: string,
  leverage: string | number | null | undefined,
  margin: string | null | undefined,
  side = 'all',
  maxLeverage: string | number | null | undefined = null,
): Setting {
  return {
    exchange,
    symbol,
    side,
    leverage: num(leverage),
    marginMode: marginName(margin),
    maxLeverage: num(maxLeverage),
  };
}

function currentMargin(current: Setting[]): Margin {
  const mode = current[0]?.marginMode;
  if (mode !== 'cross' && mode !== 'isolated')
    throw new Error(
      'The current margin mode is ' +
        String(mode) +
        '. Choose --margin cross or --margin isolated where supported.',
    );
  return mode;
}

function targetLeverage(current: Setting[], change: Change): number {
  const value = change.leverage ?? current[0]?.leverage;
  if (value === null || value === undefined || value <= 0)
    throw new Error(
      'Specify --leverage because the current leverage is unknown.',
    );
  return value;
}

function coinbaseClient(): CoinbaseClient {
  return new CoinbaseClient(
    {
      apiKey: env('COINBASE_API_KEY'),
      apiSecret: env('COINBASE_API_SECRET').replace(/\\n/g, '\n'),
    },
    options,
  );
}

export function createAdapter(
  exchange: Exchange,
  asset: string,
  customSymbol?: string,
  testnet = false,
): Adapter {
  if (testnet && exchange !== 'hyperliquid')
    throw new Error('--testnet supports only Hyperliquid in this program.');
  const symbol = customSymbol ?? symbolFor(exchange, asset);
  const base = { exchange, symbol };

  switch (exchange) {
    case 'hyperliquid': {
      const user = env('HYPERLIQUID_ACCOUNT_ADDRESS');
      const client = new HyperliquidClient({ testnet }, options);
      const separator = symbol.indexOf(':');
      const dex = separator > 0 ? symbol.slice(0, separator) : undefined;
      async function market() {
        const meta = await client.getPerpMetadata(dex ? { dex } : undefined);
        const found = meta.universe.find((m) => m.name === symbol);
        if (!found || found.isDelisted)
          throw new Error('Hyperliquid market not available: ' + symbol);
        return found;
      }
      return {
        ...base,
        async read() {
          const [data, m]: [
            ActiveAssetData,
            Awaited<ReturnType<typeof market>>,
          ] = await Promise.all([
            client.getActiveAssetData({ user, coin: symbol }),
            market(),
          ]);
          return [
            row(
              exchange,
              symbol,
              data.leverage.value,
              data.leverage.type,
              'all',
              m.maxLeverage,
            ),
          ];
        },
        async prepare(current, change, execute) {
          const m = await market();
          const margin = change.margin ?? currentMargin(current);
          const leverage = targetLeverage(current, change);
          if (leverage > m.maxLeverage)
            throw new Error(
              'Hyperliquid maximum leverage for ' +
                symbol +
                ' is ' +
                m.maxLeverage +
                '.',
            );
          if (margin === 'cross' && (m.onlyIsolated || m.marginMode))
            throw new Error(
              symbol + ' requires isolated margin on Hyperliquid.',
            );
          const request: UpdateLeverageRequest = {
            asset: symbol,
            isCross: margin === 'cross',
            leverage,
          };
          const getSigner = async () => {
            const role = await client.getUserRole({ user });
            if (role.role === 'vault' || role.role === 'subAccount')
              throw new Error(
                'Use a Hyperliquid main account address to change leverage with this program.',
              );
            const signer = new HyperliquidClient(
              {
                testnet,
                accountAddress: user,
                privateKey: env('HYPERLIQUID_API_WALLET_KEY'),
              },
              options,
            );
            if (
              (await signer.getAccountAddress()).toLowerCase() !==
              user.toLowerCase()
            )
              throw new Error(
                'The signing wallet does not belong to the requested Hyperliquid account.',
              );
            return signer;
          };
          const checkedSigner = execute ? await getSigner() : undefined;
          return async () => {
            const signer = checkedSigner ?? (await getSigner());
            const result = await signer.updateLeverage(request);
            if (result.status !== 'ok')
              throw new Error('Hyperliquid: ' + String(result.response));
          };
        },
      };
    }
    case 'binance': {
      const client = new BinanceClient(
        {
          api_key: env('BINANCE_API_KEY'),
          api_secret: env('BINANCE_API_SECRET'),
        },
        options,
      );
      return {
        ...base,
        async read() {
          const data = await client.getFuturesSymbolConfig({ symbol });
          const found = data.filter((d) => d.symbol === symbol);
          if (!found.length)
            throw new Error(
              'Binance returned no configuration for ' + symbol + '.',
            );
          return found.map((d) =>
            row(exchange, symbol, d.leverage, d.marginType),
          );
        },
        async prepare(current, change) {
          if (change.leverage !== undefined) {
            const brackets = await client.getNotionalAndLeverageBrackets({
              symbol,
            });
            const bracket = brackets.find((b) => b.symbol === symbol);
            const maximum = bracket
              ? Math.max(...bracket.brackets.map((b) => b.initialLeverage))
              : null;
            if (maximum !== null && change.leverage > maximum)
              throw new Error(
                'Binance maximum leverage for ' +
                  symbol +
                  ' is ' +
                  maximum +
                  '.',
              );
          }
          return async () => {
            if (change.margin && change.margin !== current[0]?.marginMode)
              await client.setMarginType({
                symbol,
                marginType: change.margin === 'cross' ? 'CROSSED' : 'ISOLATED',
              });
            if (
              change.leverage !== undefined &&
              change.leverage !== current[0]?.leverage
            )
              await client.setLeverage({ symbol, leverage: change.leverage });
          };
        },
      };
    }
    case 'bybit': {
      const client = new BybitClient(
        {
          key: env('BYBIT_API_KEY'),
          secret: env('BYBIT_API_SECRET'),
          throwExceptions: true,
        },
        options,
      );
      return {
        ...base,
        async read() {
          const [positions, account] = await Promise.all([
            client.getPositionInfo({ category: 'linear', symbol }),
            client.getAccountInfo(),
          ]);
          check(positions.retCode === 0, positions.retMsg);
          check(account.retCode === 0, account.retMsg);
          if (!positions.result.list.length)
            return [row(exchange, symbol, null, account.result.marginMode)];
          return positions.result.list.map((p) =>
            row(
              exchange,
              symbol,
              p.leverage,
              account.result.marginMode,
              p.positionIdx === 1
                ? 'long'
                : p.positionIdx === 2
                  ? 'short'
                  : 'all',
            ),
          );
        },
        async prepare(current, change, execute) {
          const mode = change.margin ?? current[0]?.marginMode;
          if (
            execute &&
            change.margin &&
            change.margin !== current[0]?.marginMode &&
            process.env.BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE !== 'yes'
          )
            throw new Error(
              'Changing Bybit margin mode affects the whole account. Set BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE=yes to allow it.',
            );
          if (mode === 'portfolio' && change.leverage !== undefined)
            throw new Error(
              'Bybit portfolio margin calculates margin for the whole account. Choose a cross or isolated account mode to set leverage.',
            );
          return async () => {
            const modeChanged =
              change.margin !== undefined &&
              change.margin !== current[0]?.marginMode;
            if (modeChanged) {
              if (process.env.BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE !== 'yes')
                throw new Error(
                  'Changing Bybit margin mode affects the whole account. Set BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE=yes to allow it.',
                );
              const res = await client.setMarginMode(
                change.margin === 'cross'
                  ? 'REGULAR_MARGIN'
                  : 'ISOLATED_MARGIN',
              );
              check(res.retCode === 0, res.retMsg);
              if (res.result?.reasons?.length)
                throw new Error(
                  'Bybit: ' +
                    res.result.reasons.map((r) => r.reasonMsg).join('; '),
                );
            }
            if (
              change.leverage !== undefined &&
              (modeChanged ||
                current.some((c) => c.leverage !== change.leverage))
            ) {
              const value = String(change.leverage);
              const res = await client.setLeverage({
                category: 'linear',
                symbol,
                buyLeverage: value,
                sellLeverage: value,
              });
              check(res.retCode === 0, res.retMsg);
            }
          };
        },
      };
    }
    case 'okx': {
      const client = new OkxClient(
        {
          apiKey: env('OKX_API_KEY'),
          apiSecret: env('OKX_API_SECRET'),
          apiPass: env('OKX_API_PASSPHRASE'),
        },
        options,
      );
      return {
        ...base,
        async read() {
          const lists = await Promise.all(
            bothMargins.map((mgnMode) =>
              client.getLeverage({ instId: symbol, mgnMode }),
            ),
          );
          return lists
            .flat()
            .map((d) => row(exchange, symbol, d.lever, d.mgnMode, d.posSide));
        },
        async prepare(current, change) {
          if (!change.margin)
            throw new Error(
              'OKX selects cross or isolated margin on each order. Specify --margin to choose which OKX setting to change.',
            );
          if (change.leverage === undefined)
            throw new Error(
              'Specify --leverage for OKX. The margin mode of an OKX order is set when the order is submitted.',
            );
          const margin = change.margin;
          const leverage = String(change.leverage);
          return async () => {
            const entries = current.filter((c) => c.marginMode === margin);
            if (
              margin === 'isolated' &&
              entries.some((c) => c.side === 'long' || c.side === 'short')
            ) {
              for (const c of entries) {
                if (
                  (c.side === 'long' || c.side === 'short') &&
                  c.leverage !== change.leverage
                )
                  await client.setLeverage({
                    instId: symbol,
                    mgnMode: margin,
                    lever: leverage,
                    posSide: c.side,
                  });
              }
            } else if (
              !entries.length ||
              entries.some((c) => c.leverage !== change.leverage)
            ) {
              await client.setLeverage({
                instId: symbol,
                mgnMode: margin,
                lever: leverage,
              });
            }
          };
        },
      };
    }
    case 'bitget': {
      const client = new BitgetClient(
        {
          apiKey: env('BITGET_API_KEY'),
          apiSecret: env('BITGET_API_SECRET'),
          apiPass: env('BITGET_API_PASSPHRASE'),
        },
        options,
      );
      const market = {
        symbol,
        productType: 'USDT-FUTURES' as const,
        marginCoin: 'USDT',
      };
      async function account() {
        const res = await client.getFuturesAccountAsset(market);
        check(res.code === '00000', res.msg);
        return res.data;
      }
      return {
        ...base,
        async read() {
          const d = await account();
          if (marginName(d.marginMode) === 'isolated')
            return [
              row(exchange, symbol, d.isolatedLongLever, d.marginMode, 'long'),
              row(
                exchange,
                symbol,
                d.isolatedShortLever,
                d.marginMode,
                'short',
              ),
            ];
          return [row(exchange, symbol, d.crossedMarginLeverage, d.marginMode)];
        },
        async prepare(current, change) {
          const lever = change.leverage;
          if (lever === undefined && current.length === 0)
            throw new Error('Bitget returned no current settings.');
          return async () => {
            if (change.margin && change.margin !== current[0]?.marginMode) {
              const res = await client.setFuturesMarginMode({
                ...market,
                marginMode: change.margin === 'cross' ? 'crossed' : 'isolated',
              });
              check(res.code === '00000', res.msg);
            }
            if (lever !== undefined) {
              const d = await account();
              const leverage = String(lever);
              if (
                marginName(d.marginMode) === 'isolated' &&
                d.posMode === 'hedge_mode'
              ) {
                for (const holdSide of ['long', 'short'] as const) {
                  const previous =
                    holdSide === 'long'
                      ? d.isolatedLongLever
                      : d.isolatedShortLever;
                  if (num(previous) === lever) continue;
                  const res = await client.setFuturesLeverage({
                    ...market,
                    leverage,
                    holdSide,
                  });
                  check(res.code === '00000', res.msg);
                }
              } else {
                const previous =
                  marginName(d.marginMode) === 'isolated'
                    ? d.isolatedLongLever
                    : d.crossedMarginLeverage;
                if (num(previous) !== lever) {
                  const res = await client.setFuturesLeverage({
                    ...market,
                    leverage,
                  });
                  check(res.code === '00000', res.msg);
                }
              }
            }
          };
        },
      };
    }
    case 'kucoin': {
      const client = new KucoinClient(
        {
          apiRegion: 'global',
          apiKey: env('KUCOIN_API_KEY'),
          apiSecret: env('KUCOIN_API_SECRET'),
          apiPassphrase: env('KUCOIN_API_PASSPHRASE'),
        },
        options,
      );
      return {
        ...base,
        async read() {
          const mode = await client.getMarginMode({ symbol });
          check(
            String(mode.code) === '200000',
            'KuCoin margin mode request failed.',
          );
          if (mode.data.marginMode === 'CROSS') {
            const res = await client.getCrossMarginLeverage({ symbol });
            check(
              String(res.code) === '200000',
              'KuCoin leverage request failed.',
            );
            return [row(exchange, symbol, res.data.leverage, 'cross')];
          }
          const position = await client.getPosition({ symbol });
          check(
            String(position.code) === '200000',
            'KuCoin position request failed.',
          );
          const p = position.data;
          return [
            row(
              exchange,
              symbol,
              p && p.currentQty !== 0 ? p.leverage : null,
              'isolated',
            ),
          ];
        },
        async prepare(current, change) {
          const mode = change.margin ?? currentMargin(current);
          if (mode === 'isolated' && change.leverage !== undefined)
            throw new Error(
              'KuCoin isolated leverage is specified in each order. To switch to isolated margin, run set with --margin isolated without --leverage.',
            );
          return async () => {
            if (mode !== current[0]?.marginMode) {
              const res = await client.updateMarginMode({
                symbol,
                marginMode: mode === 'cross' ? 'CROSS' : 'ISOLATED',
              });
              check(
                String(res.code) === '200000',
                'KuCoin margin mode change failed.',
              );
            }
            if (
              change.leverage !== undefined &&
              (mode !== current[0]?.marginMode ||
                change.leverage !== current[0]?.leverage)
            ) {
              const res = await client.changeCrossMarginLeverage({
                symbol,
                leverage: String(change.leverage),
              });
              check(
                String(res.code) === '200000',
                'KuCoin leverage change failed.',
              );
            }
          };
        },
      };
    }
    case 'gateio': {
      const client = new GateClient(
        { apiKey: env('GATEIO_API_KEY'), apiSecret: env('GATEIO_API_SECRET') },
        options,
      );
      return {
        ...base,
        async read() {
          const [p, contract] = await Promise.all([
            client.getFuturesPosition({ settle: 'usdt', contract: symbol }),
            client.getFuturesContract({ settle: 'usdt', contract: symbol }),
          ]);
          const lev = num(p.leverage);
          if (lev === null)
            throw new Error('Gate.io returned no leverage for ' + symbol + '.');
          const crossLimit = num(p.cross_leverage_limit);
          return [
            row(
              exchange,
              symbol,
              lev === 0
                ? crossLimit && crossLimit > 0
                  ? crossLimit
                  : contract.leverage_max
                : lev,
              lev === 0 ? 'cross' : 'isolated',
              'all',
              contract.leverage_max,
            ),
          ];
        },
        async prepare(current, change) {
          const mode = change.margin ?? currentMargin(current);
          const leverage = targetLeverage(current, change);
          const max = current[0]?.maxLeverage;
          if (max !== null && max !== undefined && leverage > max)
            throw new Error(
              'Gate.io maximum leverage for ' + symbol + ' is ' + max + '.',
            );
          return async () => {
            if (
              current[0]?.marginMode === mode &&
              current[0]?.leverage === leverage
            )
              return;
            await client.updateFuturesLeverage(
              mode === 'cross'
                ? {
                    settle: 'usdt',
                    contract: symbol,
                    leverage: '0',
                    cross_leverage_limit: String(leverage),
                  }
                : {
                    settle: 'usdt',
                    contract: symbol,
                    leverage: String(leverage),
                  },
            );
          };
        },
      };
    }
    case 'coinbase': {
      const client = coinbaseClient();
      return {
        ...base,
        async read() {
          const { positions } = await client.getPerpetualsPositions({
            portfolio_uuid: env('COINBASE_PERPETUALS_PORTFOLIO'),
          });
          return positions
            .filter((p) =>
              customSymbol
                ? p.product_id === customSymbol || p.symbol === customSymbol
                : p.symbol.split('-')[0] === asset ||
                  p.product_id.split('-')[0] === asset,
            )
            .map((p) =>
              row(
                exchange,
                p.product_id || p.symbol,
                p.leverage,
                p.margin_type,
                p.position_side.toLowerCase(),
              ),
            );
        },
        async prepare() {
          throw new Error(
            'Coinbase Advanced Trade sets leverage in each order. Use the coinbase-preview command to preview an order with a chosen leverage and margin type.',
          );
        },
      };
    }
    case 'kraken': {
      const client = new KrakenClient(
        {
          apiKey: env('KRAKEN_FUTURES_API_KEY'),
          apiSecret: env('KRAKEN_FUTURES_API_SECRET'),
        },
        options,
      );
      return {
        ...base,
        async read() {
          const res = await client.getLeverageSettings();
          check(res.result === 'success', 'Kraken leverage request failed.');
          const found = res.leveragePreferences.find(
            (p) => p.symbol.toUpperCase() === symbol.toUpperCase(),
          );
          return [
            found
              ? row(exchange, symbol, found.maxLeverage, 'isolated')
              : row(exchange, symbol, null, 'cross'),
          ];
        },
        async prepare(current, change) {
          const mode = change.margin ?? currentMargin(current);
          if (mode === 'cross' && change.leverage !== undefined)
            throw new Error(
              'Kraken cross margin does not store a leverage multiple. Use --margin isolated with --leverage, or --margin cross on its own.',
            );
          const leverage =
            mode === 'isolated' ? targetLeverage(current, change) : undefined;
          return async () => {
            if (
              current[0]?.marginMode === mode &&
              (mode === 'cross' || current[0]?.leverage === leverage)
            )
              return;
            const res = await client.setLeverageSettings(
              leverage === undefined
                ? { symbol }
                : { symbol, maxLeverage: leverage },
            );
            check(res.result === 'success', 'Kraken leverage change failed.');
          };
        },
      };
    }
    case 'htx': {
      const client = new HtxClient(
        { apiKey: env('HTX_API_KEY'), apiSecret: env('HTX_API_SECRET') },
        options,
      );
      return {
        ...base,
        async read() {
          const [cross, isolated] = await Promise.all([
            client.getLinearSwapCrossAccountInfo({ margin_account: 'USDT' }),
            client.getLinearSwapIsolatedAccountInfo({ contract_code: symbol }),
          ]);
          const out: Setting[] = [];
          for (const a of cross.data ?? [])
            for (const d of a.contract_detail ?? [])
              if (d.contract_code === symbol)
                out.push(row(exchange, symbol, d.lever_rate, 'cross'));
          for (const d of isolated.data ?? [])
            if (d.contract_code === symbol)
              out.push(row(exchange, symbol, d.lever_rate, 'isolated'));
          return out;
        },
        async prepare(current, change) {
          if (!change.margin || change.leverage === undefined)
            throw new Error(
              'HTX keeps separate cross and isolated leverage settings. Specify both --margin and --leverage.',
            );
          const margin = change.margin;
          const leverage = change.leverage;
          return async () => {
            if (
              current.some(
                (c) => c.marginMode === margin && c.leverage === leverage,
              )
            )
              return;
            if (margin === 'cross')
              await client.updateLinearSwapCrossLeverage({
                contract_code: symbol,
                lever_rate: leverage,
              });
            else
              await client.updateLinearSwapIsolatedLeverage({
                contract_code: symbol,
                lever_rate: leverage,
              });
          };
        },
      };
    }
  }
}

function positive(value: string | undefined, name: string): number {
  if (!value || !/^\d+(\.\d+)?$/.test(value))
    throw new Error('--' + name + ' must be a positive number.');
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error('--' + name + ' must be a positive number.');
  return n;
}

export function csv(rows: Setting[]): string {
  const fields: (keyof Setting)[] = [
    'exchange',
    'symbol',
    'side',
    'leverage',
    'marginMode',
    'maxLeverage',
  ];
  const cell = (v: string | number | null): string => {
    let s = v === null ? '' : String(v);
    if (/^[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return (
    [
      fields.join(','),
      ...rows.map((r) => fields.map((f) => cell(r[f])).join(',')),
    ].join('\n') + '\n'
  );
}

interface Report {
  settings: Setting[];
  errors: { exchange: Exchange; error: string }[];
}

export async function collect(adapters: Adapter[]): Promise<Report> {
  const results = await Promise.allSettled(adapters.map(async (a) => a.read()));
  const report: Report = { settings: [], errors: [] };
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') report.settings.push(...r.value);
    else
      report.errors.push({
        exchange: adapters[i]!.exchange,
        error: errorText(r.reason),
      });
  });
  return report;
}

export function matches(
  settings: Setting[],
  change: Change,
  exchange: Exchange,
): boolean {
  let relevant = settings;
  if (exchange === 'htx' || exchange === 'okx')
    relevant = settings.filter(
      (s) => !change.margin || s.marginMode === change.margin,
    );
  return (
    relevant.length > 0 &&
    relevant.every(
      (s) =>
        (!change.margin || s.marginMode === change.margin) &&
        (change.leverage === undefined || s.leverage === change.leverage),
    )
  );
}

export interface ChangeResult {
  exchange: Exchange;
  symbol: string;
  before: Setting[];
  requested: Change;
  status: 'preview' | 'verified' | 'unverified' | 'failed' | 'not-sent';
  after?: Setting[];
  error?: string;
}

export async function changeSettings(
  adapters: Adapter[],
  change: Change,
  execute: boolean,
): Promise<ChangeResult[]> {
  if (change.leverage === undefined && !change.margin)
    throw new Error('Specify --leverage, --margin or both.');
  const prepared = await Promise.allSettled(
    adapters.map(async (adapter) => {
      const before = await adapter.read();
      const apply = await adapter.prepare(before, change, execute);
      return { adapter, before, apply };
    }),
  );
  const failures = prepared.flatMap((p, i) =>
    p.status === 'rejected'
      ? [adapters[i]!.exchange + ': ' + errorText(p.reason)]
      : [],
  );
  if (failures.length)
    throw new Error('No changes sent. ' + failures.join(' | '));

  const out: ChangeResult[] = [];
  let stopped = false;
  for (const p of prepared) {
    if (p.status !== 'fulfilled') continue;
    const { adapter, before, apply } = p.value;
    const result: ChangeResult = {
      exchange: adapter.exchange,
      symbol: adapter.symbol,
      before,
      requested: change,
      status: 'preview',
    };
    out.push(result);
    if (!execute) continue;
    if (stopped) {
      result.status = 'not-sent';
      continue;
    }
    try {
      await apply();
    } catch (e) {
      result.status = 'failed';
      result.error = errorText(e);
      stopped = true;
      continue;
    }
    try {
      result.after = await adapter.read();
      result.status = matches(result.after, change, adapter.exchange)
        ? 'verified'
        : 'unverified';
      if (result.status === 'unverified') stopped = true;
    } catch (e) {
      result.status = 'unverified';
      result.error = errorText(e);
      stopped = true;
    }
  }
  return out;
}

function display(report: Report, notional?: number): void {
  console.table(
    report.settings.map((s) => ({
      ...s,
      ...(notional !== undefined
        ? {
            initialMargin:
              s.leverage && s.leverage > 0
                ? Number((notional / s.leverage).toFixed(2))
                : null,
          }
        : {}),
    })),
  );
  for (const e of report.errors) console.error(e.exchange + ': ' + e.error);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      exchanges: { type: 'string' },
      asset: { type: 'string', default: 'BTC' },
      symbol: { type: 'string' },
      leverage: { type: 'string' },
      margin: { type: 'string' },
      notional: { type: 'string' },
      json: { type: 'string' },
      csv: { type: 'string' },
      execute: { type: 'boolean', default: false },
      testnet: { type: 'boolean', default: false },
      side: { type: 'string', default: 'buy' },
      size: { type: 'string' },
      price: { type: 'string' },
    },
  });
  const command = positionals[0] ?? 'list';
  if (
    positionals.length > 1 ||
    !['config', 'list', 'set', 'coinbase-preview'].includes(command)
  )
    throw new Error('Use config, list, set or coinbase-preview.');

  if (command === 'config') {
    console.table(
      exchanges.map((exchange) => ({
        exchange,
        symbol: symbolFor(exchange, 'BTC'),
        variables: credentials[exchange].join(', '),
        configured: credentials[exchange].every((v) => Boolean(process.env[v])),
      })),
    );
    return;
  }

  let margin: Margin | undefined;
  if (values.margin !== undefined) {
    if (values.margin !== 'cross' && values.margin !== 'isolated')
      throw new Error('--margin must be cross or isolated.');
    margin = values.margin;
  }
  const change: Change = {};
  if (values.leverage !== undefined) {
    const leverage = positive(values.leverage, 'leverage');
    if (!Number.isInteger(leverage) || leverage > 200)
      throw new Error('--leverage must be a whole number from 1 to 200.');
    change.leverage = leverage;
  }
  if (margin) change.margin = margin;

  if (command === 'coinbase-preview') {
    if (!values.symbol)
      throw new Error('Specify the Coinbase product with --symbol.');
    if (!change.leverage || !change.margin)
      throw new Error('Specify --leverage and --margin.');
    if (values.execute)
      throw new Error(
        'coinbase-preview does not submit orders. Remove --execute.',
      );
    positive(values.size, 'size');
    positive(values.price, 'price');
    if (values.side !== 'buy' && values.side !== 'sell')
      throw new Error('--side must be buy or sell.');
    const request: PreviewAdvTradeOrderRequest = {
      product_id: values.symbol,
      side: values.side === 'buy' ? 'BUY' : 'SELL',
      order_configuration: {
        limit_limit_gtc: {
          base_size: values.size!,
          limit_price: values.price!,
          post_only: true,
        },
      },
      leverage: String(change.leverage),
      margin_type: change.margin === 'cross' ? 'CROSS' : 'ISOLATED',
    };
    if (process.env.COINBASE_PERPETUALS_PORTFOLIO)
      request.retail_portfolio_id = process.env.COINBASE_PERPETUALS_PORTFOLIO;
    const p = await coinbaseClient().previewOrder(request);
    console.log(
      JSON.stringify(
        {
          product: values.symbol,
          leverage: p.leverage ?? String(change.leverage),
          marginMode: change.margin,
          orderTotal: p.order_total,
          orderMargin: p.order_margin_total ?? null,
          maxLeverage: p.max_leverage ?? null,
          projectedLiquidationBuffer: p.projected_liquidation_buffer ?? null,
          errors: p.errs,
          warnings: p.warning,
        },
        null,
        2,
      ),
    );
    if (p.errs.length) process.exitCode = 2;
    return;
  }

  let selected: Exchange[];
  if (values.exchanges !== undefined) {
    selected = [];
    for (const name of values.exchanges
      .split(',')
      .map((s) => s.trim().toLowerCase())) {
      const found = exchanges.find((e) => e === name);
      if (!found) throw new Error('Unknown exchange: ' + name);
      if (!selected.includes(found)) selected.push(found);
    }
  } else if (command === 'set') {
    throw new Error('Specify --exchanges for set.');
  } else if (values.testnet) {
    selected = ['hyperliquid'];
  } else {
    selected = exchanges.filter((e) =>
      credentials[e].some((v) => Boolean(process.env[v])),
    );
  }
  if (!selected.length)
    throw new Error(
      'Configure at least one exchange. Run config to see the required variables.',
    );
  if (values.symbol && selected.length !== 1)
    throw new Error('--symbol requires exactly one selected exchange.');

  let asset = values.asset.trim().toUpperCase();
  if (asset.includes(':')) {
    const parts = values.asset.trim().split(':');
    if (parts.length !== 2 || !parts[0] || !parts[1])
      throw new Error('Use --asset dex:COIN for a Hyperliquid HIP-3 market.');
    if (selected.length !== 1 || selected[0] !== 'hyperliquid')
      throw new Error('HIP-3 markets require --exchanges hyperliquid.');
    asset = parts.join(':');
  } else if (!/^[A-Z0-9]+$/.test(asset)) {
    throw new Error('--asset must be an asset name such as BTC or ETH.');
  }

  const notional =
    values.notional === undefined
      ? undefined
      : positive(values.notional, 'notional');
  if (
    command === 'list' &&
    (values.execute ||
      values.leverage !== undefined ||
      values.margin !== undefined)
  )
    throw new Error('Use set to preview or apply leverage and margin changes.');
  if (
    command === 'set' &&
    (values.json || values.csv || notional !== undefined)
  )
    throw new Error('--json, --csv and --notional are available with list.');

  const outputs = [values.json, values.csv].filter((v): v is string =>
    Boolean(v),
  );
  if (outputs.length === 2 && resolve(outputs[0]!) === resolve(outputs[1]!))
    throw new Error('Use different files for --json and --csv.');

  let adapters: Adapter[];
  const skipped: { exchange: Exchange; error: string }[] = [];
  if (command === 'list') {
    adapters = [];
    for (const e of selected) {
      try {
        adapters.push(createAdapter(e, asset, values.symbol, values.testnet));
      } catch (error) {
        skipped.push({ exchange: e, error: errorText(error) });
      }
    }
  } else {
    adapters = selected.map((e) =>
      createAdapter(e, asset, values.symbol, values.testnet),
    );
  }

  if (command === 'set') {
    if (values.execute) {
      if (
        selected.includes('hyperliquid') &&
        !process.env.HYPERLIQUID_API_WALLET_KEY
      )
        throw new Error('Set HYPERLIQUID_API_WALLET_KEY.');
      if (
        selected.includes('bybit') &&
        change.margin &&
        process.env.BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE !== 'yes'
      ) {
        const bybit = adapters.find((a) => a.exchange === 'bybit');
        const current = await bybit!.read();
        if (current[0]?.marginMode !== change.margin)
          throw new Error(
            'Changing Bybit margin mode affects the whole account. Set BYBIT_ALLOW_ACCOUNT_MARGIN_CHANGE=yes to allow it.',
          );
      }
    }
    const results = await changeSettings(adapters, change, values.execute);
    console.table(
      results.map((r) => ({
        exchange: r.exchange,
        symbol: r.symbol,
        current: r.before
          .map(
            (s) =>
              s.side +
              ': ' +
              (s.leverage ?? 'unknown') +
              ' ' +
              (s.marginMode ?? 'unknown'),
          )
          .join('; '),
        requested:
          (change.leverage === undefined
            ? 'unchanged leverage'
            : change.leverage + 'x') +
          ' ' +
          (change.margin ?? 'current margin mode'),
        status: r.status,
        error: r.error ?? '',
      })),
    );
    if (
      results.some((r) =>
        ['failed', 'unverified', 'not-sent'].includes(r.status),
      )
    ) {
      console.error(
        'Read the current settings with list before retrying. Some changes may already have been applied.',
      );
      process.exitCode = 2;
    }
    return;
  }

  const report = await collect(adapters);
  report.errors.push(...skipped);
  display(report, notional);
  const written: string[] = [];
  try {
    if (values.json) {
      await writeFile(
        values.json,
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            asset,
            ...report,
            settings: report.settings.map((s) => ({
              ...s,
              ...(notional !== undefined
                ? {
                    initialMargin:
                      s.leverage && s.leverage > 0
                        ? notional / s.leverage
                        : null,
                  }
                : {}),
            })),
          },
          null,
          2,
        ) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      written.push(values.json);
    }
    if (values.csv) {
      await writeFile(values.csv, csv(report.settings), {
        flag: 'wx',
        mode: 0o600,
      });
      written.push(values.csv);
    }
  } catch (error) {
    await Promise.allSettled(written.map((f) => unlink(f)));
    throw error;
  }
  if (report.errors.length) process.exitCode = 2;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(errorText(error));
    process.exitCode = 1;
  });
}

import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  RestClient as HyperliquidClient,
  type FundingHistory,
  type PerpMetaAndAssetContexts,
} from '@siebly/hyperliquid-api';
import { USDMClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import {
  RestClientV2 as BitgetV2Client,
  RestClientV3 as BitgetClient,
} from 'bitget-api';
import { FuturesClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import {
  CBAdvancedTradeGlobalClient as CoinbaseClient,
  type AdvTradeGlobalGetFundingRateHistoryItem,
} from 'coinbase-api';
import { DerivativesClient as KrakenClient } from '@siebly/kraken-api';
import { FuturesClient as HtxClient } from '@siebly/htx-api';

const EXCHANGES = [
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
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Funding {
  asset: string;
  exchange: Exchange;
  symbol: string;
  fundingRate: number;
  intervalHours: number | null;
  eightHourPercent: number | null;
  annualisedPercent: number | null;
  nextFundingTime: string | null;
}

interface RawFunding {
  symbol: string;
  rate: Numeric;
  intervalHours: Numeric;
  nextFundingTime: Numeric;
}

interface Settlement {
  asset: string;
  exchange: Exchange;
  symbol: string;
  time: string;
  fundingRate: number;
  fundingPercent: number;
}

interface HistoryPage {
  rows: Array<{ time: number; rate: Numeric }>;
  done?: boolean;
}

function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok) {
    throw new Error(
      typeof message === 'string' ? message : JSON.stringify(message),
    );
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function nextHour(): number {
  return (Math.floor(Date.now() / HOUR) + 1) * HOUR;
}

function bitcoinAsXbt(asset: string): string {
  return asset === 'BTC' ? 'XBT' : asset;
}

const hyperliquid = new HyperliquidClient();
const binance = new BinanceClient();
const bybit = new BybitClient();
const okx = new OkxClient();
const bitget = new BitgetClient();
const bitgetV2 = new BitgetV2Client();
const kucoin = new KucoinClient();
const gate = new GateClient();
const coinbase = new CoinbaseClient();
const kraken = new KrakenClient();
const htx = new HtxClient();

async function fetchFunding(
  exchange: Exchange,
  assets: string[],
): Promise<Funding[]> {
  const found = new Map<string, RawFunding>();
  const symbolFor = (asset: string): string => {
    switch (exchange) {
      case 'hyperliquid':
        return asset;
      case 'okx':
        return asset + '-USDT-SWAP';
      case 'kucoin':
        return bitcoinAsXbt(asset) + 'USDTM';
      case 'gateio':
        return asset + '_USDT';
      case 'kraken':
        return 'PF_' + bitcoinAsXbt(asset) + 'USD';
      case 'htx':
        return asset + '-USDT';
      default:
        return asset + 'USDT';
    }
  };
  const wanted = new Map(assets.map((asset) => [symbolFor(asset), asset]));
  const add = (raw: RawFunding) => {
    const asset = wanted.get(raw.symbol);
    if (asset !== undefined && num(raw.rate) !== null) found.set(asset, raw);
  };

  switch (exchange) {
    case 'hyperliquid': {
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await hyperliquid.getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const context = contexts[i];
        if (!context || asset.isDelisted) return;
        add({
          symbol: asset.name,
          rate: context.funding,
          intervalHours: 1,
          nextFundingTime: nextHour(),
        });
      });
      break;
    }
    case 'binance': {
      const [marks, info] = await Promise.all([
        binance.getMarkPrice(),
        binance.getFundingRates(),
      ]);
      const intervals = new Map(
        info.map((item) => [item.symbol, item.fundingIntervalHours]),
      );
      for (const mark of marks) {
        add({
          symbol: mark.symbol,
          rate: mark.lastFundingRate,
          // Binance lists only contracts with an adjusted funding interval.
          intervalHours: intervals.get(mark.symbol) ?? 8,
          nextFundingTime: mark.nextFundingTime,
        });
      }
      break;
    }
    case 'bybit': {
      const res = await bybit.getTickers({ category: 'linear' });
      check(res.retCode === 0, res.retMsg);
      for (const ticker of res.result.list) {
        if (!('fundingRate' in ticker)) continue;
        add({
          symbol: ticker.symbol,
          rate: ticker.fundingRate,
          intervalHours: ticker.fundingIntervalHour,
          nextFundingTime: ticker.nextFundingTime,
        });
      }
      break;
    }
    case 'okx': {
      const rows = await okx.getFundingRate({ instId: 'ANY' });
      for (const row of rows) {
        const next = num(row.fundingTime);
        const following = num(row.nextFundingTime);
        add({
          symbol: row.instId,
          rate: row.fundingRate,
          intervalHours:
            next !== null && following !== null
              ? (following - next) / HOUR
              : null,
          nextFundingTime: next,
        });
      }
      break;
    }
    case 'bitget': {
      const res = await bitget.getCurrentFundingRate({
        category: 'USDT-FUTURES',
      });
      check(res.code === '00000', res.msg);
      for (const row of res.data) {
        add({
          symbol: row.symbol,
          rate: row.fundingRate,
          intervalHours: row.fundingRateInterval,
          nextFundingTime: row.nextUpdate,
        });
      }
      break;
    }
    case 'kucoin': {
      const res = await kucoin.getSymbols();
      check(res.code === '200000', res);
      const contracts = res.data.filter(
        (c) =>
          wanted.has(c.symbol) && c.type === 'FFWCSX' && c.status === 'Open',
      );
      for (const contract of contracts) {
        const funding = await kucoin.getFundingRate({
          symbol: contract.symbol,
        });
        check(funding.code === '200000', funding);
        add({
          symbol: contract.symbol,
          rate: funding.data.value,
          intervalHours: funding.data.granularity / HOUR,
          nextFundingTime: funding.data.fundingTime,
        });
      }
      break;
    }
    case 'gateio': {
      const contracts = await gate.getFuturesContracts({ settle: 'usdt' });
      for (const contract of contracts) {
        if (contract.in_delisting || !contract.name) continue;
        add({
          symbol: contract.name,
          rate: contract.funding_rate,
          intervalHours: Number(contract.funding_interval) / 3600,
          nextFundingTime: times(contract.funding_next_apply, 1000),
        });
      }
      break;
    }
    case 'coinbase': {
      const instruments = await coinbase.getInstruments({
        currency: 'any',
        kind: 'future',
      });
      for (const asset of assets) {
        const candidates = instruments.filter(
          (i) =>
            i.settlement_period === 'perpetual' &&
            i.is_active &&
            i.base_currency === asset,
        );
        const instrument =
          candidates.find(
            (i) => i.instrument_name === asset + '_USDC-PERPETUAL',
          ) ??
          candidates.find((i) => i.instrument_name === asset + '-PERPETUAL');
        if (!instrument) continue;
        const now = Date.now();
        const history: AdvTradeGlobalGetFundingRateHistoryItem[] =
          await coinbase.getFundingRateHistory({
            instrument_name: instrument.instrument_name,
            start_timestamp: now - 3 * HOUR,
            end_timestamp: now,
          });
        const latest = [...history]
          .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
          .find((row) => num(row.interest_8h) !== null);
        if (latest) {
          found.set(asset, {
            symbol: instrument.instrument_name,
            rate: latest.interest_8h,
            intervalHours: 8,
            nextFundingTime: null,
          });
        }
      }
      break;
    }
    case 'kraken': {
      const res = await kraken.getTickers();
      for (const ticker of res.tickers) {
        const symbol = ticker.symbol.toUpperCase();
        const mark = num(ticker.markPrice);
        const absolute = num(ticker.fundingRate);
        const relative =
          num(ticker.relativeFundingRate) ??
          (absolute !== null && mark !== null && mark > 0
            ? absolute / mark
            : null);
        add({
          symbol,
          rate: relative,
          intervalHours: 1,
          nextFundingTime: nextHour(),
        });
      }
      break;
    }
    case 'htx': {
      const [rates, info] = await Promise.all([
        htx.getLinearSwapFundingRates(),
        htx.getLinearSwapContractInfo({ business_type: 'swap' }),
      ]);
      check(rates.status === 'ok', rates);
      check(info.status === 'ok', info);
      const intervals = new Map(
        info.data.map((c) => [c.contract_code, c.settlement_period]),
      );
      for (const row of rates.data) {
        add({
          symbol: row.contract_code,
          rate: row.funding_rate,
          intervalHours: intervals.get(row.contract_code),
          nextFundingTime: row.funding_time,
        });
      }
      break;
    }
  }

  return assets.flatMap((asset) => {
    const raw = found.get(asset);
    if (!raw) return [];
    const rate = Number(raw.rate);
    const interval = num(raw.intervalHours);
    const hours = interval !== null && interval > 0 ? interval : null;
    const next = num(raw.nextFundingTime);
    return [
      {
        asset,
        exchange,
        symbol: raw.symbol,
        fundingRate: rate,
        intervalHours: hours,
        eightHourPercent: hours === null ? null : (rate * 8 * 100) / hours,
        annualisedPercent:
          hours === null ? null : (rate * 24 * 365 * 100) / hours,
        nextFundingTime:
          next !== null && next > 0 ? new Date(next).toISOString() : null,
      },
    ];
  });
}

async function fetchHistory(
  funding: Funding,
  start: number,
  end: number,
): Promise<{ rows: Settlement[]; complete: boolean }> {
  const { exchange, symbol, asset } = funding;
  const records = new Map<number, Settlement>();
  let complete = true;

  function add(page: HistoryPage) {
    for (const row of page.rows) {
      const rate = num(row.rate);
      if (!Number.isFinite(row.time) || rate === null) {
        complete = false;
        continue;
      }
      if (row.time < start || row.time > end) continue;
      records.set(row.time, {
        asset,
        exchange,
        symbol,
        time: new Date(row.time).toISOString(),
        fundingRate: rate,
        fundingPercent: rate * 100,
      });
    }
  }

  function bounds(page: HistoryPage) {
    const values = page.rows.map((r) => r.time).filter(Number.isFinite);
    return { oldest: Math.min(...values), newest: Math.max(...values) };
  }

  async function forward(
    size: number,
    load: (from: number) => Promise<HistoryPage>,
  ) {
    let cursor = start;
    for (let page = 0; page < 20; page++) {
      const result = await load(cursor);
      add(result);
      if (result.rows.length < size) return;
      const { newest } = bounds(result);
      if (newest >= end) return;
      if (!Number.isFinite(newest) || newest < cursor) {
        complete = false;
        return;
      }
      cursor = newest + 1;
    }
    complete = false;
  }

  async function backward(
    load: (to: number, page: number) => Promise<HistoryPage>,
  ) {
    let cursor = end;
    for (let page = 1; page <= 30; page++) {
      const result = await load(cursor, page);
      add(result);
      if (!result.rows.length || result.done) return;
      const { oldest } = bounds(result);
      if (oldest <= start) return;
      if (!Number.isFinite(oldest)) {
        complete = false;
        return;
      }
      // Numbered pages advance by page number, even when boundaries overlap.
      if (oldest > cursor) {
        complete = false;
        return;
      }
      cursor = oldest - 1;
    }
    complete = false;
  }

  switch (exchange) {
    case 'hyperliquid':
      await forward(500, async (from) => {
        const rows: FundingHistory[] = await hyperliquid.getFundingHistory({
          coin: symbol,
          startTime: from,
          endTime: end,
        });
        return {
          rows: rows.map((r) => ({ time: r.time, rate: r.fundingRate })),
        };
      });
      break;
    case 'binance':
      await forward(1000, async (from) => {
        const rows = await binance.getFundingRateHistory({
          symbol,
          startTime: from,
          endTime: end,
          limit: 1000,
        });
        return {
          rows: rows.map((r) => ({
            time: r.fundingTime,
            rate: r.fundingRate,
          })),
        };
      });
      break;
    case 'bybit':
      await backward(async (to) => {
        const res = await bybit.getFundingRateHistory({
          category: 'linear',
          symbol,
          startTime: start,
          endTime: to,
          limit: 200,
        });
        check(res.retCode === 0, res.retMsg);
        return {
          rows: res.result.list.map((r) => ({
            time: Number(r.fundingRateTimestamp),
            rate: r.fundingRate,
          })),
        };
      });
      break;
    case 'okx':
      await backward(async (to) => {
        const rows = await okx.getFundingRateHistory({
          instId: symbol,
          after: String(to + 1),
          before: String(start - 1),
          limit: '100',
        });
        return {
          rows: rows.map((r) => ({
            time: Number(r.fundingTime),
            rate:
              r.realizedRate !== undefined && r.realizedRate !== ''
                ? r.realizedRate
                : r.fundingRate,
          })),
        };
      });
      break;
    case 'bitget':
      await backward(async (_to, page) => {
        const res = await bitgetV2.getFuturesHistoricFundingRates({
          symbol,
          productType: 'USDT-FUTURES',
          pageSize: '100',
          pageNo: String(page),
        });
        check(res.code === '00000', res.msg);
        return {
          rows: res.data.map((r) => ({
            time: Number(r.fundingTime),
            rate: r.fundingRate,
          })),
          done: res.data.length < 100,
        };
      });
      break;
    case 'kucoin':
      await backward(async (to) => {
        const res = await kucoin.getFundingRates({
          symbol,
          from: start,
          to,
        });
        check(res.code === '200000', res);
        return {
          // KuCoin returns null data when the requested range is empty.
          rows: (res.data ?? []).map((r) => ({
            time: r.timepoint,
            rate: r.fundingRate,
          })),
        };
      });
      break;
    case 'gateio':
      await backward(async (to) => {
        const rows = await gate.getFundingRates({
          settle: 'usdt',
          contract: symbol,
          from: Math.floor(start / 1000),
          to: Math.floor(to / 1000),
        });
        return {
          rows: rows.map((r) => ({ time: r.t * 1000, rate: r.r })),
        };
      });
      break;
    case 'coinbase':
      add({
        rows: (
          await coinbase.getFundingRateHistory({
            instrument_name: symbol,
            start_timestamp: start,
            end_timestamp: end,
          })
        ).map((r) => ({ time: r.timestamp ?? NaN, rate: r.interest_1h })),
      });
      break;
    case 'kraken': {
      const res = await kraken.getHistoricalFundingRates({ symbol });
      check(res.result === 'success', res.result);
      add({
        rows: res.rates.map((r) => ({
          time: Date.parse(r.timestamp),
          rate: r.relativeFundingRate,
        })),
      });
      break;
    }
    case 'htx':
      await backward(async (_to, page) => {
        const res = await htx.getLinearSwapHistoricalFundingRate({
          contract_code: symbol,
          page_index: page,
          page_size: 50,
        });
        check(res.status === 'ok', res);
        return {
          rows: res.data.data.map((r) => ({
            time: Number(r.funding_time),
            rate: r.realized_rate ?? r.funding_rate,
          })),
          done: page >= Number(res.data.total_page),
        };
      });
      break;
  }

  const rows = [...records.values()].sort((a, b) =>
    a.time.localeCompare(b.time),
  );
  return { rows, complete };
}

interface Alert {
  condition: 'above' | 'below' | 'spread';
  asset: string;
  exchange: Exchange | null;
  value: number;
  threshold: number;
}

function isExchange(value: string): value is Exchange {
  return (EXCHANGES as readonly string[]).includes(value);
}

function integer(
  value: string,
  name: string,
  min: number,
  max: number,
): number {
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(
      '--' + name + ' must be an integer from ' + min + ' to ' + max,
    );
  }
  return n;
}

function threshold(value: string | undefined, name: string): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n)) {
    throw new Error('--' + name + ' must be a number');
  }
  return n;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Request timed out after ' + ms / 1000 + ' s')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function writeCsv<T extends object>(
  path: string,
  columns: Array<keyof T & string>,
  rows: T[],
) {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  const lines = [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => cell(row[column])).join(',')),
  ];
  await writeFile(path, lines.join('\n') + '\n');
}

function rounded(value: number | null, digits = 4): number | null {
  return value === null ? null : Number(value.toFixed(digits));
}

async function main() {
  const { values } = parseArgs({
    options: {
      assets: { type: 'string', default: 'BTC,ETH,SOL' },
      exchanges: { type: 'string', default: EXCHANGES.join(',') },
      history: { type: 'boolean', default: false },
      days: { type: 'string' },
      above: { type: 'string' },
      below: { type: 'string' },
      'spread-above': { type: 'string' },
      watch: { type: 'boolean', default: false },
      count: { type: 'string', default: '10' },
      interval: { type: 'string', default: '60' },
      json: { type: 'string' },
      csv: { type: 'string' },
      'history-csv': { type: 'string' },
    },
  });

  const assets = [
    ...new Set(
      values.assets.split(',').map((item) => {
        const asset = item.trim();
        const normalised = /^k[A-Z0-9]+$/.test(asset)
          ? asset
          : asset.toUpperCase();
        if (!/^[A-Za-z0-9]{1,20}$/.test(normalised)) {
          throw new Error(
            'Assets must be comma-separated tickers such as BTC,ETH',
          );
        }
        return normalised;
      }),
    ),
  ];
  if (assets.length > 10) throw new Error('Use at most 10 assets');

  const exchanges = [
    ...new Set(values.exchanges.split(',').map((v) => v.trim().toLowerCase())),
  ].map((v) => {
    if (!isExchange(v)) {
      throw new Error(
        'Unknown exchange "' + v + '". Use: ' + EXCHANGES.join(', '),
      );
    }
    return v;
  });

  const includeHistory =
    values.history ||
    values.days !== undefined ||
    values['history-csv'] !== undefined;
  const days = integer(values.days ?? '1', 'days', 1, 30);
  const above = threshold(values.above, 'above');
  const below = threshold(values.below, 'below');
  const spreadAbove = threshold(values['spread-above'], 'spread-above');
  if (spreadAbove !== null && spreadAbove < 0) {
    throw new Error('--spread-above must be zero or a positive number');
  }
  const outputs = [values.json, values.csv, values['history-csv']].filter(
    (path): path is string => path !== undefined,
  );
  if (new Set(outputs).size !== outputs.length) {
    throw new Error('Use a different file for each export');
  }
  const count = values.watch ? integer(values.count, 'count', 1, 10000) : 1;
  const interval = integer(values.interval, 'interval', 10, 86400);

  async function snapshot() {
    const end = Date.now();
    const start = end - days * DAY;
    const funding: Funding[] = [];
    const missing: Array<{ exchange: Exchange; asset: string }> = [];
    const errors: Array<{
      exchange: Exchange;
      asset: string | null;
      error: string;
    }> = [];
    const history: Array<{
      asset: string;
      exchange: Exchange;
      symbol: string;
      count: number;
      cumulativePercent: number | null;
      annualisedPercent: number | null;
      minPercent: number | null;
      maxPercent: number | null;
      complete: boolean;
    }> = [];
    const settlements: Settlement[] = [];

    await Promise.all(
      exchanges.map(async (exchange) => {
        try {
          const rows = await withTimeout(
            fetchFunding(exchange, assets),
            30_000,
          );
          funding.push(...rows);
          for (const asset of assets) {
            if (!rows.some((r) => r.asset === asset)) {
              missing.push({ exchange, asset });
            }
          }
          if (includeHistory) {
            for (const row of rows) {
              try {
                const result = await withTimeout(
                  fetchHistory(row, start, end),
                  90_000,
                );
                settlements.push(...result.rows);
                const rates = result.rows.map((r) => r.fundingPercent);
                const cumulative = rates.length
                  ? rates.reduce((sum, rate) => sum + rate, 0)
                  : null;
                history.push({
                  asset: row.asset,
                  exchange,
                  symbol: row.symbol,
                  count: rates.length,
                  cumulativePercent: cumulative,
                  annualisedPercent:
                    cumulative === null ? null : (cumulative * 365) / days,
                  minPercent: rates.length ? Math.min(...rates) : null,
                  maxPercent: rates.length ? Math.max(...rates) : null,
                  complete: result.complete,
                });
              } catch (error) {
                errors.push({
                  exchange,
                  asset: row.asset,
                  error: 'History: ' + errorMessage(error),
                });
              }
            }
          }
        } catch (error) {
          errors.push({ exchange, asset: null, error: errorMessage(error) });
        }
      }),
    );

    const order = (a: { asset: string; exchange: Exchange }) =>
      assets.indexOf(a.asset) * EXCHANGES.length +
      exchanges.indexOf(a.exchange);
    const sort = (
      a: { asset: string; exchange: Exchange },
      b: { asset: string; exchange: Exchange },
    ) => order(a) - order(b);
    funding.sort(sort);
    history.sort(sort);
    settlements.sort((a, b) => sort(a, b) || a.time.localeCompare(b.time));

    const spreads = assets.map((asset) => {
      const rows = funding
        .filter((r) => r.asset === asset && r.annualisedPercent !== null)
        .sort(
          (a, b) => Number(a.annualisedPercent) - Number(b.annualisedPercent),
        );
      if (rows.length < 2) {
        return {
          asset,
          sources: rows.length,
          lowestExchange: rows[0]?.exchange ?? null,
          lowestAnnualisedPercent: rows[0]?.annualisedPercent ?? null,
          highestExchange: null,
          highestAnnualisedPercent: null,
          spreadPercentagePoints: null,
        };
      }
      const lowest = rows[0];
      const highest = rows[rows.length - 1];
      const low = Number(lowest.annualisedPercent);
      const high = Number(highest.annualisedPercent);
      return {
        asset,
        sources: rows.length,
        lowestExchange: lowest.exchange,
        lowestAnnualisedPercent: low,
        highestExchange: highest.exchange,
        highestAnnualisedPercent: high,
        spreadPercentagePoints: high - low,
      };
    });

    const alerts: Alert[] = [];
    for (const row of funding) {
      const value = row.annualisedPercent;
      if (value === null) continue;
      if (above !== null && value >= above) {
        alerts.push({
          condition: 'above',
          asset: row.asset,
          exchange: row.exchange,
          value,
          threshold: above,
        });
      }
      if (below !== null && value <= below) {
        alerts.push({
          condition: 'below',
          asset: row.asset,
          exchange: row.exchange,
          value,
          threshold: below,
        });
      }
    }
    for (const spread of spreads) {
      const value = spread.spreadPercentagePoints;
      if (spreadAbove !== null && value !== null && value >= spreadAbove) {
        alerts.push({
          condition: 'spread',
          asset: spread.asset,
          exchange: null,
          value,
          threshold: spreadAbove,
        });
      }
    }

    return {
      capturedAt: new Date().toISOString(),
      funding,
      spreads,
      alerts,
      ...(includeHistory
        ? {
            historyRange: {
              start: new Date(start).toISOString(),
              end: new Date(end).toISOString(),
            },
            history,
            settlements,
          }
        : {}),
      missing,
      errors,
    };
  }

  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  let activeAlerts = new Set<string>();

  for (let i = 0; i < count && !controller.signal.aborted; i++) {
    const data = await snapshot();
    console.log('Funding rates captured at ' + data.capturedAt);
    console.table(
      data.funding.map((r) => ({
        asset: r.asset,
        exchange: r.exchange,
        symbol: r.symbol,
        fundingPercent: rounded(r.fundingRate * 100, 6),
        intervalHours: r.intervalHours,
        eightHourPercent: rounded(r.eightHourPercent, 6),
        annualisedPercent: rounded(r.annualisedPercent, 2),
        nextFundingTime: r.nextFundingTime,
      })),
    );
    console.log('Annualised funding spreads');
    console.table(
      data.spreads.map((s) => ({
        ...s,
        lowestAnnualisedPercent: rounded(s.lowestAnnualisedPercent, 2),
        highestAnnualisedPercent: rounded(s.highestAnnualisedPercent, 2),
        spreadPercentagePoints: rounded(s.spreadPercentagePoints, 2),
      })),
    );
    if (data.history) {
      console.log('Historical funding over the last ' + days + ' day(s)');
      console.table(
        data.history.map((h) => ({
          ...h,
          cumulativePercent: rounded(h.cumulativePercent, 6),
          annualisedPercent: rounded(h.annualisedPercent, 2),
          minPercent: rounded(h.minPercent, 6),
          maxPercent: rounded(h.maxPercent, 6),
        })),
      );
    }

    const currentAlerts = new Set<string>();
    for (const alert of data.alerts) {
      const key = [alert.condition, alert.asset, alert.exchange ?? ''].join(
        ':',
      );
      currentAlerts.add(key);
      if (!activeAlerts.has(key)) {
        const source =
          alert.asset + (alert.exchange ? ' on ' + alert.exchange : '');
        console.log(
          'Alert: ' +
            source +
            ' ' +
            (alert.condition === 'spread'
              ? 'annualised spread is '
              : 'annualised funding is ') +
            alert.value.toFixed(2) +
            (alert.condition === 'spread' ? ' percentage points' : '%') +
            ' (threshold ' +
            alert.threshold +
            ')',
        );
      }
    }
    // Retain active alerts when a request fails temporarily.
    for (const key of activeAlerts) {
      const [condition, asset, exchange] = key.split(':');
      if (condition === 'spread') {
        const spread = data.spreads.find((s) => s.asset === asset);
        if (
          spread?.spreadPercentagePoints === null ||
          data.errors.some((e) => e.asset === null)
        ) {
          currentAlerts.add(key);
        }
      } else if (
        !data.funding.some(
          (f) =>
            f.asset === asset &&
            f.exchange === exchange &&
            f.annualisedPercent !== null,
        )
      ) {
        currentAlerts.add(key);
      }
    }
    activeAlerts = currentAlerts;

    for (const m of data.missing) {
      console.error(m.exchange + ': no funding rate for ' + m.asset);
    }
    for (const e of data.errors) {
      console.error(
        e.exchange + (e.asset ? ' ' + e.asset : '') + ': ' + e.error,
      );
    }

    if (values.json) {
      await writeFile(values.json, JSON.stringify(data, null, 2) + '\n');
    }
    if (values.csv) {
      await writeCsv<Funding & { capturedAt: string }>(
        values.csv,
        [
          'capturedAt',
          'asset',
          'exchange',
          'symbol',
          'fundingRate',
          'intervalHours',
          'eightHourPercent',
          'annualisedPercent',
          'nextFundingTime',
        ],
        data.funding.map((r) => ({ capturedAt: data.capturedAt, ...r })),
      );
    }
    if (values['history-csv']) {
      await writeCsv<Settlement>(
        values['history-csv'],
        [
          'asset',
          'exchange',
          'symbol',
          'time',
          'fundingRate',
          'fundingPercent',
        ],
        data.settlements ?? [],
      );
    }

    if (!data.funding.length) process.exitCode = 1;
    else if (
      data.errors.length ||
      assets.some((asset) => !data.funding.some((f) => f.asset === asset)) ||
      data.history?.some((h) => !h.complete)
    ) {
      process.exitCode = 2;
    }
    if (i + 1 < count) {
      try {
        await sleep(interval * 1000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  }
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});

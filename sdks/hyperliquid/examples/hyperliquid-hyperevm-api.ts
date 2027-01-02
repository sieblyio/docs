import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  RestClient,
  type SendAssetRequest,
  type SpotToken,
  type UserNonFundingLedgerUpdate,
} from '@siebly/hyperliquid-api';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    token: { type: 'string' },
    user: { type: 'string' },
    amount: { type: 'string' },
    coin: { type: 'string' },
    days: { type: 'string', default: '7' },
    testnet: { type: 'boolean', default: false },
    submit: { type: 'boolean', default: false },
    out: { type: 'string' },
  },
});

interface TokenLink {
  name: string;
  token: string;
  index: number;
  native: boolean;
  contract: string | null;
  systemAddress: string;
  coreDecimals: number;
  evmDecimals: number;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error('Missing ' + name);
  return value;
}

function address(value: string, name = 'address'): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value))
    throw new Error(
      'Invalid ' + name + ': expected a 20-byte hexadecimal address',
    );
  return value.toLowerCase();
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Unexpected RPC response');
  return value as Record<string, unknown>;
}

function isError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function link(token: SpotToken): TokenLink | null {
  const native = token.name === 'HYPE';
  if (!native && !token.evmContract) return null;
  if (
    !Number.isSafeInteger(token.index) ||
    token.index < 0 ||
    token.index > 0xffffffff
  )
    throw new Error('Unsupported token index');
  // System address: 0x20 followed by the token index in big-endian order.
  const systemAddress = native
    ? '0x' + '22'.repeat(20)
    : '0x20' + token.index.toString(16).padStart(38, '0');
  const evmDecimals = native
    ? 18
    : token.weiDecimals + (token.evmContract?.evm_extra_wei_decimals ?? 0);
  if (evmDecimals < 0)
    throw new Error('Invalid EVM decimals for ' + token.name);
  return {
    name: token.name,
    token: token.name + ':' + token.tokenId,
    index: token.index,
    native,
    contract: native
      ? null
      : address(required(token.evmContract?.address, 'contract')),
    systemAddress,
    coreDecimals: token.weiDecimals,
    evmDecimals,
  };
}

function precision(minimum: number, ...values: (string | undefined)[]): number {
  let result = minimum;
  for (const value of values) {
    const fraction = value?.split('.')[1] ?? '';
    result = Math.max(result, fraction.length);
  }
  return result;
}

function parseUnits(value: string, decimals: number): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error('Invalid decimal amount: ' + value);
  const fraction = match[3] ?? '';
  if (fraction.slice(decimals).replace(/0/g, '') !== '')
    throw new Error('Amount has more than ' + decimals + ' decimal places');
  const units =
    BigInt(match[2] ?? '0') * 10n ** BigInt(decimals) +
    BigInt(fraction.slice(0, decimals).padEnd(decimals, '0') || '0');
  return match[1] ? -units : units;
}

function formatUnits(value: bigint, decimals: number): string {
  const sign = value < 0n ? '-' : '';
  const absolute = value < 0n ? -value : value;
  const base = 10n ** BigInt(decimals);
  const fraction = (absolute % base)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  return sign + (absolute / base).toString() + (fraction ? '.' + fraction : '');
}

function word(value: bigint): string {
  if (value < 0n || value >= 2n ** 256n)
    throw new Error('Value does not fit in an unsigned 256-bit integer');
  return value.toString(16).padStart(64, '0');
}

function hex(value: unknown): string {
  if (typeof value !== 'string' || !/^0x(?:[0-9a-fA-F]*)$/.test(value))
    throw new Error('RPC returned an invalid hexadecimal value');
  return value;
}

function uint(value: unknown): bigint {
  const result = hex(value);
  if (result === '0x') throw new Error('RPC returned no data');
  return BigInt(result);
}

class EvmReader {
  private sequence = 0;
  private readonly url: string;
  private readonly testnet: boolean;
  constructor(url: string, testnet: boolean) {
    this.testnet = testnet;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
      throw new Error('HYPEREVM_RPC_URL must be an HTTP or HTTPS URL');
    this.url = parsed.toString();
  }

  async request(method: string, params: unknown[] = []): Promise<unknown> {
    const id = ++this.sequence;
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      // The RPC URL can contain a provider key, so do not print the URL.
      throw new Error('HyperEVM RPC request failed: ' + method);
    }
    if (!response.ok)
      throw new Error('HyperEVM RPC returned HTTP ' + response.status);
    const body = record(await response.json());
    if (body.id !== id)
      throw new Error('HyperEVM RPC returned a mismatched id');
    if (body.error !== undefined) {
      const error = record(body.error);
      throw new Error(
        'HyperEVM RPC error for ' + method + ': ' + String(error.message),
      );
    }
    if (!('result' in body))
      throw new Error('HyperEVM RPC response has no result');
    return body.result;
  }

  async verifyChain(): Promise<number> {
    const chain = Number(uint(await this.request('eth_chainId')));
    const expected = this.testnet ? 998 : 999;
    if (chain !== expected)
      throw new Error(
        'RPC chain id is ' + chain + ', expected HyperEVM chain id ' + expected,
      );
    return chain;
  }

  call(to: string, data: string, block: string): Promise<unknown> {
    return this.request('eth_call', [{ to, data }, block]);
  }
}

const testnet = v.testnet ?? false;
const client = new RestClient({ testnet });

function evmReader(): EvmReader {
  return new EvmReader(
    required(process.env.HYPEREVM_RPC_URL, 'HYPEREVM_RPC_URL'),
    testnet,
  );
}

function select(tokens: SpotToken[], query: string): TokenLink {
  const q = query.toLowerCase();
  const exact = tokens.filter(
    (t) =>
      t.tokenId.toLowerCase() === q ||
      (t.name + ':' + t.tokenId).toLowerCase() === q ||
      t.evmContract?.address.toLowerCase() === q,
  );
  const matches = exact.length
    ? exact
    : tokens.filter((t) => t.name.toLowerCase() === q);
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? 'Several tokens match ' +
          query +
          '. Use a token ID or contract address.'
        : 'No token matches ' + query,
    );
  const token = matches[0];
  if (!token) throw new Error('Token not found');
  const result = link(token);
  if (!result) throw new Error(token.name + ' is not linked to HyperEVM');
  return result;
}

async function inspect(selected: TokenLink): Promise<unknown> {
  const evm = evmReader();
  const chainId = await evm.verifyChain();
  const block = hex(await evm.request('eth_blockNumber'));
  if (selected.native) {
    const custody = uint(
      await evm.request('eth_getBalance', [selected.systemAddress, block]),
    );
    return {
      chainId,
      block: Number(BigInt(block)),
      ...selected,
      evmSystemBalance: formatUnits(custody, selected.evmDecimals),
    };
  }
  const contract = required(selected.contract ?? undefined, 'contract');
  const code = hex(await evm.request('eth_getCode', [contract, block]));
  if (code === '0x') throw new Error('No contract code at ' + contract);
  const [decimals, supply, custody] = await Promise.all([
    evm.call(contract, '0x313ce567', block),
    evm.call(contract, '0x18160ddd', block),
    evm.call(
      contract,
      '0x70a08231' + word(BigInt(selected.systemAddress)),
      block,
    ),
  ]);
  const actualDecimals = Number(uint(decimals));
  if (actualDecimals !== selected.evmDecimals)
    throw new Error(
      'Contract decimals (' +
        actualDecimals +
        ') differ from HyperCore metadata (' +
        selected.evmDecimals +
        ')',
    );
  return {
    chainId,
    block: Number(BigInt(block)),
    ...selected,
    evmTotalSupply: formatUnits(uint(supply), actualDecimals),
    evmSystemBalance: formatUnits(uint(custody), actualDecimals),
  };
}

async function readEvmBalance(
  evm: EvmReader,
  token: TokenLink,
  user: string,
  block: string,
): Promise<bigint> {
  if (token.native)
    return uint(await evm.request('eth_getBalance', [user, block]));
  return uint(
    await evm.call(
      required(token.contract ?? undefined, 'contract'),
      '0x70a08231' + word(BigInt(user)),
      block,
    ),
  );
}

async function balances(tokens: SpotToken[]): Promise<unknown> {
  const user = address(required(v.user, '--user'), '--user');
  const evm = evmReader();
  const chainId = await evm.verifyChain();
  const [core, blockValue] = await Promise.all([
    client.getSpotBalances({ user }),
    evm.request('eth_blockNumber'),
  ]);
  const block = hex(blockValue);
  let selected: TokenLink[];
  if (v.token) {
    selected = v.token.split(',').map((t) => select(tokens, t.trim()));
  } else {
    const held = new Set(core.balances.map((b) => b.token));
    selected = tokens
      .filter((t) => held.has(t.index) || t.name === 'HYPE')
      .map(link)
      .filter((t): t is TokenLink => t !== null);
  }
  if (selected.length > 30)
    throw new Error('Choose at most 30 tokens with --token');
  const rows = [];
  // Read in small batches to limit concurrent requests to the RPC provider.
  for (let i = 0; i < selected.length; i += 5) {
    const batch = selected.slice(i, i + 5);
    rows.push(
      ...(await Promise.all(
        batch.map(async (token) => {
          const balance = core.balances.find((b) => b.token === token.index);
          // Preserve every decimal place returned by HyperCore.
          const coreDecimals = precision(token.coreDecimals, balance?.total);
          const coreAmount = parseUnits(balance?.total ?? '0', coreDecimals);
          const common = {
            name: token.name,
            contract: token.contract,
            hyperCore: formatUnits(coreAmount, coreDecimals),
            hyperCoreHeld: balance?.hold ?? '0',
          };
          try {
            const evmAmount = await readEvmBalance(evm, token, user, block);
            const scale = Math.max(coreDecimals, token.evmDecimals);
            const combined =
              coreAmount * 10n ** BigInt(scale - coreDecimals) +
              evmAmount * 10n ** BigInt(scale - token.evmDecimals);
            return {
              ...common,
              hyperEvm: formatUnits(evmAmount, token.evmDecimals),
              combined: formatUnits(combined, scale),
              error: null,
            };
          } catch (error) {
            return {
              ...common,
              hyperEvm: null,
              combined: null,
              error: isError(error),
            };
          }
        }),
      )),
    );
  }
  return { chainId, block: Number(BigInt(block)), user, balances: rows };
}

function scaledPrice(value: bigint, power: number): string {
  return power >= 0
    ? formatUnits(value, power)
    : (value * 10n ** BigInt(-power)).toString();
}

async function prices(): Promise<unknown> {
  const evm = evmReader();
  const chainId = await evm.verifyChain();
  const [meta, contexts] = await client.getPerpAssetContexts();
  const coins = (v.coin ?? 'BTC,ETH,HYPE')
    .split(',')
    .map((c) => c.trim().toUpperCase());
  const block = hex(await evm.request('eth_blockNumber'));
  const rows = await Promise.all(
    coins.map(async (coin) => {
      const index = meta.universe.findIndex((asset) => asset.name === coin);
      const asset = meta.universe[index];
      const context = contexts[index];
      if (!asset || !context)
        throw new Error(
          'No perpetual market named ' + coin + ' on the default DEX',
        );
      // Default perpetual markets use their index in the universe.
      const data = '0x' + word(BigInt(index));
      const oracle = uint(
        await evm.call(
          '0x0000000000000000000000000000000000000807',
          data,
          block,
        ),
      );
      return {
        coin,
        asset: index,
        hyperEvmOraclePrice: scaledPrice(oracle, 6 - asset.szDecimals),
        hyperCoreOraclePrice: context.oraclePx,
        hyperCoreMarkPrice: context.markPx,
      };
    }),
  );
  return { chainId, block: Number(BigInt(block)), prices: rows };
}

async function history(tokens: SpotToken[]): Promise<unknown> {
  const user = address(required(v.user, '--user'), '--user');
  const days = Number(v.days);
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new Error('--days must be an integer from 1 to 365');
  const linked = tokens.map(link).filter((t): t is TokenLink => t !== null);
  const selected = v.token ? [select(tokens, v.token)] : linked;
  const endTime = Date.now();
  let startTime = endTime - days * 86400000;
  const seen = new Set<string>();
  const transfers = [];
  let complete = false;
  for (let page = 0; page < 20; page++) {
    let entries: UserNonFundingLedgerUpdate[];
    try {
      entries = await client.getUserNonFundingLedgerUpdates({
        user,
        startTime,
        endTime,
      });
    } catch (error) {
      console.error('Ledger request failed: ' + isError(error));
      break;
    }
    let added = 0;
    let latest = startTime;
    for (const entry of entries) {
      latest = Math.max(latest, entry.time);
      const key = JSON.stringify(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      added++;
      const d = entry.delta;
      if (d.type !== 'send' && d.type !== 'spotTransfer') continue;
      const tokenName = d.token.split(':')[0];
      const token = selected.find((t) => t.name === tokenName);
      if (!token) continue;
      const from = d.user.toLowerCase();
      const to = d.destination.toLowerCase();
      const direction =
        to === token.systemAddress
          ? 'HyperCore to HyperEVM'
          : from === token.systemAddress
            ? 'HyperEVM to HyperCore'
            : null;
      if (!direction) continue;
      transfers.push({
        time: new Date(entry.time).toISOString(),
        hash: entry.hash,
        token: token.name,
        amount: d.amount,
        direction,
        from,
        to,
      });
    }
    if (entries.length < 500) {
      complete = true;
      break;
    }
    if (added === 0) break;
    startTime = latest;
  }
  transfers.sort((a, b) => a.time.localeCompare(b.time));
  if (!complete) process.exitCode = 1;
  return { user, days, complete, transfers };
}

async function transfer(tokens: SpotToken[]): Promise<unknown> {
  const token = select(tokens, required(v.token, '--token'));
  const user = address(required(v.user, '--user'), '--user');
  const amount = required(v.amount, '--amount');
  const units = parseUnits(amount, token.coreDecimals);
  if (units <= 0n) throw new Error('Amount must be greater than zero');
  const scale = token.evmDecimals;
  let evmUnits: bigint;
  let lostCoreUnits = 0n;
  if (scale >= token.coreDecimals) {
    evmUnits = units * 10n ** BigInt(scale - token.coreDecimals);
  } else {
    const divisor = 10n ** BigInt(token.coreDecimals - scale);
    // Refuse amounts that would lose precision on HyperEVM.
    lostCoreUnits = units % divisor;
    evmUnits = units / divisor;
  }
  if (lostCoreUnits !== 0n)
    throw new Error(
      'Amount cannot be represented exactly with ' +
        scale +
        ' HyperEVM decimal places',
    );
  const request: SendAssetRequest = {
    destination: token.systemAddress,
    sourceDex: 'spot',
    destinationDex: 'spot',
    token: token.token,
    amount: formatUnits(units, token.coreDecimals),
  };
  const core = await client.getSpotBalances({ user });
  const balance = core.balances.find((b) => b.token === token.index);
  const availableAfterMaintenance = core.tokenToAvailableAfterMaintenance?.find(
    ([index]) => index === token.index,
  );
  const balanceDecimals = precision(
    token.coreDecimals,
    balance?.total,
    balance?.hold,
    availableAfterMaintenance?.[1],
  );
  const total = parseUnits(balance?.total ?? '0', balanceDecimals);
  const held = parseUnits(balance?.hold ?? '0', balanceDecimals);
  let availableExact = total - held;
  if (availableAfterMaintenance) {
    const maintenance = parseUnits(
      availableAfterMaintenance[1],
      balanceDecimals,
    );
    if (maintenance < availableExact) availableExact = maintenance;
  }
  // Round down to units that can be transferred.
  const balanceDivisor = 10n ** BigInt(balanceDecimals - token.coreDecimals);
  const available =
    availableExact / balanceDivisor -
    (availableExact < 0n && availableExact % balanceDivisor !== 0n ? 1n : 0n);
  const returnTransaction = token.native
    ? {
        chainId: testnet ? 998 : 999,
        from: user,
        to: token.systemAddress,
        value: '0x' + evmUnits.toString(16),
        data: '0x',
      }
    : {
        chainId: testnet ? 998 : 999,
        from: user,
        to: token.contract,
        value: '0x0',
        data: '0xa9059cbb' + word(BigInt(token.systemAddress)) + word(evmUnits),
      };
  const preview = {
    network: testnet ? 'testnet' : 'mainnet',
    token: token.name,
    contract: token.contract,
    hyperCoreToHyperEvm: request,
    hyperEvmAmount: formatUnits(evmUnits, scale),
    hyperCoreAvailable: formatUnits(available, token.coreDecimals),
    unsignedHyperEvmReturnTransaction: returnTransaction,
  };
  if (!v.submit) return { submitted: false, ...preview };
  if (units > available)
    throw new Error('Insufficient available HyperCore balance');
  const privateKey = required(
    process.env.HYPERLIQUID_PRIVATE_KEY,
    'HYPERLIQUID_PRIVATE_KEY',
  );
  const signer = new RestClient({ testnet, privateKey });
  const signerAddress = (await signer.getAccountAddress()).toLowerCase();
  if (signerAddress !== user)
    throw new Error('The signing key does not belong to the --user address');
  const evm = evmReader();
  await evm.verifyChain();
  await inspect(token);
  const response = await signer.sendAsset(request);
  if (response.status !== 'ok')
    throw new Error('Transfer rejected: ' + JSON.stringify(response));
  return { submitted: true, ...preview, response };
}

async function main(): Promise<void> {
  const command = positionals[0] ?? 'tokens';
  if (positionals.length > 1) throw new Error('Use one command only');
  if (v.submit && command !== 'transfer')
    throw new Error('--submit is only valid with the transfer command');
  let result: unknown;
  if (command === 'prices') {
    result = await prices();
  } else {
    const { tokens } = await client.getSpotMetadata();
    switch (command) {
      case 'tokens': {
        const linked = tokens
          .map(link)
          .filter((t): t is TokenLink => t !== null);
        result = {
          network: testnet ? 'testnet' : 'mainnet',
          count: linked.length,
          tokens: linked,
        };
        break;
      }
      case 'inspect':
        result = await inspect(select(tokens, required(v.token, '--token')));
        break;
      case 'balances':
        result = await balances(tokens);
        break;
      case 'history':
        result = await history(tokens);
        break;
      case 'transfer':
        result = await transfer(tokens);
        break;
      default:
        throw new Error(
          'Commands: tokens, inspect, balances, prices, history, transfer',
        );
    }
  }
  const json = JSON.stringify(result, null, 2) + '\n';
  if (v.out) await writeFile(v.out, json, 'utf8');
  else process.stdout.write(json);
}

main().catch((error: unknown) => {
  console.error(isError(error));
  process.exitCode = 1;
});

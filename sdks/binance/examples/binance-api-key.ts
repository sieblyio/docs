import { generateKeyPairSync, createPrivateKey } from 'node:crypto';
import { access, readFile, writeFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CoinMClient,
  MainClient,
  USDMClient,
  WebsocketAPIClient,
  WS_KEY_MAP,
  type APIPermissions,
  type RestClientOptions,
} from 'binance';

export type Environment = 'production' | 'testnet' | 'demo';
export type Profile = 'read-only' | 'spot' | 'margin' | 'futures' | 'options';

const advice = new Map<number, string>([
  [-1003, 'Rate limit reached. Wait before running the check again.'],
  [
    -1021,
    'The request timestamp is outside the receive window. Synchronise the server clock.',
  ],
  [
    -1022,
    'The signature is invalid. Check the matching secret or private key.',
  ],
  [
    -2014,
    'The API key format is invalid. Check that the complete key is loaded.',
  ],
  [
    -2015,
    'Binance rejected the API key, IP address or permissions. Check the environment, IP whitelist and key permissions.',
  ],
]);

export class BinanceCheckError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return undefined;
}

export function describeError(error: unknown): string {
  if (error instanceof BinanceCheckError) return error.message;
  const outer = record(error);
  const body = record(outer?.body) ?? record(outer?.data);
  const code = numeric(body?.code) ?? numeric(outer?.code);
  if (code !== undefined && code < 0) {
    return (
      'Binance ' +
      code +
      ': ' +
      (advice.get(code) ??
        'The request failed. See the Binance error reference.')
    );
  }
  const status =
    numeric(outer?.status) ?? numeric(record(outer?.response)?.status);
  if (status === 401)
    return 'Binance returned HTTP 401. Check the key, IP whitelist and permissions.';
  if (status === 403 || status === 451) {
    return (
      'Binance returned HTTP ' +
      status +
      '. Check access to the exchange from this server.'
    );
  }
  if (status === 418 || status === 429) {
    return (
      'Binance returned HTTP ' + status + '. Wait before sending more requests.'
    );
  }
  return 'The Binance request failed. Check the network connection, credentials and selected environment.';
}

export interface Credentials {
  key: string;
  secret: string;
  kind: 'HMAC' | 'Ed25519' | 'RSA';
}

export function credentialNames(environment: Environment, replacement = false) {
  const base =
    environment === 'production'
      ? 'BINANCE'
      : environment === 'testnet'
        ? 'BINANCE_TESTNET'
        : 'BINANCE_DEMO';
  const prefix = base + (replacement ? '_NEW' : '');
  return {
    key: prefix + '_API_KEY',
    secret: prefix + '_API_SECRET',
    path: prefix + '_API_SECRET_PATH',
  };
}

export async function loadCredentials(
  environment: Environment,
  replacement = false,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Credentials> {
  const names = credentialNames(environment, replacement);
  const key = env[names.key];
  const secret = env[names.secret];
  const path = env[names.path];
  if (!key) throw new BinanceCheckError('Set ' + names.key + '.');
  if (Boolean(secret) === Boolean(path)) {
    throw new BinanceCheckError(
      'Set exactly one of ' + names.secret + ' and ' + names.path + '.',
    );
  }
  if (key.trim() !== key || (secret && secret.trim() !== secret)) {
    throw new BinanceCheckError(
      'Remove leading or trailing whitespace from ' +
        names.key +
        ' and ' +
        names.secret +
        '.',
    );
  }
  if (!path) {
    if (secret?.includes('PRIVATE KEY')) {
      throw new BinanceCheckError(
        'Store the private key in a file and set ' + names.path + '.',
      );
    }
    return { key, secret: secret as string, kind: 'HMAC' };
  }
  try {
    const pem = (await readFile(path, 'utf8')).trim();
    if (!/^-----BEGIN (RSA )?PRIVATE KEY-----/.test(pem))
      throw new Error('Expected PEM.');
    const parsed = createPrivateKey(pem);
    if (parsed.asymmetricKeyType === 'ed25519') {
      return { key, secret: pem, kind: 'Ed25519' };
    }
    const bits = parsed.asymmetricKeyDetails?.modulusLength;
    if (
      parsed.asymmetricKeyType === 'rsa' &&
      (bits === 2048 || bits === 4096)
    ) {
      return { key, secret: pem, kind: 'RSA' };
    }
    throw new Error('Unsupported key.');
  } catch {
    throw new BinanceCheckError(
      names.path +
        ' must point to a readable, unencrypted Ed25519 or RSA (2048 or 4096 bit) private key in PEM format.',
    );
  }
}

export type Transport = NonNullable<RestClientOptions['customFetchFn']>;

// The SDK preserves Binance error codes. Keep HTTP status codes as well,
// because some blocked or rate-limited requests do not return a JSON error body.
function preserveHttpErrors(transport: Transport): Transport {
  return async (url, init) => {
    const response = await transport(url, init);
    if (response.status >= 200 && response.status < 300) return response;
    const text = await response.text();
    let body: Record<string, unknown> | undefined;
    try {
      body = record(JSON.parse(text));
    } catch {
      body = undefined;
    }
    throw new BinanceCheckError(
      describeError({ code: body?.code, status: response.status }),
    );
  };
}

function clientOptions(
  environment: Environment,
  credentials?: Pick<Credentials, 'key' | 'secret'>,
  transport?: Transport,
): RestClientOptions {
  return {
    testnet: environment === 'testnet',
    demoTrading: environment === 'demo',
    recvWindow: 5000,
    ...(credentials
      ? { api_key: credentials.key, api_secret: credentials.secret }
      : {}),
    customFetchFn: preserveHttpErrors(transport ?? fetch),
  };
}

export function restClient(
  environment: Environment,
  credentials?: Pick<Credentials, 'key' | 'secret'>,
  transport?: Transport,
): MainClient {
  return new MainClient(clientOptions(environment, credentials, transport), {
    timeout: 10_000,
  });
}

export interface KeyReport {
  ipRestricted: boolean;
  createdAt: string | null;
  permissions: string[];
  tradingExpiresAt: string | null;
  problems: string[];
  warnings: string[];
}

const allowed: Record<Profile, string[]> = {
  'read-only': [],
  spot: ['enableSpotAndMarginTrading'],
  margin: ['enableSpotAndMarginTrading', 'enableMargin'],
  futures: ['enableFutures'],
  options: ['enableVanillaOptions'],
};

const fundMovement = [
  'enableWithdrawals',
  'enableInternalTransfer',
  'permitsUniversalTransfer',
];

function dateOf(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function auditKey(
  info: APIPermissions,
  profile: Profile,
  now = Date.now(),
): KeyReport {
  const data = record(info);
  if (
    !data ||
    typeof data.ipRestrict !== 'boolean' ||
    typeof data.enableReading !== 'boolean' ||
    typeof data.enableWithdrawals !== 'boolean' ||
    typeof data.enableSpotAndMarginTrading !== 'boolean' ||
    typeof data.enableFutures !== 'boolean'
  ) {
    throw new BinanceCheckError(
      'Binance returned an incomplete API key permission report.',
    );
  }
  const problems: string[] = [];
  const warnings: string[] = [];
  const permissions: string[] = [];
  if (!info.ipRestrict) {
    problems.push(
      'Restrict the key to a strict IP whitelist containing only your server outbound addresses.',
    );
  }
  if (!info.enableReading) {
    problems.push(
      'Enable reading so that the application can read account information.',
    );
  } else {
    permissions.push('enableReading');
  }
  for (const [name, value] of Object.entries(data)) {
    if (!/^(enable|permits|can)/.test(name) || name === 'enableReading')
      continue;
    if (value === false || value === undefined || value === null) continue;
    if (value !== true) {
      problems.push('Binance returned an unknown value for ' + name + '.');
      continue;
    }
    permissions.push(name);
    if (fundMovement.includes(name)) {
      problems.push(
        'Disable ' +
          name +
          '. This policy disallows transfers and withdrawals.',
      );
    } else if (!allowed[profile].includes(name)) {
      problems.push(
        'Disable ' +
          name +
          ', which the ' +
          profile +
          ' profile does not need.',
      );
    }
  }
  for (const needed of allowed[profile]) {
    if (data[needed] !== true) {
      problems.push('Enable ' + needed + ' for the ' + profile + ' profile.');
    }
  }
  const tradingExpiresAt = dateOf(info.tradingAuthorityExpirationTime);
  if (tradingExpiresAt && (profile === 'spot' || profile === 'margin')) {
    const expiry = Date.parse(tradingExpiresAt);
    if (expiry <= now) {
      problems.push(
        'Spot and margin trading permission has expired. Review the key in Binance API Management.',
      );
    } else if (expiry - now <= 14 * 24 * 60 * 60 * 1000) {
      warnings.push(
        'Spot and margin trading permission expires within 14 days.',
      );
    }
  }
  return {
    ipRestricted: info.ipRestrict,
    createdAt: dateOf(info.createTime),
    permissions: permissions.sort(),
    tradingExpiresAt,
    problems,
    warnings,
  };
}

export async function checkClock(client: MainClient, environment: Environment) {
  const before = Date.now();
  const server = await client.getServerTime();
  const after = Date.now();
  if (typeof server !== 'number' || !Number.isFinite(server)) {
    throw new BinanceCheckError('Binance returned an invalid server time.');
  }
  const offsetMs = Math.round(server - (before + after) / 2);
  return {
    environment,
    offsetMs,
    roundTripMs: after - before,
    problems:
      Math.abs(offsetMs) > 2000
        ? [
            'The local clock differs from Binance by more than two seconds. Synchronise it with NTP.',
          ]
        : [],
  };
}

async function readAccount(client: MainClient) {
  const account = await client.getAccountInformation({
    omitZeroBalances: true,
  });
  if (!account || !Array.isArray(account.balances)) {
    throw new BinanceCheckError('Binance returned no account information.');
  }
  return account;
}

type FuturesProduct = 'usdm' | 'coinm';

async function checkFutures(
  environment: Environment,
  credentials: Credentials,
  product: FuturesProduct,
  transport?: Transport,
) {
  if (environment === 'testnet') {
    throw new BinanceCheckError(
      'Use --env demo for futures demo credentials, or --env production.',
    );
  }
  const options = clientOptions(environment, credentials, transport);
  const balances =
    product === 'usdm'
      ? await new USDMClient(options, { timeout: 10_000 }).getBalanceV3()
      : await new CoinMClient(options, { timeout: 10_000 }).getBalance();
  if (!Array.isArray(balances)) {
    throw new BinanceCheckError(
      'Binance returned no futures balance information.',
    );
  }
  return { product, futuresVerified: true };
}

export async function generatePair(path: string, kind: 'Ed25519' | 'RSA') {
  const publicPath = path + '.pub';
  for (const target of [path, publicPath]) {
    try {
      await access(target);
    } catch (error) {
      if (record(error)?.code === 'ENOENT') continue;
      throw new BinanceCheckError(
        'Cannot access the requested private key output path.',
      );
    }
    throw new BinanceCheckError('Refusing to overwrite ' + target + '.');
  }
  const pair =
    kind === 'Ed25519'
      ? generateKeyPairSync('ed25519', {
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        })
      : generateKeyPairSync('rsa', {
          modulusLength: 2048,
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
  await writeFile(path, pair.privateKey, { mode: 0o600, flag: 'wx' });
  try {
    await writeFile(publicPath, pair.publicKey, { mode: 0o644, flag: 'wx' });
  } catch (error) {
    await unlink(path);
    throw error;
  }
  return { signing: kind, privateKeyPath: path, publicKeyPath: publicPath };
}

export async function checkStream(
  environment: Environment,
  credentials: Credentials,
) {
  const quiet = () => {};
  const api = new WebsocketAPIClient(
    {
      api_key: credentials.key,
      api_secret: credentials.secret,
      testnet: environment === 'testnet',
      demoTrading: environment === 'demo',
      beautify: false,
      attachEventListeners: false,
    },
    { trace: quiet, info: quiet, error: quiet },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ws = api.getWSClient();
    await new Promise<void>((done, fail) => {
      const failure = () =>
        fail(
          new BinanceCheckError(
            'Private WebSocket subscription failed. Check the key, IP whitelist and environment.',
          ),
        );
      timer = setTimeout(() => {
        fail(
          new BinanceCheckError(
            'Timed out waiting for the private WebSocket subscription.',
          ),
        );
      }, 15_000);
      ws.on('exception', failure);
      void api
        .subscribeUserDataStream(WS_KEY_MAP.mainWSAPI)
        .then((response) => {
          const result = record(response);
          if (result?.status === 200 && !result.error) done();
          else failure();
        }, failure);
    });
  } finally {
    if (timer) clearTimeout(timer);
    await api.disconnectAll();
  }
  return { environment, privateStream: 'subscribed', problems: [] as string[] };
}

const profiles: Profile[] = [
  'read-only',
  'spot',
  'margin',
  'futures',
  'options',
];
const environments: Environment[] = ['production', 'testnet', 'demo'];
const commands = ['clock', 'check', 'futures', 'rotate', 'stream', 'keypair'];
const usage = 'Use clock, check, futures, rotate, stream or keypair.';

function isProfile(value: string): value is Profile {
  return (profiles as string[]).includes(value);
}
function isEnvironment(value: string): value is Environment {
  return (environments as string[]).includes(value);
}

export async function run(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  transport?: Transport,
): Promise<{ output: unknown; failed: boolean }> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        env: { type: 'string', default: 'testnet' },
        profile: { type: 'string', default: 'read-only' },
        product: { type: 'string', default: 'usdm' },
        out: { type: 'string' },
        type: { type: 'string', default: 'ed25519' },
      },
    });
  } catch {
    throw new BinanceCheckError('Invalid command options. ' + usage);
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? 'clock';
  if (positionals.length > 1)
    throw new BinanceCheckError('Use one command at a time.');
  if (!commands.includes(command)) throw new BinanceCheckError(usage);
  const environment = values.env;
  const profile = values.profile;
  if (!isEnvironment(environment)) {
    throw new BinanceCheckError('Use --env production, testnet or demo.');
  }
  if (!isProfile(profile)) {
    throw new BinanceCheckError(
      'Use --profile read-only, spot, margin, futures or options.',
    );
  }
  const product = values.product;
  if (product !== 'usdm' && product !== 'coinm') {
    throw new BinanceCheckError('Use --product usdm or coinm.');
  }

  if (command === 'keypair') {
    if (!values.out)
      throw new BinanceCheckError(
        'Use keypair --out /path/to/private-key.pem.',
      );
    if (values.type !== 'ed25519' && values.type !== 'rsa') {
      throw new BinanceCheckError('Use --type ed25519 or rsa.');
    }
    return {
      output: await generatePair(
        values.out,
        values.type === 'rsa' ? 'RSA' : 'Ed25519',
      ),
      failed: false,
    };
  }
  if (command === 'clock') {
    const clock = await checkClock(
      restClient(environment, undefined, transport),
      environment,
    );
    return { output: clock, failed: clock.problems.length > 0 };
  }

  const credentials = await loadCredentials(environment, false, env);
  const client = restClient(environment, credentials, transport);

  if (command === 'stream') {
    return {
      output: await checkStream(environment, credentials),
      failed: false,
    };
  }
  if (command === 'futures') {
    const futures = await checkFutures(
      environment,
      credentials,
      product,
      transport,
    );
    return {
      output: { environment, signing: credentials.kind, ...futures },
      failed: false,
    };
  }

  if (command === 'rotate') {
    const replacement = await loadCredentials(environment, true, env);
    if (
      replacement.key === credentials.key ||
      replacement.secret === credentials.secret
    ) {
      throw new BinanceCheckError(
        'The replacement must use a different API key and signing secret.',
      );
    }
    const next = restClient(environment, replacement, transport);
    const [currentAccount, nextAccount] = await Promise.all([
      readAccount(client),
      readAccount(next),
    ]);
    if (
      typeof currentAccount.uid !== 'number' ||
      typeof nextAccount.uid !== 'number'
    ) {
      throw new BinanceCheckError(
        'Binance returned no account identifier for the rotation check.',
      );
    }
    const sameAccount = currentAccount.uid === nextAccount.uid;
    const problems: string[] = sameAccount
      ? []
      : ['The replacement key belongs to a different Binance account.'];
    if (environment !== 'production') {
      return {
        output: {
          environment,
          sameAccount,
          currentSigning: credentials.kind,
          replacementSigning: replacement.kind,
          problems,
          note: 'Both keys can read the account. Review the replacement key restrictions in the selected environment.',
        },
        failed: problems.length > 0,
      };
    }
    const current = auditKey(await client.getApiKeyPermissions(), profile);
    const updated = auditKey(await next.getApiKeyPermissions(), profile);
    problems.push(...updated.problems);
    return {
      output: {
        environment,
        profile,
        sameAccount,
        current: { signing: credentials.kind, ...current },
        replacement: { signing: replacement.kind, ...updated },
        addedPermissions: updated.permissions.filter(
          (p) => !current.permissions.includes(p),
        ),
        removedPermissions: current.permissions.filter(
          (p) => !updated.permissions.includes(p),
        ),
        problems,
      },
      failed: problems.length > 0,
    };
  }

  await readAccount(client);
  if (environment !== 'production') {
    return {
      output: {
        environment,
        signing: credentials.kind,
        accountVerified: true,
        permissionsChecked: false,
        note: 'Account access is verified. Set a strict IP whitelist and minimum permissions where this environment allows it.',
      },
      failed: false,
    };
  }
  const report = auditKey(await client.getApiKeyPermissions(), profile);
  const futures =
    profile === 'futures'
      ? await checkFutures(environment, credentials, product, transport)
      : {};
  return {
    output: {
      environment,
      profile,
      signing: credentials.kind,
      accountVerified: true,
      permissionsChecked: true,
      ...report,
      ...futures,
    },
    failed: report.problems.length > 0,
  };
}

async function main() {
  try {
    const { output, failed } = await run(process.argv.slice(2));
    console.log(JSON.stringify(output, null, 2));
    if (failed) process.exitCode = 2;
  } catch (error) {
    console.error(describeError(error));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  void main();
}

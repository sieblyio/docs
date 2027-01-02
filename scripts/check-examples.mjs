import ts from 'typescript';
import path from 'node:path';
import { accessSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { catalogue, context, root } from './context.mjs';
import { publishedPackage } from './releases.mjs';
import { compilerConfig } from './compiler.mjs';
import { readReleaseVersions } from './release-manifest.mjs';

const { sdk, sdkRoot, content } = await context(process.env.SDK_ID);
const parsed = compilerConfig(sdkRoot, sdk.tsconfig);
const examples = readdirSync(path.join(content, 'examples')).filter((file) => file.endsWith('.ts') || file.endsWith('.mjs'));
if (!examples.length) throw new Error('At least one checked example is required.');
const files = examples.map((file) => path.join(content, 'examples', file));
const imported = new Set(files.flatMap((file) =>
  ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles.map((entry) => entry.fileName)));

// Cross-exchange examples resolve other Siebly SDKs from the same pinned releases.
const siblingPaths = {};
const siblings = (await catalogue()).filter((other) =>
  other.id !== process.env.SDK_ID && imported.has(other.packageName));
if (siblings.length) {
  let records = {};
  try { records = JSON.parse(readFileSync(path.join(root, '.work/releases.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const versions = await readReleaseVersions();
  for (const other of siblings) {
    const record = records[other.id];
    if (!record) throw new Error(`Prepare ${other.packageName} with npm run build:release before checking cross-exchange examples.`);
    const pkg = JSON.parse(readFileSync(path.join(record.sourcePath, 'package.json'), 'utf8'));
    if (pkg.name !== other.packageName || pkg.version !== record.version || pkg.version !== versions[other.packageName]) {
      throw new Error(`Prepared source does not match the pinned release of ${other.packageName}.`);
    }
    const published = await publishedPackage(other.id, record);
    const publishedPkg = JSON.parse(readFileSync(path.join(published, 'package.json'), 'utf8'));
    if (publishedPkg.name !== other.packageName || publishedPkg.version !== pkg.version) {
      throw new Error(`Published package does not match the pinned release of ${other.packageName}.`);
    }
    siblingPaths[other.packageName] = [published];
  }
}

// The Binance, OKX, Bybit, Coinbase, Bitget, KuCoin, Gate.io, Kraken and HTX MCP servers are Node.js ES modules. Check them with modern
// module resolution and strict settings, leaving the other examples on the
// SDK's existing configuration.
const modernFiles = files.filter(
  (file) => (process.env.SDK_ID === 'binance' && ['binance-sdk-market.ts', 'binance-testnet.ts', 'binance-order-history-api.ts', 'binance-deposits-withdrawals-api.ts', 'binance-mcp-server.ts', 'binance-api-key.ts', 'binance-tradingview-webhook.ts', 'binance-account-balance-api.ts', 'binance-nextjs.ts', 'binance-api-products.ts', 'crypto-exchange-orderbooks.ts', 'crypto-exchange-candles.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'okx' && ['okx-sdk-market.ts', 'okx-order-history-api.ts', 'okx-tradingview-webhook.ts', 'okx-open-interest-api.ts', 'okx-nextjs.ts', 'okx-mcp-server.ts', 'okx-api-key.ts', 'okx-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'bybit' && ['bybit-sdk-market.ts', 'bybit-testnet.ts', 'bybit-tradingview-webhook.ts', 'bybit-deposits-withdrawals-api.ts', 'bybit-open-interest-api.ts', 'bybit-nextjs.ts', 'bybit-mcp-server.ts', 'bybit-api-key.ts', 'bybit-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'coinbase' && ['coinbase-sdk-market.ts', 'coinbase-advanced-trade-api.ts', 'coinbase-tradingview-webhook.ts', 'coinbase-options-api.ts', 'coinbase-nextjs.ts', 'coinbase-mcp-server.ts', 'coinbase-api-key.ts', 'coinbase-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'bitget' && ['bitget-sdk-market.ts', 'bitget-demo-trading-api.ts', 'bitget-mcp-server.ts', 'bitget-api-key.ts', 'bitget-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'kucoin' && ['kucoin-sdk-market.ts', 'kucoin-order-history-api.ts', 'kucoin-mcp-server.ts', 'kucoin-api-key.ts', 'kucoin-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'gateio' && ['gateio-sdk-market.ts', 'gateio-mcp-server.ts', 'gateio-api-key.ts', 'gateio-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'kraken' && ['kraken-sdk-market.ts', 'kraken-xstocks-api.ts', 'kraken-staking-api.ts', 'kraken-mcp-server.ts', 'kraken-api-key.ts', 'kraken-account-balance-api.ts'].includes(path.basename(file))) ||
    (process.env.SDK_ID === 'htx' && ['htx-sdk-market.ts', 'htx-open-interest-api.ts', 'htx-mcp-server.ts', 'htx-api-key.ts'].includes(path.basename(file))),
);
const legacyFiles = files.filter((file) => !modernFiles.includes(file));
const options = {
  ...parsed.options,
  ignoreDeprecations: '6.0',
  ...(examples.some((file) => file.endsWith('.mjs')) ? { allowJs: true } : {}),
  rootDir: undefined, outDir: undefined, noEmit: true,
  paths: {
    [sdk.packageName]: [path.join(sdkRoot, sdk.entryPoint)],
    ...siblingPaths,
    ...Object.fromEntries((sdk.exampleDependencies || []).map((name) =>
      [name, [path.join(sdkRoot, 'node_modules', name)]])),
  },
  typeRoots: [path.join(sdkRoot, 'node_modules/@types')],
};
const diagnostics = [];
if (legacyFiles.length || modernFiles.length) {
  // Check the SDK itself with its original compiler settings.
  const roots = modernFiles.length
    ? [...legacyFiles, path.join(sdkRoot, sdk.entryPoint)]
    : legacyFiles;
  diagnostics.push(...ts.getPreEmitDiagnostics(ts.createProgram(roots, options)));
}
if (modernFiles.length) {
  const modernProgram = ts.createProgram(modernFiles, {
    ...options,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    // The MCP SDK declarations use DOM types, which some SDK configurations do not load.
    ...(['coinbase', 'bitget', 'kucoin', 'gateio', 'kraken', 'htx'].includes(process.env.SDK_ID)
      ? { lib: [...(options.lib || ['lib.esnext.d.ts']), 'lib.dom.d.ts'] }
      : {}),
  });
  // The Binance SDK does not use strict property initialisation or strict
  // catch types internally. Its public types still apply to the strict example.
  const sourceRoot = realpathSync(sdkRoot);
  const withinSdk = (file) => {
    const relative = path.relative(sourceRoot, realpathSync(file));
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  };
  diagnostics.push(...ts.getPreEmitDiagnostics(modernProgram).filter((diagnostic) => {
    if (!diagnostic.file) return true;
    const file = diagnostic.file.fileName;
    return !withinSdk(file) || file.split(path.sep).includes('node_modules');
  }));
}
if (diagnostics.length) {
  throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => content, getCanonicalFileName: (file) => file, getNewLine: () => '\n',
  }));
}
console.log(`Checked ${examples.length} ${sdk.name} examples. No exchange requests were executed.`);

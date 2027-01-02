import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  CBAdvancedTradeClient,
  CBAppClient,
  CBExchangeClient,
  WebsocketClient,
  WS_KEY_MAP,
  type CustomFetch,
} from "coinbase-api";

type ClientOptions = NonNullable<
  ConstructorParameters<typeof CBAdvancedTradeClient>[0]
>;
export type Permissions = Awaited<
  ReturnType<CBAdvancedTradeClient["getApiKeyPermissions"]>
>;
export type Profile = "read-only" | "trade";
export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export class CoinbaseCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoinbaseCheckError";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new CoinbaseCheckError("Set " + name + ".");
  return value;
}

const httpAdvice = new Map<number, string>([
  [
    400,
    "Coinbase rejected the request. Check the credentials, portfolio and request parameters.",
  ],
  [
    401,
    "Authentication failed. Check that the key name matches the ECDSA private key, that the key still exists, and that the clock and IP whitelist are correct.",
  ],
  [
    403,
    "Access denied. Check the key permissions, portfolio and IP whitelist.",
  ],
  [404, "The requested resource was not found for this key and portfolio."],
  [429, "Coinbase rate limit reached. Wait before running the check again."],
]);

export function describeError(error: unknown): string {
  if (error instanceof CoinbaseCheckError) return error.message;
  const e = record(error);
  const response = record(e?.response);
  const code = e?.code;
  const status =
    typeof response?.status === "number"
      ? response.status
      : typeof code === "number"
        ? code
        : undefined;
  if (status !== undefined) {
    const advice = httpAdvice.get(status);
    if (advice) return "HTTP " + status + ": " + advice;
    if (status >= 500 && status <= 599) {
      return (
        "HTTP " +
        status +
        ": Coinbase server error. Check the service status and try again later."
      );
    }
  }
  return "Coinbase check failed. Check the network connection, credentials and API product.";
}

export function normalisePrivateKey(value: string): string {
  const pem = value
    .trim()
    .replace(/\\r\\n|\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .trim();
  if (
    !/^-----BEGIN (EC PRIVATE KEY|PRIVATE KEY)-----\n[\s\S]+\n-----END \1-----$/.test(
      pem,
    )
  ) {
    throw new CoinbaseCheckError(
      "Expected a complete ECDSA PEM private key. Create a Coinbase key with the ECDSA signature algorithm.",
    );
  }
  let parsed;
  try {
    parsed = createPrivateKey(pem);
  } catch {
    throw new CoinbaseCheckError(
      "The Coinbase private key could not be read. Preserve its complete contents and line breaks.",
    );
  }
  if (parsed.asymmetricKeyType === "ed25519") {
    throw new CoinbaseCheckError(
      "This is an Ed25519 key. Create a Coinbase key with the ECDSA signature algorithm for Advanced Trade.",
    );
  }
  if (
    parsed.asymmetricKeyType !== "ec" ||
    parsed.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new CoinbaseCheckError(
      "The Coinbase private key must use ECDSA on the P-256 curve.",
    );
  }
  return pem + "\n";
}

function validateCredentials(name: unknown, privateKey: unknown): Credentials {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    /\s/.test(name.trim()) ||
    typeof privateKey !== "string" ||
    !privateKey.trim()
  ) {
    throw new CoinbaseCheckError(
      "The Coinbase key name and private key must both be present as non-empty strings.",
    );
  }
  return {
    apiKey: name.trim(),
    apiSecret: normalisePrivateKey(privateKey),
  };
}

export function loadCredentials(
  prefix: "COINBASE" | "COINBASE_NEW",
  env: NodeJS.ProcessEnv = process.env,
): Credentials {
  const keyName = prefix + "_API_KEY";
  const secretName = prefix + "_API_SECRET";
  const fileName = prefix + "_CDP_KEY_FILE";
  const file = env[fileName]?.trim();
  if (file) {
    if (env[keyName] || env[secretName]) {
      throw new CoinbaseCheckError(
        "Use either " +
          fileName +
          " or the matching API key variables, not both.",
      );
    }
    let data: unknown;
    let privateFile = true;
    try {
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > 65_536) {
        throw new Error("Invalid file");
      }
      if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
        privateFile = false;
      }
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new CoinbaseCheckError(
        "Could not read " + fileName + " as a Coinbase CDP JSON key file.",
      );
    }
    if (!privateFile) {
      throw new CoinbaseCheckError(
        "Restrict access to " + fileName + " with chmod 600 before using it.",
      );
    }
    const parsed = record(data);
    return validateCredentials(parsed?.name, parsed?.privateKey);
  }
  return validateCredentials(required(env, keyName), required(env, secretName));
}

export function validateWhitelist(value: string): number {
  const entries = value.split(/[\s,]+/).filter(Boolean);
  if (entries.length === 0) {
    throw new CoinbaseCheckError(
      "COINBASE_IP_WHITELIST must contain the outbound IP addresses of your servers.",
    );
  }
  for (const entry of entries) {
    const parts = entry.split("/");
    const address = parts[0] ?? "";
    const family = isIP(address);
    const valid =
      family !== 0 &&
      (parts.length === 1 ||
        (parts.length === 2 &&
          ((family === 4 && parts[1] === "32") ||
            (family === 6 && parts[1] === "128"))));
    if (!valid) {
      throw new CoinbaseCheckError(
        "The supplied IP whitelist must contain only individual IPv4 or IPv6 addresses, optionally with /32 for IPv4 or /128 for IPv6.",
      );
    }
  }
  return new Set(entries).size;
}

function clientOptions(
  credentials?: Credentials,
  transport?: CustomFetch,
): ClientOptions {
  return {
    ...(credentials
      ? {
          cdpApiKey: {
            name: credentials.apiKey,
            privateKey: credentials.apiSecret,
          },
        }
      : {}),
    ...(transport ? { customFetchFn: transport } : {}),
  };
}

type ExtendedPermissions = Permissions & { can_receive?: boolean };

export function auditKey(
  permissions: Permissions,
  profile: Profile,
  expectedPortfolio?: string,
  requirePortfolio = false,
) {
  const p = record(permissions);
  if (
    !p ||
    typeof p.can_view !== "boolean" ||
    typeof p.can_trade !== "boolean" ||
    typeof p.can_transfer !== "boolean" ||
    (p.can_receive !== undefined && typeof p.can_receive !== "boolean")
  ) {
    throw new CoinbaseCheckError(
      "Coinbase returned an unexpected API key permissions response.",
    );
  }
  const received = (permissions as ExtendedPermissions).can_receive === true;
  const problems: string[] = [];
  if (!permissions.can_view)
    problems.push("The key does not have View permission.");
  if (profile === "read-only" && permissions.can_trade) {
    problems.push(
      "The key can trade, but the read-only profile does not allow trading.",
    );
  }
  if (profile === "trade" && !permissions.can_trade) {
    problems.push("The key does not have Trade permission.");
  }
  if (permissions.can_transfer) {
    problems.push(
      "The key can transfer funds. Use a key with Transfer disabled.",
    );
  }
  if (received) {
    problems.push(
      "The key can receive inbound payments. Use a key with Receive disabled.",
    );
  }
  const portfolio =
    typeof permissions.portfolio_uuid === "string"
      ? permissions.portfolio_uuid.trim()
      : "";
  if (requirePortfolio && !portfolio) {
    problems.push("Coinbase did not report a portfolio for this key.");
  }
  if (
    expectedPortfolio &&
    portfolio.toLowerCase() !== expectedPortfolio.toLowerCase()
  ) {
    problems.push("The key does not belong to the expected portfolio.");
  }
  const enabled = [
    ...(permissions.can_view ? ["view"] : []),
    ...(permissions.can_trade ? ["trade"] : []),
    ...(permissions.can_transfer ? ["transfer"] : []),
    ...(received ? ["receive"] : []),
  ];
  return {
    permissions: enabled,
    portfolioReported: portfolio !== "",
    problems,
  };
}

export async function inspectKey(
  client: CBAdvancedTradeClient,
  profile: Profile,
  expectedPortfolio?: string,
  requirePortfolio = false,
) {
  const permissions = await client.getApiKeyPermissions();
  return {
    permissions,
    report: auditKey(permissions, profile, expectedPortfolio, requirePortfolio),
  };
}

export async function checkAccounts(
  client: CBAdvancedTradeClient,
  portfolio?: string,
): Promise<{ accountCount: number; pages: number }> {
  let cursor: string | undefined;
  const cursors = new Set<string>();
  const accounts = new Set<string>();
  for (let page = 1; page <= 100; page++) {
    const result = await client.getAccounts(
      cursor ? { limit: 250, cursor } : { limit: 250 },
    );
    if (
      !result ||
      !Array.isArray(result.accounts) ||
      typeof result.has_next !== "boolean"
    ) {
      throw new CoinbaseCheckError(
        "Coinbase returned an unexpected accounts response.",
      );
    }
    for (const account of result.accounts) {
      if (!account || typeof account.uuid !== "string") {
        throw new CoinbaseCheckError(
          "Coinbase returned an unexpected account.",
        );
      }
      if (
        portfolio &&
        account.retail_portfolio_id &&
        account.retail_portfolio_id.toLowerCase() !== portfolio.toLowerCase()
      ) {
        throw new CoinbaseCheckError(
          "Coinbase returned an account outside the expected portfolio.",
        );
      }
      accounts.add(account.uuid);
    }
    if (!result.has_next) return { accountCount: accounts.size, pages: page };
    if (
      typeof result.cursor !== "string" ||
      !result.cursor ||
      cursors.has(result.cursor)
    ) {
      throw new CoinbaseCheckError(
        "Coinbase returned an invalid or repeated accounts cursor.",
      );
    }
    cursor = result.cursor;
    cursors.add(cursor);
  }
  throw new CoinbaseCheckError("Account pagination exceeded 100 pages.");
}

export async function checkStream(
  credentials: Credentials,
  timeoutMs = 15_000,
) {
  // Silence SDK logs so that subscription and account data are not printed.
  const ws = new WebsocketClient(
    { apiKey: credentials.apiKey, apiSecret: credentials.apiSecret },
    { trace: () => {}, info: () => {}, error: () => {} },
  );
  try {
    await new Promise<void>((done, fail) => {
      let settled = false;
      const timer = setTimeout(() => {
        finish(
          new CoinbaseCheckError(
            "Timed out waiting for the Coinbase private WebSocket subscription.",
          ),
        );
      }, timeoutMs);
      function finish(error?: CoinbaseCheckError) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) fail(error);
        else done();
      }
      const onError = () => {
        finish(
          new CoinbaseCheckError(
            "Coinbase private WebSocket error. Check the ECDSA key, permissions, IP whitelist and clock.",
          ),
        );
      };
      ws.on("response", (message: unknown) => {
        const event = record(message);
        if (event?.wsKey !== WS_KEY_MAP.advTradeUserData) return;
        if (event.type === "error" || event.channel === "error") {
          onError();
          return;
        }
        if (event.channel !== "subscriptions" || !Array.isArray(event.events)) {
          return;
        }
        const subscribed = event.events.some((entry: unknown) => {
          const subscriptions = record(record(entry)?.subscriptions);
          return (
            subscriptions !== undefined && Object.hasOwn(subscriptions, "user")
          );
        });
        if (subscribed) finish();
      });
      ws.on("update", (message: unknown) => {
        const event = record(message);
        if (
          event?.wsKey === WS_KEY_MAP.advTradeUserData &&
          event.channel === "user"
        ) {
          finish();
        }
      });
      ws.on("exception", onError);
      try {
        ws.subscribe(["user"], WS_KEY_MAP.advTradeUserData);
      } catch {
        finish(
          new CoinbaseCheckError(
            "Could not subscribe to the Coinbase private WebSocket stream.",
          ),
        );
      }
    });
  } finally {
    ws.closeAll(true);
  }
  return { privateStream: "subscribed", problems: [] as string[] };
}

function fingerprint(credentials: Credentials): string {
  return createPublicKey(credentials.apiSecret)
    .export({ type: "spki", format: "der" })
    .toString("base64");
}

const commands = [
  "clock",
  "local",
  "check",
  "app",
  "exchange",
  "stream",
  "rotate",
];
const allowedOptions: Record<string, string[]> = {
  clock: [],
  local: [],
  check: ["profile", "balances"],
  app: [],
  exchange: ["sandbox"],
  stream: ["profile"],
  rotate: ["profile"],
};

export async function run(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  transport?: CustomFetch,
): Promise<{ output: unknown; failed: boolean }> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        profile: { type: "string" },
        balances: { type: "boolean" },
        sandbox: { type: "boolean" },
      },
    });
  } catch {
    throw new CoinbaseCheckError(
      "Invalid command options. Use " + commands.join(", ") + ".",
    );
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? "clock";
  if (positionals.length > 1 || !commands.includes(command)) {
    throw new CoinbaseCheckError(
      "Use one command: " + commands.join(", ") + ".",
    );
  }
  for (const option of Object.keys(values)) {
    if (!allowedOptions[command]?.includes(option)) {
      throw new CoinbaseCheckError(
        "--" + option + " is not available with " + command + ".",
      );
    }
  }
  const profile = values.profile ?? "read-only";
  if (profile !== "read-only" && profile !== "trade") {
    throw new CoinbaseCheckError("--profile must be read-only or trade.");
  }

  if (command === "clock") {
    const client = new CBAdvancedTradeClient(
      clientOptions(undefined, transport),
    );
    const before = Date.now();
    const server = await client.getServerTime();
    const after = Date.now();
    const time = Number(server?.epochMillis);
    if (!server?.epochMillis || !Number.isFinite(time)) {
      throw new CoinbaseCheckError(
        "Coinbase returned an invalid server timestamp.",
      );
    }
    const differenceMs = Math.round(time - (before + after) / 2);
    const problems =
      Math.abs(differenceMs) >= 5_000
        ? [
            "The local clock differs from Coinbase by at least 5 seconds. Synchronise it with NTP.",
          ]
        : [];
    return {
      output: {
        serverTime: new Date(time).toISOString(),
        differenceMs,
        roundTripMs: after - before,
        problems,
      },
      failed: problems.length > 0,
    };
  }

  if (command === "exchange") {
    const apiKey = required(env, "COINBASE_EXCHANGE_API_KEY");
    const apiSecret = required(env, "COINBASE_EXCHANGE_API_SECRET");
    const apiPassphrase = required(env, "COINBASE_EXCHANGE_API_PASSPHRASE");
    const decoded = Buffer.from(apiSecret, "base64");
    if (
      !/^[A-Za-z0-9+/]+={0,2}$/.test(apiSecret) ||
      decoded.length === 0 ||
      decoded.toString("base64").replace(/=+$/, "") !==
        apiSecret.replace(/=+$/, "")
    ) {
      throw new CoinbaseCheckError(
        "The Coinbase Exchange secret must be the Base64 secret issued with the Exchange key.",
      );
    }
    const sandbox = values.sandbox === true;
    const client = new CBExchangeClient({
      apiKey,
      apiSecret,
      apiPassphrase,
      useSandbox: sandbox,
      ...(transport ? { customFetchFn: transport } : {}),
    });
    const accounts: unknown = await client.getAccounts();
    if (!Array.isArray(accounts)) {
      throw new CoinbaseCheckError(
        "Coinbase Exchange returned an unexpected accounts response.",
      );
    }
    const expected = env.COINBASE_EXCHANGE_EXPECTED_PROFILE?.trim();
    const problems: string[] = [];
    if (expected) {
      const mismatch = accounts.some((entry: unknown) => {
        const account = record(entry);
        return !account || account.profile_id !== expected;
      });
      if (mismatch || accounts.length === 0) {
        problems.push(
          "Could not confirm that the Exchange accounts belong to the expected profile.",
        );
      }
    }
    return {
      output: {
        product: "exchange",
        environment: sandbox ? "sandbox" : "production",
        accountCount: accounts.length,
        ...(expected ? { expectedProfileChecked: true } : {}),
        problems,
      },
      failed: problems.length > 0,
    };
  }

  const whitelist =
    env.COINBASE_IP_WHITELIST !== undefined
      ? validateWhitelist(env.COINBASE_IP_WHITELIST)
      : undefined;
  const ipNote =
    "Confirm the IP whitelist saved on the key in the Coinbase Developer Platform. The permissions response does not include it.";

  if (command === "app") {
    const credentials = loadCredentials("COINBASE", env);
    const client = new CBAppClient(clientOptions(credentials, transport));
    const accounts = await client.getAccounts();
    if (!accounts || !Array.isArray(accounts.data)) {
      throw new CoinbaseCheckError(
        "Coinbase App returned an unexpected accounts response.",
      );
    }
    return {
      output: {
        product: "app",
        firstPageAccounts: accounts.data.length,
        ipCheck: ipNote,
        problems: [],
      },
      failed: false,
    };
  }

  const expectedPortfolio =
    env.COINBASE_EXPECTED_PORTFOLIO?.trim() || undefined;
  if (
    env.COINBASE_REQUIRE_PORTFOLIO !== undefined &&
    !["true", "false", ""].includes(env.COINBASE_REQUIRE_PORTFOLIO)
  ) {
    throw new CoinbaseCheckError(
      "COINBASE_REQUIRE_PORTFOLIO must be true or false.",
    );
  }
  const requirePortfolio =
    env.COINBASE_REQUIRE_PORTFOLIO === "true" ||
    expectedPortfolio !== undefined;

  if (command === "rotate") {
    const replacement = loadCredentials("COINBASE_NEW", env);
    const nextClient = new CBAdvancedTradeClient(
      clientOptions(replacement, transport),
    );
    const next = await inspectKey(
      nextClient,
      profile,
      expectedPortfolio,
      requirePortfolio,
    );
    let current: Awaited<ReturnType<typeof inspectKey>> | undefined;
    let currentCredentials: Credentials | undefined;
    let currentError: string | undefined;
    try {
      currentCredentials = loadCredentials("COINBASE", env);
      const currentClient = new CBAdvancedTradeClient(
        clientOptions(currentCredentials, transport),
      );
      current = await inspectKey(
        currentClient,
        profile,
        expectedPortfolio,
        requirePortfolio,
      );
    } catch (error) {
      currentError = describeError(error);
    }
    if (
      currentCredentials &&
      (currentCredentials.apiKey === replacement.apiKey ||
        fingerprint(currentCredentials) === fingerprint(replacement))
    ) {
      throw new CoinbaseCheckError(
        "The replacement must be a newly created key with a different key name and private key.",
      );
    }
    const problems = next.report.problems;
    const currentPortfolio = current?.permissions.portfolio_uuid?.trim() ?? "";
    const nextPortfolio = next.permissions.portfolio_uuid?.trim() ?? "";
    if (current) {
      if (currentPortfolio.toLowerCase() !== nextPortfolio.toLowerCase()) {
        problems.push(
          "The replacement key has a different portfolio from the current key.",
        );
      }
    } else if (!expectedPortfolio) {
      problems.push(
        "Could not read the current key. Verify the intended portfolio and set COINBASE_EXPECTED_PORTFOLIO.",
      );
    }
    const accounts =
      problems.length === 0
        ? await checkAccounts(nextClient, expectedPortfolio)
        : undefined;
    const previous = current?.report.permissions;
    return {
      output: {
        profile,
        currentProblems: current?.report.problems ?? [],
        ...(currentError ? { currentError } : {}),
        replacement: next.report,
        ...(previous
          ? {
              addedPermissions: next.report.permissions.filter(
                (p) => !previous.includes(p),
              ),
              removedPermissions: previous.filter(
                (p) => !next.report.permissions.includes(p),
              ),
            }
          : {}),
        ...(accounts ? { verifiedAccounts: accounts.accountCount } : {}),
        ipCheck: ipNote,
        ...(whitelist !== undefined
          ? { suppliedIpWhitelistEntries: whitelist }
          : {}),
      },
      failed: problems.length > 0,
    };
  }

  const credentials = loadCredentials("COINBASE", env);
  if (command === "local") {
    return {
      output: {
        signing: "ES256",
        privateKeyFormat: "valid",
        ...(whitelist !== undefined
          ? { suppliedIpWhitelistEntries: whitelist }
          : {}),
        ipCheck: ipNote,
        problems: [],
      },
      failed: false,
    };
  }

  const client = new CBAdvancedTradeClient(
    clientOptions(credentials, transport),
  );
  const { report } = await inspectKey(
    client,
    profile,
    expectedPortfolio,
    requirePortfolio,
  );
  if (command === "stream") {
    if (report.problems.length > 0) {
      return {
        output: { profile, ...report, privateStream: "not checked" },
        failed: true,
      };
    }
    return {
      output: { profile, ...report, ...(await checkStream(credentials)) },
      failed: false,
    };
  }

  const accounts =
    values.balances && report.problems.length === 0
      ? await checkAccounts(client, expectedPortfolio)
      : undefined;
  return {
    output: {
      product: "advancedTrade",
      profile,
      signing: "ES256",
      ...report,
      ...(accounts
        ? { accountCount: accounts.accountCount, accountPages: accounts.pages }
        : {}),
      ipCheck: ipNote,
      ...(whitelist !== undefined
        ? { suppliedIpWhitelistEntries: whitelist }
        : {}),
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

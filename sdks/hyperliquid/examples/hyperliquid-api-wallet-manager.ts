import { readFile, stat, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  RestClient,
  type ApproveApiWalletRequest,
  type ExtraAgent,
  type HyperliquidSigner,
  type RestClientOptions,
} from "@siebly/hyperliquid-api";
import { Wallet, getAddress, isAddress } from "ethers";

const DAY = 86_400_000;

export interface StoredApiWallet {
  network: "mainnet" | "testnet";
  account: string;
  name: string;
  address: string;
  privateKey: string;
}

export interface WalletStatus {
  address: string;
  name: string;
  status: "expired" | "expiring" | "active" | "no expiry reported";
  validUntil: string | null;
  expiresInHours: number | null;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function checkedAddress(
  value: string | undefined,
  label: string,
): string {
  if (!value || !isAddress(value)) {
    throw new Error(`${label} must be a valid 0x address.`);
  }
  return getAddress(value);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

function checkedName(value: string | undefined): string {
  if (!value || !/^[A-Za-z0-9_-]{1,40}$/.test(value)) {
    throw new Error(
      "Use --name with 1 to 40 letters, digits, underscores or hyphens.",
    );
  }
  return value;
}

export function describeWallets(
  wallets: ExtraAgent[],
  now = Date.now(),
  warnDays = 3,
): WalletStatus[] {
  return wallets
    .map((wallet): WalletStatus => {
      if (wallet.validUntil === null) {
        return {
          address: wallet.address,
          name: wallet.name,
          status: "no expiry reported",
          validUntil: null,
          expiresInHours: null,
        };
      }
      const remaining = wallet.validUntil - now;
      return {
        address: wallet.address,
        name: wallet.name,
        status:
          remaining <= 0
            ? "expired"
            : remaining <= warnDays * DAY
              ? "expiring"
              : "active",
        validUntil: new Date(wallet.validUntil).toISOString(),
        expiresInHours: Math.round((remaining / 3_600_000) * 10) / 10,
      };
    })
    .sort(
      (a, b) =>
        (a.expiresInHours ?? Number.POSITIVE_INFINITY) -
        (b.expiresInHours ?? Number.POSITIVE_INFINITY),
    );
}

export function approvalRequest(
  address: string,
  name: string,
  days: number,
  now = Date.now(),
): ApproveApiWalletRequest {
  checkedName(name);
  if (!Number.isInteger(days) || days < 1 || days > 180) {
    throw new Error("--days must be a whole number from 1 to 180.");
  }
  return {
    agentAddress: checkedAddress(address, "API wallet address"),
    agentName: `${name} valid_until ${now + days * DAY}`,
  };
}

export async function generateWallet(
  file: string,
  account: string,
  name: string,
  testnet: boolean,
): Promise<{ address: string; file: string }> {
  const wallet = Wallet.createRandom();
  const stored: StoredApiWallet = {
    network: testnet ? "testnet" : "mainnet",
    account: checkedAddress(account, "Account address"),
    name: checkedName(name),
    address: wallet.address,
    privateKey: wallet.privateKey,
  };
  // Exclusive creation prevents an existing key from being overwritten.
  await writeFile(file, JSON.stringify(stored, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  return { address: stored.address, file };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function loadWallet(
  file: string,
  account: string,
  testnet: boolean,
): Promise<StoredApiWallet> {
  const info = await stat(file);
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw new Error(`Restrict ${file} to its owner with chmod 600.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new Error(`Could not read a wallet file from ${file}.`);
  }
  if (!isRecord(parsed)) throw new Error("Invalid wallet file.");
  const value = parsed;
  const { network, account: savedAccount, name, address, privateKey } = value;
  if (
    (network !== "mainnet" && network !== "testnet") ||
    typeof savedAccount !== "string" ||
    typeof name !== "string" ||
    typeof address !== "string" ||
    typeof privateKey !== "string" ||
    !/^0x[\da-fA-F]{64}$/.test(privateKey)
  ) {
    throw new Error("Invalid wallet file.");
  }
  if (network !== (testnet ? "testnet" : "mainnet")) {
    throw new Error(`This wallet file belongs to Hyperliquid ${network}.`);
  }
  if (!same(savedAccount, account)) {
    throw new Error("This wallet file belongs to a different account.");
  }
  let derived: string;
  try {
    derived = new Wallet(privateKey).address;
  } catch {
    throw new Error("The wallet file contains an invalid private key.");
  }
  if (!same(derived, address)) {
    throw new Error("The private key does not match the saved wallet address.");
  }
  return {
    network,
    account: savedAccount,
    name: checkedName(name),
    address,
    privateKey,
  };
}

export async function verifyWallet(
  reader: RestClient,
  walletAddress: string,
  account: string,
) {
  const [role, wallets] = await Promise.all([
    reader.getUserRole({ user: walletAddress }),
    reader.getExtraAgents({ user: account }),
  ]);
  if (role.role !== "agent" || !same(role.data.user, account)) {
    throw new Error(
      `${walletAddress} is not an approved API wallet for ${account} on this network.`,
    );
  }
  const entry = wallets.find((wallet) => same(wallet.address, walletAddress));
  if (entry?.validUntil != null && entry.validUntil <= Date.now()) {
    throw new Error(`API wallet ${walletAddress} has expired.`);
  }
  return {
    apiWallet: walletAddress,
    account: role.data.user,
    name: entry?.name ?? null,
    validUntil:
      entry?.validUntil != null
        ? new Date(entry.validUntil).toISOString()
        : null,
  };
}

export async function verifiedTradingClient(
  signer: HyperliquidSigner,
  account: string,
  testnet: boolean,
  tradingAddress: string = account,
): Promise<RestClient> {
  const reader = new RestClient({ testnet }, { timeout: 10_000 });
  const signerAddress = signer.address ?? (await signer.getAddress?.());
  await verifyWallet(
    reader,
    checkedAddress(signerAddress, "Signer address"),
    account,
  );
  const options: RestClientOptions = {
    signer,
    accountAddress: account,
    testnet,
  };
  if (!same(tradingAddress, account)) {
    const target = await reader.getUserRole({ user: tradingAddress });
    const validSubaccount =
      target.role === "subAccount" && same(target.data.master, account);
    if (!validSubaccount && target.role !== "vault") {
      throw new Error(
        "The trading address must be the account, its subaccount or a vault.",
      );
    }
    options.vaultAddress = tradingAddress;
  }
  return new RestClient(options, { timeout: 10_000 });
}

export async function approveWallet(options: {
  reader: RestClient;
  owner?: RestClient;
  account: string;
  wallet: Pick<StoredApiWallet, "address" | "name">;
  days: number;
  replace: boolean;
}) {
  const { reader, owner, account, wallet, days, replace } = options;
  const request = approvalRequest(wallet.address, wallet.name, days);
  const [ownerRole, agentRole, existing] = await Promise.all([
    reader.getUserRole({ user: account }),
    reader.getUserRole({ user: wallet.address }),
    reader.getExtraAgents({ user: account }),
  ]);
  if (ownerRole.role !== "user") {
    throw new Error(
      `Expected an existing Hyperliquid user account; ${account} has role ${ownerRole.role}.`,
    );
  }
  if (agentRole.role !== "missing") {
    throw new Error(
      "Generate a new API wallet. This address already has a Hyperliquid role.",
    );
  }
  const previous = existing.find((entry) => entry.name === wallet.name);
  if (replace && !previous) {
    throw new Error(
      `No API wallet named ${wallet.name} exists. Use approve to add it.`,
    );
  }
  if (!replace && previous) {
    throw new Error(
      `An API wallet named ${wallet.name} already exists. Use rotate to replace it.`,
    );
  }
  const plan = {
    account,
    request,
    replaces: previous?.address ?? null,
  };
  if (!owner) return { mode: "dry run", ...plan };

  // Do not retry automatically: a timeout can occur after the exchange accepts the action.
  const result = await owner.approveApiWallet(request);
  if (result.status === "err") throw new Error(result.response);
  return { mode: "submitted", ...plan, result };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: "string" },
      name: { type: "string" },
      days: { type: "string", default: "30" },
      warn: { type: "string", default: "3" },
      trading: { type: "string" },
      mainnet: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (!command || positionals.length !== 1) {
    throw new Error(
      "Use one command: list, generate, approve, rotate or verify.",
    );
  }
  const testnet = !values.mainnet;
  const account = checkedAddress(
    required("HYPERLIQUID_ACCOUNT_ADDRESS"),
    "HYPERLIQUID_ACCOUNT_ADDRESS",
  );
  const reader = new RestClient({ testnet }, { timeout: 10_000 });
  const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));

  if (command === "list") {
    const warn = Number(values.warn);
    if (!Number.isFinite(warn) || warn < 0)
      throw new Error("--warn must be zero or more.");
    const [role, wallets] = await Promise.all([
      reader.getUserRole({ user: account }),
      reader.getExtraAgents({ user: account }),
    ]);
    if (role.role === "agent") {
      throw new Error(
        `This is an API wallet. Set HYPERLIQUID_ACCOUNT_ADDRESS to its account, ${role.data.user}.`,
      );
    }
    const output = describeWallets(wallets, Date.now(), warn);
    print({
      network: testnet ? "testnet" : "mainnet",
      account,
      wallets: output,
    });
    return;
  }

  const ownerClient = (): RestClient | undefined => {
    if (!values.live) return undefined;
    let ownerWallet: Wallet;
    try {
      ownerWallet = new Wallet(required("HYPERLIQUID_OWNER_PRIVATE_KEY"));
    } catch {
      throw new Error(
        "Set HYPERLIQUID_OWNER_PRIVATE_KEY to the main account private key.",
      );
    }
    if (!same(ownerWallet.address, account)) {
      throw new Error(
        "HYPERLIQUID_OWNER_PRIVATE_KEY does not belong to the main account.",
      );
    }
    const signer: HyperliquidSigner = ownerWallet;
    return new RestClient(
      { signer, accountAddress: account, testnet },
      { timeout: 10_000 },
    );
  };

  if (command === "generate") {
    if (!values.file)
      throw new Error("Pass --file with the path for the new key.");
    print(
      await generateWallet(
        values.file,
        account,
        checkedName(values.name),
        testnet,
      ),
    );
    return;
  }

  if (command === "approve" || command === "rotate" || command === "verify") {
    if (!values.file) throw new Error("Pass --file with the wallet file path.");
    const wallet = await loadWallet(values.file, account, testnet);
    if (command === "verify") {
      print(await verifyWallet(reader, wallet.address, account));
      const trading = values.trading
        ? checkedAddress(values.trading, "--trading")
        : account;
      if (!same(trading, account)) {
        const target = await reader.getUserRole({ user: trading });
        const validSubaccount =
          target.role === "subAccount" && same(target.data.master, account);
        if (!validSubaccount && target.role !== "vault") {
          throw new Error(
            "The trading address must be the account, its subaccount or a vault.",
          );
        }
      }
      const tradingClient = new RestClient({
        signer: new Wallet(wallet.privateKey),
        accountAddress: account,
        testnet,
        ...(!same(trading, account) ? { vaultAddress: trading } : {}),
      });
      const [orders, accountSummary, rateLimit] = await Promise.all([
        tradingClient.getOpenOrders({ user: trading }),
        tradingClient.getPerpAccountSummary({ user: trading }),
        reader.getUserRateLimit({ user: account }),
      ]);
      print({
        tradingAddress: trading,
        openOrders: orders.length,
        positions: accountSummary.assetPositions.map(({ position }) => ({
          coin: position.coin,
          size: position.szi,
        })),
        rateLimit,
      });
      return;
    }
    print(
      await approveWallet({
        reader,
        owner: ownerClient(),
        account,
        wallet,
        days: Number(values.days),
        replace: command === "rotate",
      }),
    );
    return;
  }

  throw new Error(`Unknown command: ${command}.`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

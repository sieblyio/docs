---
title: "Hyperliquid HyperEVM API in TypeScript"
titleTemplate: ":title | Siebly Docs"
description: "Use the Hyperliquid API and HyperEVM JSON-RPC in TypeScript to read combined HyperCore and HyperEVM balances, get oracle prices, track transfers and move tokens between HyperCore and HyperEVM."
faq:
  - q: "What is the difference between HyperCore and HyperEVM?"
    a: "HyperCore runs Hyperliquid's order books, perpetual markets and Spot trading. HyperEVM runs Ethereum-compatible smart contracts. The same wallet address can hold separate balances on each."
  - q: "What is the HyperEVM chain ID?"
    a: "HyperEVM Mainnet uses chain ID 999 and HyperEVM Testnet uses chain ID 998."
  - q: "Do I need a private key to read HyperEVM data?"
    a: "No. Listing linked tokens, reading wallet balances, reading oracle prices and tracking transfers are read-only. Transferring funds requires the account owner's signature."
  - q: "How do I transfer tokens from HyperCore to HyperEVM?"
    a: "Use the Hyperliquid SDK sendAsset() method to send a linked Spot token to that token's system address. HYPE uses a dedicated system address."
---

# Hyperliquid HyperEVM API in TypeScript {#hyperliquid-hyperevm-api}

Connect the Hyperliquid API to HyperEVM in TypeScript with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the Hyperliquid TypeScript SDK from [Siebly](https://siebly.io/). The [complete program](#complete-program) discovers linked tokens, combines wallet balances across HyperCore and HyperEVM, reads oracle prices through HyperEVM precompiles, tracks transfers in both directions and prepares transfers between the two environments.

HyperCore is where Hyperliquid trading takes place. HyperEVM is the Ethereum-compatible execution environment built on the same network. A wallet has the same address in both, but a HyperCore API request does not return the wallet's HyperEVM balances. The [Hyperliquid HyperCore API guide](/guides/hyperliquid-hypercore-api) reads HyperCore markets, accounts and validators across perpetual DEXs and Spot.

| Task | Interface |
| --- | --- |
| Find tokens linked to HyperEVM | `RestClient.getSpotMetadata()` |
| Read HyperCore Spot balances | `RestClient.getSpotBalances()` |
| Read HyperEVM balances and contracts | JSON-RPC `eth_getBalance`, `eth_getCode` and `eth_call` |
| Read HyperCore oracle prices on HyperEVM | `eth_call` to the oracle price precompile |
| Track transfers between HyperCore and HyperEVM | `RestClient.getUserNonFundingLedgerUpdates()` |
| Transfer from HyperCore to HyperEVM | `RestClient.sendAsset()` |

## Install the Hyperliquid SDK {#install}

Use Node.js 24 or later:

```sh
mkdir hyperliquid-hyperevm
cd hyperliquid-hyperevm
npm init -y
npm install @siebly/hyperliquid-api
```

Save the [complete program](#complete-program) as `hyperliquid-hyperevm-api.mts`.

## List HyperCore tokens linked to HyperEVM {#tokens}

```sh
node hyperliquid-hyperevm-api.mts tokens --out linked-tokens.json
```

This command needs no RPC endpoint. For each linked token, the output includes the Core token identifier (`name:tokenId`), the HyperEVM contract, decimal precision on both sides and the system address used for transfers.

HYPE is native to both environments, so its `contract` is `null`. Every other linked token has an ERC-20 contract address in `evmContract`. The HyperEVM decimal precision is `weiDecimals + evm_extra_wei_decimals`. For example, Mainnet HFUN has 8 decimal places on HyperCore and 18 on HyperEVM, while Mainnet USDC has 8 on HyperCore and 6 on HyperEVM.

## Inspect a HyperEVM token contract {#inspect}

Set `HYPEREVM_RPC_URL` to the JSON-RPC endpoint from the [HyperEVM documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm) or to an endpoint from your RPC provider. Use an endpoint for the same network as the SDK.

```sh
export HYPEREVM_RPC_URL='YOUR_HYPEREVM_RPC_URL'
node hyperliquid-hyperevm-api.mts inspect --token HFUN
node hyperliquid-hyperevm-api.mts inspect --token HYPE
```

Before reading EVM data, the program checks that the chain ID is 999 on Mainnet or 998 on Testnet. For an ERC-20 token, it checks that the contract exists and that its `decimals()` value matches HyperCore metadata. It then reads the total supply and the number of tokens held by the system address. If your RPC provider puts an API key in the URL, keep that URL in a server-side environment variable.

Some linked contracts do not respond to every standard ERC-20 call. In that case, `inspect` stops with the RPC error.

## Read combined HyperCore and HyperEVM balances {#balances}

```sh
node hyperliquid-hyperevm-api.mts balances --user 0xYOUR_PUBLIC_ADDRESS --token HYPE,HFUN
node hyperliquid-hyperevm-api.mts balances --user 0xYOUR_PUBLIC_ADDRESS
```

Replace the example address with a public wallet address. Without `--token`, the program reads HYPE and the linked tokens held by that wallet on HyperCore. Pass `--token` with a comma-separated list to include tokens held only on HyperEVM, up to 30 tokens.

Each row contains `hyperCore`, `hyperCoreHeld`, `hyperEvm` and `combined`. The program uses integer arithmetic to add balances with different decimal precision. If one contract cannot be read, that row contains an error and the other rows are still returned. The two environments are read separately, so the result is not a synchronised snapshot if a transfer occurs during the request.

## Read Hyperliquid oracle prices from HyperEVM {#prices}

```sh
node hyperliquid-hyperevm-api.mts prices --coin BTC,ETH,HYPE
```

HyperEVM provides read-only precompiled contracts for HyperCore data. The oracle price precompile at `0x0000000000000000000000000000000000000807` accepts an ABI-encoded perpetual asset index without a function selector. For perpetual markets, the returned integer is divided by `10^(6 - szDecimals)`.

The command finds each market on the default perpetual DEX and returns both the HyperEVM oracle price and the prices from `getPerpAssetContexts()`. Small differences can occur because the requests read different moments in time. See [Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore) for the other precompiles, which smart contracts can use to read positions, balances and prices.

## Track HyperCore and HyperEVM transfers {#history}

```sh
node hyperliquid-hyperevm-api.mts history --user 0xYOUR_PUBLIC_ADDRESS --days 7
node hyperliquid-hyperevm-api.mts history --user 0xYOUR_PUBLIC_ADDRESS --days 30 --token HYPE --out hype-transfers.json
```

The program reads the HyperCore ledger and selects transfers to or from the system address of each linked token. It pages through the requested period, removing repeated entries where pages overlap. If a request fails or the page limit is reached, it returns the collected entries with `complete: false` and exits with an error. Reduce `--days` and try again.

## Transfer tokens between HyperCore and HyperEVM {#transfer}

Preview both directions without a private key:

```sh
node hyperliquid-hyperevm-api.mts transfer --user 0xYOUR_PUBLIC_ADDRESS --token HYPE --amount 0.01
```

The preview contains:

- `hyperCoreToHyperEvm`: a `sendAsset()` request from the wallet's HyperCore Spot balance to the token's system address.
- `unsignedHyperEvmReturnTransaction`: an unsigned HyperEVM transaction for the reverse direction. For HYPE, it sends native HYPE to the system address. For other tokens, it encodes an ERC-20 `transfer()` call.

The program rejects unlinked tokens and amounts that cannot be represented exactly in both environments, because a transfer with excess precision can lose the fractional remainder.

To submit the HyperCore to HyperEVM transfer, set `HYPERLIQUID_PRIVATE_KEY` to the account owner's private key in your server environment and add `--submit`:

```sh
node hyperliquid-hyperevm-api.mts transfer --user 0xYOUR_PUBLIC_ADDRESS --token HYPE --amount 0.01 --submit
```

This transfer requires the account owner's signature; an API wallet cannot sign it. Use a dedicated wallet holding only the funds needed, keep signing keys out of browsers and source control, and secure the host that runs the program. Wherever an API key or RPC provider key supports access controls, use strict IP whitelists and the minimum permissions required.

Before submitting, the program checks the available balance, confirms that the signing key belongs to `--user` and inspects the destination contract. Verify the linked contract's source code yourself and start with a small transfer. Never send funds to a system address for an unlinked token. If a submission times out, check `history` and both balances before sending another transfer.

The program never broadcasts the reverse transaction. Review the unsigned transaction and sign it with your EVM wallet, which needs HYPE on HyperEVM to pay for gas. Returning to HyperCore is credited asynchronously after a later EVM block. See [HyperCore and HyperEVM transfers](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers) for the protocol details.

## Use HyperEVM Testnet {#testnet}

```sh
export HYPEREVM_RPC_URL='YOUR_HYPEREVM_TESTNET_RPC_URL'
node hyperliquid-hyperevm-api.mts prices --coin BTC --testnet
node hyperliquid-hyperevm-api.mts tokens --testnet --out testnet-tokens.json
```

Mainnet and Testnet have different token IDs and contract addresses. Always resolve tokens on the network you intend to use.

## Frequently asked questions {#faq}

### What is the difference between HyperCore and HyperEVM?

HyperCore runs Hyperliquid's order books, perpetual markets and Spot trading. HyperEVM runs Ethereum-compatible smart contracts. The same wallet address can hold separate balances on each.

### What is the HyperEVM chain ID?

HyperEVM Mainnet uses chain ID 999 and HyperEVM Testnet uses chain ID 998.

### Do I need a private key to read HyperEVM data?

No. Listing linked tokens, reading wallet balances, reading oracle prices and tracking transfers are read-only. Transferring funds requires the account owner's signature.

### How do I transfer tokens from HyperCore to HyperEVM?

Use the Hyperliquid SDK `sendAsset()` method to send a linked Spot token to that token's system address. HYPE uses a dedicated system address.

## Complete HyperEVM API program {#complete-program}

<<< @/../examples/hyperliquid-hyperevm-api.ts

## Related guides {#related}

- [Hyperliquid Token API](/guides/hyperliquid-token-api): list token metadata, supply and market capitalisation.
- [Hyperliquid transfers API](/guides/hyperliquid-transfers-api): read the broader HyperCore transfer ledger.
- [Hyperliquid wallet API](/guides/hyperliquid-wallet-api): value a wallet's exchange holdings.
- [Hyperliquid oracle API](/guides/hyperliquid-oracle-api): read oracle and mark prices across perpetual markets.
- [Hyperliquid TypeScript SDK](https://siebly.com/): explore the Siebly exchange SDKs.

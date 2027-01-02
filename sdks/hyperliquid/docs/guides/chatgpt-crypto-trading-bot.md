---
title: "ChatGPT crypto trading bot in TypeScript: connect ChatGPT to 10 exchanges"
titleTemplate: ":title | Siebly Docs"
description: "Connect ChatGPT to live crypto prices from Hyperliquid, Binance, Coinbase and seven other exchanges with a TypeScript MCP server. Record paper trades from ChatGPT or run a scheduled paper trading bot with the OpenAI Responses API."
---

# ChatGPT crypto trading bot in TypeScript for 10 exchanges {#chatgpt-crypto-trading-bot}

Connect ChatGPT to a local [Model Context Protocol](https://modelcontextprotocol.io/) server to ask about live crypto prices, order books and Hyperliquid candles. The server uses the [Siebly SDKs](https://siebly.io/) for Hyperliquid and nine other exchanges. By default it only reads data. With `--paper`, ChatGPT can also record simulated trades using virtual funds.

The same [complete program](#complete-program) can run as a bot through the OpenAI Responses API. Neither mode needs an exchange API key, and the program cannot place orders on an exchange.

## Crypto exchanges and SDKs for ChatGPT {#exchanges}

The program supports BTC, ETH and SOL. Hyperliquid prices come from its perpetual market; the other exchanges provide Spot prices.

| Exchange | SDK package | Value for `exchange` | Order book method | BTC market |
| --- | --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | `hyperliquid` | `RestClient.getOrderBook()` | `BTC` |
| Binance | `binance` | `binance` | `MainClient.getOrderBook()` | `BTCUSDT` |
| Bybit | `bybit-api` | `bybit` | `RestClientV5.getOrderbook()` | `BTCUSDT` |
| OKX | `okx-api` | `okx` | `RestClient.getOrderBook()` | `BTC-USDT` |
| Bitget | `bitget-api` | `bitget` | `RestClientV2.getSpotOrderBookDepth()` | `BTCUSDT` |
| KuCoin | `kucoin-api` | `kucoin` | `SpotClient.getOrderBookLevel20()` | `BTC-USDT` |
| Gate.io | `gateio-api` | `gateio` | `RestClient.getSpotOrderBook()` | `BTC_USDT` |
| Coinbase | `coinbase-api` | `coinbase` | `CBAdvancedTradeClient.getPublicProductBook()` | `BTC-USD` |
| Kraken | `@siebly/kraken-api` | `kraken` | `SpotClient.getOrderBook()` | `XBTUSD` |
| HTX | `@siebly/htx-api` | `htx` | `SpotClient.getMarketDepth()` | `btcusdt` |

## Install and check the exchange connections {#install}

Use Node.js 24 or later:

```sh
mkdir chatgpt-crypto-trading-bot
cd chatgpt-crypto-trading-bot
npm init -y
npm install @siebly/hyperliquid-api binance bybit-api okx-api bitget-api kucoin-api gateio-api coinbase-api @siebly/kraken-api @siebly/htx-api
npm install @modelcontextprotocol/sdk@1 zod@3.25
```

Save the [complete program](#complete-program) as `chatgpt-crypto-trading-bot.mts` and run:

```sh
node chatgpt-crypto-trading-bot.mts inspect BTC
node chatgpt-crypto-trading-bot.mts inspect ETH --testnet
```

The output contains the best bid and ask, midpoint and spread for each exchange. The spread is a fraction, so `0.001` is 0.1%. If an exchange fails, its entry contains an error, `partial` is `true` and the other exchanges still return prices. With `--testnet`, Hyperliquid data comes from Testnet and the other nine exchanges continue to provide Mainnet data.

## Connect ChatGPT to live crypto prices {#connect}

OpenAI's [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) connects ChatGPT to a server on your computer without opening an inbound port. Custom MCP servers on ChatGPT web are available for Business and Enterprise/Edu workspaces, subject to the permissions in OpenAI's [connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

1. Create a tunnel in [Platform tunnel settings](https://platform.openai.com/settings/organization/tunnels) and associate it with your ChatGPT workspace. Download `tunnel-client` from that page.
2. Create a runtime API key with only Tunnels **Read** and **Use** permissions. Add a strict IP whitelist to the key where OpenAI supports one.
3. In a bash terminal, go to the project directory and configure the tunnel. Replace `YOUR_TUNNEL_ID` with your tunnel ID.

```bash
export CONTROL_PLANE_API_KEY='your-tunnel-runtime-key'
tunnel-client init \
  --sample sample_mcp_stdio_local \
  --profile crypto \
  --tunnel-id YOUR_TUNNEL_ID \
  --mcp-command "node $PWD/chatgpt-crypto-trading-bot.mts stdio --state $PWD/paper-account.json"

tunnel-client doctor --profile crypto --explain
tunnel-client run --profile crypto
```

The tunnel client starts the Node.js program itself, so you don't need to start `stdio` separately. Keep the tunnel running while you use ChatGPT.

4. In ChatGPT, open **Plugins**, select the plus button and choose **Add custom MCP server**.
5. Enter a name. Under **Connection**, select **Tunnel** and choose your tunnel.
6. Acknowledge the risk warning, select **Create as a plugin** and review the discovered tools.
7. Install the plugin and start a conversation. Type `@` and select the plugin to use it.

Try these prompts:

- Compare BTC prices on all 10 exchanges and show which exchange has the narrowest spread.
- Estimate how much ETH I could buy with 50 units of quote currency on Coinbase and Binance.
- Show the last 24 closed hourly candles and the last 24 hours of funding for SOL on Hyperliquid.

## Tools available to ChatGPT {#tools}

| Tool | What it does |
| --- | --- |
| `list_markets` | Lists exchanges, coins, quote currencies and the current paper trading settings. |
| `compare_crypto_prices` | Compares bids, asks and spreads on selected exchanges or all 10. |
| `get_crypto_order_book` | Returns five levels on each side and estimates a buy for a given quote amount. |
| `get_hyperliquid_market_history` | Returns up to 48 closed candles, with 15-minute, hourly, four-hour or daily intervals, plus the sum of funding rates over the last 24 hours. |
| `get_paper_portfolio` | Returns virtual cash, holdings, realised profit and loss, and equity valued at current bids. |
| `get_paper_trades` | Returns recent simulated trades with the reason recorded for each one. |
| `preview_paper_trade` | Checks a simulated trade against a fresh order book without saving it. |
| `place_paper_trade` | Saves a simulated trade. Only available when the server starts with `--paper`. |

USD, USDT and USDC prices remain in their original quote currencies. The server also provides two MCP prompts, `compare_crypto_markets` and `review_paper_portfolio`, for clients that support prompts.

## Record paper trades from ChatGPT {#paper}

Stop the tunnel, add `--paper` to the command inside `--mcp-command`, and run the configuration and tunnel commands again. Refresh the plugin's tools in ChatGPT if `place_paper_trade` does not appear.

Each exchange has a separate paper account starting with 10,000 units of its quote currency: USDC for Hyperliquid, USD for Coinbase and Kraken, and USDT for the other exchanges. For a buy, `amount` is the quote currency to spend. For a sell, it is the quantity of the coin to sell.

For example, ask ChatGPT to preview buying 50 USDC worth of BTC on Hyperliquid, then tell it to record that paper trade if you agree.

- Paper trades fill across the returned order book levels. The program rejects the whole trade if those levels cannot fill it, or if the spread exceeds 0.5%.
- One trade can be worth up to 100 units of quote currency. Change this with `--max-order`, from 1 to 1,000.
- Buys are limited to 1,000 units of quote currency per exchange per UTC day.
- You can sell only the quantity held in that exchange's paper account. Partial sales use the average cost of the holding to calculate realised profit and loss.
- Retrying a `place_paper_trade` request with the same `requestId` and the same details returns the original trade instead of recording another one.

The simulation excludes exchange trading costs. On Hyperliquid, it treats the perpetual price as a long-only, unleveraged holding and does not calculate funding payments, margin or liquidation.

Read the portfolio and export its history from the project directory:

```sh
node chatgpt-crypto-trading-bot.mts portfolio
node chatgpt-crypto-trading-bot.mts export --out exports/paper-trades.csv
```

Use the same `--state` path as the server. The default is `paper-account.json` in the current directory, or `paper-account-testnet.json` with `--testnet`. The program refuses to open a state file created for the other Hyperliquid network, and `export` refuses to overwrite an existing CSV file. To start again, choose a new `--state` file.

## Run the crypto trading bot with the OpenAI API {#api-bot}

To run the bot without a ChatGPT conversation, create a `.env` file in the project directory and add `.env`, `paper-account*.json` and `exports/` to `.gitignore`:

```dotenv
OPENAI_API_KEY=your-openai-api-key
OPENAI_MODEL=your-openai-model
```

Choose an OpenAI model that supports function calling through the [Responses API](https://developers.openai.com/api/docs/guides/function-calling). Use a separate project key restricted to that model, with a strict IP whitelist where supported.

```sh
node --env-file=.env chatgpt-crypto-trading-bot.mts bot BTC
node --env-file=.env chatgpt-crypto-trading-bot.mts bot BTC --paper
node --env-file=.env chatgpt-crypto-trading-bot.mts bot SOL --paper --runs 12 --interval 300
```

Without `--paper`, the bot prints a preview and saves nothing. Each run allows up to six model turns and 12 tool calls. The model must read market data for the selected coin on an exchange before proposing a trade there, and it can propose one trade per run. The program fetches a fresh order book and checks the proposed trade again after the model finishes. If the model reaches a limit or the API request fails, the program records no trade for that run.

`--runs` accepts 1 to 100 runs. `--interval` is the number of seconds to wait after one run finishes before starting the next. Press Ctrl+C to stop after the current run. OpenAI API usage is separate from a ChatGPT subscription. The bot stores Responses API conversations with OpenAI so that each turn can refer to the previous response, and it sends market data and paper account data requested by the model.

## Serve the same MCP tools over local HTTP {#http}

For another MCP client that connects over Streamable HTTP, generate a token and start the HTTP server:

```bash
export MCP_TOKEN=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")
node chatgpt-crypto-trading-bot.mts http --port 8787
```

The client connects to `http://127.0.0.1:8787/mcp` with POST requests and the header `Authorization: Bearer` followed by the token. The server listens only on `127.0.0.1`, rejects browser requests that include an `Origin` header and accepts request bodies up to 64 KB. If a reverse proxy forwards another host name, set `MCP_ALLOWED_HOSTS` to a comma-separated list of allowed host values. For ChatGPT, use the Secure MCP Tunnel setup above.

## Fix ChatGPT connection and paper trading errors {#errors}

| Problem | What to check |
| --- | --- |
| The tunnel does not appear in ChatGPT | Associate the tunnel with the ChatGPT workspace and give the person creating the plugin Tunnels **Read** and **Use** permissions. |
| ChatGPT cannot call the tools | Check that `tunnel-client run --profile crypto` is still running, then run `tunnel-client doctor --profile crypto --explain`. |
| `place_paper_trade` is missing | Start the server with `--paper` and refresh the plugin's tools. |
| The portfolio is empty | The `portfolio` command and the server must use the same `--state` path and network. |
| The paper account is locked | Another process is writing a trade. If a process stopped unexpectedly, make sure no process is using the account before deleting the adjacent `.lock` file. |
| The OpenAI Responses API returned HTTP 401 | Check `OPENAI_API_KEY` and whether its restrictions allow the request. |

## ChatGPT crypto trading bot questions {#faq}

### Can ChatGPT get live crypto prices?

Yes. Connect the MCP server from this page and select its plugin in a conversation. The market data tools request current order books from the exchanges through the Siebly SDKs.

### Can this ChatGPT trading bot place real orders?

No. It reads public market data and, when enabled, records simulated trades in a local file. To build an application that submits orders, see the [crypto trading API](/guides/crypto-trading-api).

### Do I need exchange API keys?

No. The program uses public market data only. The ChatGPT connection needs a tunnel runtime key, and the automated bot needs an OpenAI API key. If you extend the program to read private exchange accounts, grant the minimum API key permissions required, disable withdrawals and apply strict IP whitelists.

### Does ChatGPT run the bot automatically?

The ChatGPT plugin responds to requests in a conversation. Use the `bot` command with `--runs` and `--interval` to run several reviews automatically.

## Complete ChatGPT crypto trading bot program {#complete-program}

<<< @/../examples/chatgpt-crypto-trading-bot.ts

## Related ChatGPT and crypto trading bot guides {#related}

- [AI crypto trading bot](/guides/ai-crypto-trading-bot): use another model provider or a local model and send checked orders to Hyperliquid Testnet.
- [Claude Code crypto trading bot](/guides/claude-code-crypto-trading-bot): build and run a paper trading bot with Claude Code.
- [Hyperliquid MCP server](/guides/hyperliquid-mcp-server): read Hyperliquid Spot markets, HIP-3 markets and public accounts.
- [Crypto paper trading API](https://docs.siebly.com/hyperliquid/guides/crypto-paper-trading-api.html): simulate limit orders and view a paper trading dashboard.
- [Crypto exchange API authentication](/guides/crypto-exchange-api-authentication): check the permissions of exchange API keys.
- [Siebly crypto exchange SDKs](https://siebly.com/): download the SDK for each exchange.

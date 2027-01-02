import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "node:http";
import {
  RestClientV5,
  type LinearInverseInstrumentInfoV5,
  type PositionV5,
  type TickerLinearInverseV5,
} from "bybit-api";

type Category = "linear" | "inverse";
const categories: Category[] = ["linear", "inverse"];

const help = `Usage: node bybit-futures-api.ts <command> [options]

Commands:
  markets     List linear and inverse perpetual and delivery contracts
  details     Read one contract, its funding, open interest and risk limits
  funding     Download historical funding rates for one perpetual contract
  account     Read open futures positions with a restricted API key
  serve       Serve a local dashboard and JSON API

Options:
  --category linear|inverse|all   Defaults to all for markets, account and serve
  --type all|perpetual|delivery   Filter contract types
  --base BTC                      Filter by base asset
  --symbol BTCUSDT                Contract for details or funding
  --sort turnover|funding|basis|expiry|symbol
  --limit 20                      Maximum displayed rows or history records
  --testnet                       Use Bybit Testnet
  --out file.json|file.csv        Save the result
  --json                          Print JSON
  --port 8787                     Dashboard port
  --help                          Show this help
`;

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function numeric(value: string | number | undefined | null): number | null {
  if (value === undefined || value === null || String(value).trim() === "")
    return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function iso(value: string | number | undefined | null): string | null {
  const n = numeric(value);
  return n !== null && n > 0 ? new Date(n).toISOString() : null;
}

function integer(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(`--${name} must be an integer between 1 and ${max}.`);
  }
  return n;
}

interface Market {
  symbol: string;
  category: Category;
  contractType: "perpetual" | "delivery";
  base: string;
  quote: string;
  settlement: string;
  lastPrice: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  basisPercent: number | null;
  fundingRate: number | null;
  nextFundingTime: string | null;
  fundingIntervalMinutes: number | null;
  openInterest: number | null;
  openInterestValue: number | null;
  turnover24h: number | null;
  deliveryTime: string | null;
  tickSize: number | null;
  quantityStep: number | null;
  minQuantity: number | null;
  maxLeverage: number | null;
}

function toMarket(
  category: Category,
  instrument: LinearInverseInstrumentInfoV5,
  ticker: TickerLinearInverseV5 | undefined,
): Market {
  const perpetual =
    instrument.contractType === "LinearPerpetual" ||
    instrument.contractType === "InversePerpetual";
  const mark = numeric(ticker?.markPrice);
  const index = numeric(ticker?.indexPrice);
  return {
    symbol: instrument.symbol,
    category,
    contractType: perpetual ? "perpetual" : "delivery",
    base: instrument.baseCoin,
    quote: instrument.quoteCoin,
    settlement: instrument.settleCoin,
    lastPrice: numeric(ticker?.lastPrice),
    markPrice: mark,
    indexPrice: index,
    basisPercent:
      mark !== null && index !== null && index > 0
        ? ((mark - index) / index) * 100
        : null,
    fundingRate: perpetual ? numeric(ticker?.fundingRate) : null,
    nextFundingTime: perpetual ? iso(ticker?.nextFundingTime) : null,
    fundingIntervalMinutes: perpetual
      ? numeric(instrument.fundingInterval)
      : null,
    openInterest: numeric(ticker?.openInterest),
    openInterestValue: numeric(ticker?.openInterestValue),
    turnover24h: numeric(ticker?.turnover24h),
    deliveryTime: perpetual ? null : iso(instrument.deliveryTime),
    tickSize: numeric(instrument.priceFilter?.tickSize),
    quantityStep: numeric(instrument.lotSizeFilter?.qtyStep),
    minQuantity: numeric(instrument.lotSizeFilter?.minOrderQty),
    maxLeverage: numeric(instrument.leverageFilter?.maxLeverage),
  };
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    category: { type: "string" },
    type: { type: "string", default: "all" },
    base: { type: "string" },
    symbol: { type: "string" },
    sort: { type: "string" },
    limit: { type: "string" },
    testnet: { type: "boolean", default: false },
    out: { type: "string" },
    json: { type: "boolean", default: false },
    port: { type: "string", default: "8787" },
    help: { type: "boolean", default: false },
  },
});

const client = new RestClientV5({
  testnet: values.testnet,
  throwExceptions: true,
});

function checked<T>(response: {
  retCode: number;
  retMsg: string;
  result: T;
}): T {
  if (response.retCode !== 0) {
    throw new Error(`Bybit API error ${response.retCode}: ${response.retMsg}`);
  }
  return response.result;
}

class CursorPages {
  private readonly seen = new Set<string>();
  async read<T>(
    fetchPage: (
      cursor: string | undefined,
    ) => Promise<{ items: T[]; next: string | undefined }>,
    maxPages = 20,
  ): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const result = await fetchPage(cursor);
      all.push(...result.items);
      if (!result.next) return all;
      if (this.seen.has(result.next))
        throw new Error("Bybit returned a repeated pagination cursor.");
      this.seen.add(result.next);
      cursor = result.next;
    }
    throw new Error(
      "Pagination limit reached. Narrow the request and try again.",
    );
  }
}

async function instruments(
  category: Category,
  symbol?: string,
): Promise<LinearInverseInstrumentInfoV5[]> {
  return new CursorPages().read<LinearInverseInstrumentInfoV5>(
    async (cursor) => {
      const result = checked(
        await client.getInstrumentsInfo({
          category,
          symbol,
          limit: 1000,
          cursor,
        }),
      );
      return { items: result.list, next: result.nextPageCursor };
    },
  );
}

async function loadMarkets(selected: Category[]): Promise<Market[]> {
  const groups = await Promise.all(
    selected.map(async (category) => {
      const [list, tickers] = await Promise.all([
        instruments(category),
        client.getTickers({ category }).then(checked),
      ]);
      const bySymbol = new Map(
        tickers.list.map((ticker) => [ticker.symbol, ticker]),
      );
      return list
        .filter((item) => item.status === "Trading")
        .map((item) => toMarket(category, item, bySymbol.get(item.symbol)));
    }),
  );
  return groups.flat();
}

async function fundingHistory(
  category: Category,
  symbol: string,
  limit: number,
) {
  const records = new Map<
    number,
    { time: string; timestamp: number; fundingRate: number | null }
  >();
  let endTime: number | undefined;
  for (let page = 0; page < 20 && records.size < limit; page++) {
    const size = Math.min(200, limit - records.size);
    const result = checked(
      await client.getFundingRateHistory({
        category,
        symbol,
        limit: size,
        endTime,
      }),
    );
    if (result.list.length === 0) break;
    let oldest = Infinity;
    for (const item of result.list) {
      const timestamp = Number(item.fundingRateTimestamp);
      if (!Number.isFinite(timestamp))
        throw new Error("Invalid funding timestamp.");
      records.set(timestamp, {
        time: new Date(timestamp).toISOString(),
        timestamp,
        fundingRate: numeric(item.fundingRate),
      });
      oldest = Math.min(oldest, timestamp);
    }
    if (endTime !== undefined && oldest > endTime) {
      throw new Error("Funding pagination did not move backwards.");
    }
    endTime = oldest - 1;
    if (result.list.length < size) break;
  }
  return [...records.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit)
    .reverse();
}

async function contractDetails(
  category: Category,
  symbol: string,
  limit: number,
) {
  const [list, tickers] = await Promise.all([
    instruments(category, symbol),
    client.getTickers({ category, symbol }).then(checked),
  ]);
  const instrument = list.find((item) => item.symbol === symbol);
  if (!instrument)
    throw new Error(`${symbol} was not found in the ${category} category.`);
  const market = toMarket(
    category,
    instrument,
    tickers.list.find((item) => item.symbol === symbol),
  );
  const [funding, interest, risks, ratios] = await Promise.all([
    market.contractType === "perpetual"
      ? fundingHistory(category, symbol, limit)
      : Promise.resolve([]),
    client
      .getOpenInterest({
        category,
        symbol,
        intervalTime: "1h",
        limit: Math.min(limit, 200),
      })
      .then(checked),
    client.getRiskLimit({ category, symbol }).then(checked),
    client
      .getLongShortRatio({
        category,
        symbol,
        period: "1h",
        limit: Math.min(limit, 500),
      })
      .then(checked),
  ]);
  return {
    market,
    funding,
    openInterest: interest.list,
    riskLimits: risks.list,
    longShortRatio: ratios.list,
  };
}

function positionRow(category: Category, p: PositionV5): Row {
  return {
    category,
    symbol: p.symbol,
    side: p.side,
    positionIndex: p.positionIdx,
    size: numeric(p.size),
    entryPrice: numeric(p.avgPrice),
    markPrice: numeric(p.markPrice),
    liquidationPrice: numeric(p.liqPrice),
    leverage: numeric(p.leverage),
    unrealisedPnl: numeric(p.unrealisedPnl),
    takeProfit: numeric(p.takeProfit),
    stopLoss: numeric(p.stopLoss),
  };
}

async function positions(selected: Category[]): Promise<Row[]> {
  if (process.env.BYBITTRACE)
    throw new Error("Unset BYBITTRACE to keep signed requests out of logs.");
  const key = process.env.BYBIT_API_KEY;
  const secret = process.env.BYBIT_API_SECRET;
  if (!key || !secret)
    throw new Error("Set BYBIT_API_KEY and BYBIT_API_SECRET.");
  const privateClient = new RestClientV5({
    key,
    secret,
    testnet: values.testnet,
    throwExceptions: true,
  });
  const rows = new Map<string, Row>();
  for (const category of selected) {
    const settlements: (string | undefined)[] =
      category === "linear"
        ? [
            ...new Set(
              (await instruments("linear"))
                .map((item) => item.settleCoin)
                .filter(Boolean),
            ),
          ]
        : [undefined];
    for (const settleCoin of settlements) {
      const list = await new CursorPages().read(async (cursor) => {
        const result = checked(
          await privateClient.getPositionInfo({
            category,
            ...(settleCoin ? { settleCoin } : {}),
            limit: 200,
            cursor,
          }),
        );
        return { items: result.list, next: result.nextPageCursor };
      });
      for (const p of list) {
        if (Number(p.size) !== 0) {
          rows.set(
            `${category}:${p.symbol}:${p.positionIdx}`,
            positionRow(category, p),
          );
        }
      }
    }
  }
  return [...rows.values()];
}

function csvCell(value: Cell | undefined): string {
  if (value === undefined || value === null) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function csv(rows: object[]): string {
  const records: Row[] = rows.map((row) => ({ ...row }));
  const columns = [...new Set(records.flatMap((row) => Object.keys(row)))];
  return (
    [
      columns.map(csvCell).join(","),
      ...records.map((row) =>
        columns.map((column) => csvCell(row[column])).join(","),
      ),
    ].join("\n") + "\n"
  );
}

function show(data: unknown) {
  if (values.json) console.log(JSON.stringify(data, null, 2));
  else if (Array.isArray(data)) {
    if (data.length === 0) console.log("No records found.");
    else console.table(data);
  } else console.log(JSON.stringify(data, null, 2));
}

async function output(data: unknown, rows: object[] | null) {
  if (values.out) {
    const file = resolve(values.out);
    let content: string;
    if (file.toLowerCase().endsWith(".json"))
      content = JSON.stringify(data, null, 2) + "\n";
    else if (file.toLowerCase().endsWith(".csv") && rows) content = csv(rows);
    else
      throw new Error("Use a .json file, or a .csv file for tabular results.");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { mode: 0o600 });
    console.error(`Saved to ${file}`);
    return;
  }
  show(data);
}

async function main() {
  const command = positionals[0];
  if (values.help || !command) {
    console.log(help);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument. Use --help to see the options.");
  const single = command === "details" || command === "funding";
  const categoryOption = values.category ?? (single ? "linear" : "all");
  let selected: Category[];
  if (categoryOption === "all" && !single) selected = categories;
  else if (categoryOption === "linear" || categoryOption === "inverse")
    selected = [categoryOption];
  else
    throw new Error(
      "Choose --category linear or inverse, or all for multi-contract commands.",
    );

  const limit = integer(
    values.limit ?? (command === "funding" ? "100" : "20"),
    "limit",
    2000,
  );
  const type = values.type;
  if (type !== "all" && type !== "perpetual" && type !== "delivery") {
    throw new Error("--type must be all, perpetual or delivery.");
  }
  const sorts = ["turnover", "funding", "basis", "expiry", "symbol"];
  const sort = values.sort ?? "turnover";
  if (!sorts.includes(sort))
    throw new Error(`--sort must be one of: ${sorts.join(", ")}.`);

  const filterMarkets = (list: Market[]): Market[] => {
    const base = values.base?.toUpperCase();
    const filtered = list.filter(
      (m) =>
        (type === "all" || m.contractType === type) &&
        (!base || m.base.toUpperCase() === base),
    );
    const compare = (a: number | null, b: number | null, direction: 1 | -1) => {
      if (a === null) return b === null ? 0 : 1;
      if (b === null) return -1;
      return (a - b) * direction;
    };
    return filtered.sort((a, b) => {
      let result = 0;
      if (sort === "funding") {
        result = compare(
          a.fundingRate === null ? null : Math.abs(a.fundingRate),
          b.fundingRate === null ? null : Math.abs(b.fundingRate),
          -1,
        );
      } else if (sort === "basis") {
        result = compare(
          a.basisPercent === null ? null : Math.abs(a.basisPercent),
          b.basisPercent === null ? null : Math.abs(b.basisPercent),
          -1,
        );
      } else if (sort === "expiry") {
        result = compare(
          a.deliveryTime ? Date.parse(a.deliveryTime) : null,
          b.deliveryTime ? Date.parse(b.deliveryTime) : null,
          1,
        );
      } else if (sort === "turnover") {
        result = compare(a.turnover24h, b.turnover24h, -1);
      }
      return result || a.symbol.localeCompare(b.symbol);
    });
  };

  if (command === "markets") {
    const rows = filterMarkets(await loadMarkets(selected)).slice(0, limit);
    await output(rows, rows);
    return;
  }

  if (single) {
    const category = selected[0];
    const symbol = values.symbol?.toUpperCase();
    if (!symbol)
      throw new Error("Set --symbol, for example BTCUSDT or BTCUSD.");
    if (command === "details") {
      await output(await contractDetails(category, symbol, limit), null);
    } else {
      const [instrument] = await instruments(category, symbol);
      if (!instrument)
        throw new Error(`${symbol} was not found in the ${category} category.`);
      if (!instrument.contractType.endsWith("Perpetual")) {
        throw new Error(
          "Funding history applies to perpetual contracts. Use details for delivery contracts.",
        );
      }
      const rows = await fundingHistory(category, symbol, limit);
      await output(rows, rows);
    }
    return;
  }

  if (command === "account") {
    const rows = await positions(selected);
    await output(rows, rows);
    return;
  }

  if (command === "serve") {
    const port = integer(values.port, "port", 65535);
    let cached: { at: number; markets: Market[] } | undefined;
    let pending: Promise<Market[]> | undefined;
    const snapshot = async () => {
      if (!cached || Date.now() - cached.at > 15000) {
        pending ??= loadMarkets(selected)
          .then((markets) => {
            cached = { at: Date.now(), markets };
            return markets;
          })
          .finally(() => {
            pending = undefined;
          });
        await pending;
      }
      if (!cached) throw new Error("No market data available.");
      return {
        retrievedAt: new Date(cached.at).toISOString(),
        markets: filterMarkets(cached.markets).slice(0, limit),
      };
    };
    const server = createServer(async (request, response) => {
      const host = request.headers.host;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        response.writeHead(403).end("Forbidden");
        return;
      }
      if (request.method !== "GET") {
        response.writeHead(405).end("Method not allowed");
        return;
      }
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
      try {
        if (url.pathname === "/api/markets") {
          const data = await snapshot();
          response.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          response.end(JSON.stringify(data));
        } else if (url.pathname === "/api/contract") {
          const category = url.searchParams.get("category");
          const symbol = url.searchParams.get("symbol")?.toUpperCase();
          if (
            (category !== "linear" && category !== "inverse") ||
            !symbol ||
            !selected.includes(category)
          ) {
            response.writeHead(400).end("Set a valid category and symbol.");
            return;
          }
          const data = await contractDetails(category, symbol, 20);
          response.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          response.end(JSON.stringify(data));
        } else if (url.pathname === "/") {
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
          });
          response.end(dashboard);
        } else {
          response.writeHead(404).end("Not found");
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        response.writeHead(502, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: "Unable to retrieve Bybit market data." }),
        );
      }
    });
    server.on("error", (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    server.listen(port, "127.0.0.1", () =>
      console.log(`Dashboard: http://127.0.0.1:${port}`),
    );
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }

  throw new Error(
    `Unknown command: ${command}. Use --help to see the options.`,
  );
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bybit futures and perpetual contracts</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}
th:first-child,td:first-child{text-align:left}
pre{background:#f5f5f5;padding:1rem;overflow:auto;max-height:28rem}
</style>
</head>
<body>
<h1>Bybit futures and perpetual contracts</h1>
<p id="status">Loading...</p>
<input id="search" placeholder="Search contracts" aria-label="Search contracts">
<div style="overflow:auto"><table><thead><tr>
<th>Contract</th><th>Category</th><th>Type</th><th>Mark price</th><th>Basis %</th>
<th>Funding %</th><th>Open interest</th><th>Delivery (UTC)</th>
</tr></thead><tbody id="rows"></tbody></table></div>
<pre id="detail" hidden></pre>
<script>
let markets=[];
const search=document.getElementById('search');
const fmt=(n,d=4)=>n===null?'':Number(n).toLocaleString('en-GB',{maximumFractionDigits:d});
async function detail(m){
 const el=document.getElementById('detail');el.hidden=false;el.textContent='Loading...';
 try{
  const r=await fetch('/api/contract?'+new URLSearchParams({category:m.category,symbol:m.symbol}));
  if(!r.ok)throw new Error('Request failed');
  el.textContent=JSON.stringify(await r.json(),null,2);
 }catch(e){el.textContent=e.message;}
}
function render(){
 const body=document.getElementById('rows');body.replaceChildren();
 for(const m of markets){
  if(!m.symbol.toLowerCase().includes(search.value.toLowerCase()))continue;
  const tr=document.createElement('tr');
  const button=document.createElement('button');button.textContent=m.symbol;
  button.onclick=()=>detail(m);
  const first=document.createElement('td');first.append(button);tr.append(first);
  for(const value of [m.category,m.contractType,fmt(m.markPrice),fmt(m.basisPercent),
    fmt(m.fundingRate===null?null:m.fundingRate*100),fmt(m.openInterest),m.deliveryTime||'']){
   const td=document.createElement('td');td.textContent=value;tr.append(td);
  }
  body.append(tr);
 }
}
async function refresh(){
 try{
  const r=await fetch('/api/markets');if(!r.ok)throw new Error('Unable to load markets');
  const data=await r.json();markets=data.markets;render();
  document.getElementById('status').textContent='Retrieved '+data.retrievedAt;
 }catch(e){document.getElementById('status').textContent=e.message;}
}
let busy=false;
async function poll(){if(busy)return;busy=true;try{await refresh();}finally{busy=false;}}
search.oninput=render;poll();setInterval(poll,15000);
</script>
</body>
</html>`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { RestClient, type FundingRateHistory, type Instrument } from "okx-api";

type Kind = "SWAP" | "FUTURES";
const kinds: Kind[] = ["SWAP", "FUTURES"];

const help = `Usage: node okx-futures-api.ts <command> [options]

Commands:
  markets     List OKX perpetual swaps and futures with prices and open interest
  term        Show the futures term structure for one underlying index
  details     Read a contract, funding, open interest history and position tiers
  funding     Download historical funding rates
  convert     Convert a number of contracts into underlying or USD value
  account     Read open perpetual and futures positions
  serve       Serve a local dashboard and JSON API

Options:
  --type SWAP|FUTURES|all        Instrument type, defaults to all
  --contract linear|inverse|all  Contract direction, defaults to all
  --base BTC                     Filter by underlying asset
  --instrument BTC-USDT-SWAP     Instrument for details, funding or convert
  --contracts 10                 Number of contracts to convert
  --sort open-interest|basis|expiry|symbol
  --limit 20                     Maximum displayed rows or history records
  --demo                         Use OKX demo trading
  --out file.json|file.csv       Save the result
  --json                         Print JSON
  --port 8788                    Dashboard port
  --help                         Show this help
`;

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Unexpected OKX API response.");
  }
  return Object.fromEntries(Object.entries(value));
}

function numeric(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function iso(value: unknown): string | null {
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
  instrument: string;
  type: string;
  family: string;
  underlying: string;
  base: string;
  contract: string;
  settlement: string;
  rule: string;
  contractValue: number | null;
  contractValueCurrency: string;
  contractMultiplier: number | null;
  lastPrice: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  basisPercent: number | null;
  annualisedBasisPercent: number | null;
  openInterestContracts: number | null;
  openInterestCurrency: number | null;
  openInterestUsd: number | null;
  volume24hContracts: number | null;
  expiry: string | null;
  tickSize: number | null;
  lotSize: number | null;
  minSize: number | null;
  maxLeverage: number | null;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    type: { type: "string", default: "all" },
    contract: { type: "string", default: "all" },
    base: { type: "string" },
    instrument: { type: "string" },
    contracts: { type: "string", default: "1" },
    sort: { type: "string", default: "open-interest" },
    limit: { type: "string" },
    demo: { type: "boolean", default: false },
    out: { type: "string" },
    json: { type: "boolean", default: false },
    port: { type: "string", default: "8788" },
    help: { type: "boolean", default: false },
  },
});

const client = new RestClient({ demoTrading: values.demo });

function keyed(list: unknown[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const entry of list) {
    const row = object(entry);
    if (typeof row.instId === "string") map.set(row.instId, row);
  }
  return map;
}

async function indexes(ids: string[]): Promise<Map<string, number | null>> {
  const wanted = new Set(ids.filter(Boolean));
  const currencies = [
    ...new Set(
      [...wanted].map((id) => id.split("-").slice(1).join("-")).filter(Boolean),
    ),
  ];
  const result = new Map<string, number | null>();
  const groups = await Promise.all(
    currencies.map((quoteCcy) => client.getIndexTickers({ quoteCcy })),
  );
  for (const group of groups) {
    for (const item of group) {
      if (wanted.has(item.instId)) result.set(item.instId, numeric(item.idxPx));
    }
  }
  return result;
}

function toMarket(
  instrument: Instrument,
  ticker: Record<string, unknown> | undefined,
  mark: Record<string, unknown> | undefined,
  interest: Record<string, unknown> | undefined,
  indexPrice: number | null,
  now: number,
): Market {
  const markPrice = numeric(mark?.markPx);
  const basisPercent =
    markPrice !== null && indexPrice !== null && indexPrice > 0
      ? ((markPrice - indexPrice) / indexPrice) * 100
      : null;
  const expiry = iso(instrument.expTime);
  const remaining = expiry ? Date.parse(expiry) - now : 0;
  const day = 86_400_000;
  // Annualising contracts very close to expiry produces unstable values.
  const annualisedBasisPercent =
    instrument.instType === "FUTURES" &&
    instrument.ruleType !== "xperp" &&
    basisPercent !== null &&
    remaining >= day
      ? basisPercent * ((365 * day) / remaining)
      : null;
  return {
    instrument: instrument.instId,
    type: instrument.instType,
    family: instrument.instFamily,
    underlying: instrument.uly,
    base: instrument.uly.split("-")[0] || instrument.instFamily.split("-")[0],
    contract: instrument.ctType,
    settlement: instrument.settleCcy,
    rule: instrument.ruleType,
    contractValue: numeric(instrument.ctVal),
    contractValueCurrency: instrument.ctValCcy,
    contractMultiplier: numeric(instrument.ctMult) || 1,
    lastPrice: numeric(ticker?.last),
    markPrice,
    indexPrice,
    basisPercent,
    annualisedBasisPercent,
    openInterestContracts: numeric(interest?.oi),
    openInterestCurrency: numeric(interest?.oiCcy),
    openInterestUsd: numeric(interest?.oiUsd),
    volume24hContracts: numeric(ticker?.vol24h),
    expiry,
    tickSize: numeric(instrument.tickSz),
    lotSize: numeric(instrument.lotSz),
    minSize: numeric(instrument.minSz),
    maxLeverage: numeric(instrument.lever),
  };
}

async function loadMarkets(
  selected: Kind[],
  only?: Instrument,
): Promise<Market[]> {
  const groups = await Promise.all(
    selected.map(async (instType) => {
      const [instruments, tickers, marks, interests] = await Promise.all([
        only ? Promise.resolve([only]) : client.getInstruments({ instType }),
        client.getTickers(
          only ? { instType, instFamily: only.instFamily } : { instType },
        ),
        client.getMarkPrice(
          only ? { instType, instId: only.instId } : { instType },
        ),
        client.getOpenInterest(
          only ? { instType, instId: only.instId } : { instType },
        ),
      ]);
      return {
        instruments: instruments.filter(
          (item) => item.state === "live" || Boolean(only),
        ),
        tickers: keyed(tickers),
        marks: keyed(marks),
        interests: keyed(interests),
      };
    }),
  );
  const indexPrices = await indexes(
    groups.flatMap((g) => g.instruments.map((i) => i.uly)),
  );
  const now = Date.now();
  return groups.flatMap((g) =>
    g.instruments.map((i) =>
      toMarket(
        i,
        g.tickers.get(i.instId),
        g.marks.get(i.instId),
        g.interests.get(i.instId),
        indexPrices.get(i.uly) ?? null,
        now,
      ),
    ),
  );
}

async function findInstrument(id: string): Promise<Instrument> {
  const instType: Kind = id.endsWith("-SWAP") ? "SWAP" : "FUTURES";
  const family = id.split("-").slice(0, -1).join("-");
  const list = await client.getInstruments({ instType, instFamily: family });
  const found = list.find((item) => item.instId === id);
  if (!found)
    throw new Error(
      `${id} is not an available OKX perpetual swap or futures contract.`,
    );
  return found;
}

function kindOf(instrument: Instrument): Kind {
  if (instrument.instType === "SWAP" || instrument.instType === "FUTURES") {
    return instrument.instType;
  }
  throw new Error("Expected a perpetual swap or futures contract.");
}

function hasFunding(instrument: Instrument): boolean {
  return instrument.instType === "SWAP" || instrument.ruleType === "xperp";
}

async function fundingHistory(id: string, limit: number) {
  const records = new Map<number, FundingRateHistory>();
  let after: string | undefined;
  for (let page = 0; page < 25 && records.size < limit; page++) {
    const size = Math.min(100, limit - records.size);
    const list = await client.getFundingRateHistory({
      instId: id,
      limit: String(size),
      ...(after ? { after } : {}),
    });
    if (list.length === 0) break;
    let oldest = Infinity;
    for (const item of list) {
      const time = numeric(item.fundingTime);
      if (time === null) throw new Error("Invalid funding timestamp.");
      records.set(time, item);
      oldest = Math.min(oldest, time);
    }
    if (after !== undefined && oldest >= Number(after)) {
      throw new Error("Funding pagination did not move backwards.");
    }
    after = String(oldest);
    if (list.length < size) break;
  }
  return [...records.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, limit)
    .reverse()
    .map(([timestamp, item]) => ({
      time: new Date(timestamp).toISOString(),
      timestamp,
      fundingRate: numeric(item.fundingRate),
      realisedRate: numeric(item.realizedRate),
    }));
}

async function details(id: string, limit: number) {
  const instrument = await findInstrument(id);
  const kind = kindOf(instrument);
  const [markets, funding, currentFunding, interest, tiers] = await Promise.all(
    [
      loadMarkets([kind], instrument),
      hasFunding(instrument) ? fundingHistory(id, limit) : Promise.resolve([]),
      hasFunding(instrument)
        ? client.getFundingRate({ instId: id })
        : Promise.resolve([]),
      client.getOpenInterestHistory({
        instId: id,
        period: "1H",
        limit: String(Math.min(limit, 100)),
      }),
      client.getPositionTiers({
        instType: kind,
        tdMode: "cross",
        instFamily: instrument.instFamily,
      }),
    ],
  );
  return {
    market: markets[0],
    currentFunding: currentFunding[0] ?? null,
    funding,
    openInterest: (interest as unknown[]).map((entry): Row => {
      if (!Array.isArray(entry))
        throw new Error("Unexpected open interest history response.");
      return {
        time: iso(entry[0]),
        contracts: numeric(entry[1]),
        currency: numeric(entry[2]),
        usd: numeric(entry[3]),
      };
    }),
    positionTiers: (tiers as unknown[]).map((entry): Row => {
      const tier = object(entry);
      return {
        tier: numeric(tier.tier),
        minSize: numeric(tier.minSz),
        maxSize: numeric(tier.maxSz),
        initialMarginRatio: numeric(tier.imr),
        maintenanceMarginRatio: numeric(tier.mmr),
        maxLeverage: numeric(tier.maxLever),
      };
    }),
  };
}

function convert(market: Market, contracts: number) {
  const { contractValue, contractMultiplier, markPrice } = market;
  if (
    contractValue === null ||
    contractMultiplier === null ||
    markPrice === null ||
    markPrice <= 0
  ) {
    throw new Error("Contract specifications or mark price are unavailable.");
  }
  const units = contracts * contractValue * contractMultiplier;
  let coinAmount: number;
  let notional: number;
  if (market.contract === "linear") {
    coinAmount = units;
    notional = units * markPrice;
  } else if (market.contract === "inverse") {
    notional = units;
    coinAmount = units / markPrice;
  } else {
    throw new Error(`Unsupported contract direction: ${market.contract}`);
  }
  const lotRatio = market.lotSize ? contracts / market.lotSize : null;
  return {
    instrument: market.instrument,
    contracts,
    contract: market.contract,
    markPrice,
    coinAmount,
    coin: market.base,
    notional,
    notionalCurrency:
      market.contract === "inverse"
        ? market.contractValueCurrency
        : market.settlement,
    meetsMinimum: market.minSize === null ? null : contracts >= market.minSize,
    matchesLotSize:
      lotRatio === null
        ? null
        : Math.abs(lotRatio - Math.round(lotRatio)) < 1e-8,
  };
}

async function positions(selected: Kind[]) {
  const apiKey = process.env.OKX_API_KEY;
  const apiSecret = process.env.OKX_API_SECRET;
  const apiPass = process.env.OKX_API_PASSPHRASE;
  if (!apiKey || !apiSecret || !apiPass) {
    throw new Error("Set OKX_API_KEY, OKX_API_SECRET and OKX_API_PASSPHRASE.");
  }
  const privateClient = new RestClient({
    apiKey,
    apiSecret,
    apiPass,
    demoTrading: values.demo,
  });
  const groups = await Promise.all(
    selected.map((instType) => privateClient.getPositions({ instType })),
  );
  return groups
    .flat()
    .filter((p) => Number(p.pos) !== 0)
    .map(
      (p): Row => ({
        instrument: p.instId,
        type: p.instType,
        side: p.posSide,
        marginMode: String(p.mgnMode),
        contracts: numeric(p.pos),
        entryPrice: numeric(p.avgPx),
        markPrice: numeric(p.markPx),
        liquidationPrice: numeric(p.liqPx),
        leverage: numeric(p.lever),
        notionalUsd: numeric(p.notionalUsd),
        unrealisedPnl: numeric(p.upl),
        currency: p.ccy,
      }),
    );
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
  if (!values.json && Array.isArray(data)) {
    if (data.length === 0) console.log("No records found.");
    else console.table(data);
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

const dashboard = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OKX futures and perpetual swaps</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;color:#222}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:right}
th:first-child,td:first-child{text-align:left}
pre{background:#f5f5f5;padding:1rem;overflow:auto;max-height:28rem}
</style>
</head>
<body>
<h1>OKX futures and perpetual swaps</h1>
<p id="status">Loading...</p>
<input id="search" placeholder="Search contracts" aria-label="Search contracts">
<div style="overflow:auto"><table><thead><tr>
<th>Contract</th><th>Type</th><th>Direction</th><th>Mark price</th><th>Basis %</th>
<th>Open interest (USD)</th><th>Expiry (UTC)</th>
</tr></thead><tbody id="rows"></tbody></table></div>
<pre id="detail" hidden></pre>
<script>
let markets=[];
const search=document.getElementById('search');
const fmt=n=>n===null?'':Number(n).toLocaleString('en-GB',{maximumFractionDigits:4});
async function detail(id){
 const el=document.getElementById('detail');el.hidden=false;el.textContent='Loading...';
 try{
  const r=await fetch('/api/contract?'+new URLSearchParams({instrument:id}));
  if(!r.ok)throw new Error('Request failed');
  el.textContent=JSON.stringify(await r.json(),null,2);
 }catch(e){el.textContent=e.message;}
}
function render(){
 const body=document.getElementById('rows');body.replaceChildren();
 for(const m of markets){
  if(!m.instrument.toLowerCase().includes(search.value.toLowerCase()))continue;
  const tr=document.createElement('tr');
  const button=document.createElement('button');button.textContent=m.instrument;
  button.onclick=()=>detail(m.instrument);
  const first=document.createElement('td');first.append(button);tr.append(first);
  for(const value of [m.type,m.contract,fmt(m.markPrice),fmt(m.basisPercent),
   fmt(m.openInterestUsd),m.expiry||'']){
   const td=document.createElement('td');td.textContent=value;tr.append(td);
  }
  body.append(tr);
 }
}
let busy=false;
async function refresh(){
 if(busy)return;busy=true;
 try{
  const r=await fetch('/api/markets');if(!r.ok)throw new Error('Unable to load markets');
  const data=await r.json();markets=data.markets;render();
  document.getElementById('status').textContent='Retrieved '+data.retrievedAt;
 }catch(e){document.getElementById('status').textContent=e.message;}
 finally{busy=false;}
}
search.oninput=render;refresh();setInterval(refresh,15000);
</script>
</body>
</html>`;

async function main() {
  const command = positionals[0];
  if (values.help || !command) {
    console.log(help);
    return;
  }
  if (positionals.length > 1)
    throw new Error("Unexpected argument. Use --help to see the options.");
  const type = values.type.toUpperCase();
  let selected: Kind[];
  if (type === "ALL") selected = kinds;
  else if (type === "SWAP" || type === "FUTURES") selected = [type];
  else throw new Error("--type must be SWAP, FUTURES or all.");
  const contract = values.contract;
  if (!["linear", "inverse", "all"].includes(contract)) {
    throw new Error("--contract must be linear, inverse or all.");
  }
  const sorts = ["open-interest", "basis", "expiry", "symbol"];
  if (!sorts.includes(values.sort))
    throw new Error(`--sort must be one of: ${sorts.join(", ")}.`);
  const limit = integer(
    values.limit ?? (command === "funding" ? "100" : "20"),
    "limit",
    2000,
  );

  const compare = (a: number | null, b: number | null, direction: 1 | -1) => {
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    return (a - b) * direction;
  };
  const filter = (list: Market[]): Market[] =>
    list
      .filter(
        (m) =>
          (contract === "all" || m.contract === contract) &&
          (!values.base || m.base.toUpperCase() === values.base.toUpperCase()),
      )
      .sort((a, b) => {
        let result = 0;
        if (values.sort === "basis") {
          result = compare(
            a.basisPercent === null ? null : Math.abs(a.basisPercent),
            b.basisPercent === null ? null : Math.abs(b.basisPercent),
            -1,
          );
        } else if (values.sort === "expiry") {
          result = compare(
            a.expiry ? Date.parse(a.expiry) : null,
            b.expiry ? Date.parse(b.expiry) : null,
            1,
          );
        } else if (values.sort === "open-interest") {
          result = compare(a.openInterestUsd, b.openInterestUsd, -1);
        }
        return result || a.instrument.localeCompare(b.instrument);
      });

  if (command === "markets") {
    const rows = filter(await loadMarkets(selected)).slice(0, limit);
    await output(rows, rows);
    return;
  }
  if (command === "term") {
    if (!values.base) throw new Error("Set --base, for example BTC.");
    const rows = filter(await loadMarkets(selected))
      .filter((m) => m.rule !== "xperp")
      .sort(
        (a, b) =>
          a.underlying.localeCompare(b.underlying) ||
          a.contract.localeCompare(b.contract) ||
          compare(
            a.expiry ? Date.parse(a.expiry) : 0,
            b.expiry ? Date.parse(b.expiry) : 0,
            1,
          ),
      )
      .slice(0, limit)
      .map((m) => ({
        instrument: m.instrument,
        underlying: m.underlying,
        contract: m.contract,
        expiry: m.expiry,
        markPrice: m.markPrice,
        indexPrice: m.indexPrice,
        basisPercent: m.basisPercent,
        annualisedBasisPercent: m.annualisedBasisPercent,
        openInterestUsd: m.openInterestUsd,
      }));
    await output(rows, rows);
    return;
  }
  if (command === "details" || command === "funding" || command === "convert") {
    const id = values.instrument?.toUpperCase();
    if (!id) throw new Error("Set --instrument, for example BTC-USDT-SWAP.");
    if (command === "details") {
      await output(await details(id, limit), null);
      return;
    }
    const instrument = await findInstrument(id);
    if (command === "funding") {
      if (!hasFunding(instrument)) {
        throw new Error(
          "This delivery contract has no funding history. Use details to inspect it.",
        );
      }
      const rows = await fundingHistory(id, limit);
      await output(rows, rows);
    } else {
      const contracts = Number(values.contracts);
      if (
        !values.contracts.trim() ||
        !Number.isFinite(contracts) ||
        contracts <= 0
      ) {
        throw new Error("--contracts must be a positive number.");
      }
      const [market] = await loadMarkets([kindOf(instrument)], instrument);
      if (!market) throw new Error("Contract data is unavailable.");
      await output(convert(market, contracts), null);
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
    let pending: Promise<void> | undefined;
    const snapshot = async () => {
      if (!cached || Date.now() - cached.at > 15000) {
        pending ??= loadMarkets(selected)
          .then((markets) => {
            cached = { at: Date.now(), markets };
          })
          .finally(() => {
            pending = undefined;
          });
        await pending;
      }
      if (!cached) throw new Error("No market data available.");
      return {
        retrievedAt: new Date(cached.at).toISOString(),
        markets: filter(cached.markets).slice(0, limit),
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
        if (
          url.pathname === "/api/markets" ||
          url.pathname === "/api/contract"
        ) {
          let data: unknown;
          if (url.pathname === "/api/contract") {
            const id = url.searchParams.get("instrument")?.toUpperCase();
            if (!id) {
              response.writeHead(400).end("Set instrument.");
              return;
            }
            data = await details(id, 20);
          } else {
            data = await snapshot();
          }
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
          JSON.stringify({ error: "Unable to retrieve OKX market data." }),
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

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

import { readFileSync } from 'node:fs';
import { MainClient } from 'binance';

const api_key = process.env.BINANCE_API_KEY;
const secretPath = process.env.BINANCE_API_SECRET_PATH;
if (!api_key || !secretPath) {
  throw new Error('Set BINANCE_API_KEY and BINANCE_API_SECRET_PATH.');
}

export const client = new MainClient({
  api_key,
  api_secret: readFileSync(secretPath, 'utf8'),
});

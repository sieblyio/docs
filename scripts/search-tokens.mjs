import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { getEncoding } from 'js-tiktoken';

// Approximate the instance's 1,024-token chunks with 10% overlap. Cloudflare
// counts the final parsed chunks, whose boundaries can differ from these.
export function estimateTokens(count) {
  const size = 1024;
  const overlap = Math.round(size * 0.1);
  const extraChunks = Math.max(0, Math.ceil((count - size) / (size - overlap)));
  return count + extraChunks * overlap;
}

export function estimatePages(pages) {
  const encoding = getEncoding('cl100k_base');
  let total = 0;
  for (const page of pages) {
    // Code examples can contain literal tokenizer control sequences.
    page.estimatedTokens = estimateTokens(encoding.encode(page.text, [], []).length);
    total += page.estimatedTokens;
  }
  console.log('AI Search full set of ' + pages.length + ' pages would use an estimated ' + total +
    ' ingestion tokens (cl100k_base, 1024 tokens per chunk, 10% overlap).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const bundle = JSON.parse(await readFile(file, 'utf8'));
  estimatePages(bundle.pages);
  await writeFile(file, JSON.stringify(bundle));
}

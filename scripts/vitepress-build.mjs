// Run one VitePress phase per process so the operating system reclaims its memory.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const docs = process.argv[2];
const stage = process.env.DOCS_VITEPRESS_STAGE;
const state = process.env.DOCS_VITEPRESS_STATE;
if (!docs || !state || !['client', 'server', 'render'].includes(stage)) {
  throw new Error('Start this worker through scripts/build.mjs.');
}
const save = (name, value) => writeFileSync(path.join(state, name), JSON.stringify(value));
const load = (name) => JSON.parse(readFileSync(path.join(state, name), 'utf8'));

const renderers = new Map();
let renderPlan;

globalThis.sieblyDocsBuild = {
  serverOptions(config, options, sanitise) {
    const limit = 200;
    const input = options.build.rollupOptions.input;
    const entries = Object.entries(input).filter(([name]) => name !== 'app');
    const count = Math.max(1, Math.ceil(entries.length / limit));
    const batch = Number(process.env.DOCS_VITEPRESS_SERVER_BATCH || '0');
    if (!Number.isInteger(batch) || batch < 0 || batch >= count) {
      throw new Error('Invalid server build batch.');
    }
    if (batch === 0) {
      const directories = Array.from({ length: count }, (_, i) =>
        i === 0 ? config.tempDir : config.tempDir + '-batch-' + i);
      const pages = Object.fromEntries(entries.map(([name], i) => [sanitise(name) + '.js', i % count]));
      save('server.json', { directories, pages });
    } else if (load('server.json').directories.length !== count) {
      throw new Error('Server build pages changed between batches.');
    }
    const plan = load('server.json');
    const selected = Object.fromEntries([
      ['app', input.app],
      ...entries.filter((_, i) => i % count === batch),
    ]);
    if (count > 1) console.log('VitePress server batch ' + (batch + 1) + ' of ' + count);
    return { ...options, build: { ...options.build, outDir: plan.directories[batch], rollupOptions: { ...options.build.rollupOptions, input: selected } } };
  },
  async rendererFor(pageFile, render, config) {
    renderPlan ??= existsSync(path.join(state, 'server.json')) ? load('server.json') : null;
    const plan = renderPlan;
    const batch = plan?.pages[pageFile] ?? 0;
    if (batch === 0) return { render, config };
    const directory = plan.directories[batch];
    if (!renderers.has(batch)) {
      renderers.set(batch, import(pathToFileURL(path.join(directory, 'app.js')).href));
    }
    const renderer = await renderers.get(batch);
    return { render: renderer.render, config: { ...config, tempDir: directory } };
  },

  stage,
  saveClient(result, hashes) {
    if (!result || !Array.isArray(result.output)) throw new Error('Unexpected VitePress client build output.');
    // HTML rendering needs only this metadata, not the generated JavaScript or CSS.
    const output = result.output.map((item) =>
      item.type === 'asset'
        ? { type: item.type, fileName: item.fileName }
        : {
            type: item.type,
            fileName: item.fileName,
            name: item.name,
            isEntry: item.isEntry,
            facadeModuleId: item.facadeModuleId,
            imports: item.imports,
            dynamicImports: item.dynamicImports,
            moduleIds:
              item.name === 'theme'
                ? item.moduleIds.filter((id) => id.includes('client/theme-default')).slice(0, 1)
                : [],
          },
    );
    save('client.json', { clientResult: { output }, hashes });
  },
  readClientHashes() {
    return load('client.json').hashes;
  },
  saveRenderHashes(hashes) {
    save('hashes.json', hashes);
  },
  restore() {
    return {
      clientResult: load('client.json').clientResult,
      serverResult: null,
      pageToHashMap: Object.assign(Object.create(null), load('hashes.json')),
    };
  },
};

register('./vitepress-loader.mjs', import.meta.url);
const { build } = await import('vitepress');
if (!existsSync(path.join(state, 'patched-' + stage))) {
  throw new Error('Could not prepare the separate VitePress build stages.');
}
await build(path.resolve(docs));
console.log(`VitePress ${stage}: peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);

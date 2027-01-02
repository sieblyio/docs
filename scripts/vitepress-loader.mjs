import { writeFileSync } from 'node:fs';

function replaceOnce(source, original, replacement) {
  const index = source.indexOf(original);
  if (index === -1 || source.indexOf(original, index + original.length) !== -1) {
    throw new Error(
      'The installed VitePress build does not match the separate-stage build. Update scripts/vitepress-loader.mjs.',
    );
  }
  return source.slice(0, index) + replacement + source.slice(index + original.length);
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.startsWith('file:') || !/\/vitepress\/dist\/node\/[^/]+\.js$/.test(url)) return result;
  if (result.source == null) return result;
  const raw = result.source;
  let source;
  if (typeof raw === 'string') source = raw;
  else if (ArrayBuffer.isView(raw)) source = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString();
  else source = Buffer.from(raw).toString();
  if (!source.includes('async function bundle(config, options) {')) return result;

  source = replaceOnce(
    source,
    `  await task("building client + server bundles", async () => {
    clientResult = config.mpa ? null : await build$1(await resolveViteConfig(false));
    serverResult = await build$1(
      await resolveViteConfig(true)
    );
  });`,
    `  await task("building client + server bundles", async () => {
    const stages = globalThis.sieblyDocsBuild;
    if (stages.stage === "client") {
      clientResult = await build$1(await resolveViteConfig(false));
      stages.saveClient(clientResult, pageToHashMap);
      clientResult = null;
    } else if (stages.stage === "server") {
      Object.assign(pageToHashMap, stages.readClientHashes());
      serverResult = await build$1(await resolveViteConfig(true));
    }
  });`,
  );

  source = replaceOnce(
    source,
    `    const { clientResult, serverResult, pageToHashMap } = await bundle(
      siteConfig,
      buildOptions
    );
    if (process.env.BUNDLE_ONLY) {
      return;
    }`,
    `    const stages = globalThis.sieblyDocsBuild;
    if (siteConfig.mpa) throw new Error("Separate-stage builds do not support VitePress MPA mode.");
    const { clientResult, serverResult, pageToHashMap } = stages.stage === "render"
      ? stages.restore()
      : await bundle(siteConfig, buildOptions);
    if (stages.stage === "client") return;
    if (stages.stage === "server") {
      stages.saveRenderHashes(pageToHashMap);
      return;
    }`,
  );

  source = replaceOnce(
    source,
    'if (!process.env.DEBUG) await rimraf(siteConfig.tempDir);',
    'if (!process.env.DEBUG && globalThis.sieblyDocsBuild.stage === "render") await rimraf(siteConfig.tempDir);',
  );

  source = replaceOnce(
    source,
    "serverResult = await build$1(await resolveViteConfig(true));",
    "serverResult = await build$1(stages.serverOptions(config, await resolveViteConfig(true), sanitizeFileName));",
  );

  source = replaceOnce(
    source,
    "  const context = await render(routePath);",
    "    const batchFile = sanitizeFileName(page.replace(/\\//g, \"_\")) + \".js\";\n  ({ render, config } = await globalThis.sieblyDocsBuild.rendererFor(batchFile, render, config));\n  const context = await render(routePath);",
  );

  writeFileSync(process.env.DOCS_VITEPRESS_STATE + '/patched-' + process.env.DOCS_VITEPRESS_STAGE, '1');
  return { ...result, source };
}

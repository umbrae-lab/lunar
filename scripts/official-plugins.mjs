import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

// The SDK and CLI sources are loaded on demand, so `plan` runs before dependencies are installed.
const SDK = new URL('../packages/plugin-sdk/src/', import.meta.url);
const CLI = new URL('../packages/plugin-cli/src/', import.meta.url);

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inActions = process.env.GITHUB_ACTIONS === 'true';

function warn(message) {
  console.log(inActions ? `::warning::${message}` : `warning: ${message}`);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  else process.stdout.write(text);
}

function fail(problems) {
  throw new Error(problems.join('\n'));
}

/** Reads plugins/<name>; both version fields must match because the package name uses the manifest version. */
export function planPlugins(names, root = '.') {
  const problems = [];
  const plugins = [];
  for (const name of names) {
    const directory = join(root, 'plugins', name);
    if (!existsSync(join(directory, 'manifest.json')) || !existsSync(join(directory, 'package.json'))) {
      problems.push(`plugins/${name} is missing. Merge its pull request into this branch first.`);
      continue;
    }
    const { id, version } = readJson(join(directory, 'manifest.json'));
    const packageVersion = readJson(join(directory, 'package.json')).version;
    if (version !== packageVersion) {
      problems.push(`plugins/${name}: manifest.json is ${version} but package.json is ${packageVersion}; set both.`);
    }
    if (plugins.some((plugin) => plugin.id === id)) problems.push(`plugins/${name}: ${id} is listed twice.`);
    plugins.push({ name, id, version, asset: `${id}-${version}.lunar-plugin` });
  }
  if (problems.length > 0) fail(problems);
  return plugins;
}

/** Loads the deployed market: `config/index.json` must carry a valid signature from the key in `config/config.json`. */
export async function loadMarket(indexFile, configFile) {
  const { marketConfigSchema, marketIndexSchema } = await import(new URL('manifest.ts', SDK).href);
  const { parsePackageSignature, verifyPackageSignature } = await import(new URL('package-format.ts', SDK).href);
  const { verifyEd25519 } = await import(new URL('sign.ts', CLI).href);
  const config = marketConfigSchema.parse(readJson(configFile));
  const index = readJson(indexFile);
  const signature = parsePackageSignature(JSON.stringify(index.signature));
  if (
    typeof index.payload !== 'string' ||
    !signature ||
    (await verifyPackageSignature(
      new TextEncoder().encode(index.payload),
      signature,
      config.publicKey,
      sha256,
      verifyEd25519,
    ))
  )
    throw new Error(`${indexFile} is not signed by the market key in ${configFile}.`);
  return { config, payload: index.payload, plugins: marketIndexSchema.parse(JSON.parse(index.payload)).plugins };
}

/**
 * Compares a package with the market entry of the same plugin. `sha256` is unknown for unsigned
 * dry-run packages, so an unchanged version can only be flagged there.
 */
export async function classify(plugin, listed) {
  if (!listed) return { status: 'new' };
  const { compareVersions } = await import(new URL('manifest.ts', SDK).href);
  const label = `${plugin.id} ${plugin.version}`;
  if (plugin.publisherKey && plugin.publisherKey.x !== listed.publisherKey.x) {
    return { problem: `${label}: the market lists ${plugin.id} under another author key. Updates must use that key.` };
  }
  const order = compareVersions(plugin.version, listed.version);
  if (order < 0) return { problem: `${label} is older than ${listed.version} in the market.` };
  if (order > 0) return { status: `update from ${listed.version}` };
  if (plugin.sha256 === undefined) return { status: 'same version as the market', sameVersion: true };
  if (plugin.sha256 === listed.sha256) return { status: 'unchanged', unchanged: true };
  return {
    problem: `${label} is already in the market with another package. Raise the version in manifest.json and package.json.`,
  };
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;

function table(rows) {
  return [
    '| Plugin | Version | Market | Size | SHA-256 |',
    '| --- | --- | --- | ---: | --- |',
    ...rows.map((row) => `| \`${row.id}\` | ${row.version} | ${row.status} | ${kib(row.size)} | \`${row.sha256}\` |`),
    '',
  ].join('\n');
}

/** Fails when the repository copy of the index no longer matches the deployed one. */
async function compareLive(configUrl, payload) {
  const request = async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return { url: response.url || url, body: await response.json() };
  };
  const config = await request(configUrl);
  const index = await request(new URL(config.body.indexUrl, config.url).href);
  if (index.body.payload !== payload) {
    return `config/index.json differs from the deployed index at ${index.url}. Bring config/ in line with the site first.`;
  }
}

/** Summarizes the unsigned dry-run packages against the deployed market. */
async function report({ packages, live, strict, names }) {
  const plugins = planPlugins(names);
  const market = await loadMarket('config/index.json', 'config/config.json');
  const rows = [];
  for (const plugin of plugins) {
    const bytes = readFileSync(join(packages, plugin.asset));
    const result = await classify(
      plugin,
      market.plugins.find((entry) => entry.id === plugin.id),
    );
    if (result.problem) fail([result.problem]);
    if (result.sameVersion) {
      warn(`${plugin.id} ${plugin.version} is already in the market. Publishing fails if its package changed.`);
    }
    rows.push({ ...plugin, status: result.status, size: bytes.byteLength, sha256: sha256(bytes) });
  }
  let liveProblem;
  if (live) {
    try {
      liveProblem = await compareLive(live, market.payload);
    } catch (error) {
      liveProblem = `Unable to read the deployed market: ${error.message}`;
    }
  }
  if (liveProblem && strict) fail([liveProblem]);
  if (liveProblem) warn(liveProblem);
  summary(
    `### Unsigned packages\n\nThe market holds ${market.plugins.length} plugins. ` +
      `Unsigned packages install only in developer mode.\n\n${table(rows)}\n`,
  );
}

/** Checks that the secrets are distinct Ed25519 keys and the market key matches config/config.json. */
async function checkKeys(authorFile, marketFile) {
  const { loadSigningKey } = await import(new URL('sign.ts', CLI).href);
  const author = await loadSigningKey(authorFile);
  const market = await loadSigningKey(marketFile);
  const published = readJson('config/config.json').publicKey;
  if (author.keyId === market.keyId) fail(['Use separate keys for the author and the market.']);
  if (market.publicJwk.x !== published.x) {
    fail(['LUNAR_MARKET_SIGNING_KEY does not match publicKey in config/config.json.']);
  }
  summary(`### Signing keys\n\n- Author: \`${author.keyId}\`\n- Market: \`${market.keyId}\`\n\n`);
}

/**
 * Merges the signed entries into the deployed market by plugin id, keeping every other entry.
 * Unchanged plugins keep their existing entry, so only new and updated packages are released.
 */
async function merge({ packages, entries, out, release, notes, names }) {
  const plugins = planPlugins(names);
  const market = await loadMarket('config/index.json', 'config/config.json');
  const merged = new Map(market.plugins.map((entry) => [entry.id, entry]));
  const rows = [];
  const released = [];
  const problems = [];
  for (const plugin of plugins) {
    const entry = readJson(join(entries, `${plugin.id}.json`));
    const result = await classify(entry, merged.get(plugin.id));
    if (result.problem) {
      problems.push(result.problem);
      continue;
    }
    rows.push({ ...plugin, status: result.status, size: entry.size, sha256: entry.sha256 });
    if (result.unchanged) continue;
    merged.set(plugin.id, entry);
    released.push({ ...plugin, sha256: entry.sha256 });
  }
  if (problems.length > 0) fail(problems);

  mkdirSync(out, { recursive: true });
  for (const [id, entry] of merged) writeFileSync(join(out, `${id}.json`), `${JSON.stringify(entry, null, 2)}\n`);
  mkdirSync(release, { recursive: true });
  for (const plugin of released) copyFileSync(join(packages, plugin.asset), join(release, plugin.asset));
  if (released.length > 0) {
    writeFileSync(join(release, 'SHA256SUMS.txt'), released.map((item) => `${item.sha256}  ${item.asset}\n`).join(''));
  }
  const commit = process.env.GITHUB_SHA ?? 'the current commit';
  writeFileSync(
    notes,
    `Signed official Lunar plugins built from ${commit}.\n\n` +
      released.map((item) => `- \`${item.id}\` ${item.version} · SHA-256 \`${item.sha256}\``).join('\n') +
      '\n',
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${released.length > 0}\n`);
  summary(
    `### Signed packages\n\n${table(rows)}\n` +
      (released.length > 0
        ? `The market index has ${merged.size} plugins. After the Release is public, replace \`config/index.json\` with \`market/index.json\` from this artifact.\n`
        : 'Every official plugin matches the market. There is nothing to release.\n'),
  );
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      packages: { type: 'string' },
      entries: { type: 'string' },
      out: { type: 'string' },
      release: { type: 'string' },
      notes: { type: 'string' },
      live: { type: 'string' },
      strict: { type: 'boolean', default: false },
    },
  });
  if (command === 'plan') {
    for (const plugin of planPlugins(positionals)) {
      console.log([plugin.name, plugin.id, plugin.version, plugin.asset].join('\t'));
    }
    return;
  }
  if (command === 'report' && values.packages) {
    await report({ ...values, packages: resolve(values.packages), names: positionals });
    return;
  }
  if (command === 'keys' && positionals.length === 2) {
    await checkKeys(positionals[0], positionals[1]);
    return;
  }
  if (command === 'merge' && values.packages && values.entries && values.out && values.release && values.notes) {
    await merge({ ...values, names: positionals });
    return;
  }
  throw new Error(
    'Usage: official-plugins.mjs plan <name...>\n' +
      '  | report --packages <dir> [--live <config-url>] [--strict] <name...>\n' +
      '  | keys <author.pem> <market.pem>\n' +
      '  | merge --packages <dir> --entries <dir> --out <dir> --release <dir> --notes <file> <name...>',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(inActions ? error.message.replace(/^/gm, '::error::') : error.message);
    process.exitCode = 1;
  });
}

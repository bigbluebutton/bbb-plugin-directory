// Reads: plugins/<id>/ and the plugin repository at the commit of a history.json entry. Writes: --out <dir> with the build output, the manifest and contract.json.
// `--plan` only prints, as JSON, the { plugin, version } of history.json entries with no contract.json at PUBLIC_BASE_URL yet. Holds no credential.
// Fails: tag not on the commit, plugin build error, or a manifest that breaks the directory contract.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import { assertValidRange } from './semver.js';

const { values: args } = parseArgs({ options: { plan: { type: 'boolean' }, plugin: { type: 'string' }, version: { type: 'string' }, out: { type: 'string' }, work: { type: 'string', default: 'work' } } });
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

if (args.plan) {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  if (!base) throw new Error('PUBLIC_BASE_URL is required');
  const missing = [];
  for (const id of readdirSync('plugins').filter((id) => existsSync(`plugins/${id}/history.json`)).sort()) {
    for (const { version } of readJson(`plugins/${id}/history.json`).releases) {
      const { status } = await fetch(`${base}/${id}/${version}/contract.json`, { method: 'HEAD', cache: 'no-store' });
      // A bucket that does not list its keys answers 403 for a missing one.
      if (status === 403 || status === 404) missing.push({ plugin: id, version });
      else if (status !== 200) throw new Error(`${id} ${version}: contract.json answered HTTP ${status}`);
    }
  }
  console.log(JSON.stringify(missing));
  process.exit(0);
}

if (!args.plugin || !args.version || !args.out) throw new Error('--plugin <id> --version <version> --out <dir> (or --plan) are required');
const run = (cmd, list) => { console.log(`$ ${cmd} ${list.join(' ')}`); execFileSync(cmd, list, { stdio: 'inherit' }); };
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const id = args.plugin;
const plugin = readJson(`plugins/${id}/plugin.json`);
const release = readJson(`plugins/${id}/history.json`).releases.find((entry) => entry.version === args.version);
if (!release) throw new Error(`plugins/${id}/history.json has no entry for version ${args.version}`);
const entry = `plugins/${id}/history.json entry ${release.version}`;
const tagGone = 'if the tag was removed or moved on purpose, delete this entry from history.json';
// Same lookup as bot.js (kept in both: no shared module besides semver.js).
const names = [`v${release.version}`, release.version];
const refs = Object.fromEntries(execFileSync('git', ['ls-remote', '--tags', plugin.repository, ...names.flatMap((t) => [`refs/tags/${t}`, `refs/tags/${t}^{}`])], { encoding: 'utf8' })
  .trim().split('\n').filter(Boolean).map((line) => line.split(/\s+/).reverse()));
const tagName = names.find((t) => refs[`refs/tags/${t}`]);
const tag = tagName && { name: tagName, commit: refs[`refs/tags/${tagName}^{}`] ?? refs[`refs/tags/${tagName}`] };
if (!tag) throw new Error(`${plugin.repository} has no tag v${release.version} or ${release.version} (${entry}): ${tagGone}`);
if (tag.commit !== release.commit) throw new Error(`tag ${tag.name} points to ${tag.commit}, not to ${release.commit} (${entry}): ${tagGone}`);

// Never the tag (it can move): exactly the commit.
const src = resolve(args.work, 'source');
rmSync(src, { recursive: true, force: true });
mkdirSync(src, { recursive: true });
run('git', ['init', '--quiet', src]);
run('git', ['-C', src, 'fetch', '--quiet', '--depth', '1', plugin.repository, release.commit]);
run('git', ['-C', src, 'checkout', '--quiet', '--detach', release.commit]);
const pkg = readJson(join(src, 'package.json'));
if (!existsSync(join(src, 'package-lock.json')) || !pkg.scripts?.['build-bundle']) throw new Error('The plugin needs package-lock.json and a "build-bundle" script');

// The plugin's own code only runs in a throwaway container: no credential, no capability, no network for the build.
const { uid, gid } = userInfo();
const container = (network) => ['run', '--rm', '--user', `${uid}:${gid}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--network', network, '--env', 'HOME=/tmp/home', '--env', 'npm_config_cache=/tmp/home/.npm', '--env', 'CI=true',
  '--volume', `${src}:/src`, '--workdir', '/src', 'node:24'];
run('docker', [...container('bridge'), 'npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']);
run('docker', [...container('none'), 'npm', 'run', 'build-bundle']);

const dist = join(src, 'dist');
const manifest = readJson(join(dist, 'manifest.json'));
const errors = [];
const relativeError = (field, value) => {
  if (typeof value !== 'string' || !value) return `${field} is missing`;
  if (/^[a-z][a-z0-9+.-]*:|^\/|^\.\./i.test(posix.normalize(value))) return `${field} must be a path relative to the manifest, inside the plugin folder (${value})`;
  return existsSync(join(dist, value.split('?')[0])) ? null : `${field} ${value} is not in the build output`;
};
if (manifest.name !== plugin.name) errors.push(`manifest name is ${manifest.name}, plugin.json says ${plugin.name}`);
if (manifest.version !== release.version) errors.push(`manifest version is ${manifest.version ?? 'missing'}, history.json asks for ${release.version}`);
if (manifest.javascriptEntrypointIntegrity !== undefined) errors.push('remove javascriptEntrypointIntegrity: the browser cannot check it on a bundle from another origin yet');
try { assertValidRange(manifest.requiredSdkVersion); } catch { errors.push(`requiredSdkVersion ${JSON.stringify(manifest.requiredSdkVersion)} is not a range the server accepts`); }
for (const error of [relativeError('javascriptEntrypointUrl', manifest.javascriptEntrypointUrl),
  manifest.localesBaseUrl === undefined ? null : relativeError('localesBaseUrl', manifest.localesBaseUrl)]) if (error) errors.push(error);
if (errors.length) throw new Error(`The plugin does not meet the directory contract:\n  ${errors.join('\n  ')}`);

const out = resolve(args.out);
rmSync(out, { recursive: true, force: true });
cpSync(dist, out, { recursive: true });
rmSync(join(out, 'contract.json'), { force: true });
const files = {};
const walk = (dir) => readdirSync(dir).forEach((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) walk(path);
  else files[relative(out, path).split(sep).join('/')] = sha256(readFileSync(path));
});
walk(out);
const bundle = posix.normalize(manifest.javascriptEntrypointUrl.split('?')[0]);
const runUrl = process.env.GITHUB_RUN_ID && `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const contract = {
  schemaVersion: 1, plugin: id, name: plugin.name, version: release.version, repository: plugin.repository, commit: release.commit, tag: tag.name,
  requiredSdkVersion: manifest.requiredSdkVersion, manifest: 'manifest.json', manifestSha256: files['manifest.json'], bundle, bundleSha256: files[bundle], files,
  build: { nodeImage: 'node:24', directoryCommit: process.env.GITHUB_SHA ?? null, workflowRunUrl: runUrl || null, builtAt: new Date().toISOString() },
};
writeFileSync(join(out, 'contract.json'), `${JSON.stringify(contract, null, 2)}\n`);
console.log(`Built ${id} ${release.version}: manifest sha256 ${contract.manifestSha256}, bundle sha256 ${contract.bundleSha256}`);

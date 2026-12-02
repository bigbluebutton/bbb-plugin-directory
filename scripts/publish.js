// Reads: built folders under --dir (one per plugin, from build.js), plugins/*, the bucket and the BigBlueButton tags. Writes: version folders, stable routes and catalog.json to the bucket, plus --catalog locally.
// Idempotent: a version whose contract.json exists is skipped; routes and catalog are recomputed from the bucket on every run.
// Fails: incomplete version folder, unreadable BBB tags (before any write), or files served with another sha256.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { compareVersions, parseVersion, satisfies, sdkLineOf } from './semver.js';

/** SDK line of a ^/~ range ("^1.0.0-beta.2" -> "1", "~0.0.92" -> "0.0"); null for any other form, which gets no stable route. */
export function stableLine(range) {
  const match = /^[\^~]\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(range).trim());
  return match ? sdkLineOf(match[1]) : null;
}

async function main() {
  const { values: args } = parseArgs({ options: { dir: { type: 'string', default: 'out' }, catalog: { type: 'string', default: 'out/catalog.json' } } });
  const env = process.env;
  const base = env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const prefix = env.S3_PREFIX ? `${env.S3_PREFIX.replace(/^\/+|\/+$/g, '')}/` : '';
  const s3 = (path) => `s3://${env.S3_BUCKET}/${prefix}${path}`;
  const awsEnv = { ...env, AWS_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION: env.S3_REGION || 'us-east-1',
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' };
  if (env.S3_FORCE_PATH_STYLE === 'true') {
    awsEnv.AWS_CONFIG_FILE = join(mkdtempSync(join(tmpdir(), 'aws-')), 'config');
    writeFileSync(awsEnv.AWS_CONFIG_FILE, '[default]\ns3 =\n  addressing_style = path\n');
  }
  const aws = (...list) => execFileSync('aws', [...list, '--endpoint-url', env.S3_ENDPOINT, ...(list[0] === 's3' ? ['--only-show-errors'] : [])], { env: awsEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (cache, ...list) => aws('s3', 'cp', ...list, '--cache-control', cache, ...(env.S3_OBJECT_ACL ? ['--acl', env.S3_OBJECT_ACL] : []));
  const IMMUTABLE = 'public, max-age=31536000, immutable';
  const SHORT = 'public, max-age=300';
  const getJson = (path) => {
    try {
      return JSON.parse(aws('s3', 'cp', s3(path), '-'));
    } catch (error) {
      if (/\b404\b|Not Found|NoSuchKey/.test(String(error.stderr))) return null;
      throw error;
    }
  };
  const list = (path, delimiter) => {
    const [bucket, ...rest] = s3(path).slice(5).split('/');
    const out = JSON.parse(aws('s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', rest.join('/'), ...(delimiter ? ['--delimiter', '/'] : []), '--output', 'json') || '{}');
    return delimiter ? (out.CommonPrefixes ?? []).map((p) => p.Prefix.slice(prefix.length + path.length, -1)) : (out.Contents ?? []).map((o) => o.Key.slice(prefix.length));
  };
  const summary = [];
  const failures = [];
  const toVerify = [];

  // 1. Newest SDK of each BBB line, from the tags (newest stable tag of the line, else its newest pre-release). Before any write.
  const tags = execFileSync('git', ['ls-remote', '--tags', '--refs', 'https://github.com/bigbluebutton/bigbluebutton.git', 'v*'], { encoding: 'utf8' })
    .split('\n').map((line) => /refs\/tags\/v((\d+)\.(\d+)\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(line)).filter((m) => m && Number(m[2]) >= 3);
  const newestSdk = {};
  for (const line of [...new Set(tags.map((m) => `${m[2]}.${m[3]}`))]) {
    const versions = tags.filter((m) => `${m[2]}.${m[3]}` === line).map((m) => m[1]).sort(compareVersions);
    const tag = versions.filter((v) => !parseVersion(v).preRelease.length).at(-1) ?? versions.at(-1);
    const res = await fetch(`https://raw.githubusercontent.com/bigbluebutton/bigbluebutton/v${tag}/bigbluebutton-web/grails-app/conf/bigbluebutton.properties`);
    if (!res.ok) throw new Error(`v${tag}: bigbluebutton.properties answered HTTP ${res.status}`);
    const sdk = /^html5PluginSdkVersion=(\S+)/m.exec(await res.text())?.[1];
    if (sdk) newestSdk[line] = sdk;
    else summary.push(`- BBB ${line} (v${tag}) declares no html5PluginSdkVersion: no bbb/${line}/ route`);
  }
  console.log(`Newest SDK per BBB line: ${JSON.stringify(newestSdk)}`);

  // 2. Version folders: skip what is published (contract.json exists), refuse an interrupted upload, upload the rest with contract.json last.
  for (const name of existsSync(args.dir) ? readdirSync(args.dir) : []) {
    const dir = join(args.dir, name);
    if (!existsSync(join(dir, 'contract.json'))) continue;
    const contract = JSON.parse(readFileSync(join(dir, 'contract.json'), 'utf8'));
    const folder = `${contract.plugin}/${contract.version}/`;
    if (getJson(`${folder}contract.json`)) { summary.push(`- \`${folder}\` already published, skipped`); continue; }
    if (list(folder).length) { failures.push(`upload incompleto em ${folder}: apague a pasta e rode de novo (incomplete upload in ${folder}: delete the folder and run again)`); continue; }
    put(IMMUTABLE, dir, s3(folder), '--recursive', '--exclude', 'contract.json');
    put(IMMUTABLE, join(dir, 'contract.json'), s3(`${folder}contract.json`));
    summary.push(`- published \`${folder}\` (manifest sha256 \`${contract.manifestSha256}\`)`);
    if (!stableLine(contract.requiredSdkVersion)) summary.push(`- notice: ${folder} declares requiredSdkVersion \`${contract.requiredSdkVersion}\`; only ^ and ~ ranges get stable routes`);
    toVerify.push([folder, contract]);
  }

  // 3. Stable routes, recomputed from the bucket for every plugin. They only move forward; manifest.json is written last, leftovers removed at the end.
  const plugins = [];
  for (const id of readdirSync('plugins').sort()) {
    const contracts = list(`${id}/`, true).map((v) => getJson(`${id}/${v}/contract.json`)).filter(Boolean).sort((a, b) => compareVersions(b.version, a.version));
    const eligible = contracts.filter((c) => !parseVersion(c.version).preRelease.length && stableLine(c.requiredSdkVersion));
    const targets = {};
    for (const c of [...eligible].reverse()) {
      targets[`sdk/${stableLine(c.requiredSdkVersion)}/${id}/`] = c;
      for (const [line, sdk] of Object.entries(newestSdk)) if (satisfies(sdk, c.requiredSdkVersion)) targets[`bbb/${line}/${id}/`] = c;
    }
    for (const [route, c] of Object.entries(targets)) {
      const current = getJson(`${route}contract.json`);
      if (current && compareVersions(c.version, current.version) <= 0) continue;
      const from = `${id}/${c.version}/`;
      // Through a local copy, so every file gets its content type again. contract.json goes after the manifest:
      // it is what "only forward" reads, so an interrupted copy is redone on the next run.
      const local = mkdtempSync(join(tmpdir(), 'route-'));
      aws('s3', 'cp', s3(from), local, '--recursive');
      put(SHORT, local, s3(route), '--recursive', '--exclude', 'manifest.json', '--exclude', 'contract.json');
      for (const file of ['manifest.json', 'contract.json']) put(SHORT, join(local, file), s3(`${route}${file}`));
      for (const key of list(route)) if (!(key.slice(route.length) in c.files) && key !== `${route}contract.json`) aws('s3', 'rm', s3(key));
      summary.push(`- \`${route}\`: ${current?.version ?? 'new'} -> ${c.version}`);
      toVerify.push([route, c]);
    }
    const routes = (kind) => list(`${kind}/`, true).map((key) => [key, getJson(`${kind}/${key}/${id}/contract.json`)]).filter(([, c]) => c)
      .map(([key, c]) => ({ [kind]: key, version: c.version, manifestUrl: `${base}/${kind}/${key}/${id}/manifest.json` }));
    const plugin = JSON.parse(readFileSync(`plugins/${id}/plugin.json`, 'utf8'));
    plugins.push({
      id, name: plugin.name, repository: plugin.repository, description: plugin.description, status: plugin.status,
      maintainers: JSON.parse(readFileSync(`plugins/${id}/maintainers.json`, 'utf8')).maintainers,
      versions: contracts.map((c) => ({ version: c.version, commit: c.commit, tag: c.tag, requiredSdkVersion: c.requiredSdkVersion,
        manifestUrl: `${base}/${id}/${c.version}/manifest.json`, contractUrl: `${base}/${id}/${c.version}/contract.json`, manifestSha256: c.manifestSha256, bundleSha256: c.bundleSha256 })),
      perBbbVersion: routes('bbb'), perSdkLine: routes('sdk'),
    });
  }

  // 4. catalog.json, from the contracts actually in the bucket.
  mkdirSync(dirname(args.catalog), { recursive: true });
  writeFileSync(args.catalog, `${JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), baseUrl: base, plugins }, null, 2)}\n`);
  put(SHORT, args.catalog, s3('catalog.json'), '--content-type', 'application/json');

  // 5. What a server downloads: manifest and bundle over the public URL, compared with the contract.
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
  for (const [folder, c] of toVerify) {
    for (const [file, expected] of [['manifest.json', c.manifestSha256], [c.bundle, c.bundleSha256]]) {
      const res = await fetch(`${base}/${folder}${file}?v=${c.version}-${Date.now()}`, { cache: 'no-store' });
      const got = res.ok ? sha256(Buffer.from(await res.arrayBuffer())) : `HTTP ${res.status}`;
      if (got !== expected) failures.push(`${base}/${folder}${file}: ${got}, expected sha256 ${expected}`);
    }
  }
  const report = [...summary, ...failures.map((f) => `- **failed**: ${f}`)].join('\n');
  console.log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Publish\n${report}\n`);
  if (failures.length) process.exit(1);
}

if (process.argv[1]?.endsWith('publish.js')) await main();

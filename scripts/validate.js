// Reads: plugins/*/plugin.json, maintainers.json, release.json and history.json. Writes: nothing.
// Runs in CI on every PR and push; the deploy bot repeats the release.json and history.json checks on deploy PRs.
// Fails: with one line per problem found, exit code 1.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isValidVersion } from './semver.js';

const errors = [];
const read = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    errors.push(`${path}: ${existsSync(path) ? `not valid JSON (${error.message})` : 'missing'}`);
    return null;
  }
};
for (const id of readdirSync('plugins', { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
  const dir = `plugins/${id}`;
  const plugin = read(`${dir}/plugin.json`);
  const maintainers = read(`${dir}/maintainers.json`);
  if (plugin) {
    for (const field of ['name', 'repository', 'description', 'status']) if (typeof plugin[field] !== 'string' || !plugin[field]) errors.push(`${dir}/plugin.json: ${field} is missing`);
    if (!['production', 'discontinued', 'archived'].includes(plugin.status)) errors.push(`${dir}/plugin.json: status must be production, discontinued or archived`);
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(plugin.repository ?? '') || plugin.repository.split('/').pop() !== id) errors.push(`${dir}: the folder must be named after the repository (${plugin.repository})`);
  }
  if (maintainers && !(Array.isArray(maintainers.maintainers) && maintainers.maintainers.length && maintainers.maintainers.every((m) => typeof m === 'string' && m))) errors.push(`${dir}/maintainers.json: maintainers must be a non-empty list of GitHub logins`);
  if (existsSync(`${dir}/release.json`) !== existsSync(`${dir}/history.json`)) errors.push(`${dir}: release.json and history.json go together (one is missing)`);
  if (existsSync(`${dir}/release.json`)) {
    const release = read(`${dir}/release.json`);
    if (release && !isValidVersion(release.version)) errors.push(`${dir}/release.json: version ${JSON.stringify(release.version)} is not a semver version`);
    if (release && !/^[0-9a-f]{40}$/.test(release.commit ?? '')) errors.push(`${dir}/release.json: commit must be 40 lowercase hex characters`);
    const errorsBefore = errors.length;
    const history = existsSync(`${dir}/history.json`) ? read(`${dir}/history.json`) : null;
    // Parsed: the file exists and read() added no error (null, false, 0 and "" are parsed values too).
    const parsed = existsSync(`${dir}/history.json`) && errors.length === errorsBefore;
    const releases = history?.releases;
    if (parsed && !(Array.isArray(releases) && releases.length)) errors.push(`${dir}/history.json: must be { "releases": [ { version, commit }, ... ] } with at least one entry`);
    else if (parsed) {
      releases.forEach((entry, i) => {
        if (!isValidVersion(entry?.version)) errors.push(`${dir}/history.json: entry ${i + 1}: version ${JSON.stringify(entry?.version)} is not a semver version`);
        if (!/^[0-9a-f]{40}$/.test(entry?.commit ?? '')) errors.push(`${dir}/history.json: entry ${i + 1}: commit must be 40 lowercase hex characters`);
      });
      const versions = releases.map((entry) => entry?.version);
      for (const version of new Set(versions.filter((v, i) => versions.indexOf(v) !== i))) errors.push(`${dir}/history.json: version ${JSON.stringify(version)} appears more than once`);
      const last = releases.at(-1);
      if (release && (last?.version !== release.version || last?.commit !== release.commit)) errors.push(`${dir}/history.json: the last entry must be the same { version, commit } as release.json`);
    }
  }
}
for (const error of errors) console.error(error);
if (errors.length) process.exit(1);
console.log('The plugin folders are valid');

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
    return undefined; // Not null: null is a value a file can hold, undefined always means "already reported".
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
  if (existsSync(`${dir}/release.json`) || existsSync(`${dir}/history.json`)) {
    const release = read(`${dir}/release.json`);
    const history = read(`${dir}/history.json`);
    const releases = Array.isArray(history?.releases) ? history.releases : [];
    if (release !== undefined && history !== undefined && JSON.stringify(releases.at(-1)) !== JSON.stringify(release)) errors.push(`${dir}: release.json and the last entry of history.json ({ "releases": [ { version, commit }, ... ] }) must be the same object (same keys, same order)`);
    for (const [i, entry] of releases.entries()) if (!isValidVersion(entry?.version) || typeof entry.commit !== 'string' || !/^[0-9a-f]{40}$/.test(entry.commit)) errors.push(`${dir}/history.json: entry ${i + 1} must have a semver version and a commit of 40 lowercase hex characters, not ${JSON.stringify(entry)}`);
    for (const [i, entry] of releases.entries()) if (releases.findIndex((other) => other?.version === entry?.version) !== i) errors.push(`${dir}/history.json: entry ${i + 1}: version ${JSON.stringify(entry?.version)} appears more than once`);
  }
}
for (const error of errors) console.error(error);
if (errors.length) process.exit(1);
console.log('The plugin folders are valid');

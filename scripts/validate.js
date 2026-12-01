// Reads: plugins/*/plugin.json, maintainers.json and release.json. Writes: nothing.
// Runs in CI on every PR and push; the deploy bot repeats the release.json checks on deploy PRs.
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
  if (existsSync(`${dir}/release.json`)) {
    const release = read(`${dir}/release.json`);
    if (release && !isValidVersion(release.version)) errors.push(`${dir}/release.json: version ${JSON.stringify(release.version)} is not a semver version`);
    if (release && !/^[0-9a-f]{40}$/.test(release.commit ?? '')) errors.push(`${dir}/release.json: commit must be 40 lowercase hex characters`);
  }
}
for (const error of errors) console.error(error);
if (errors.length) process.exit(1);
console.log('The plugin folders are valid');

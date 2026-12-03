// Reads: nothing (tables of cases). Writes: nothing. Fails: when a rule of decide() changes behaviour.
// decide() is the only place where something reaches main without a human. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './bot.js';

const COMMIT = 'a'.repeat(40);
const PREVIOUS = { version: '1.1.0', commit: 'b'.repeat(40) };
const ok = () => ({
  title: 'deploy: bbb-plugin-x 1.2.0',
  files: [{ filename: 'plugins/bbb-plugin-x/history.json', status: 'modified' }, { filename: 'plugins/bbb-plugin-x/release.json', status: 'modified' }],
  author: 'Alice',
  base: {
    plugin: { status: 'production', repository: 'https://github.com/o/bbb-plugin-x' },
    maintainers: { maintainers: ['alice'] },
    history: { releases: [PREVIOUS] },
  },
  head: { version: '1.2.0', commit: COMMIT },
  headHistory: { releases: [PREVIOUS, { version: '1.2.0', commit: COMMIT }] },
  verifyBuild: 'success',
});
const tagAt = (commit) => ({ name: 'v1.2.0', commit });
const release = (status = 'modified') => ({ filename: 'plugins/bbb-plugin-x/release.json', status });
const history = (status = 'modified', id = 'x') => ({ filename: `plugins/bbb-plugin-${id}/history.json`, status });

const cases = [
  ['happy path', {}, tagAt(COMMIT), 'merge', null],
  ['first history of the plugin', { files: [history('added'), release('added')], base: { ...ok().base, history: null }, headHistory: { releases: [{ version: '1.2.0', commit: COMMIT }] } }, tagAt(COMMIT), 'merge', null],
  ['title without deploy:', { title: 'Update x' }, tagAt(COMMIT), 'refuse', 'title'],
  ['release.json only', { files: [release()] }, tagAt(COMMIT), 'refuse', 'exactly two files'],
  ['extra file', { files: [...ok().files, { filename: 'README.md', status: 'modified' }] }, tagAt(COMMIT), 'refuse', 'exactly two files'],
  ['another file instead of history.json', { files: [{ filename: 'README.md', status: 'modified' }, release()] }, tagAt(COMMIT), 'refuse', 'history.json'],
  ['history.json of another plugin', { files: [history('modified', 'y'), release()] }, tagAt(COMMIT), 'refuse', 'same plugin'],
  ['maintainers.json', { files: [{ filename: 'plugins/bbb-plugin-x/maintainers.json', status: 'modified' }, release()] }, tagAt(COMMIT), 'refuse', 'maintainers.json'],
  ['another path', { files: [{ filename: 'plugins/x/history.json', status: 'modified' }, { filename: 'plugins/x/release.json', status: 'modified' }] }, tagAt(COMMIT), 'refuse', 'plugins/bbb-plugin-<id>/release.json'],
  ['removed release.json', { files: [history(), release('removed')] }, tagAt(COMMIT), 'refuse', 'removed'],
  ['removed history.json', { files: [history('removed'), release()] }, tagAt(COMMIT), 'refuse', 'removed'],
  ['plugin not in the directory', { base: { plugin: null } }, tagAt(COMMIT), 'refuse', 'not in the directory'],
  ['plugin not production', { base: { ...ok().base, plugin: { status: 'archived' } } }, tagAt(COMMIT), 'refuse', 'production'],
  ['invalid JSON', { head: new Error('Unexpected token') }, tagAt(COMMIT), 'refuse', 'not valid JSON'],
  ['malformed version', { head: { version: '1.2', commit: COMMIT } }, 'never', 'refuse', 'not a semver version'],
  ['version with v prefix', { head: { version: 'v1.2.0', commit: COMMIT } }, 'never', 'refuse', 'not a semver version'],
  ['malformed commit (39 chars)', { head: { version: '1.2.0', commit: 'a'.repeat(39) } }, 'never', 'refuse', '40 lowercase hex'],
  ['malformed commit (uppercase)', { head: { version: '1.2.0', commit: 'A'.repeat(40) } }, 'never', 'refuse', '40 lowercase hex'],
  ['invalid history JSON', { headHistory: new Error('Unexpected token') }, 'never', 'refuse', 'history.json is not valid JSON'],
  ['history is a bare list', { headHistory: [PREVIOUS, { version: '1.2.0', commit: COMMIT }] }, 'never', 'refuse', 'releases'],
  ['last history entry differs from release.json', { headHistory: { releases: [PREVIOUS, { version: '1.2.0', commit: 'c'.repeat(40) }] } }, 'never', 'refuse', 'last entry'],
  ['earlier history entry changed', { headHistory: { releases: [{ ...PREVIOUS, commit: 'd'.repeat(40) }, { version: '1.2.0', commit: COMMIT }] } }, 'never', 'refuse', 'already on main'],
  ['earlier history entry removed', { headHistory: { releases: [{ version: '1.2.0', commit: COMMIT }] } }, 'never', 'refuse', 'already on main'],
  ['version already in the history', { head: { version: '1.1.0', commit: COMMIT }, headHistory: { releases: [PREVIOUS, { version: '1.1.0', commit: COMMIT }] } }, 'never', 'refuse', 'already in history.json'],
  ['author not listed', { author: 'mallory' }, tagAt(COMMIT), 'refuse', 'not listed'],
  ['no tag', {}, null, 'refuse', 'no tag'],
  ['tag on another commit', {}, tagAt('c'.repeat(40)), 'refuse', 'points to'],
  ['verify-build failed', { verifyBuild: 'failure' }, tagAt(COMMIT), 'refuse', 'verify-build'],
  ['verify-build running', { verifyBuild: 'in_progress' }, tagAt(COMMIT), 'wait', null],
  ['verify-build not started', { verifyBuild: undefined }, tagAt(COMMIT), 'wait', null],
];

for (const [name, change, tag, action, reason] of cases) {
  test(`decide: ${name}`, () => {
    let lookups = 0;
    const facts = { ...ok(), ...change };
    const result = decide(facts, () => {
      lookups += 1;
      if (tag === 'never') throw new Error('the tag lookup must not run');
      return tag;
    });
    assert.equal(result.action, action, JSON.stringify(result.reasons));
    if (reason) assert.ok(result.reasons.some((r) => r.includes(reason)), JSON.stringify(result.reasons));
    if (tag === 'never') assert.equal(lookups, 0);
    if (action === 'merge') assert.equal(result.pluginId, 'bbb-plugin-x');
  });
}

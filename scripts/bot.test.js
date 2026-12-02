// Reads: nothing (tables of cases). Writes: nothing. Fails: when a rule of decide() changes behaviour.
// decide() is the only place where something reaches main without a human. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './bot.js';

const COMMIT = 'a'.repeat(40);
const ok = () => ({
  title: 'deploy: bbb-plugin-x 1.2.0',
  files: [{ filename: 'plugins/bbb-plugin-x/release.json', status: 'modified' }],
  author: 'Alice',
  base: {
    plugin: { status: 'production', repository: 'https://github.com/o/bbb-plugin-x' },
    release: { version: '1.1.0', commit: 'b'.repeat(40) },
    maintainers: { maintainers: ['alice'] },
  },
  head: { version: '1.2.0', commit: COMMIT },
  verifyBuild: 'success',
});
const tagAt = (commit) => ({ name: 'v1.2.0', commit });

const cases = [
  ['happy path', {}, tagAt(COMMIT), 'merge', null],
  ['title without deploy:', { title: 'Update x' }, tagAt(COMMIT), 'refuse', 'title'],
  ['two files', { files: [...ok().files, { filename: 'README.md', status: 'modified' }] }, tagAt(COMMIT), 'refuse', 'exactly one file'],
  ['maintainers.json', { files: [{ filename: 'plugins/bbb-plugin-x/maintainers.json', status: 'modified' }] }, tagAt(COMMIT), 'refuse', 'maintainers.json'],
  ['another path', { files: [{ filename: 'plugins/x/release.json', status: 'modified' }] }, tagAt(COMMIT), 'refuse', 'plugins/bbb-plugin-<id>/release.json'],
  ['removed release.json', { files: [{ filename: 'plugins/bbb-plugin-x/release.json', status: 'removed' }] }, tagAt(COMMIT), 'refuse', 'removed'],
  ['plugin not in the directory', { base: { plugin: null } }, tagAt(COMMIT), 'refuse', 'not in the directory'],
  ['plugin not production', { base: { ...ok().base, plugin: { status: 'archived' } } }, tagAt(COMMIT), 'refuse', 'production'],
  ['invalid JSON', { head: new Error('Unexpected token') }, tagAt(COMMIT), 'refuse', 'not valid JSON'],
  ['malformed version', { head: { version: '1.2', commit: COMMIT } }, 'never', 'refuse', 'not a semver version'],
  ['version with v prefix', { head: { version: 'v1.2.0', commit: COMMIT } }, 'never', 'refuse', 'not a semver version'],
  ['malformed commit (39 chars)', { head: { version: '1.2.0', commit: 'a'.repeat(39) } }, 'never', 'refuse', '40 lowercase hex'],
  ['malformed commit (uppercase)', { head: { version: '1.2.0', commit: 'A'.repeat(40) } }, 'never', 'refuse', '40 lowercase hex'],
  ['same version as main', { head: { version: '1.1.0', commit: COMMIT } }, tagAt(COMMIT), 'refuse', 'already the published'],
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

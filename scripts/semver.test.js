// Reads: nothing (tables of cases). Writes: nothing. Fails: when the server-parity rules or the route rules change.
// The full parity with the server was checked against 392 cases produced by its compiled SemverRange class.
// Run with `node --test scripts/`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertValidRange, compareVersions, satisfies, sdkLineOf } from './semver.js';
import { stableLine } from './publish.js';

test('satisfies() on the cases that decide stable routes', () => {
  for (const [version, range, expected] of [
    ['1.0.0-beta.3', '^1.0.0-beta.2', true], // pre-release of the same tuple, opted in
    ['1.0.0-beta.3', '^1.0.0-beta.5', false],
    ['1.0.0', '^1.0.0-beta.2', true],
    ['1.0.0-beta.3', '^1.0.0', false], // a pre-release never satisfies a range without one
    ['1.4.0', '^1.0.0-beta.2', true],
    ['2.0.0', '^1.0.0', false],
    ['0.0.105', '~0.0.92', true],
    ['0.1.2', '~0.0.92', false],
    ['0.0.93', '^0.0.92', false], // ^0.0.x is an exact version
    ['0.0.92', '^0.0.92', true],
    ['0.1.11', '^0.1.2', true],
    ['0.2.0', '^0.1.2', false],
  ]) assert.equal(satisfies(version, range), expected, `${version} ${range}`);
});

test('ranges the server cannot parse are refused', () => {
  assert.throws(() => assertValidRange('not a range'));
  assert.doesNotThrow(() => assertValidRange('>=1.0.0 <2.0.0 || 3.x'));
});

test('stable routes take the line from ^/~ ranges only', () => {
  assert.equal(stableLine('^1.0.0-beta.2'), '1');
  assert.equal(stableLine('~0.0.92'), '0.0');
  assert.equal(stableLine('^0.1.2'), '0.1');
  for (const range of ['1.0.0', '>=1.0.0', '^1.0.0 || ^2.0.0', '1.0.0 - 2.0.0', '^1.x']) assert.equal(stableLine(range), null, range);
});

test('stable routes only advance: versions compare like the server', () => {
  const sorted = ['1.0.0', '1.0.0-beta.10', '1.0.0-beta.2', '0.9.9', '1.0.0-alpha'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.9.9', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0']);
  assert.ok(compareVersions('0.1.4', '0.1.3') > 0);
  assert.equal(sdkLineOf('0.0.105'), '0.0');
  assert.equal(sdkLineOf('1.0.0-beta.3'), '1');
});

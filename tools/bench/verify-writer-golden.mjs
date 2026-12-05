// Phase 4 proof against the immutable, previously accepted v6 golden. The only
// allowed addition is writer health at the two existing status locations.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { options } from './lib.mjs';

const opt = options({ expected: 'artifacts/bench/golden-v6.json' });
assert.ok(opt.actual, '--actual is required');
const expected = JSON.parse(fs.readFileSync(opt.expected, 'utf8'));
const actual = JSON.parse(fs.readFileSync(opt.actual, 'utf8'));
assert.deepEqual(Object.keys(actual.endpoints), Object.keys(expected.endpoints), 'endpoint names/order');
assert.equal(Object.keys(actual.endpoints).length, 61);
const summary = [], unexpected = [];
let independentAssertions = 2;
function compare(a, b, path, differences) {
  independentAssertions++;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const key of keys) compare(a[key], b[key], `${path}.${key}`, differences);
  } else if (a !== b) differences.push({ path, expected: a, actual: b });
}
for (const [name, old] of Object.entries(expected.endpoints)) {
  const current = actual.endpoints[name], candidate = structuredClone(current), differences = [];
  assert.equal(current.status, 200, `${name} HTTP status`); independentAssertions++;
  if (name === 'status' || name === 'overview') {
    const status = name === 'status' ? candidate.body.data : candidate.body.data.status;
    assert.deepEqual(status.writer, { online: true, lastError: null, restarts: 0 }, `${name} writer health`);
    independentAssertions++;
    delete status.writer;
  }
  compare(old, candidate, name, differences);
  const rawIdentical = JSON.stringify(old) === JSON.stringify(current);
  summary.push({ endpoint: name, rawIdentical, allowedWriterAddition: !rawIdentical && !differences.length, unexpected: differences.length });
  unexpected.push(...differences);
}
const report = {
  expected: opt.expected, actual: opt.actual, endpoints: summary.length,
  identical: summary.filter(row => row.rawIdentical).length,
  allowedWriterAdditions: summary.filter(row => row.allowedWriterAddition).length,
  unexpectedEndpoints: summary.filter(row => row.unexpected).length,
  unexpectedFields: unexpected.length, independentAssertions, summary, unexpected,
};
console.log(JSON.stringify(report, null, 2));
if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(report, null, 2));
if (unexpected.length) process.exitCode = 1;

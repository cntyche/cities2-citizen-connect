// Full deterministic content proof, complementing (not weakening) API golden.
// Run content-timing twice with --import ./tools/bench/content-proof-preload.mjs.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { options } from './lib.mjs';
const opt=options();assert.ok(opt.before&&opt.after&&opt.out,'--before --after --out required');
const ignored=new Set(['created_at','updated_at','next_attempt_at','lease_until']);
const normalise=value=>Array.isArray(value)?value.map(normalise):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!ignored.has(key)).map(([key,value])=>[key,normalise(typeof value==='string'&&key.endsWith('_json')?JSON.parse(value):value)])):value;
const before=JSON.parse(fs.readFileSync(opt.before,'utf8')),after=JSON.parse(fs.readFileSync(opt.after,'utf8'));
assert.deepEqual(after.foreignKeyViolations,[]);
assert.equal(before.posts.length,129);assert.equal(before.comments.length,79);assert.equal(before.context_bundles.length,208);
assert.deepEqual(normalise(after),normalise(before));
const result={equal:true,counts:Object.fromEntries(Object.entries(after).map(([key,value])=>[key,value.length])),ignoredWallClockFields:[...ignored],comparison:'all rows and fields, parsed *_json, including IDs, seeds, order, bodies, candidates, facts and references; no shape-only comparisons'};
fs.writeFileSync(opt.out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));

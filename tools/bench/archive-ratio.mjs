// Compares cold-storage layouts for the corpus raw payloads: one gzip file per part on a
// 4 KiB-cluster file system (current), one packed gzip stream, one packed brotli stream.
// Usage: node tools/bench/archive-ratio.mjs --corpus artifacts/bench/corpus.ndjson.gz
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { options, readCorpus, mib } from './lib.mjs';

const opt = options({ corpus: 'artifacts/bench/corpus.ndjson.gz', cluster: '4096' });
const { captures } = readCorpus(opt.corpus), cluster = Number(opt.cluster);
const raws = captures.map(c => Buffer.from(JSON.stringify(c.payload)));
const raw = raws.reduce((s, b) => s + b.length, 0);
let t = performance.now(); const parts = raws.map(b => gzipSync(b)); const partMs = performance.now() - t;
const gz = parts.reduce((s, b) => s + b.length, 0), onDisk = parts.reduce((s, b) => s + Math.ceil(b.length / cluster) * cluster, 0);
const all = Buffer.concat(raws);
t = performance.now(); const packedGzip = gzipSync(all).length; const packedGzipMs = performance.now() - t;
t = performance.now(); const packedBrotli = brotliCompressSync(all, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 24 } }).length; const brotliMs = performance.now() - t;
console.table([
  { layout: 'raw JSON', MiB: mib(raw), ratio: 1, files: 0 },
  { layout: 'gzip per part (current)', MiB: mib(gz), ratio: +(raw / gz).toFixed(1), files: parts.length, ms: Math.round(partMs) },
  { layout: `  same on ${cluster} B clusters`, MiB: mib(onDisk), ratio: +(raw / onDisk).toFixed(1), files: parts.length },
  { layout: 'one packed gzip stream', MiB: mib(packedGzip), ratio: +(raw / packedGzip).toFixed(1), files: 1, ms: Math.round(packedGzipMs) },
  { layout: 'one packed brotli q5/24', MiB: mib(packedBrotli), ratio: +(raw / packedBrotli).toFixed(1), files: 1, ms: Math.round(brotliMs) }
]);

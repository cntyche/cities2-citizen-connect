import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../backend/db.js';
import { createAiQueue } from '../backend/ai/queue.js';
import { defaults } from '../backend/config.js';

test('AI queue validates structured results, persists usage and leaves failed facts available', async () => {
  const original = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'local-test-placeholder';
  const db = openDatabase(':memory:'), config = structuredClone(defaults); config.ai.model = 'fixture-model'; config.ai.maxAttempts = 1;
  const input = { timelineId: 'timeline', gameDate: '2037-01-01', facts: [{ evidenceId: 'population', field: 'population', value: 100, visibility: 'public', availability: 'available' }] };
  let received, resultBody = { body: '城市人口 100', mentions: [], claims: [{ text: '人口 100', type: 'observed', evidenceIds: ['population'] }], hypotheses: [] };
  const queue = createAiQueue(db, () => config, (job, output, status) => { received = { job, output, status }; }, async (_url, options) => { const request = JSON.parse(options.body); assert.equal(request.model, 'fixture-model'); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(resultBody) } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }), { status: 200 }); });
  try {
    const job = queue.enqueue('post', 'post1', 1, input); await queue.tick(); assert.equal(received.status, 'success'); assert.equal(db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(job.id).status, 'success'); assert.equal(db.prepare('SELECT input_tokens FROM ai_runs').get().input_tokens, 50);
    resultBody = { ...resultBody, body: '人口 500' }; const invalid = queue.enqueue('post', 'post2', 1, input); await queue.tick(); assert.equal(received.status, 'invalid_output'); assert.equal(db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(invalid.id).status, 'invalid_output');
    config.ai.maxTokensPerRealHour = 1; const quota = queue.enqueue('post', 'post3', 1, input); await queue.tick(); assert.equal(db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(quota.id).status, 'quota_limited');
  } finally { queue.stop(); db.close(); if (original === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original; }
});

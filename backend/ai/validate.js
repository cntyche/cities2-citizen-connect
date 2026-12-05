import { fail } from '../services/common.js';

export function validateContent(output, input) {
  if (!output || typeof output !== 'object' || typeof output.body !== 'string' || !output.body.trim() || output.body.length > 6000 || !Array.isArray(output.mentions) || !Array.isArray(output.claims) || !Array.isArray(output.hypotheses)) fail('AI 输出不符合内容 Schema');
  const facts = input.facts || [], evidence = new Map(facts.map(f => [f.evidenceId, f]));
  const subjects = new Set(facts.map(f => f.subjectId).filter(Boolean));
  for (const mention of output.mentions) if (!subjects.has(mention.subjectId) || typeof mention.nameAtCapture !== 'string' || !facts.some(f => f.subjectId === mention.subjectId && f.nameAtCapture === mention.nameAtCapture)) fail('AI 引用了输入以外的对象或名称');
  for (const claim of output.claims) {
    if (!['observed', 'computed', 'inferred', 'fictionalized'].includes(claim.type) || typeof claim.text !== 'string' || !Array.isArray(claim.evidenceIds)) fail('AI 事实类型无效');
    if (claim.type !== 'fictionalized' && !claim.evidenceIds.length) fail('AI 事实缺少证据');
    for (const ref of claim.evidenceIds) if (!evidence.has(ref)) fail('AI 证据引用不存在');
    if (['observed', 'computed'].includes(claim.type) && claim.evidenceIds.some(ref => evidence.get(ref).availability && evidence.get(ref).availability !== 'available')) fail('AI 引用了缺测证据');
  }
  for (const h of output.hypotheses) if (!['strong', 'moderate', 'limited'].includes(h.support) || !h.evidenceIds?.length || h.evidenceIds.some(ref => !evidence.has(ref))) fail('AI 推测缺少支持证据');
  const values = facts.filter(f => !f.availability || f.availability === 'available').map(f => f.value);
  const allowedNumbers = new Set(JSON.stringify(values).match(/-?\d+(?:\.\d+)?/g) || []);
  for (const number of `${output.body} ${output.claims.map(c => c.text).join(' ')}`.match(/-?\d+(?:\.\d+)?/g) || []) if (!allowedNumbers.has(number)) fail('AI 生成了证据以外的精确数字');
  // Claims must cover factual clauses; unsupported concrete incidents cannot become story facts.
  if (/(?:发生|遭遇|出现|着火|停电|坏了|失业|涨租|去世|车祸)/.test(output.body) && !facts.some(f => /rawText|event/.test(f.field) && /(发生|遭遇|出现|着火|停电|坏了|失业|涨租|去世|车祸)/.test(JSON.stringify(f.value)))) fail('AI 引入了未观察到的具体事件');
  return output;
}

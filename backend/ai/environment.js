import fs from 'node:fs';

export function parseAiEnvironment(text) {
  const aliases = { key: 'OPENAI_API_KEY', api_key: 'OPENAI_API_KEY', openai_api_key: 'OPENAI_API_KEY', model: 'OPENAI_MODEL', openai_model: 'OPENAI_MODEL', url: 'OPENAI_BASE_URL', endpoint: 'OPENAI_BASE_URL', base_url: 'OPENAI_BASE_URL', openai_base_url: 'OPENAI_BASE_URL' };
  const values = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*(?:=|:|：|\s)\s*(.+?)\s*$/);
    const key = match && aliases[match[1].toLowerCase()];
    if (key) {
      let value = match[2].replace(/^(['"])(.*)\1$/, '$2');
      if (key === 'OPENAI_MODEL') value = value.replace(/^id\s*[:：=]\s*/i, '');
      values[key] = value;
    }
  }
  if (values.OPENAI_BASE_URL) values.OPENAI_BASE_URL = chatEndpoint(values.OPENAI_BASE_URL);
  return values;
}

export function chatEndpoint(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('AI 服务地址格式无效');
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) {
    const base = url.pathname.replace(/\/+$/, '');
    url.pathname = base ? `${base.endsWith('/v1') ? base : `${base}/v1`}/chat/completions` : '/v1/chat/completions';
  }
  return url.toString();
}

export function loadAiEnvironment(filename = process.env.CITIZEN_CONNECT_AI_ENV || 'ai.env', env = process.env) {
  if (!fs.existsSync(filename)) return false;
  const bytes = fs.readFileSync(filename);
  const values = parseAiEnvironment(bytes.toString(bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8'));
  for (const [key, value] of Object.entries(values)) if (!env[key]) env[key] = value;
  return Boolean(env.OPENAI_API_KEY && env.OPENAI_MODEL);
}

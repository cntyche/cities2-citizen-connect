export async function generateAiReport(stats, { fetchImpl = fetch, apiKey = process.env.OPENAI_API_KEY, endpoint = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1/chat/completions', model = process.env.OPENAI_MODEL || 'gpt-4o-mini', signal } = {}) {
  if (!apiKey) return { status: 'skipped', markdown: null, model: null, error: null };
  try {
    const response = await fetchImpl(endpoint, { method: 'POST', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000), headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, temperature: 0.2, messages: [{ role: 'system', content: '你是市政数据分析助手。只能引用输入数字，不得编造，不得输出任何可执行游戏指令。数据不足时明确说明。' }, { role: 'user', content: JSON.stringify(stats) }] }) });
    if (!response.ok) throw new Error(`AI HTTP ${response.status}`);
    const body = await response.json();
    return { status: 'success', markdown: body.choices?.[0]?.message?.content || '', model, error: null };
  } catch (error) { return { status: 'failed', markdown: null, model, error: error.message }; }
}

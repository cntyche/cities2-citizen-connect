export async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'content-type': 'application/json', ...options.headers }, body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: options.signal || AbortSignal.timeout(20000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || result.error || `HTTP ${response.status}`);
  const cachedAt=response.headers.get('x-cached-at');
  if(cachedAt)window.dispatchEvent(new CustomEvent('cached-data',{detail:cachedAt}));
  return result;
}

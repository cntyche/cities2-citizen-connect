let listener;
export function navigate(path) { history.pushState({}, '', path); window.scrollTo(0, 0); listener?.(); }
export function router(callback) {
  listener = callback;
  window.addEventListener('popstate', callback);
  document.addEventListener('click', event => { const a = event.target.closest('a'); if (!a || a.target || event.metaKey || event.ctrlKey || event.shiftKey || a.origin !== location.origin || a.pathname.startsWith('/api/')) return; event.preventDefault(); navigate(a.pathname + a.search + a.hash); });
}

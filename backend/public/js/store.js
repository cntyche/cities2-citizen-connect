export const store = { city: localStorage.getItem('citizen.city') || '', timeline: localStorage.getItem('citizen.timeline') || '', frame: '', cities: [], timelines: [], status: null };
export function remember() { localStorage.setItem('citizen.city', store.city); localStorage.setItem('citizen.timeline', store.timeline); }
export function base() { return `/api/v1/cities/${encodeURIComponent(store.city)}/timelines/${encodeURIComponent(store.timeline)}`; }
export function endpoint(resource, query = {}) { const params = new URLSearchParams({ ...(store.frame ? { asOfFrame: store.frame } : {}), ...query }); return `${base()}/${resource}${params.size ? '?' + params : ''}`; }

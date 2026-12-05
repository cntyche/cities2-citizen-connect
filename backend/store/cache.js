import { statements } from '../services/common.js';
const caches=new WeakMap();
export function memo(db,type,timeline,frame,compute){let cache=caches.get(db);if(!cache){cache=new Map();caches.set(db,cache);}const version=statements(db)('SELECT total_changes() changes,PRAGMA_DATA_VERSION.data_version version FROM pragma_data_version() PRAGMA_DATA_VERSION').get();const key=JSON.stringify([type,timeline,frame,version.changes,version.version]);if(cache.has(key))return cache.get(key);const value=compute();cache.set(key,value);if(cache.size>32)cache.delete(cache.keys().next().value);return value;}

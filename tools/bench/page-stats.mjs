// Node's bundled SQLite does not enable dbstat on every platform. The fallback
// accounts for each b-tree and its overflow pages from a quiescent scratch copy,
// overlaying committed WAL frames. It never opens another SQLite write connection.
// Layout and local/overflow payload rules: https://www.sqlite.org/fileformat.html
import fs from 'node:fs';

export function btreePageStats(db) {
  const file = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
  if (!file) throw new Error('B-tree page accounting requires a file-backed scratch database');
  const pageSize = db.prepare('PRAGMA page_size').get().page_size;
  const pageCount = db.prepare('PRAGMA page_count').get().page_count;
  const walFile = `${file}-wal`, offsets = new Map();
  const wal = fs.existsSync(walFile) ? fs.readFileSync(walFile) : Buffer.alloc(0);
  if (wal.length >= 32) {
    const magic = wal.readUInt32BE(0);
    if (![0x377f0682, 0x377f0683].includes(magic) || wal.readUInt32BE(8) !== pageSize) throw new Error('Invalid scratch WAL header');
    let committedEnd = 32;
    for (let at = 32; at + 24 + pageSize <= wal.length; at += 24 + pageSize) {
      if (!wal.subarray(at + 8, at + 16).equals(wal.subarray(16, 24))) break;
      if (wal.readUInt32BE(at + 4)) committedEnd = at + 24 + pageSize;
    }
    for (let at = 32; at < committedEnd; at += 24 + pageSize) offsets.set(wal.readUInt32BE(at), at + 24);
  }
  const fd = fs.openSync(file, 'r');
  try {
    const page = number => {
      if (!Number.isInteger(number) || number < 1 || number > pageCount) throw new Error(`Invalid scratch page ${number}`);
      if (offsets.has(number)) return wal.subarray(offsets.get(number), offsets.get(number) + pageSize);
      const bytes = Buffer.allocUnsafe(pageSize);
      if (fs.readSync(fd, bytes, 0, pageSize, (number - 1) * pageSize) !== pageSize) throw new Error(`Truncated scratch page ${number}`);
      return bytes;
    };
    const usable = pageSize - page(1)[20], minLocal = Math.floor((usable - 12) * 32 / 255) - 23;
    const varint = (bytes, start) => {
      let value = 0, at = start;
      for (let i = 0; i < 9; i++) {
        const byte = bytes[at++];
        if (byte === undefined) throw new Error('Truncated b-tree varint');
        value = value * (i === 8 ? 256 : 128) + (i === 8 ? byte : byte & 127);
        if (i === 8 || byte < 128) return { value, next: at };
      }
    };
    const owners = new Set(), roots = [{ name: 'sqlite_schema', rootpage: 1 }, ...db.prepare('SELECT name, rootpage FROM sqlite_schema WHERE rootpage>0').all()];
    return roots.map(({ name, rootpage }) => {
      let bytes = 0, payload = 0;
      const claim = number => {
        if (owners.has(number)) throw new Error(`Scratch page ${number} belongs to multiple cells/trees`);
        owners.add(number); bytes += pageSize;
        return page(number);
      };
      const stack = [rootpage];
      while (stack.length) {
        const number = stack.pop(), data = claim(number), header = number === 1 ? 100 : 0;
        const type = data[header], interior = type === 2 || type === 5;
        if (![2, 5, 10, 13].includes(type)) throw new Error(`Invalid b-tree page type ${type}`);
        const cells = data.readUInt16BE(header + 3), pointers = header + (interior ? 12 : 8);
        if (interior) stack.push(data.readUInt32BE(header + 8));
        for (let i = 0; i < cells; i++) {
          let at = data.readUInt16BE(pointers + i * 2);
          if (interior) { stack.push(data.readUInt32BE(at)); at += 4; }
          if (type === 5) continue; // table interior cells contain only a rowid
          const size = varint(data, at); at = size.next;
          if (type === 13) at = varint(data, at).next; // table leaf rowid
          payload += size.value;
          const maxLocal = type === 13 ? usable - 35 : Math.floor((usable - 12) * 64 / 255) - 23;
          if (size.value <= maxLocal) continue;
          let local = minLocal + (size.value - minLocal) % (usable - 4);
          if (local > maxLocal) local = minLocal;
          let overflow = data.readUInt32BE(at + local), remaining = size.value - local;
          while (remaining > 0) {
            const part = claim(overflow);
            remaining -= Math.min(remaining, usable - 4);
            overflow = part.readUInt32BE(0);
          }
          if (overflow) throw new Error('Unexpected trailing scratch overflow page');
        }
      }
      return { name, bytes, payload };
    }).sort((a, b) => b.bytes - a.bytes);
  } finally { fs.closeSync(fd); }
}

export function readPageStats(db) {
  try { return { source: 'dbstat', rows: db.prepare('SELECT name, SUM(pgsize) bytes, SUM(payload) payload FROM dbstat GROUP BY name ORDER BY bytes DESC').all() }; }
  catch (error) {
    if (!/no such table: dbstat/.test(error.message)) throw error;
    return { source: 'btree-pages (dbstat unavailable)', rows: btreePageStats(db) };
  }
}

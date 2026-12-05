import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = process.env.GITHUB_REPOSITORY || 'cntyche/cities2-citizen-connect';
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid GITHUB_REPOSITORY.');
const api = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120000 });
const metadata = JSON.parse(api('repos/' + repository, '--jq', '{created_at,stargazers_count}'));
const timestamps = api('--paginate', '-H', 'Accept: application/vnd.github.star+json', 'repos/' + repository + '/stargazers?per_page=100', '--jq', '.[].starred_at')
  .trim().split(/\r?\n/).filter(Boolean).map(value => Date.parse(value)).sort((a, b) => a - b);
const created = Date.parse(metadata.created_at);
if (!Number.isFinite(created) || timestamps.some(value => !Number.isFinite(value))) throw new Error('GitHub returned invalid dates.');

const now = Date.now(), start = Math.min(created, timestamps[0] ?? created), end = Math.max(now, start + 1000);
const left = 82, top = 120, width = 836, height = 244, bottom = top + height;
const count = timestamps.length, maximum = Math.max(4, Math.ceil(count / 4) * 4);
const x = time => left + (time - start) / (end - start) * width;
const y = value => bottom - value / maximum * height;
const fixed = value => value.toFixed(2);
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const points = [[x(start), y(0)], ...timestamps.map((time, index) => [x(time), y(index + 1)]), [x(end), y(count)]];
const line = points.map(point => point.map(fixed).join(',')).join(' ');
const area = 'M ' + points.map(point => point.map(fixed).join(' ')).join(' L ') + ' L ' + fixed(x(end)) + ' ' + bottom + ' Z';
const beijingFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const beijing = time => Object.fromEntries(beijingFormatter.formatToParts(new Date(time)).map(part => [part.type, part.value]));
const date = time => { const value = beijing(time); return value.year + '-' + value.month + '-' + value.day; };
const sameDay = date(start) === date(end);
const label = time => { const value = beijing(time); return sameDay ? value.hour + ':' + value.minute : date(time); };
const grid = Array.from({ length: 5 }, (_, index) => {
  const value = maximum * index / 4, position = y(value);
  return '<line x1="' + left + '" y1="' + position + '" x2="' + (left + width) + '" y2="' + position + '" class="grid"/><text x="' + (left - 16) + '" y="' + (position + 4) + '" text-anchor="end" class="label">' + value + '</text>';
}).join('\n');
const axis = [0, 0.5, 1].map(fraction => {
  const time = start + (end - start) * fraction;
  return '<text x="' + x(time) + '" y="397" text-anchor="' + (fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle') + '" class="label">' + label(time) + '</text>';
}).join('\n');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="470" viewBox="0 0 1000 470" role="img" aria-labelledby="title desc">\n' +
  '<title id="title">Citizen Connect star history</title><desc id="desc">' + escape(repository) + ': ' + count + ' current stars, plotted by their creation times. Updated ' + date(now) + ' Beijing time (UTC+8).</desc>\n' +
  '<defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#65c6a5" stop-opacity=".3"/><stop offset="1" stop-color="#65c6a5" stop-opacity=".025"/></linearGradient></defs>\n' +
  '<style>text{font-family:Segoe UI,Arial,sans-serif}.background{fill:#ffffff;stroke:#dce7e2}.title{fill:#173e35;font-size:23px;font-weight:700}.subtitle,.label,.foot{fill:#6b827a;font-size:12px}.grid{stroke:#e6eee9;stroke-dasharray:4 5}.line{stroke:#268d7b;stroke-width:3;fill:none;stroke-linejoin:round;stroke-linecap:round}.badge{fill:#e6f3ef}.value{fill:#216f5a;font-size:16px;font-weight:700}@media(prefers-color-scheme:dark){.background{fill:#102431;stroke:#2b454b}.title{fill:#e5f3ed}.subtitle,.label,.foot{fill:#94b7aa}.grid{stroke:#2a4148}.badge{fill:#203f3e}.value{fill:#a6e4ce}.line{stroke:#80d5b7}}</style>\n' +
  '<rect x="1" y="1" width="998" height="468" rx="20" class="background"/>\n' +
  '<text x="48" y="52" class="title">Star history</text><text x="48" y="77" class="subtitle">' + escape(repository) + '</text>\n' +
  '<rect x="817" y="32" width="135" height="40" rx="20" class="badge"/><text x="884" y="58" text-anchor="middle" class="value">&#9733; ' + count.toLocaleString('en-US') + (count === 1 ? ' star' : ' stars') + '</text>\n' +
  grid + '\n<path d="' + area + '" fill="url(#fill)"/><polyline points="' + line + '" class="line"/>\n' +
  '<circle cx="' + fixed(x(end)) + '" cy="' + fixed(y(count)) + '" r="5" fill="#268d7b" stroke="#d6f2e6" stroke-width="2"/>\n' + axis +
  '\n<text x="48" y="442" class="foot">Current stargazers &#183; ' + (sameDay ? date(now) + ' &#183; ' : '') + 'Beijing time (UTC+8)</text><text x="952" y="442" text-anchor="end" class="foot">Updated ' + date(now) + '</text>\n</svg>\n';
const output = fileURLToPath(new URL('../docs/assets/star-history.svg', import.meta.url));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, svg);
console.log('Updated star history for ' + repository + ': ' + count + (count === 1 ? ' star.' : ' stars.'));

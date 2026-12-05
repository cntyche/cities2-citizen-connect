import { createHash } from 'node:crypto';
import { subjectAt } from './context.js';
import { commenterPool,recentComments } from '../store/commenters.js';

function random(seed) { let state = createHash('sha256').update(seed).digest().readUInt32LE(0); return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296; }; }
export function selectCommenters(db, post, settings, seed = post.id) {
  const rnd = random(seed), frame = post.commentFrame ?? post.frame;
  const author = subjectAt(db, post.author_id, frame, post.timeline_id)?.snapshot.data || {};
  const poolSize = Math.min(500, Math.max(1, Math.trunc(settings.content.relatedCitizenPoolSize)));
  const rows=commenterPool(db,post,frame,author,poolSize,rnd),recentById=recentComments(db,post.timeline_id,rows.map(row=>row.id));
  const candidates = rows.filter(c => {
    if (c.snapshot.quality?.reason === 'related_identity') return false;
    if (c.snapshot.data?.dead) return false;
    const recent = recentById.get(c.id);
    if (!recent) return true;
    const previous = JSON.parse(recent.data_json);
    const currentTime = post.commentGameTime || `${post.game_date}T${c.snapshot.observedGameTime || '00:00:00'}Z`;
    const previousTime = previous.commentGameTime || `${recent.game_date}T00:00:00Z`;
    return Date.parse(currentTime) - Date.parse(previousTime) >= settings.content.commentCooldownGameHours * 3600000;
  });
  const families = new Set(), chosen = [];
  const target = settings.content.commentCountMin + Math.floor(rnd() * (settings.content.commentCountMax - settings.content.commentCountMin + 1));
  for (const candidate of candidates) {
    const d = candidate.snapshot.data || {};
    candidate.relation = d.homeDistrictId && d.homeDistrictId === author.homeDistrictId ? 'same_district' : d.workplaceId && d.workplaceId === author.workplaceId ? 'same_workplace' : d.ageGroup != null && d.educationLevel != null && d.ageGroup === author.ageGroup && d.educationLevel === author.educationLevel ? 'similar_background' : 'city_random';
    const weight = { same_district: .3, same_workplace: .2, similar_background: .15, city_random: .15 }[candidate.relation];
    candidate.score = -Math.log(Math.max(rnd(), 1e-9)) / weight;
  }
  for (const c of candidates.sort((a, b) => a.score - b.score)) {
    const family = c.snapshot.data?.householdId;
    if (family && families.has(family)) continue;
    if (family) families.add(family);
    chosen.push(c); if (chosen.length >= target) break;
  }
  return { seed, chosen, requested: target, missingReason: chosen.length < target ? '有效市民或不同家庭候选不足，未创建虚构评论者' : null };
}

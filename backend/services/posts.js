import { id, parse, transaction } from './common.js';
import { buildContext, commenterContext, subjectAt } from './context.js';
import { selectCommenters } from './comment-selection.js';
import { subjectRecord,captureAt,withSubjectReadScope } from '../store/read.js';
import { latestCapture } from '../store/metadata.js';

export function createContent(db, getSettings, enqueue, notify) {
  db.prepare("UPDATE ai_jobs SET status='skipped',lease_until=NULL,error='城市新闻已停用' WHERE type='news' AND status IN ('pending','running','quota_limited')").run();
  // Earlier builds queued comments even when their parent was outside the daily
  // enhancement allowance. Retain the candidates, but stop those unstarted jobs.
  db.prepare(`UPDATE ai_jobs SET status='skipped',error='该微谈未启用智能演绎，保留真实市民候选' WHERE type='comment' AND status IN ('pending','quota_limited') AND context_id IN (SELECT c.id FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.status='skipped' AND c.body IS NULL)`).run();
  db.prepare(`UPDATE comments SET status='skipped' WHERE body IS NULL AND id IN (SELECT context_id FROM ai_jobs WHERE type='comment' AND status='skipped')`).run();
  function createPost(source, sourceKind, timelineId, gameDate, version = 1) {
    const exists = db.prepare('SELECT * FROM posts WHERE timeline_id=? AND source_id=? AND version=?').get(timelineId, source.sourceEventId, version);
    if (exists) return exists;
    const frame = source.createdFrame ?? source.detectedFrame;
    const context = buildContext(db, { timelineId, sourceEventId: source.sourceEventId, senderId: source.senderId, frame, detectedFrame: source.detectedFrame, rawText: source.rawText });
    const author = source.senderId ? subjectAt(db, source.senderId, frame, timelineId) || subjectAt(db, source.senderId, source.detectedFrame, timelineId) : null;
    const postId = id(), body = source.rawText || `${source.eventType || '城市事件'}：已发现数据记录，原文尚未解析。`;
    const mentions = context.facts.filter(f => f.subjectId).map(f => ({ subjectId: f.subjectId, nameAtCapture: f.nameAtCapture, kind: subjectAt(db,f.subjectId,frame,timelineId)?.kind }));
    const data = { source, mentions, topic: source.topic || source.eventType || '城市生活', districtId: author?.snapshot.data?.homeDistrictId || null, authorKind: author?.kind || source.senderKind, authorName: author?.nameAtCapture || source.senderName || '来源身份待解析', likes: source.likes || 0, claims: [], hypotheses: [], contextQuality: context.quality };
    db.prepare('INSERT INTO posts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(postId, timelineId, source.sourceEventId, author?.id || null, context.id, sourceKind, gameDate, frame, version, body, 'skipped', JSON.stringify(data));
    for (const mention of mentions) db.prepare('INSERT OR IGNORE INTO content_mentions VALUES(?,?,?,?)').run('post', postId, mention.subjectId, mention.nameAtCapture);
    const count = db.prepare("SELECT COUNT(*) n FROM ai_jobs WHERE timeline_id=? AND game_date=? AND type='post' AND status<>'skipped'").get(timelineId,gameDate).n;
    if (author && (source.rawText || sourceKind !== 'game_chirp') && count < getSettings().content.maxEnhancedPostsPerGameDay) {
      const job = enqueue('post', postId, version, { ...context, timelineId, gameDate, kind: 'microtalk', facts: context.facts });
      db.prepare('UPDATE posts SET status=? WHERE id=?').run(job.status, postId);
    }
    return db.prepare('SELECT * FROM posts WHERE id=?').get(postId);
  }
  function comments(post) {
    if (db.prepare('SELECT 1 FROM comments WHERE post_id=?').get(post.id)) return;
    const source = parse(post.data_json).source;
    const latest=latestCapture(db,post.timeline_id);
    const commentFrame = Math.max(post.frame, source.detectedFrame || 0, latest?.frame_end || 0);
    const commentGameTime = latest ? `${latest.game_date}T${latest.game_time}Z` : `${post.game_date}T00:00:00Z`;
    const selection = selectCommenters(db, { ...post, commentFrame, commentGameTime }, getSettings());
    const stances = ['support', 'question', 'experience', 'comparison', 'suggestion'];
    for (const [index, citizen] of selection.chosen.entries()) {
      const context = commenterContext(db, post, citizen, commentFrame), commentId = id();
      const job = post.status==='skipped' ? {status:'skipped'} : enqueue('comment', commentId, post.version, { ...context, timelineId: post.timeline_id, gameDate: post.game_date, kind: 'comment', stance: stances[index % stances.length] });
      db.prepare('INSERT INTO comments VALUES(?,?,?,?,?,?,?,?,?,?)').run(commentId, post.id, citizen.id, context.id, selection.seed, citizen.relation, stances[index % stances.length], null, job.status, JSON.stringify({ authorName: citizen.nameAtCapture, missingReason: selection.missingReason, selectionSeed: selection.seed, commentFrame, commentGameTime }));
    }
    const data = parse(post.data_json); data.commentSelection = { requested: selection.requested, selected: selection.chosen.length, missingReason: selection.missingReason };
    db.prepare('UPDATE posts SET data_json=? WHERE id=?').run(JSON.stringify(data), post.id);
  }
  function processOne(timelineId) {
    const chirp = db.prepare('SELECT * FROM source_chirps WHERE timeline_id=? AND NOT EXISTS(SELECT 1 FROM posts WHERE posts.timeline_id=source_chirps.timeline_id AND posts.source_id=source_chirps.id) ORDER BY rowid LIMIT 1').get(timelineId);
    if (!chirp) return false;
    transaction(db, () => withSubjectReadScope(db, () => { const source = parse(chirp.data_json); const post = createPost(source, 'game_chirp', timelineId, source.gameDate); comments(post); }));
    notify({ type: 'content', timelineId });
    return true;
  }
  function processTimeline(timelineId) {
    // Preserve the old public fixture/benchmark unit: at most 30 source
    // chirps per explicit call.  The writer's derived scheduler calls
    // processOne, so a long backlog is still split across event-loop turns.
    let made = 0;
    for (; made < 30 && processOne(timelineId); made++) {}
    if (!made) notify({ type: 'content', timelineId });
  }
  function apply(job, output, status) {
    const table = { post: 'posts', comment: 'comments', report: 'reports' }[job.type];
    if (!table) return;
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(job.context_id); if (!row) return;
    const data = { ...parse(row.data_json), ...(output || {}) };
    db.prepare(`UPDATE ${table} SET body=?,status=?,data_json=? WHERE id=?`).run(output?.body || row.body, status, JSON.stringify(data), row.id);
    if (output) {
      for (const mention of output.mentions) db.prepare('INSERT OR IGNORE INTO content_mentions VALUES(?,?,?,?)').run(job.type, row.id, mention.subjectId, mention.nameAtCapture);
      for (const claim of output.claims) db.prepare('INSERT INTO content_claims(content_type,content_id,claim_type,data_json) VALUES(?,?,?,?)').run(job.type, row.id, claim.type, JSON.stringify(claim));
    }
    notify({ type: 'job', jobId: job.id, status });
  }
  return { processTimeline, processOne, createPost, comments, apply };
}

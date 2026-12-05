// Explicit isolated UI acceptance fixture; never writes to data/skyline.db.
import { openDatabase } from '../backend/db.js';
import { createServer } from '../backend/server.js';
import { randomUUID } from 'node:crypto';
const db = openDatabase(':memory:'), server = createServer({ db }), v = server.v1;
const sessionId = randomUUID(), identity = v.identity.hello({ sessionId, cityName: '界面验收夹具（非游戏数据）', supportedSchemas: [3], worldLoaded: false });
const subjectId = i => `${sessionId}:${i}:1`;
const obj = (index, kind, name, data) => ({ subjectId: subjectId(index), entityRef: { sessionId, index, version: 1 }, kind, name: { displayName: name, nameSource: 'custom', address: kind === 'building' ? '夹具路 18 号' : null }, observedFrame: 100, relationsComplete: true, data });
function ingest(kind, objects = [], extra = {}) {
  return v.ingestion.ingest({ schemaVersion: 3, ...identity, sessionId, messageId: randomUUID(), captureId: randomUUID(), kind, gameDate: '2037-01-01', gameTime: '08:00:00', frameStart: 100, frameEnd: 100, collectedAtUtc: new Date().toISOString(), partIndex: 0, partCount: 1, objects, relations: [], metrics: [], quality: { availability: 'available', scanComplete: true, domain: kind, total: objects.length }, ...extra });
}
ingest('city', [], { metrics: ['population', 'money', 'income', 'expense'].map((key, i) => ({ metricKey: key, value: [12500, 982300, 17000, 12000][i], rawValue: [12500, 982300, 17000, 12000][i], semantic: 'point', unit: i ? 'game_money' : 'citizens', period: 'current', availability: 'available', evidenceId: randomUUID(), observedAt: { frame: 100 } })) });
const objects = [obj(1, 'citizen', '林澄（夹具）', { health: 82, wellbeing: 78, householdId: subjectId(2), homeBuildingId: subjectId(3), workplaceId: subjectId(4), homeDistrictId: subjectId(5) }), obj(2, 'household', '林家（夹具）', { income: 150, rent: 50, propertyId: subjectId(3) }), obj(3, 'building', '星港大厦（夹具）', { rent: 50, tenantCount: 1, propertyCount: 1, position: { x: 30, z: 40 }, districtId: subjectId(5), useType: 'residential' }), obj(4, 'company', '晨光商行（夹具）', { income: 500, profit: 100, employeeCount: 12, propertyId: subjectId(3) }), obj(5, 'district', '滨河区（夹具）', { position: { x: 0, z: 0 }, geometry: [{ x: -100, z: -100 }, { x: 100, z: -100 }, { x: 100, z: 100 }, { x: -100, z: 100 }] }), ...Array.from({ length: 8 }, (_, i) => obj(i + 6, 'citizen', `邻居${i + 1}（夹具）`, { health: 80, householdId: `family-${i}`, homeDistrictId: subjectId(5), ageGroup: 'Adult', educationLevel: 2 }))];
const sampleScan=randomUUID();
for(const o of objects)if(['citizen','household'].includes(o.kind))o.sampling={policy:'household-v1',selected:true,scanId:sampleScan,probability:.1,groupKind:'district_single',groupId:'single:fixture'};
objects[1].data.memberIds=[subjectId(1)];objects[2].data.tenantDetailsScope='sample_households';objects[2].data.tenancyComplete=true;
ingest('entity_directory',objects,{quality:{domain:'household_sample',incremental:true,scanId:sampleScan,scanComplete:true,processed:10,total:10,selectedHouseholds:1,populationHouseholds:10}});
ingest('entity_directory', objects, { relations: [{ fromSubjectId: subjectId(1), toSubjectId: subjectId(2), relationType: 'household_member' }, { fromSubjectId: subjectId(1), toSubjectId: subjectId(3), relationType: 'lives_at' }, { fromSubjectId: subjectId(1), toSubjectId: subjectId(4), relationType: 'works_for' }, { fromSubjectId: subjectId(2), toSubjectId: subjectId(3), relationType: 'rents' }, { fromSubjectId: subjectId(3), toSubjectId: subjectId(5), relationType: 'located_in' }] });
ingest('events', [], { events: [{ sourceEventId: 'fixture-chirp', sourceKind: 'game_chirp', senderId: subjectId(1), createdFrame: 100, detectedFrame: 100, rawText: '这是界面验收用的微谈夹具。打开人物、住所和工作单位，检查档案之间是否可以顺畅跳转。', textStatus: 'resolved', likes: 12 }] });
v.content.processTimeline(identity.timelineId);
server.listen(3211, '127.0.0.1', () => console.log('UI acceptance fixture http://127.0.0.1:3211 (in-memory only)'));

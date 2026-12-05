import { canonical } from './write-utils.js';

const tables = {
  road: { table: 'road_values', fields: { landValue: 'land_value', trafficRaw: 'traffic', trafficSegmentCount: 'traffic_segments' } },
  building: { table: 'building_values', fields: { tenantCount: 'tenant_count', landValue: 'land_value' } },
  tenancy: { table: 'tenancy_values', fields: { tenantsScanStartFrame: 'start_frame', tenantCount: 'tenant_count', renterCount: 'renter_count', residentialHouseholdCount: 'households', rent: 'rent', tenancyComplete: 'complete' } },
  company: { table: 'company_values', fields: { income: 'income', profit: 'profit', worth: 'worth', wagePaid: 'wage_paid', rentPaid: 'rent_paid', taxPaid: 'tax_paid', customers: 'customers', resourceCost: 'resource_cost', employeeCount: 'employees', rent: 'rent' } },
  citizen: { table: 'citizen_values', fields: { health: 'health', wellbeing: 'wellbeing', happiness: 'happiness', commuteRaw: 'commute' } },
  household: { table: 'household_values', fields: { income: 'income', resourcesRaw: 'resources', consumptionPerDayRaw: 'consumption', rent: 'rent' } },
  transport: { table: 'transport_values', fields: { waitingPassengers: 'waiting', waitingTimeRaw: 'waiting_time', passengers: 'passengers', sampledVehicleCount: 'sampled_vehicles', routeVehicleCount: 'route_vehicles' } }
};
const dynamic = new Set(Object.values(tables).flatMap(value => Object.keys(value.fields)).concat(['tenantsObservedFrame', 'tenantsScanStartFrame', 'issueCount', 'conditions']));
const finiteOrNull = value => value == null ? null : (typeof value === 'number' && Number.isFinite(value) ? value : null);
export const rentText = value => value == null ? null : typeof value === 'string' ? value : Number.isFinite(value) ? value : null;
export const rentValue = value => {
  if (value == null || value === '') return null;
  return value;
};
const conditionBits = { on_fire: 1, flooded: 2, abandoned: 4 };
export function conditionMask(value) {
  if (!Array.isArray(value)) return { mask: null, unknown: false };
  if (value.some(item => conditionBits[item] == null)) return { mask: null, unknown: true };
  return { mask: value.reduce((mask, item) => mask | conditionBits[item], 0), unknown: false };
}
export function conditionsFromMask(mask) {
  if (mask == null) return undefined;
  return Object.entries(conditionBits).filter(([, bit]) => mask & bit).map(([name]) => name);
}
export function normalizeGeometry(value) {
  if (!Array.isArray(value)) return value;
  if (value.length && value.every(point => point && typeof point === 'object' && Number.isFinite(point.x) && Number.isFinite(point.z))) return value.flatMap(point => [Math.round(point.x * 10) / 10, Math.round(point.z * 10) / 10]);
  return value.map(normalizeGeometry);
}
export function normalizeData(data = {}) {
  const result = {...data};
  for (const key of ['geometry', 'footprint', 'curves']) if (key in result) result[key] = normalizeGeometry(result[key]);
  return result;
}
export function splitObject(object) {
  const data = normalizeData(object.data || {});
  const sourceData = {...data};
  const dynamicValues = {};
  const spec = tables[object.kind];
  if (spec) for (const [source, column] of Object.entries(spec.fields)) {
    if (data[source] !== undefined && data[source] !== null) dynamicValues[column] = column === 'rent' ? rentText(data[source]) : (column === 'complete' ? (data[source] == null ? null : data[source] ? 1 : 0) : finiteOrNull(data[source]) ?? (Number.isInteger(data[source]) ? data[source] : null));
    delete data[source];
  }
  if (object.kind === 'building') {
    const conditions = conditionMask(data.conditions);
    if (!conditions.unknown) { dynamicValues.conditions = conditions.mask; delete data.conditions; }
  }
  const tenancy = {};
  for (const [source, column] of Object.entries(tables.tenancy.fields)) if (object.kind === 'building' && sourceData[source] !== undefined && sourceData[source] !== null) {
    tenancy[column] = column === 'rent' ? rentText(sourceData[source]) : column === 'complete' ? (sourceData[source] ? 1 : 0) : finiteOrNull(sourceData[source]);
    delete data[source];
  }
  if (object.kind === 'building' && sourceData.tenantsObservedFrame != null) { tenancy.frame = sourceData.tenantsObservedFrame; delete data.tenantsObservedFrame; }
  if (object.kind === 'building' && sourceData.tenantsScanStartFrame != null) { tenancy.start_frame = sourceData.tenantsScanStartFrame; delete data.tenantsScanStartFrame; }
  const sampling = object.sampling && Object.fromEntries(Object.entries(object.sampling).filter(([key]) => !['scanId', 'population', 'target', 'probability'].includes(key)));
  if (object.kind === 'building') delete data.issueCount;
  const state = { data, relationsComplete: Boolean(object.relationsComplete), ...(sampling && Object.keys(sampling).length ? { sampling } : {}), ...(object.status && object.status !== 'observed' ? { status: object.status } : {}), ...(object.quality ? { quality: object.quality } : {}) };
  const hasTenancy = object.kind === 'building' && (sourceData.rent != null || sourceData.tenancyComplete != null);
  delete tenancy.frame;
  return { state: JSON.stringify(canonical(state)), values: spec && Object.keys(dynamicValues).length ? dynamicValues : {}, tenancy: hasTenancy ? tenancy : null, tenancyFrame: sourceData.tenantsObservedFrame ?? object.observedFrame, sampling: object.sampling };
}
export function valueRow(table, subject, frame, captureId, values) {
  const spec = tables[table]; if (!spec) return null;
  const entries = Object.entries(values).filter(([, value]) => value !== undefined && value !== null);
  if (!entries.length) return null;
  return { table: spec.table, columns: ['subject', 'frame', 'capture', ...entries.map(([key]) => key)], values: [subject, frame, captureId, ...entries.map(([, value]) => value)] };
}
export const tableForKind = kind => tables[kind]?.table || null;
export const fieldsForKind = kind => tables[kind]?.fields || {};

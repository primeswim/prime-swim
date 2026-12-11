import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import { loadLevelPlans, loadSessions, saveLevelPlans } from "@/lib/tuition-v2/month-service";
import { listSwimmerEnrollments, updateEnrollmentRegularSlots } from "@/lib/tuition-v2/enrollment-service";
import { loadInvoices, recalculateInvoices } from "@/lib/tuition-v2/invoice-service";
import { computeTrainingRoster } from "@/lib/training-roster";
import { resolveSessionsForMonth } from "@/lib/tuition-v2/session-generator";
import { normalizeWeeklySlots } from "@/lib/tuition-v2/templates";
import { enrollmentForMonth } from "@/lib/tuition-v2/enrollment-schedule";

import { addPoolToCatalog, loadPoolCatalog } from "@/lib/tuition-v2/pool-catalog";
import { loadSwimmerResponses, saveSwimmerResponse } from "@/lib/tuition-v2/swimmer-response-service";
import { swimmerResponseError } from "@/lib/tuition-v2/response-options";
import { getBillableSessionsForSwimmer } from "@/lib/tuition-v2/calculate-engine";
import { schedulePeriodCoverage } from "@/lib/tuition-v2/session-generator";

const CURRENT = "2026-12", NEXT = "2027-01", LEVEL = "Bronze Beginner";
const NOW = new Date("2026-12-10T20:00:00Z");
const INITIAL_SLOT = { weekday: 1, timeSlot: "5-6PM", location: "Demo Pool" };
const clone = <T,>(x: T): T => structuredClone(x);

async function createStore() {
  const records = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  let sealed = false;
  const protectedPath = (path: string) => path.startsWith(`tuition_v2_months/${CURRENT}`) || path === `training_rosters/${CURRENT}`;
  function doc(path: string) {
    return { path, id: path.split('/').pop(), get: async () => snapshot(path),
      collection: (name: string) => collection(`${path}/${name}`),
      set: async (value: Record<string, unknown>, options?: { merge?: boolean }) => write(path, value, options),
      update: async (value: Record<string, unknown>) => write(path, value, {merge:true}),
    };
  }
  function snapshot(path: string) {
    return { id: path.split('/').pop(), exists: records.has(path), ref: doc(path), data: () => records.has(path) ? clone(records.get(path)) : undefined };
  }
  function collection(path: string) {
    if (!['tuition_v2_months','tuition_v2_swimmer_enrollment','tuition_v2_level_templates','training_rosters','tuition_v2_settings','swimmers'].includes(path.split('/')[0])) throw Error('Only in-memory sandbox collections are available');
    return { doc: (id: string) => doc(`${path}/${id}`), get: async () => ({ docs: [...records.keys()].filter(k => k.startsWith(`${path}/`) && k.split('/').length === path.split('/').length+1).map(snapshot) }) };
  }
  function write(path: string, value: Record<string, unknown>, options?: { merge?: boolean }) {
    if (sealed && protectedPath(path)) throw Error('Sandbox protection: December records cannot be changed');
    const next = options?.merge ? { ...records.get(path) } : {};
    for (const [key, item] of Object.entries(value)) {
      if (item && typeof (item as any).isEqual === 'function' && (item as any).isEqual(FieldValue.delete())) delete next[key];
      else if (item !== undefined) next[key] = clone(item);
    }
    records.set(path, next); writes.push(path);
  }
  function batch() {
    const pending: (() => void)[] = [];
    const b = {
      set(ref: {path:string}, value: Record<string, unknown>, options?: {merge?:boolean}) { pending.push(() => write(ref.path,value,options)); return b; },
      update(ref: {path:string}, value: Record<string, unknown>) { pending.push(() => write(ref.path,value,{merge:true})); return b; },
      delete(ref: {path:string}) { pending.push(() => { if (sealed && protectedPath(ref.path)) throw Error('December records are protected'); records.delete(ref.path); writes.push(ref.path); }); return b; },
      async commit() { for (const f of pending) f(); },
    }; return b;
  }
  const db = { collection, doc, batch, runTransaction: async (fn: (tx: any) => Promise<unknown>) => {
    const pending: (() => void)[] = [];
    const value = await fn({ get: async (ref: {path:string}) => snapshot(ref.path),
      set: (ref: {path:string}, data: Record<string,unknown>, options?:{merge?:boolean}) => pending.push(() => write(ref.path,data,options)) });
    pending.forEach(run => run()); return value;
  } } as unknown as Firestore;
  records.set('tuition_v2_settings/pools', { names: ['Demo Pool'] });
  records.set('tuition_v2_level_templates/default', { levels: { [LEVEL]: {defaultRatePerHour:60,minDaysPerWeek:2,reducedRatePerHour:54,weeklySlots:[INITIAL_SLOT],defaultTimeSlot:'5-6PM',defaultLocation:'Demo Pool'} } });
  for (const month of [CURRENT,NEXT]) {
    records.set(`tuition_v2_months/${month}`, { month,status:'computed',noTrainingDates:[] });
    records.set(`tuition_v2_months/${month}/level_plans/${LEVEL}`, {level:LEVEL,weeklySlots:[INITIAL_SLOT],schedulePeriods:month===NEXT?[{startDate:'2027-01-11',endDate:'2027-01-15',trainingDates:[{date:'2027-01-13',timeSlot:'6-7PM',location:'Demo Pool'}]}]:[],notes:'Fictional local test plan'});
  }
  for (const [id,name] of [['demo-ava','Ava（测试）'],['demo-leo','Leo（测试）']]) records.set(`tuition_v2_swimmer_enrollment/${id}`, {
    swimmerId:id,swimmerName:name,level:LEVEL,parentName:'Demo parent',parentEmail:'parent@example.invalid',regularWeekdays:[1],trainingStartDate:'2026-01-01',active:true,
  });
  for (const month of [CURRENT,NEXT]) {
    await recalculateInvoices(db,month,{syncRoster:false});
    records.set(`training_rosters/${month}`, await computeTrainingRoster(db,month));
  }
  const currentFingerprint = () => JSON.stringify([...records].filter(([path]) => protectedPath(path)));
  const baseline = currentFingerprint();
  sealed = true; writes.length = 0;
  async function state() {
    const enrollments = await listSwimmerEnrollments(db);
    const nextPlans = await loadLevelPlans(db,NEXT);
    const responses = await loadSwimmerResponses(db,NEXT);
    const sessions = resolveSessionsForMonth(NEXT,nextPlans,await loadSessions(db,NEXT),[]);
    const coverage = schedulePeriodCoverage(nextPlans,NEXT);
    return { currentMonth:CURRENT,nextMonth:NEXT,level:LEVEL,
      pools: await loadPoolCatalog(db),
      responseRows: enrollments.map(raw => {
        const enrollment = enrollmentForMonth(raw,NEXT);
        const response = responses.find(item => item.swimmerId === raw.swimmerId) ?? {swimmerId:raw.swimmerId,adjustments:[]};
        return {enrollment,response, assigned:getBillableSessionsForSwimmer(enrollment,sessions,null,coverage.explicit,coverage.periodDatesByLevel),
          attending:getBillableSessionsForSwimmer(enrollment,sessions,response,coverage.explicit,coverage.periodDatesByLevel)};
      }),
      plan: nextPlans.find(p => p.level === LEVEL),
      currentPlans: await loadLevelPlans(db,CURRENT),
      currentSessions: resolveSessionsForMonth(CURRENT,await loadLevelPlans(db,CURRENT),[],[]),
      currentRoster: await computeTrainingRoster(db,CURRENT),
      sessions: resolveSessionsForMonth(NEXT,nextPlans,await loadSessions(db,NEXT),[]),
      swimmers: enrollments.map(e => ({...e,nextEnrollment:enrollmentForMonth(e,NEXT),currentEnrollment:enrollmentForMonth(e,CURRENT)})),
      currentInvoices: await loadInvoices(db,CURRENT),nextInvoices: await loadInvoices(db,NEXT),
      roster: await computeTrainingRoster(db,NEXT),
      currentUnchanged: baseline === currentFingerprint(), currentWrites:writes.filter(protectedPath).length,
      writeCount:writes.length,
    };
  }
  async function inspectMonth(month: string) {
    const plans = await loadLevelPlans(db,month);
    const stored = await loadSessions(db,month);
    const doc = records.get(`tuition_v2_months/${month}`);
    const sessions = resolveSessionsForMonth(month,plans,stored,(doc?.noTrainingDates ?? []) as any[]);
    const coverage = schedulePeriodCoverage(plans,month);
    const enrollments = await listSwimmerEnrollments(db);
    const responses = await loadSwimmerResponses(db,month);
    return {
      month, plans, sessions,
      swimmers: enrollments.map(raw => {
        const enrollment = enrollmentForMonth(raw,month);
        return {swimmerId:raw.swimmerId,level:enrollment.level,regularWeekdays:enrollment.regularWeekdays,
          regularSlots:enrollment.regularSlots ?? null,
          sessions:getBillableSessionsForSwimmer(enrollment,sessions,responses.find(r=>r.swimmerId===raw.swimmerId)??null,coverage.explicit,coverage.periodDatesByLevel)};
      }),
      invoices: await loadInvoices(db,month),
      storedRoster: clone(records.get(`training_rosters/${month}`) ?? null),
      computedRoster: await computeTrainingRoster(db,month),
      records: clone([...records].filter(([path])=>path===`tuition_v2_months/${month}`||path.startsWith(`tuition_v2_months/${month}/`)||path===`training_rosters/${month}`).sort(([a],[b])=>a.localeCompare(b))),
      writePaths: [...writes],
    };
  }
  return { db, state, inspectMonth };

}

const globals = globalThis as unknown as { swimOfflineExact?: ReturnType<typeof createStore>; swimQueueExact?: Promise<unknown> };
export async function sandbox(body?: any) {
  const previous = globals.swimQueueExact ?? Promise.resolve();
  const result = previous.catch(() => {}).then(async () => {
    if (body?.action === 'reset') globals.swimOfflineExact = undefined;
    const store = await (globals.swimOfflineExact ??= createStore());
    if (body && body.action !== "reset") throw Error("Only fixture reset is available here; use the original admin APIs for edits");
    return store.state();
  });
  globals.swimQueueExact = result;
  return result;
}

export async function getOfflineDb(): Promise<Firestore> {
  return (await (globals.swimOfflineExact ??= createStore())).db;
}

export async function inspectOfflineMonth(month: string) {
  if (!/^(2026-12|2027-01|2027-02|2027-03)$/.test(month)) throw Error("Only scenario months are inspectable");
  return (await (globals.swimOfflineExact ??= createStore())).inspectMonth(month);
}

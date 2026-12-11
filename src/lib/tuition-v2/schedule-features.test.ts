import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Firestore } from "firebase-admin/firestore";
import { addPoolToCatalog, loadPoolCatalog, normalizedPoolName } from "./pool-catalog";
import { swimmerResponseError, sessionOptionLabel } from "./response-options";
import { resolveSessionsForMonth, schedulePeriodCoverage } from "./session-generator";
import { getBillableSessionsForSwimmer, buildLineItems } from "./calculate-engine";
import type { TuitionV2SwimmerEnrollment, TuitionV2SwimmerResponse } from "./types";

test("pool catalog is read-only on load; additions touch only the registry and preserve historical names", async () => {
  const data = new Map<string, Record<string, unknown>>([
    ["tuition_v2_months/2026-12/level_plans/Bronze Beginner", { weeklySlots: [{ location: "Historical Pool" }] }],
    ["tuition_v2_months/2026-12/invoices/swimmer", { amount: 240, location: "Historical Pool" }],
  ]);
  const before = structuredClone(data);
  const writes: string[] = [];
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ({path:`${name}/${id}`,get:async()=>({data:()=>data.get(`${name}/${id}`)})}) }),
    runTransaction: async (fn: (tx: unknown) => unknown) => fn({
      get: async (ref: {path:string}) => ({data:()=>data.get(ref.path)}),
      set: (ref: {path:string}, value: Record<string, unknown>) => {writes.push(ref.path);data.set(ref.path, structuredClone(value));},
    }),
  } as unknown as Firestore;
  assert.deepEqual(await loadPoolCatalog(db), []);
  assert.deepEqual(writes, []);
  assert.deepEqual(await addPoolToCatalog(db,"  Demo   Pool  "), ["Demo Pool"]);
  await assert.rejects(()=>addPoolToCatalog(db,"demo pool"),/already/);
  assert.deepEqual(await loadPoolCatalog(db), ["Demo Pool"]);
  assert.deepEqual(writes,["tuition_v2_settings/pools"]);
  for(const [path,value] of before) assert.deepEqual(data.get(path),value);
  for(const raw of [null," ","x".repeat(121)]) assert.throws(()=>normalizedPoolName(raw));
});

const month = "2027-01", level = "Bronze Beginner";
const plans = [{level,weeklySlots:[
  {weekday:1,timeSlot:"5-6PM",location:"Pool A"},
  {weekday:1,timeSlot:"6-7PM",location:"Pool B"},
]}];
const sessions = resolveSessionsForMonth(month,plans,[],[]);
const coverage = schedulePeriodCoverage(plans,month);
const enrollment: TuitionV2SwimmerEnrollment = {swimmerId:"fixture",swimmerName:"Fixture",level,parentName:"",parentEmail:"",regularWeekdays:[1],regularSlots:[plans[0].weeklySlots[1]]};
const early = sessions.find(s=>s.date==="2027-01-04"&&s.timeSlot==="5-6PM")!;
const late = sessions.find(s=>s.date==="2027-01-04"&&s.timeSlot==="6-7PM")!;
const response = (adjustments: TuitionV2SwimmerResponse["adjustments"]): TuitionV2SwimmerResponse => ({swimmerId:enrollment.swimmerId,adjustments});
const bill = (r: TuitionV2SwimmerResponse) => getBillableSessionsForSwimmer(enrollment,sessions,r,coverage.explicit,coverage.periodDatesByLevel);

test("skip selects one dated time/pool; restore and same-day swap keep other Mondays unchanged", () => {
  const skip = response([{type:"skip_session",fromSessionId:late.id}]);
  assert.equal(swimmerResponseError(enrollment,sessions,skip,coverage),null);
  assert.equal(bill(skip).length,3);
  assert(!bill(skip).some(s=>s.date===late.date));
  assert.equal(buildLineItems(bill(skip),60).reduce((n,line)=>n+line.amount,0),180);
  assert.equal(bill(response([])).length,4);
  const swap = response([{type:"swap_session",fromSessionId:late.id,toSessionId:early.id}]);
  assert.equal(swimmerResponseError(enrollment,sessions,swap,coverage),null);
  assert.equal(bill(swap).length,4);
  assert(bill(swap).some(s=>s.id===early.id));
  assert(!bill(swap).some(s=>s.id===late.id));
  assert(bill(swap).filter(s=>s.date!==late.date).every(s=>s.timeSlot==="6-7PM"));
  assert.equal(sessionOptionLabel(late),"2027-01-04 · 6-7PM · Pool B");
  assert.notEqual(sessionOptionLabel(late),sessionOptionLabel(early));
});

test("responses reject unassigned sources, cancelled/missing targets and a second session on a date", () => {
  assert.match(swimmerResponseError(enrollment,sessions,response([{type:"skip_session",fromSessionId:early.id}]),coverage)!,/assigned/);
  assert.match(swimmerResponseError(enrollment,sessions,response([{type:"add_session",toSessionId:early.id}]),coverage)!,/only one session per date/);
  const nextEarly = sessions.find(s=>s.date==="2027-01-11"&&s.timeSlot==="5-6PM")!;
  assert.match(swimmerResponseError(enrollment,sessions,response([{type:"swap_session",fromSessionId:late.id,toSessionId:nextEarly.id}]),coverage)!,/only one session per date/);
  assert(swimmerResponseError(enrollment,sessions,response([{type:"swap_session",fromSessionId:late.id,toSessionId:"missing"}]),coverage));
  assert(swimmerResponseError(enrollment,sessions.map(s=>s.id===early.id?{...s,cancelled:true}:s),response([{type:"swap_session",fromSessionId:late.id,toSessionId:early.id}]),coverage));
  assert(swimmerResponseError(enrollment,sessions,response([{type:"swap_session",fromSessionId:late.id,toSessionId:late.id}]),coverage));
});

test("Training Days filters combine exact level and case-insensitive name, without changing rows or drafts", async () => {
  const { filterTrainingDayRows } = await import("./training-day-filters");
  const ava = {swimmerName:"Ava Chen",level:"Bronze Beginner",regularSlots:[{weekday:1,timeSlot:"6-7PM",location:"Pool"}]};
  const leo = {swimmerName:"Leo Wang",level:"Bronze Beginner",regularSlots:[]};
  const silverAva = {swimmerName:"Ava Marie",level:"Silver Beginner",regularSlots:[]};
  const rows = [ava,leo,silverAva];
  const before = structuredClone(rows);
  assert.deepEqual(filterTrainingDayRows(rows,"",""),rows);
  assert.deepEqual(filterTrainingDayRows(rows,"Bronze Beginner",""),[ava,leo]);
  assert.deepEqual(filterTrainingDayRows(rows,"","  AVA  "),[ava,silverAva]);
  assert.deepEqual(filterTrainingDayRows(rows,"Silver Beginner","ava"),[silverAva]);
  assert.deepEqual(filterTrainingDayRows(rows,"Bronze Beginner","Marie"),[]);
  assert.deepEqual(rows,before);
  assert.equal(filterTrainingDayRows(rows,"","chen")[0],ava,"visible rows retain the original draft object");
  ava.regularSlots=[];
  assert.equal(filterTrainingDayRows(rows,"","" )[0].regularSlots.length,0,"clearing filters does not discard a draft");
});

test("weekday checkbox selects one time, changing the time replaces it, and unchecking removes the day", async () => {
  const { setWeekdayAttendance, selectSlotForWeekday } = await import("./slot-selection");
  const mondayEarly = {weekday:1,timeSlot:"5-6PM",location:"Pool"};
  const mondayLate = {weekday:1,timeSlot:"6-7PM",location:"Pool"};
  const friday = {weekday:5,timeSlot:"5-6PM",location:"Pool"};
  const available = [mondayEarly,mondayLate,friday];
  const checked = setWeekdayAttendance([friday],available,1,true);
  assert.deepEqual(checked,[mondayEarly,friday]);
  const changed = selectSlotForWeekday(checked,1,mondayLate);
  assert.deepEqual(changed,[mondayLate,friday]);
  assert.deepEqual(setWeekdayAttendance(changed,available,1,true),[mondayLate,friday]);
  assert.deepEqual(setWeekdayAttendance(changed,available,1,false),[friday]);
  assert.deepEqual(changed,[mondayLate,friday],"weekday toggles do not mutate the saved selection");
});

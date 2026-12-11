/** Offline scheduling regression suite. No Firebase app, credentials, or network. */
import { swimmerResponseError } from "./response-options";
import { saveSwimmerResponse } from "./swimmer-response-service";
import { recalculateInvoices, loadInvoices } from "./invoice-service";
import { selectSlotForWeekday } from "./slot-selection";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Firestore } from "firebase-admin/firestore";
import { updateEnrollmentRegularSlots, parseEnrollmentDoc } from "./enrollment-service";
import { enrollmentForMonth } from "./enrollment-schedule";
import { saveV2Templates } from "./templates";
import { loadLevelPlans, syncLevelPlansFromTemplates } from "./month-service";
import { computeTrainingRoster } from "../training-roster";
import { getBillableSessionsForSwimmer, buildLineItems } from "./calculate-engine";
import { resolveSessionsForMonth, schedulePeriodCoverage, sessionIdFor } from "./session-generator";
import { templateSaveMaySyncMonth } from "./shared-ui";
import type { TuitionV2LevelTemplate, TuitionV2SwimmerEnrollment } from "./types";

const CURRENT = "2026-12";
const NEXT = "2027-01";
const LEVEL = "Bronze Beginner";
const oldSlot = { weekday: 1, timeSlot: "5-6PM", location: "Test pool" };
const newSlot = { weekday: 1, timeSlot: "6-7PM", location: "Test pool" };
const template: TuitionV2LevelTemplate = {
  defaultRatePerHour: 60, minDaysPerWeek: 2, reducedRatePerHour: 54,
  weeklySlots: [oldSlot], defaultTimeSlot: "5-6PM", defaultLocation: "Test pool",
};
const swimmer: TuitionV2SwimmerEnrollment = {
  swimmerId: "fixture-only", swimmerName: "Fixture swimmer", level: LEVEL,
  parentName: "Fixture parent", parentEmail: "fixture@example.invalid",
  regularWeekdays: [1], active: true,
};

// Only implements the Firestore surface used here. Reads return copies, writes
// commit atomically, and every write is recorded so cross-month writes fail tests.
function fixture() {
  const data = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  const copy = <T>(value: T): T => structuredClone(value);
  const snapshot = (path: string) => ({
    id: path.split("/").pop()!, exists: data.has(path), ref: doc(path),
    data: () => data.has(path) ? copy(data.get(path)!) : undefined,
  });
  function set(path: string, value: Record<string, unknown>, options?: { merge?: boolean }) {
    writes.push(path);
    data.set(path, copy(options?.merge ? { ...data.get(path), ...value } : value));
  }
  function doc(path: string) {
    return { path, get: async () => snapshot(path),
      collection: (name: string) => collection(`${path}/${name}`),
      set: async (value: Record<string, unknown>, options?: { merge?: boolean }) => set(path, value, options),
    };
  }
  function collection(path: string) {
    return { doc: (id: string) => doc(`${path}/${id}`), get: async () => ({
      docs: [...data.keys()].filter(key => key.startsWith(`${path}/`) &&
        key.split("/").length === path.split("/").length + 1).map(snapshot),
    }) };
  }
  function batch() {
    const pending: (() => void)[] = [];
    const result = {
      set(ref: { path: string }, value: Record<string, unknown>, options?: { merge?: boolean }) {
        pending.push(() => set(ref.path, value, options)); return result;
      },
      update(ref: { path: string }, value: Record<string, unknown>) {
        pending.push(() => { assert(data.has(ref.path)); set(ref.path, value, { merge: true }); }); return result;
      },
      async commit() { pending.forEach(write => write()); },
    };
    return result;
  }
  data.set("tuition_v2_level_templates/default", { levels: { [LEVEL]: template } });
  for (const month of ["2026-11", CURRENT, NEXT]) {
    data.set(`tuition_v2_months/${month}`, { status: "computed", noTrainingDates: [] });
    data.set(`tuition_v2_months/${month}/level_plans/${LEVEL}`, {
      weeklySlots: [oldSlot], notes: "Preserve staff note", schedulePeriods: [],
    });
    data.set(`tuition_v2_months/${month}/invoices/fixture-only`, { amount: 240, practiceText: "Existing invoice" });
    data.set(`training_rosters/${month}`, { marker: "Existing saved roster" });
  }
  data.set("tuition_v2_swimmer_enrollment/fixture-only", swimmer);
  return { data, writes, db: { collection, batch } as unknown as Firestore };
}

async function derived(db: Firestore, month: string) {
  const plans = await loadLevelPlans(db, month);
  const sessions = resolveSessionsForMonth(month, plans, [], []);
  const coverage = schedulePeriodCoverage(plans, month);
  return {
    plans, sessions, roster: await computeTrainingRoster(db, month),
    lines: buildLineItems(getBillableSessionsForSwimmer(swimmer, sessions, null,
      coverage.explicit, coverage.periodDatesByLevel), 60),
  };
}

test("saving a second Monday template slot leaves saved current/past plans, tuition and roster untouched", async () => {
  const { db, data, writes } = fixture();
  const storedBefore = structuredClone(data);
  const before = await derived(db, CURRENT);
  assert.equal(before.sessions.length, 4);
  assert.equal(before.lines.reduce((sum, line) => sum + line.amount, 0), 240);
  assert.equal(before.roster.uniqueSwimmerCount, 1);
  assert.equal(before.roster.slotCount, 4);
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot] } });
  assert.deepEqual(await derived(db, CURRENT), before);
  assert.deepEqual(writes, ["tuition_v2_level_templates/default"]);
  for (const [path, value] of storedBefore) {
    if (path !== "tuition_v2_level_templates/default") assert.deepEqual(data.get(path), value, path);
  }
});

test("explicit next-month template sync writes only next month's plans and metadata", async () => {
  const { db, data, writes } = fixture();
  const before = structuredClone(data);
  const plans = await syncLevelPlansFromTemplates(db, NEXT, {
    [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot] },
  });
  assert.deepEqual(plans[0].weeklySlots, [oldSlot, newSlot]);
  assert.equal(plans[0].notes, "Preserve staff note");
  assert(writes.length > 0);
  assert(writes.every(path => path.startsWith(`tuition_v2_months/${NEXT}`)));
  for (const [path, value] of before) {
    if (!writes.includes(path)) assert.deepEqual(data.get(path), value, path);
  }
});

test("template auto-sync rejects current and past month, including December/January boundary", () => {
  const now = new Date("2026-12-10T20:00:00Z");
  assert.equal(templateSaveMaySyncMonth("2026-11", now), false);
  assert.equal(templateSaveMaySyncMonth(CURRENT, now), false);
  assert.equal(templateSaveMaySyncMonth(NEXT, now), true);
});

test("same-day explicit sessions keep independent IDs, skips, swaps, cancellation and closure", () => {
  const date = "2027-01-04";
  const plans = [{ level: LEVEL, weeklySlots: [], schedulePeriods: [{
    startDate: date, endDate: date,
    trainingDates: [oldSlot, newSlot].map(slot => ({ date, timeSlot: slot.timeSlot, location: slot.location })),
  }] }];
  const first = sessionIdFor(date, LEVEL, oldSlot.timeSlot);
  const second = sessionIdFor(date, LEVEL, newSlot.timeSlot);
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  assert.equal(new Set(sessions.map(s => s.id)).size, 2);
  const coverage = schedulePeriodCoverage(plans, NEXT);
  const bill = (adjustments: NonNullable<Parameters<typeof getBillableSessionsForSwimmer>[2]>["adjustments"]) =>
    getBillableSessionsForSwimmer(swimmer, sessions, { swimmerId: swimmer.swimmerId, adjustments }, coverage.explicit, coverage.periodDatesByLevel).map(s => s.id);
  assert.deepEqual(bill([{ type: "skip_session", fromSessionId: first }]), [second]);
  assert.deepEqual(bill([{ type: "swap_session", fromSessionId: first, toSessionId: second }]), [second]);
  const cancelled = resolveSessionsForMonth(NEXT, plans, [{ ...sessions.find(s => s.id === first)!, cancelled: true }], []);
  assert.equal(cancelled.find(s => s.id === first)?.cancelled, true);
  assert.equal(cancelled.find(s => s.id === second)?.cancelled, false);
  assert.deepEqual(resolveSessionsForMonth(NEXT, plans, [], [{ date, location: oldSlot.location, timeSlot: oldSlot.timeSlot }]).map(s => s.id), [second]);
});

test("roster and billing agree on same-day explicit times, start date and per-session skip", async () => {
  const { db, data, writes } = fixture();
  const date = "2026-12-07";
  const first = sessionIdFor(date, LEVEL, oldSlot.timeSlot);
  data.set(`tuition_v2_months/${CURRENT}/level_plans/${LEVEL}`, {
    weeklySlots: [], schedulePeriods: [{ startDate: "2026-12-01", endDate: "2026-12-31",
      trainingDates: [oldSlot, newSlot].map(slot => ({ date, timeSlot: slot.timeSlot, location: slot.location })),
    }],
  });
  data.set(`tuition_v2_months/${CURRENT}/swimmer_responses/${swimmer.swimmerId}`, {
    swimmerId: swimmer.swimmerId, adjustments: [{ type: "skip_session", fromSessionId: first }],
  });
  const before = structuredClone(data);
  const roster = await computeTrainingRoster(db, CURRENT);
  assert.equal(roster.slotCount, 1);
  assert.equal(roster.slots[0].timeSlot, newSlot.timeSlot);
  assert.equal(roster.slots[0].levels[0].attendees[0].swimmerId, swimmer.swimmerId);
  const plans = await loadLevelPlans(db, CURRENT);
  const sessions = resolveSessionsForMonth(CURRENT, plans, [], []);
  const coverage = schedulePeriodCoverage(plans, CURRENT);
  const response = { swimmerId: swimmer.swimmerId, adjustments: [{ type: "skip_session" as const, fromSessionId: first }] };
  const billable = getBillableSessionsForSwimmer(swimmer, sessions, response, coverage.explicit, coverage.periodDatesByLevel);
  assert.deepEqual(billable.map(s => s.timeSlot), roster.slots.map(s => s.timeSlot));
  assert.equal(buildLineItems(billable, 60).reduce((sum, line) => sum + line.amount, 0), 60);
  for (const extra of [
    { trainingStartRequired: true },
    { trainingStartDate: "2026-12-08" },
    { unavailableWeekdays: [1] },
  ]) {
    assert.equal(getBillableSessionsForSwimmer({ ...swimmer, ...extra }, sessions, response, coverage.explicit, coverage.periodDatesByLevel).length, 0);
    data.set(`tuition_v2_swimmer_enrollment/${swimmer.swimmerId}`, { ...swimmer, ...extra });
    assert.equal((await computeTrainingRoster(db, CURRENT)).slotCount, 0);
  }
  data.set(`tuition_v2_swimmer_enrollment/${swimmer.swimmerId}`, swimmer);
  assert.deepEqual(data, before, "reads and calculations never mutate stored fixtures");
  assert.deepEqual(writes, [], "existing-month roster computation is read-only when month exists");
});

test("weekly generation expands both Monday times for one level", () => {
  const plans = [{ level: LEVEL, weeklySlots: [oldSlot, newSlot] }];
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  assert.equal(sessions.length, 8);
  for (const date of ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]) {
    assert.deepEqual(sessions.filter(s => s.date === date).map(s => s.timeSlot), [oldSlot.timeSlot, newSlot.timeSlot]);
  }
});

test("swimmer selects Monday 5-6PM without attending or being billed for Monday 6-7PM", async () => {
  const { db, data } = fixture();
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot] } });
  await syncLevelPlansFromTemplates(db, NEXT);
  const saved = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [newSlot], NEXT, new Date("2026-12-10T20:00:00Z"));
  assert(saved);
  await syncLevelPlansFromTemplates(db, NEXT);
  const plans = await loadLevelPlans(db, NEXT);
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  let selected = enrollmentForMonth(saved, NEXT);
  assert.deepEqual(getBillableSessionsForSwimmer(selected, sessions, null).map(s => s.timeSlot), Array(4).fill(newSlot.timeSlot));
  const roster = await computeTrainingRoster(db, NEXT);
  assert.equal(roster.slotCount, 4);
  assert(roster.slots.every(slot => slot.timeSlot === newSlot.timeSlot));
  const changed = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [oldSlot], NEXT, new Date("2026-12-10T20:00:00Z"));
  assert(changed);
  selected = enrollmentForMonth(parseEnrollmentDoc(swimmer.swimmerId, data.get(`tuition_v2_swimmer_enrollment/${swimmer.swimmerId}`))!, NEXT);
  const billed = getBillableSessionsForSwimmer(selected, sessions, null);
  assert.deepEqual(billed.map(s => s.timeSlot), Array(4).fill(oldSlot.timeSlot));
  assert.equal(buildLineItems(billed, 60).reduce((sum, line) => sum + line.amount, 0), 240);
});

test("legacy day-only swimmers keep their original time when a second slot is added", () => {
  const plans = [{ level: LEVEL, weeklySlots: [oldSlot, newSlot] }];
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  const original = resolveSessionsForMonth(NEXT, [{ level: LEVEL, weeklySlots: [oldSlot] }], [], []);
  assert.deepEqual(getBillableSessionsForSwimmer(swimmer, sessions, null), original);
  const closed = resolveSessionsForMonth(NEXT, plans, [], [{ date: "2027-01-04", location: oldSlot.location, timeSlot: oldSlot.timeSlot }]);
  assert.equal(getBillableSessionsForSwimmer(swimmer, closed, null).length, 3, "closing original slot does not opt legacy swimmer into new hour");
});

test("changing selected time next month preserves this month's enrollment, invoice and roster", async () => {
  const { db, data, writes } = fixture();
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot] } });
  await syncLevelPlansFromTemplates(db, NEXT);
  const before = await derived(db, CURRENT);
  const stored = structuredClone(data);
  writes.length = 0;
  const saved = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [newSlot], NEXT, new Date("2026-12-10T20:00:00Z"));
  assert(saved);
  assert.deepEqual(enrollmentForMonth(saved, CURRENT).regularWeekdays, swimmer.regularWeekdays);
  assert.equal(enrollmentForMonth(saved, CURRENT).regularSlots, undefined);
  assert.deepEqual(await derived(db, CURRENT), before);
  assert.deepEqual(writes, [`tuition_v2_swimmer_enrollment/${swimmer.swimmerId}`]);
  for (const [path, value] of stored) if (!writes.includes(path)) assert.deepEqual(data.get(path), value, path);
  const feb = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [oldSlot], "2027-02", new Date("2026-12-10T20:00:00Z"));
  assert(feb);
  assert.deepEqual(enrollmentForMonth(feb, NEXT).regularSlots, [newSlot]);
  assert.deepEqual(enrollmentForMonth(feb, "2027-02").regularSlots, [oldSlot]);
  assert.deepEqual(enrollmentForMonth(feb, "2027-03").regularSlots, [oldSlot]);
});

test("invalid, duplicate, unavailable and current/past selections cause zero writes", async () => {
  const { db, writes } = fixture();
  const now = new Date("2026-12-10T20:00:00Z");
  for (const [slots, month] of [
    [[oldSlot], CURRENT], [[oldSlot], "2026-11"], [[oldSlot], "2027-13"], [[oldSlot], " 2027-01 "],
    [[{ ...oldSlot, weekday: 1.5 }], NEXT], [[oldSlot, oldSlot], NEXT],
    [[newSlot], NEXT], [[{}], NEXT], [null, NEXT],
  ] as [unknown, string][]) {
    await assert.rejects(() => updateEnrollmentRegularSlots(db, swimmer.swimmerId, slots, month, now));
  }
  assert.deepEqual(writes, []);
});

test("same-day double selection is rejected without writes; different days and opting out work", async () => {
  const { db, writes, data } = fixture();
  const now = new Date("2026-12-10T20:00:00Z");
  const friday = { ...oldSlot, weekday: 5 };
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot, friday] } });
  await syncLevelPlansFromTemplates(db, NEXT);
  writes.length = 0;
  const before = structuredClone(data);
  await assert.rejects(() => updateEnrollmentRegularSlots(db, swimmer.swimmerId, [oldSlot, newSlot], NEXT, now), /only one training time per weekday/);
  assert.deepEqual(writes, []);
  assert.deepEqual(data, before);
  const saved = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [newSlot, friday], NEXT, now);
  assert(saved);
  const sessions = resolveSessionsForMonth(NEXT, [{ level: LEVEL, weeklySlots: [oldSlot, newSlot, friday] }], [], []);
  const billable = getBillableSessionsForSwimmer(enrollmentForMonth(saved, NEXT), sessions, null);
  assert.equal(billable.length, 9);
  assert.equal(new Set(billable.map(session => session.date)).size, billable.length, "one session per training day");
  assert.deepEqual(enrollmentForMonth(saved, NEXT).regularWeekdays, [1, 5]);
  const empty = await updateEnrollmentRegularSlots(db, swimmer.swimmerId, [], NEXT, now);
  assert(empty);
  assert.equal(getBillableSessionsForSwimmer(enrollmentForMonth(empty, NEXT), sessions, null).length, 0);
});

test("radio selection replaces the old time for that weekday and preserves other days", () => {
  const friday = { ...oldSlot, weekday: 5 };
  const original = [oldSlot, friday];
  assert.deepEqual(selectSlotForWeekday(original, 1, newSlot), [newSlot, friday]);
  assert.deepEqual(selectSlotForWeekday(original, 1), [friday]);
  assert.deepEqual(original, [oldSlot, friday], "selection does not mutate saved state");
});

test("saved empty current-month weekly schedule never inherits new template hours", async () => {
  const { db, data, writes } = fixture();
  data.set(`tuition_v2_months/${CURRENT}/level_plans/${LEVEL}`, { weeklySlots: [], schedulePeriods: [] });
  const before = await derived(db, CURRENT);
  assert.equal(before.sessions.length, 0);
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot, newSlot] } });
  assert.deepEqual(await derived(db, CURRENT), before);
  assert.deepEqual(writes, ["tuition_v2_level_templates/default"]);
});

test("saving a future session skip and swap changes only its month, with roster and invoice agreement", async () => {
  const { db, data, writes } = fixture();
  data.set(`tuition_v2_months/${NEXT}/level_plans/${LEVEL}`, { weeklySlots: [oldSlot, newSlot], schedulePeriods: [] });
  const snapshot = structuredClone(data);
  const plans = await loadLevelPlans(db, NEXT);
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  const coverage = schedulePeriodCoverage(plans, NEXT);
  const first = sessions.find(s => s.date === "2027-01-04" && s.timeSlot === oldSlot.timeSlot)!;
  const second = sessions.find(s => s.date === first.date && s.timeSlot === newSlot.timeSlot)!;
  const skip = { swimmerId: swimmer.swimmerId, adjustments: [{ type: "skip_session" as const, fromSessionId: first.id }] };
  assert.equal(swimmerResponseError(swimmer, sessions, skip, coverage), null);
  await saveSwimmerResponse(db, NEXT, skip, "fixture@example.invalid");
  await recalculateInvoices(db, NEXT, { syncRoster: false });
  assert.equal((await computeTrainingRoster(db, NEXT)).slotCount, 3);
  assert.equal((await loadInvoices(db, NEXT))[0].amount, 180);
  const swap = { swimmerId: swimmer.swimmerId, adjustments: [{ type: "swap_session" as const, fromSessionId: first.id, toSessionId: second.id }] };
  assert.equal(swimmerResponseError(swimmer, sessions, swap, coverage), null);
  await saveSwimmerResponse(db, NEXT, swap, "fixture@example.invalid");
  await recalculateInvoices(db, NEXT, { syncRoster: false });
  assert.equal((await computeTrainingRoster(db, NEXT)).slotCount, 4);
  const invoice = (await loadInvoices(db, NEXT))[0];
  assert.equal(invoice.amount, 240);
  assert.equal(invoice.lineItems.find(line => line.date === first.date)?.timeSlot, newSlot.timeSlot);
  assert(writes.every(path => path.startsWith(`tuition_v2_months/${NEXT}/` ) || path === `tuition_v2_months/${NEXT}`));
  for (const [path, value] of snapshot) if (!writes.includes(path)) assert.deepEqual(data.get(path), value, path);
});

test("future existing time is editable and schedule periods still replace weekly training without changing current month", async () => {
  const { db, data, writes } = fixture();
  const before = structuredClone(data);
  const { saveLevelPlans } = await import("./month-service");
  const edited = { ...oldSlot, timeSlot: "5:30-6:30PM" };
  await saveLevelPlans(db, NEXT, [{ level: LEVEL, weeklySlots: [edited], schedulePeriods: [] }]);
  const editedPlans = await loadLevelPlans(db, NEXT);
  assert(resolveSessionsForMonth(NEXT, editedPlans, [], []).every(session => session.timeSlot === edited.timeSlot));
  await saveLevelPlans(db, NEXT, [{ level: LEVEL, weeklySlots: [edited], schedulePeriods: [{
    startDate: "2027-01-01", endDate: "2027-01-15", trainingDates: [{ date: "2027-01-06", timeSlot: "8-9PM", location: "Period Pool" }],
  }] }]);
  const plans = await loadLevelPlans(db, NEXT);
  const sessions = resolveSessionsForMonth(NEXT, plans, [], []);
  assert.deepEqual(sessions.map(session => [session.date, session.timeSlot]), [
    ["2027-01-06", "8-9PM"], ["2027-01-18", "5:30-6:30PM"], ["2027-01-25", "5:30-6:30PM"],
  ]);
  await recalculateInvoices(db, NEXT, { syncRoster: false });
  assert.equal((await computeTrainingRoster(db, NEXT)).slotCount, 3);
  assert.equal((await loadInvoices(db, NEXT))[0].amount, 180);
  assert(writes.every(path => path.startsWith(`tuition_v2_months/${NEXT}`)));
  for (const [path, value] of before) if (!writes.includes(path)) assert.deepEqual(data.get(path), value, path);
});

test("a January fixed schedule continues into later months until an explicit later change", async () => {
  const { db, data, writes } = fixture();
  const now = new Date("2026-12-11T20:00:00Z");
  await saveV2Templates(db, { [LEVEL]: { ...template, weeklySlots: [oldSlot,newSlot] } });
  await syncLevelPlansFromTemplates(db,NEXT);
  writes.length = 0;
  const before = structuredClone(data);
  const saved = await updateEnrollmentRegularSlots(db,swimmer.swimmerId,[newSlot],NEXT,now);
  assert(saved);
  for (const month of [NEXT,"2027-02","2027-03","2027-04"]) {
    const resolved = enrollmentForMonth(saved,month);
    assert.deepEqual(resolved.regularWeekdays,[1]);
    assert.deepEqual(resolved.regularSlots,[newSlot]);
    const sessions = resolveSessionsForMonth(month,[{level:LEVEL,weeklySlots:[oldSlot,newSlot]}],[],[]);
    const billable = getBillableSessionsForSwimmer(resolved,sessions,null);
    assert(billable.length > 0);
    assert(billable.every(session => session.timeSlot === newSlot.timeSlot));
  }
  const changed = await updateEnrollmentRegularSlots(db,swimmer.swimmerId,[oldSlot],"2027-03",now);
  assert(changed);
  assert.deepEqual(enrollmentForMonth(changed,NEXT).regularSlots,[newSlot]);
  assert.deepEqual(enrollmentForMonth(changed,"2027-02").regularSlots,[newSlot]);
  assert.deepEqual(enrollmentForMonth(changed,"2027-03").regularSlots,[oldSlot]);
  assert.deepEqual(enrollmentForMonth(changed,"2027-04").regularSlots,[oldSlot]);
  assert.equal(enrollmentForMonth(changed,CURRENT).regularSlots,undefined);
  assert(writes.every(path => path === `tuition_v2_swimmer_enrollment/${swimmer.swimmerId}`));
  for (const [path,value] of before) if (!writes.includes(path)) assert.deepEqual(data.get(path),value,path);
});

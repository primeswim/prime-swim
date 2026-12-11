import type { Firestore } from "firebase-admin/firestore";
import { normalizeSiblingIds, getSwimmerEnrollmentMillis } from "@/lib/swimmer-siblings";
import { isSwimmerEligibleForMonthlyTuition } from "@/lib/membership";
import { commitWrites, withoutUndefined } from "@/lib/tuition-v2/firestore-utils";
import {
  TUITION_V2_ENROLLMENT_COLLECTION,
  TUITION_V2_SETTINGS_COLLECTION,
  TUITION_V2_SETTINGS_DOC,
} from "@/lib/tuition-v2/constants";
import { currentCalendarMonth } from "@/lib/tuition-v2/shared-ui";
import type { TuitionV2SwimmerEnrollment, TuitionV2WeeklySlot } from "@/lib/tuition-v2/types";
import { isAssignedSwimmerLevel } from "@/lib/swimmer-levels";

import { normalizeWeeklySlots } from "./templates";
import { loadLevelPlans } from "./month-service";
import { enrollmentForMonth } from "./enrollment-schedule";
import { normalizeBillingMonth } from "./shared-ui";
import { validTrainingStartDate } from "./enrollment-schedule";

function normalizeWeekdays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((n): n is number => typeof n === "number" && n >= 0 && n <= 6).sort((a, b) => a - b);
}

function enrollmentFromRoster(
  swimmerId: string,
  data: Record<string, unknown>
): TuitionV2SwimmerEnrollment | null {
  const level = typeof data.level === "string" ? data.level.trim() : "";
  if (!isAssignedSwimmerLevel(level)) return null;

  const swimmerName =
    [data.childFirstName, data.childLastName]
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .join(" ")
      .trim() || swimmerId;
  const parentName =
    (typeof data.parentName === "string" && data.parentName.trim()) ||
    [data.parentFirstName, data.parentLastName]
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .join(" ")
      .trim() ||
    "";
  const parentEmailRaw =
    (typeof data.parentEmail === "string" && data.parentEmail.trim()) ||
    (Array.isArray(data.parentEmails)
      ? data.parentEmails.find((x: unknown) => typeof x === "string" && x.includes("@"))
      : "") ||
    "";
  const parentEmail = typeof parentEmailRaw === "string" ? parentEmailRaw.trim() : "";

  return {
    swimmerId,
    swimmerName,
    level,
    parentName,
    parentEmail,
    regularWeekdays: normalizeWeekdays(data.trainingWeekdays),
    siblingIds: normalizeSiblingIds(data.siblingIds, swimmerId),
    enrollmentMillis: getSwimmerEnrollmentMillis(data),
    active: true,
  };
}

export function parseEnrollmentDoc(
  swimmerId: string,
  raw: Record<string, unknown> | undefined
): TuitionV2SwimmerEnrollment | null {
  if (!raw) return null;
  const level = typeof raw.level === "string" ? raw.level.trim() : "";
  if (!isAssignedSwimmerLevel(level)) return null;
  const swimmerName =
    (typeof raw.swimmerName === "string" && raw.swimmerName.trim()) || swimmerId;
  return {
    swimmerId,
    swimmerName,
    level,
    parentName: typeof raw.parentName === "string" ? raw.parentName : "",
    parentEmail: typeof raw.parentEmail === "string" ? raw.parentEmail : "",
    regularWeekdays: normalizeWeekdays(raw.regularWeekdays),
    trainingStartDate: validTrainingStartDate(raw.trainingStartDate) ? raw.trainingStartDate : undefined,
    trainingStartRequired: raw.trainingStartRequired === true,
    unavailableWeekdays: normalizeWeekdays(raw.unavailableWeekdays).length
      ? normalizeWeekdays(raw.unavailableWeekdays)
      : undefined,
    ratePerHourOverride:
      typeof raw.ratePerHourOverride === "number" && raw.ratePerHourOverride > 0
        ? raw.ratePerHourOverride
        : raw.ratePerHourOverride === null
          ? null
          : undefined,
    siblingIds: Array.isArray(raw.siblingIds)
      ? raw.siblingIds.filter((id): id is string => typeof id === "string")
      : [],
    enrollmentMillis:
      typeof raw.enrollmentMillis === "number" ? raw.enrollmentMillis : undefined,
    active: raw.active !== false,
    levelByMonth: readLevelByMonth(raw.levelByMonth),
    weekdaysByMonth: readWeekdaysByMonth(raw.weekdaysByMonth),
    regularSlotsByMonth: readSlotsByMonth(raw.regularSlotsByMonth),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
  };
}

function readLevelByMonth(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [month, level] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}$/.test(month) || !isAssignedSwimmerLevel(level)) continue;
    out[month] = level.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function readWeekdaysByMonth(raw: unknown): Record<string, number[]> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, number[]> = {};
  for (const [month, days] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const normalized = normalizeWeekdays(days);
    out[month] = normalized;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Pin the level a month already started with. Later months keep the new level. */
export function shouldPinCurrentMonthLevel(
  previousLevel: string | undefined,
  nextLevel: string,
  alreadyPinned: unknown
): boolean {
  if (!previousLevel || previousLevel === nextLevel) return false;
  return !(typeof alreadyPinned === "string" && alreadyPinned.trim().length > 0);
}

/**
 * Keep the training days a month already started with.
 * A later change in the same month does not overwrite that pin.
 */
export function weekdaysByMonthAfterChange(
  enrollment: Pick<TuitionV2SwimmerEnrollment, "regularWeekdays" | "weekdaysByMonth">,
  nextWeekdays: number[],
  currentMonth: string
): Record<string, number[]> {
  const sorted = normalizeWeekdays(nextWeekdays);
  const weekdaysByMonth = { ...(enrollment.weekdaysByMonth ?? {}) };
  const previous = normalizeWeekdays(enrollment.regularWeekdays);
  const sameDays =
    previous.length === sorted.length && previous.every((day, index) => day === sorted[index]);
  if (!sameDays && !weekdaysByMonth[currentMonth]) {
    weekdaysByMonth[currentMonth] = previous;
  }
  return weekdaysByMonth;
}

export { enrollmentForMonth } from "./enrollment-schedule";

/**
 * Keep tuition_v2_swimmer_enrollment in sync with active team roster.
 * Creates V2 docs for new active swimmers; marks frozen swimmers inactive.
 * Does not modify swimmers collection or V1 tuition data.
 */
export type RosterSyncDelta = {
  created: string[];
  updated: string[];
  deactivated: string[];
  levelChanged: string[];
  skipped?: boolean;
};

const ROSTER_SYNC_TTL_MS = 10 * 60 * 1000;

export async function syncActiveSwimmerEnrollments(db: Firestore): Promise<RosterSyncDelta> {
  const [swimmersSnap, existingSnap] = await Promise.all([
    db.collection("swimmers").get(),
    db.collection(TUITION_V2_ENROLLMENT_COLLECTION).get(),
  ]);
  const existingById = new Map(existingSnap.docs.map((d) => [d.id, d.data()]));
  const now = new Date().toISOString();
  const writes: Parameters<typeof commitWrites>[1] = [];
  const created: string[] = [];
  const updated: string[] = [];
  const deactivated: string[] = [];
  const levelChanged: string[] = [];

  for (const doc of swimmersSnap.docs) {
    const data = doc.data();
    const existing = existingById.get(doc.id);
    const eligible =
      isSwimmerEligibleForMonthlyTuition(data) && isAssignedSwimmerLevel(data.level);

    if (!eligible) {
      if (existing && existing.active !== false) {
        writes.push({
          type: "set",
          ref: db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(doc.id),
          data: { active: false, updatedAt: now },
          merge: true,
        });
        deactivated.push(doc.id);
      }
      continue;
    }

    const fromRoster = enrollmentFromRoster(doc.id, data);
    if (!fromRoster) continue;

    if (!existing) {
      writes.push({
        type: "set",
        ref: db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(doc.id),
        data: withoutUndefined({ ...fromRoster, trainingStartRequired: true, updatedAt: now }),
      });
      created.push(doc.id);
      continue;
    }

    const same =
      existing.swimmerName === fromRoster.swimmerName &&
      existing.level === fromRoster.level &&
      existing.parentName === fromRoster.parentName &&
      existing.parentEmail === fromRoster.parentEmail &&
      JSON.stringify(existing.siblingIds ?? []) === JSON.stringify(fromRoster.siblingIds ?? []) &&
      existing.active !== false;
    if (same) continue;
    updated.push(doc.id);
    if (existing.level !== fromRoster.level) levelChanged.push(doc.id);

    writes.push({
      type: "set",
      ref: db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(doc.id),
      data: {
        swimmerName: fromRoster.swimmerName,
        level: fromRoster.level,
        parentName: fromRoster.parentName,
        parentEmail: fromRoster.parentEmail,
        siblingIds: fromRoster.siblingIds,
        enrollmentMillis: fromRoster.enrollmentMillis,
        active: true,
        ...(shouldPinCurrentMonthLevel(existing.level, fromRoster.level, existing.levelByMonth?.[currentCalendarMonth()])
          ? { levelByMonth: { ...(existing.levelByMonth ?? {}), [currentCalendarMonth()]: existing.level } }
          : {}),
        updatedAt: now,
      },
      merge: true,
    });
  }

  if (writes.length > 0) await commitWrites(db, writes);
  return { created, updated, deactivated, levelChanged };
}

/** Skip full swimmers scan if a roster sync ran recently (Review page opens). */
export async function syncActiveSwimmerEnrollmentsIfStale(
  db: Firestore,
  options?: { force?: boolean; ttlMs?: number }
): Promise<RosterSyncDelta> {
  const ttl = options?.ttlMs ?? ROSTER_SYNC_TTL_MS;
  const settingsRef = db.collection(TUITION_V2_SETTINGS_COLLECTION).doc(TUITION_V2_SETTINGS_DOC);
  if (!options?.force) {
    const settings = await settingsRef.get();
    const last = settings.data()?.lastRosterSyncAt;
    const lastMs = typeof last === "string" ? Date.parse(last) : NaN;
    if (Number.isFinite(lastMs) && Date.now() - lastMs < ttl) {
      return { created: [], updated: [], deactivated: [], levelChanged: [], skipped: true };
    }
  }
  const delta = await syncActiveSwimmerEnrollments(db);
  await settingsRef.set({ lastRosterSyncAt: new Date().toISOString() }, { merge: true });
  return delta;
}

/** Create/update one V2 enrollment from a swimmer doc. Returns the enrollment if active. */
export async function upsertEnrollmentFromSwimmer(
  db: Firestore,
  swimmerId: string
): Promise<TuitionV2SwimmerEnrollment | null> {
  const snap = await db.collection("swimmers").doc(swimmerId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  const eligible =
    isSwimmerEligibleForMonthlyTuition(data) && isAssignedSwimmerLevel(data.level);
  const now = new Date().toISOString();

  if (!eligible) {
    await db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(swimmerId).set(
      { active: false, updatedAt: now },
      { merge: true }
    );
    return null;
  }

  const fromRoster = enrollmentFromRoster(swimmerId, data);
  if (!fromRoster) return null;
  const existingSnap = await db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(swimmerId).get();
  const previous = parseEnrollmentDoc(swimmerId, existingSnap.data());
  // Preserve V2 training days, start date, pricing and month history when roster details change.
  const merged: TuitionV2SwimmerEnrollment = {
    ...previous,
    ...fromRoster,
    regularWeekdays: previous?.regularWeekdays ?? fromRoster.regularWeekdays,
    trainingStartRequired: previous?.trainingStartRequired ?? !previous,
    levelByMonth: previous?.levelByMonth,
    updatedAt: now,
  };
  const month = currentCalendarMonth();
  if (shouldPinCurrentMonthLevel(previous?.level, merged.level, previous?.levelByMonth?.[month])) {
    merged.levelByMonth = { ...previous?.levelByMonth, [month]: previous!.level };
  }
  await saveSwimmerEnrollment(db, merged);
  return merged;
}

/** Read enrollments only — no roster sync (cheap). */
export async function listSwimmerEnrollments(db: Firestore): Promise<TuitionV2SwimmerEnrollment[]> {
  const snap = await db.collection(TUITION_V2_ENROLLMENT_COLLECTION).get();
  const out: TuitionV2SwimmerEnrollment[] = [];
  for (const doc of snap.docs) {
    const parsed = parseEnrollmentDoc(doc.id, doc.data());
    if (parsed && parsed.active !== false) out.push(parsed);
  }
  out.sort((a, b) => a.swimmerName.localeCompare(b.swimmerName));
  return out;
}

/** Active swimmers for V2 tuition. Sync roster only when syncRoster is true. */
export async function loadSwimmerEnrollments(
  db: Firestore,
  options?: { syncRoster?: boolean }
): Promise<TuitionV2SwimmerEnrollment[]> {
  if (options?.syncRoster) await syncActiveSwimmerEnrollments(db);
  return listSwimmerEnrollments(db);
}

export async function saveSwimmerEnrollment(
  db: Firestore,
  enrollment: TuitionV2SwimmerEnrollment
): Promise<void> {
  await db
    .collection(TUITION_V2_ENROLLMENT_COLLECTION)
    .doc(enrollment.swimmerId)
    .set(
      withoutUndefined({
        ...enrollment,
        updatedAt: new Date().toISOString(),
      }),
      { merge: true }
    );
}

/** Update default training weekdays (V2-only; does not touch swimmers collection). */
export async function updateEnrollmentRegularWeekdays(
  db: Firestore,
  swimmerId: string,
  regularWeekdays: number[],
  trainingStartDate?: string
): Promise<TuitionV2SwimmerEnrollment | null> {
  const ref = db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(swimmerId);
  const snap = await ref.get();
  if (!snap.exists) return null;

  const parsed = parseEnrollmentDoc(swimmerId, snap.data());
  if (!parsed || parsed.active === false) return null;

  const sorted = normalizeWeekdays(regularWeekdays);
  // Initial training-day setup belongs to the first training date, including
  // a start later this month; there is no prior training plan to preserve.
  const weekdaysByMonth = parsed.trainingStartRequired && !parsed.trainingStartDate
    ? { ...parsed.weekdaysByMonth, [currentCalendarMonth()]: sorted }
    : weekdaysByMonthAfterChange(parsed, sorted, currentCalendarMonth());
  // An explicitly supplied date applies the saved days from that month,
  // including on a retry where the date itself has not changed. Otherwise a
  // stale month pin silently defeats both Save and Recalculate.
  if (trainingStartDate !== undefined && validTrainingStartDate(trainingStartDate)) {
    const effectiveMonth = trainingStartDate.slice(0, 7);
    for (const month of Object.keys(weekdaysByMonth)) {
      if (month >= effectiveMonth) weekdaysByMonth[month] = sorted;
    }
    weekdaysByMonth[effectiveMonth] = sorted;
  }
  const updated: TuitionV2SwimmerEnrollment = {
    ...parsed,
    regularWeekdays: sorted,
    ...(trainingStartDate !== undefined ? { trainingStartDate, trainingStartRequired: true } : {}),
    weekdaysByMonth,
  };
  await saveSwimmerEnrollment(db, updated);
  return updated;
}

function readSlotsByMonth(raw: unknown): Record<string, TuitionV2WeeklySlot[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return Object.fromEntries(Object.entries(raw).filter(([month]) => normalizeBillingMonth(month))
    .map(([month, slots]) => [month, normalizeWeeklySlots(slots)]));
}

/** Explicit recurring times are future-only. Never refresh an already-started month. */
export async function updateEnrollmentRegularSlots(
  db: Firestore, swimmerId: string, raw: unknown, effectiveMonth: string,
  now = new Date()
): Promise<TuitionV2SwimmerEnrollment | null> {
  if (normalizeBillingMonth(effectiveMonth) !== effectiveMonth || effectiveMonth <= currentCalendarMonth(now)) {
    throw new Error("Time selections must take effect in a future month");
  }
  const slots = normalizeWeeklySlots(raw);
  if (!Array.isArray(raw) || slots.length !== raw.length) throw new Error("Invalid training slots");
  const key = (slot: TuitionV2WeeklySlot) => JSON.stringify([slot.weekday, slot.timeSlot, slot.location]);
  if (slots.some(slot => !Number.isInteger(slot.weekday)) || new Set(slots.map(key)).size !== slots.length) {
    throw new Error("Invalid or duplicate training slots");
  }
  if (new Set(slots.map(slot => slot.weekday)).size !== slots.length) {
    throw new Error("Choose only one training time per weekday");
  }
  const snap = await db.collection(TUITION_V2_ENROLLMENT_COLLECTION).doc(swimmerId).get();
  const enrollment = parseEnrollmentDoc(swimmerId, snap.data());
  if (!enrollment || enrollment.active === false) return null;
  const plans = await loadLevelPlans(db, effectiveMonth);
  const available = plans.find(plan => plan.level === enrollmentForMonth(enrollment, effectiveMonth).level)?.weeklySlots ?? [];
  if (slots.some(slot => !available.some(option => key(slot) === key(option)))) {
    throw new Error("Selected time is not offered for this level");
  }
  const updated = { ...enrollment, regularSlotsByMonth: {
    ...enrollment.regularSlotsByMonth, [effectiveMonth]: slots,
  } };
  await saveSwimmerEnrollment(db, updated);
  return updated;
}

import { getBillableSessionsForSwimmer } from "./calculate-engine";
import type { SchedulePeriodCoverage } from "./session-generator";
import type { TuitionV2Session, TuitionV2SwimmerEnrollment, TuitionV2SwimmerResponse } from "./types";

export function sessionOptionLabel(session: TuitionV2Session): string {
  return `${session.date} · ${session.timeSlot} · ${session.location}`;
}

/** Validate new response saves; do not rewrite historical responses or billing. */
export function swimmerResponseError(
  enrollment: TuitionV2SwimmerEnrollment, sessions: TuitionV2Session[],
  response: TuitionV2SwimmerResponse, coverage: SchedulePeriodCoverage
): string | null {
  if (!response || response.swimmerId !== enrollment.swimmerId) return "Invalid swimmer response";
  if (response.adjustments !== undefined && !Array.isArray(response.adjustments)) return "Invalid adjustments";
  const eligible = new Map(sessions.filter(session => !session.cancelled &&
    (!enrollment.trainingStartDate || session.date >= enrollment.trainingStartDate)).map(session => [session.id, session]));
  const baseline = getBillableSessionsForSwimmer(enrollment, sessions, null, coverage.explicit, coverage.periodDatesByLevel);
  const baselineIds = new Set(baseline.map(session => session.id));
  const sourceIds = new Set<string>();
  const targetIds = new Set<string>();
  for (const adj of response.adjustments ?? []) {
    if (!adj || !["skip_session", "swap_session", "add_session"].includes(adj.type)) return "Invalid adjustment type";
    if (adj.type !== "add_session") {
      if (adj.fromSessionId && sourceIds.has(adj.fromSessionId)) return "This session is already adjusted. Remove its previous adjustment first.";
      if (adj.fromSessionId) sourceIds.add(adj.fromSessionId);
      if (!adj.fromSessionId || !eligible.has(adj.fromSessionId) || !baselineIds.has(adj.fromSessionId)) return "Choose an assigned session to skip or swap";
    }
    if (adj.type !== "skip_session") {
      if (adj.toSessionId && targetIds.has(adj.toSessionId)) return "This target session is already selected";
      if (adj.toSessionId) targetIds.add(adj.toSessionId);
      if (!adj.toSessionId || !eligible.has(adj.toSessionId)) return "Choose an available target session";
      if (adj.type === "swap_session" && adj.fromSessionId === adj.toSessionId) return "Choose a different session to swap to";
    }
  }
  for (const target of targetIds) {
    if (baselineIds.has(target) && !sourceIds.has(target)) return "The swimmer already attends this target session";
  }
  const final = getBillableSessionsForSwimmer(enrollment, sessions, response, coverage.explicit, coverage.periodDatesByLevel);
  const targetDates = new Set((response.adjustments ?? []).filter(adj => adj.type !== "skip_session")
    .map(adj => eligible.get(adj.toSessionId!)?.date));
  const dates = new Set<string>();
  for (const session of final) {
    if (dates.has(session.date) && targetDates.has(session.date)) return "A swimmer can attend only one session per date. Use swap to change the time.";
    dates.add(session.date);
  }
  return null;
}

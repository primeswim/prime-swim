"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { getBillableSessionsForSwimmer } from "@/lib/tuition-v2/calculate-engine";
import { sessionOptionLabel, swimmerResponseError } from "@/lib/tuition-v2/response-options";
import type { SchedulePeriodCoverage } from "@/lib/tuition-v2/session-generator";
import type { TuitionV2Session, TuitionV2SwimmerEnrollment, TuitionV2SwimmerResponse } from "@/lib/tuition-v2/types";

export function SessionResponseEditor({ enrollment, sessions, response, coverage, onChange, disabled = false }: {
  enrollment: TuitionV2SwimmerEnrollment; sessions: TuitionV2Session[]; response: TuitionV2SwimmerResponse;
  coverage: SchedulePeriodCoverage; onChange: (response: TuitionV2SwimmerResponse) => void; disabled?: boolean;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const adjustments = response.adjustments ?? [];
  const assigned = getBillableSessionsForSwimmer(enrollment, sessions, null, coverage.explicit, coverage.periodDatesByLevel);
  const attending = getBillableSessionsForSwimmer(enrollment, sessions, response, coverage.explicit, coverage.periodDatesByLevel);
  const change = (next: NonNullable<TuitionV2SwimmerResponse["adjustments"]>) => {
    const proposed = { ...response, adjustments: next };
    const validationError = swimmerResponseError(enrollment, sessions, proposed, coverage);
    if (validationError) { setError(validationError); return; }
    setError(""); onChange(proposed);
  };
  const label = (id?: string) => {
    const session = sessions.find(item => item.id === id);
    return session ? sessionOptionLabel(session) : "Unavailable session";
  };
  return <div className="space-y-4">
    <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">Coach tools: Skip and Swap adjust planned sessions and tuition. Routine absences reported by text are recorded in Attendance. Skip remains available here for coach adjustments.</p>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    <div><h3 className="text-sm font-medium mb-2">Assigned sessions — skip or restore one date and time</h3>
      {assigned.length ? <div className="divide-y rounded-md border">{assigned.map(session => {
        const index = adjustments.findIndex(adj => adj.fromSessionId === session.id);
        const adjustment = adjustments[index];
        return <div key={session.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
          <span>{sessionOptionLabel(session)}{adjustment && <span className="ml-2 text-amber-700">{adjustment.type === "skip_session" ? "Skipped" : "Swapped"}</span>}</span>
          <Button size="sm" variant="outline" disabled={disabled}
            aria-label={`${index >= 0 ? "Restore" : "Skip"} ${enrollment.swimmerName} ${session.date} ${session.timeSlot}`}
            onClick={() => change(index >= 0 ? adjustments.filter((_, i) => i !== index) : [...adjustments, { type: "skip_session", fromSessionId: session.id }])}>
            {index >= 0 ? "Restore" : "Skip"}
          </Button>
        </div>;
      })}</div> : <p className="text-xs text-muted-foreground">No assigned sessions for this month.</p>}
    </div>
    {adjustments.length > 0 && <div className="space-y-2"><h3 className="text-sm font-medium">Temporary adjustments</h3>
      {adjustments.map((adj, index) => <div key={index} className="flex items-center justify-between gap-2 rounded-md border p-3 text-xs">
        <span>{adj.type === "skip_session" ? "Skip" : adj.type === "swap_session" ? "Swap" : "Add"}: {adj.fromSessionId && label(adj.fromSessionId)}{adj.toSessionId && <>{adj.fromSessionId ? " → " : ""}{label(adj.toSessionId)}</>}</span>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => change(adjustments.filter((_, i) => i !== index))}>Remove</Button>
      </div>)}
    </div>}
    <div className="space-y-3 border-t pt-4"><h3 className="text-sm font-medium">Swap one session</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-xs">From<select aria-label={`Swap from ${enrollment.swimmerName}`} value={from} disabled={disabled}
          className="mt-1 h-9 w-full max-w-full rounded-md border bg-background px-2 text-xs"
          onChange={event => { setFrom(event.target.value); setTo(""); }}>
          <option value="">Choose assigned session…</option>
          {assigned.filter(session => !adjustments.some(adj => adj.fromSessionId === session.id)).map(session => <option key={session.id} value={session.id}>{sessionOptionLabel(session)}</option>)}
        </select></label>
        <label className="text-xs">To<select aria-label={`Swap to ${enrollment.swimmerName}`} value={to} disabled={disabled || !from}
          className="mt-1 h-9 w-full max-w-full rounded-md border bg-background px-2 text-xs" onChange={event => setTo(event.target.value)}>
          <option value="">Choose a different date or time…</option>
          {sessions.filter(session => !session.cancelled && session.level === enrollment.level && session.id !== from &&
            (!enrollment.trainingStartDate || session.date >= enrollment.trainingStartDate) &&
            !attending.some(booked => booked.id !== from && booked.date === session.date))
            .map(session => <option key={session.id} value={session.id}>{sessionOptionLabel(session)}</option>)}
        </select></label>
      </div>
      <Button size="sm" variant="outline" disabled={disabled || !from || !to} onClick={() => {
        change([...adjustments, { type: "swap_session", fromSessionId: from, toSessionId: to }]); setFrom(""); setTo("");
      }}>Apply swap for {enrollment.swimmerName}</Button>
      <p className="text-xs text-muted-foreground">Use Swap to change the hour on a date. It replaces the original session; it does not add a second class that day.</p>
    </div>
  </div>;
}

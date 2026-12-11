"use client";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { selectSlotForWeekday, setWeekdayAttendance } from "@/lib/tuition-v2/slot-selection";
import type { TuitionV2WeeklySlot } from "@/lib/tuition-v2/types";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function TrainingSlotPicker({ swimmerName, effectiveMonth, availableSlots, selectedSlots, saving, onChange, onSave }: {
  swimmerName: string;
  effectiveMonth: string;
  availableSlots: TuitionV2WeeklySlot[];
  selectedSlots: TuitionV2WeeklySlot[];
  saving: boolean;
  onChange: (slots: TuitionV2WeeklySlot[]) => void;
  onSave: () => void;
}) {
  const id = useId();
  const weekdays = [...new Set(availableSlots.map(slot => slot.weekday))].sort((a, b) => a - b);
  return <fieldset className="min-w-0 space-y-3 xl:min-w-64" disabled={saving}>
    <legend className="text-xs mb-2">Fixed weekly schedule from {effectiveMonth}. Repeats each month until changed.</legend>
    {availableSlots.length === 0 && <p className="text-xs text-muted-foreground">Add times to the future month’s level plan first.</p>}
    {weekdays.map(weekday => {
      const attending = selectedSlots.some(slot => slot.weekday === weekday);
      return <div key={weekday} className="space-y-2 rounded-md border p-3">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="h-4 w-4 accent-slate-900" disabled={saving}
            aria-label={`${swimmerName}: train on ${WEEKDAYS[weekday]}`} checked={attending}
            onChange={event => onChange(setWeekdayAttendance(selectedSlots, availableSlots, weekday, event.target.checked))} />
          {WEEKDAYS[weekday]}
        </label>
        {attending && <div role="group" aria-label={`${WEEKDAYS[weekday]} training time for ${swimmerName}`} className="space-y-2 pl-6">
          {availableSlots.filter(slot => slot.weekday === weekday).map((slot, index) =>
            <label key={index} className="flex items-center gap-2 text-xs">
              <input type="radio" name={`${id}-${weekday}`} className="h-4 w-4 accent-slate-900" disabled={saving}
                aria-label={`${swimmerName}: ${WEEKDAYS[weekday]} ${slot.timeSlot} at ${slot.location}`}
                checked={selectedSlots.some(s => s.weekday === weekday && s.timeSlot === slot.timeSlot && s.location === slot.location)}
                onChange={() => onChange(selectSlotForWeekday(selectedSlots, weekday, slot))} />
              {slot.timeSlot} · {slot.location}
            </label>
          )}
        </div>}
      </div>;
    })}
    <Button size="sm" disabled={saving || availableSlots.length === 0} onClick={onSave}>{saving ? "Saving…" : "Save fixed schedule"}</Button>
    <p className="text-xs text-muted-foreground">Check a weekday to attend, then choose one time. Uncheck it to remove that weekday from this fixed plan. Existing months stay unchanged. For one-off absences, use Attendance. Schedule-period overrides still apply.</p>
  </fieldset>;
}

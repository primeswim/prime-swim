import type { TuitionV2WeeklySlot } from "./types";

/** Replace a weekday's recurring time; undefined means not attending that day. */
export function selectSlotForWeekday(
  selected: TuitionV2WeeklySlot[],
  weekday: number,
  slot?: TuitionV2WeeklySlot
): TuitionV2WeeklySlot[] {
  const remaining = selected.filter(item => item.weekday !== weekday);
  return (slot ? [...remaining, slot] : remaining).sort((a, b) => a.weekday - b.weekday);
}

/** One weekday toggle owns attendance; its time choices never include an opposing attendance option. */
export function setWeekdayAttendance(
  selected: TuitionV2WeeklySlot[], available: TuitionV2WeeklySlot[], weekday: number, attending: boolean
): TuitionV2WeeklySlot[] {
  if (!attending) return selectSlotForWeekday(selected, weekday);
  const previous = selected.find(slot => slot.weekday === weekday);
  const offered = available.filter(slot => slot.weekday === weekday);
  const choice = offered.find(slot => previous && slot.timeSlot === previous.timeSlot && slot.location === previous.location) ?? offered[0];
  return selectSlotForWeekday(selected, weekday, choice);
}

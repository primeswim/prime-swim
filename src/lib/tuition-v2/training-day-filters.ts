/** View-only filtering: retain row objects so unsaved edits survive filter changes. */
export function filterTrainingDayRows<T extends { swimmerName: string; level: string }>(
  rows: T[], level: string, name: string
): T[] {
  const query = name.trim().toLowerCase();
  return rows.filter(row => (!level || row.level === level) &&
    (!query || row.swimmerName.toLowerCase().includes(query)));
}

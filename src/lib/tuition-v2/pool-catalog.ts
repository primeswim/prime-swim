import type { Firestore } from "firebase-admin/firestore";
import { TUITION_V2_SETTINGS_COLLECTION } from "./constants";

export const POOL_CATALOG_DOC = "pools";
export function normalizedPoolName(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Pool name is required");
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 120) throw new Error("Pool name must contain 1–120 characters");
  return name;
}
function namesFrom(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((name): name is string => typeof name === "string" && name.trim().length > 0))].sort((a, b) => a.localeCompare(b));
}
export async function loadPoolCatalog(db: Firestore): Promise<string[]> {
  const snap = await db.collection(TUITION_V2_SETTINGS_COLLECTION).doc(POOL_CATALOG_DOC).get();
  return namesFrom(snap.data()?.names);
}
/** Append only: never rename locations in existing plans, invoices or enrollment. */
export async function addPoolToCatalog(db: Firestore, raw: unknown): Promise<string[]> {
  const name = normalizedPoolName(raw);
  const ref = db.collection(TUITION_V2_SETTINGS_COLLECTION).doc(POOL_CATALOG_DOC);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const names = namesFrom(snap.data()?.names);
    if (names.some(existing => existing.toLowerCase() === name.toLowerCase())) {
      throw new Error("This pool is already in the list");
    }
    const next = [...names, name].sort((a, b) => a.localeCompare(b));
    tx.set(ref, { names: next, updatedAt: new Date().toISOString() }, { merge: true });
    return next;
  });
}

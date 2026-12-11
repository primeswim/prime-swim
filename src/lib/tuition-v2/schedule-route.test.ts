/** Offline route contract test: no Firebase initialization or derived-data writes. */
import assert from "node:assert/strict";
import Module from "node:module";

async function main() {
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  const calls: unknown[][] = [];
  let authorized = true;
  let found = true;
  let invalid = false;
  const db = { collection: () => { throw new Error("Time save must not access old invoice or roster path"); } };
  loader._load = function(id, ...args) {
    if (id === "@/lib/firebaseAdmin") return { adminDb: db };
    if (id === "@/lib/tuition-v2/admin-auth") return {
      requireTuitionV2Admin: async () => { if (!authorized) throw new Error("Unauthorized"); return "fixture@example.invalid"; },
      authErrorResponse: (error: Error) => error.message === "Unauthorized" ? { error: "Unauthorized", status: 401 } : null,
      parseMonthParam: (value: unknown) => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null,
    };
    if (id === "@/lib/tuition-v2/enrollment-service") return {
      updateEnrollmentRegularSlots: async (...values: unknown[]) => {
        calls.push(values);
        if (invalid) throw new Error("Time selections must take effect in a future month");
        return found ? { swimmerId: "fixture-only" } : null;
      },
      updateEnrollmentRegularWeekdays: () => { throw new Error("Time save must not change legacy training days or start date"); },
    };
    if (id === "@/lib/tuition-v2/refresh-month") return {
      openBillingMonths: () => { throw new Error("Time save must not enumerate open billing months"); },
      refreshMonthDerivedData: () => { throw new Error("Time save must not recalculate invoices or rosters"); },
    };
    return original.call(this, id, ...args);
  };
  try {
    const { PATCH } = await import("../../app/api/admin/tuition-v2/enrollments/[swimmerId]/route");
    const slots = [{ weekday: 1, timeSlot: "6-7PM", location: "Test pool" }];
    const request = (body: unknown) => new Request("http://localhost/api/admin/tuition-v2/enrollments/fixture-only", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const ctx = { params: Promise.resolve({ swimmerId: "fixture-only" }) };
    const body = { regularSlots: slots, effectiveMonth: "2027-01", refreshMonth: "2026-12", trainingStartDate: "2026-12-01" };
    const response = await PATCH(request(body), ctx);
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [[db, "fixture-only", slots, "2027-01"]]);
    assert.match((await response.json()).billingNotice, /2027-01/);
    assert.equal((await PATCH(request({ regularSlots: slots }), ctx)).status, 400);
    assert.equal(calls.length, 1, "missing effective month causes zero service calls");
    invalid = true;
    assert.equal((await PATCH(request(body), ctx)).status, 400);
    invalid = false; found = false;
    assert.equal((await PATCH(request(body), ctx)).status, 404);
    authorized = false;
    const count = calls.length;
    assert.equal((await PATCH(request(body), ctx)).status, 401);
    assert.equal(calls.length, count, "authentication runs before mutation");
    console.log("schedule route tests passed (no current-month refresh, day/start rewrite, or production Firebase access)");
  } finally { loader._load = original; }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

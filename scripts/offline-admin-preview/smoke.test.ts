/** Exercise the original admin API handlers against the offline fixture DB. */
import assert from "node:assert/strict";
import Module from "node:module";
import { getOfflineDb, sandbox } from "./store";

async function main() {
  const NativeDate = Date;
  const frozen = NativeDate.parse("2026-12-11T20:00:00Z");
  globalThis.Date = new Proxy(NativeDate, {
    construct(target, args) { return Reflect.construct(target, args.length ? args : [frozen]); },
    get(target, key) { return key === "now" ? () => frozen : Reflect.get(target, key); },
  });
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  try {
    await sandbox({action:"reset"});
    const db = await getOfflineDb();
    loader._load = function(id, ...args) {
      if (id === "@/lib/firebaseAdmin") return { adminDb: db };
      if (id === "@/lib/tuition-v2/admin-auth") return {
        requireTuitionV2Admin: async (req: Request) => { assert.equal(req.headers.get("authorization"), "Bearer fixture-only"); return "fixture@example.invalid"; },
        authErrorResponse: () => null,
        parseMonthParam: (raw: string) => raw.replace("_", "-"),
      };
      return original.call(this, id, ...args);
    };
    const monthApi = await import("../../src/app/api/admin/tuition-v2/months/[month]/route");
    const planApi = await import("../../src/app/api/admin/tuition-v2/months/[month]/level-plans/route");
    const poolApi = await import("../../src/app/api/admin/tuition-v2/pools/route");
    const enrollmentApi = await import("../../src/app/api/admin/tuition-v2/enrollments/[swimmerId]/route");
    const responsesApi = await import("../../src/app/api/admin/tuition-v2/months/[month]/swimmer-responses/route");
    const invoiceApi = await import("../../src/app/api/admin/tuition-v2/months/[month]/invoices/route");
    const recalcApi = await import("../../src/app/api/admin/tuition-v2/months/[month]/recalculate/route");
    const request = (method = "GET", body?: unknown) => new Request("http://localhost/api/admin/tuition-v2/test", {
      method, headers: {Authorization:"Bearer fixture-only","Content-Type":"application/json"},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    });
    const ctx = {params:Promise.resolve({month:"2027_01"})};
    const currentCtx = {params:Promise.resolve({month:"2026_12"})};
    const json = async (response: Response): Promise<any> => {
      const body = await response.json(); assert.equal(response.status,200,JSON.stringify(body)); return body;
    };
    const currentBefore = await json(await monthApi.GET(request(),currentCtx));
    const currentInvoices = await json(await invoiceApi.GET(request(),currentCtx));
    await json(await poolApi.POST(request("POST",{name:"Second Demo Pool"})));
    const plan = (await json(await planApi.GET(request(),ctx))).levelPlans[0];
    plan.weeklySlots[0].timeSlot = "5:30-6:30PM";
    const second = {weekday:1,timeSlot:"6:30-7:30PM",location:"Second Demo Pool"};
    plan.weeklySlots.push(second);
    const saved = await json(await planApi.PUT(request("PUT",{levelPlans:[plan]}),ctx));
    assert.equal(saved.levelPlans[0].weeklySlots[0].timeSlot,"5:30-6:30PM");
    assert.equal(saved.levelPlans[0].schedulePeriods.length,1,"original saved period is preserved");
    await json(await enrollmentApi.PATCH(request("PATCH",{regularSlots:[second],effectiveMonth:"2027-01"}),{params:Promise.resolve({swimmerId:"demo-ava"})}));
    await json(await recalcApi.POST(request("POST",{syncRoster:false}),ctx));
    const fixture = await sandbox();
    const session = fixture.sessions.find(s=>s.date==="2027-01-04"&&s.timeSlot===second.timeSlot)!;
    const earlier = fixture.sessions.find(s=>s.date===session.date&&s.timeSlot==="5:30-6:30PM")!;
    const saveResponse = async (adjustments: unknown[]) => json(await responsesApi.PUT(request("PUT",{responses:[{swimmerId:"demo-ava",adjustments}]}),ctx));
    const amount = async () => (await json(await invoiceApi.GET(request(),ctx))).invoices.find((invoice:any)=>invoice.swimmerId==="demo-ava").amount;
    await saveResponse([{type:"skip_session",fromSessionId:session.id}]);
    assert.equal(await amount(),180);
    await saveResponse([]); assert.equal(await amount(),240);
    await saveResponse([{type:"swap_session",fromSessionId:session.id,toSessionId:earlier.id}]);
    assert.equal(await amount(),240);
    const snapshot = await sandbox();
    const invalid = await responsesApi.PUT(request("PUT",{responses:[{swimmerId:"demo-ava",adjustments:[{type:"add_session",toSessionId:earlier.id}]}]}),ctx);
    assert.equal(invalid.status,400);
    assert.equal((await sandbox()).writeCount,snapshot.writeCount,"invalid response makes zero writes");
    await saveResponse([]);
    plan.schedulePeriods=[{startDate:"2027-01-01",endDate:"2027-01-15",trainingDates:[{date:"2027-01-06",timeSlot:"8-9PM",location:"Second Demo Pool"}]}];
    await json(await planApi.PUT(request("PUT",{levelPlans:[plan]}),ctx));
    assert.equal(await amount(),180,"period overwrite affects only dates inside its range");
    const after = await sandbox();
    assert(after.currentUnchanged); assert.equal(after.currentWrites,0);
    assert.deepEqual(await json(await monthApi.GET(request(),currentCtx)),currentBefore);
    assert.deepEqual(await json(await invoiceApi.GET(request(),currentCtx)),currentInvoices);
    console.log("Original admin API smoke passed: editable first time, pool list, single-time enrollment, skip/restore/swap, period overwrite, current-month invariance.");
  } finally { loader._load = original; globalThis.Date = NativeDate; }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

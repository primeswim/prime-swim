/** Full same-weekday time switch using original handlers, optionally the running localhost server. */
import assert from "node:assert/strict";
import Module from "node:module";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { getOfflineDb, sandbox, inspectOfflineMonth } from "./store";

const HTTP = process.argv.includes("--http");
const BASE = "http://127.0.0.1:3107";
const LEVEL = "Bronze Beginner", SWIMMER = "demo-ava";
const OLD = {weekday:1,timeSlot:"5-6PM",location:"Demo Pool"};
const NEW = {...OLD,timeSlot:"6-7PM"};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const originals: Record<string, any> = {};
async function main() {
  const NativeDate = Date;
  const frozen = NativeDate.parse("2026-12-11T20:00:00Z");
  if (!HTTP) globalThis.Date = new Proxy(NativeDate, {
    construct(target,args){return Reflect.construct(target,args.length?args:[frozen]);},
    get(target,key){return key==="now"?()=>frozen:Reflect.get(target,key);},
  });
  const loader=Module as unknown as {_load:(id:string,...args:unknown[])=>unknown};
  const original=loader._load;
  const events:string[]=[];
  try {
    if (!HTTP) {
      await sandbox({action:"reset"}); const db=await getOfflineDb();
      loader._load=function(id,...args){
        if(id==="@/lib/firebaseAdmin")return {adminDb:db};
        if(id==="@/lib/tuition-v2/admin-auth")return {
          requireTuitionV2Admin:async(req:Request)=>{assert.equal(req.headers.get("authorization"),"Bearer offline-fixture-only");return "fixture@example.invalid";},
          authErrorResponse:()=>null,parseMonthParam:(value:string)=>value.replace("_","-"),
        };
        return original.call(this,id,...args);
      };
      originals.templates=await import("../../src/app/api/admin/tuition-v2/templates/route");
      originals.plan=await import("../../src/app/api/admin/tuition-v2/months/[month]/level-plans/route");
      originals.enrollment=await import("../../src/app/api/admin/tuition-v2/enrollments/[swimmerId]/route");
      originals.recalculate=await import("../../src/app/api/admin/tuition-v2/months/[month]/recalculate/route");
    } else {
      const response=await fetch(`${BASE}/api/sandbox`,{method:"POST",headers:{"Content-Type":"application/json",Origin:BASE},body:JSON.stringify({action:"reset"})});
      assert.equal(response.status,200); await response.json();
    }
    async function call(kind:string,method:string,body?:unknown,month="2027-01") {
      const paths:Record<string,string>={templates:"templates",plan:`months/${month.replace("-","_")}/level-plans`,enrollment:`enrollments/${SWIMMER}`,recalculate:`months/${month.replace("-","_")}/recalculate`};
      const url=`${BASE}/api/admin/tuition-v2/${paths[kind]}`;
      const init={method,headers:{Authorization:"Bearer offline-fixture-only","Content-Type":"application/json",Origin:BASE},...(body===undefined?{}:{body:JSON.stringify(body)})};
      const response=HTTP?await fetch(url,init):await originals[kind][method](new Request(url,init),{params:Promise.resolve({month:month.replace("-","_"),swimmerId:SWIMMER})});
      const data=await response.json();assert.equal(response.status,200,`${kind} ${method}: ${JSON.stringify(data)}`);return data;
    }
    async function inspect(month:string):Promise<any>{
      if(!HTTP)return inspectOfflineMonth(month);
      const response=await fetch(`${BASE}/api/sandbox?inspectMonth=${month}`);assert.equal(response.status,200);return response.json();
    }
    function protectedSnapshot(value:any){
      return {records:value.records,plans:value.plans,sessions:value.sessions,swimmers:value.swimmers,invoices:value.invoices,storedRoster:value.storedRoster,computedRoster:value.computedRoster};
    }
    function checkMonth(value:any,time:string,count:number){
      const swimmer=value.swimmers.find((row:any)=>row.swimmerId===SWIMMER);
      assert.equal(swimmer.sessions.length,count,`${value.month} live session count`);
      assert(swimmer.sessions.every((session:any)=>session.weekday===1&&session.timeSlot===time),`${value.month} live times must be ${time}`);
      assert.equal(new Set(swimmer.sessions.map((session:any)=>session.date)).size,count,"no double attendance on one date");
      const invoice=value.invoices.find((row:any)=>row.swimmerId===SWIMMER);
      assert.equal(invoice.billableSessionCount,count,`${value.month} invoice count`);
      assert.equal(invoice.amount,count*60,`${value.month} fixture tuition`);
      assert(invoice.lineItems.every((line:any)=>line.timeSlot===time),`${value.month} invoice time`);
      const rows=value.storedRoster.slots.filter((slot:any)=>slot.levels.some((group:any)=>group.attendees.some((person:any)=>person.swimmerId===SWIMMER)));
      assert.equal(rows.length,count,`${value.month} persisted calendar count`);
      assert(rows.every((slot:any)=>slot.timeSlot===time),`${value.month} PERSISTED roster still uses the old time instead of ${time}`);
      const peer=value.swimmers.find((row:any)=>row.swimmerId==="demo-leo");
      assert(peer.sessions.every((session:any)=>session.timeSlot===OLD.timeSlot),"unchanged peer keeps original time");
    }
    const decemberBefore=protectedSnapshot(await inspect("2026-12"));
    checkMonth(await inspect("2026-12"),OLD.timeSlot,4);
    const templates=await call("templates","GET");
    templates.levels[LEVEL].weeklySlots=[OLD,NEW];
    await call("templates","PUT",{levels:templates.levels,syncMonth:"2027-01"});
    events.push("Added Monday 6-7PM to regular level defaults and synced January; old Monday 5-6PM retained.");
    // Remove only the sandbox's unrelated holiday-period demo to isolate ordinary Mondays.
    const janPlans=await call("plan","GET");
    janPlans.levelPlans.find((plan:any)=>plan.level===LEVEL).schedulePeriods=[];
    await call("plan","PUT",{levelPlans:janPlans.levelPlans});
    await call("enrollment","PATCH",{regularSlots:[NEW],effectiveMonth:"2027-01"});
    await call("recalculate","POST",{syncRoster:false});
    const january=await inspect("2027-01"); checkMonth(january,NEW.timeSlot,4);
    events.push("Swimmer switched to Monday 6-7PM from January; checked actual sessions, saved roster and invoice.");
    assert.deepEqual(protectedSnapshot(await inspect("2026-12")),decemberBefore,"December after January switch");
    const febPlans=await call("plan","GET",undefined,"2027-02");
    assert.deepEqual(febPlans.levelPlans.find((plan:any)=>plan.level===LEVEL).weeklySlots,[OLD,NEW]);
    await call("plan","PUT",{levelPlans:febPlans.levelPlans},"2027-02");
    await call("recalculate","POST",{syncRoster:false},"2027-02");
    const february=await inspect("2027-02");checkMonth(february,NEW.timeSlot,4);
    events.push("February generated from saved level defaults with NO swimmer re-selection; inherited Monday 6-7PM.");
    const marchPlans=await call("plan","GET",undefined,"2027-03");
    await call("plan","PUT",{levelPlans:marchPlans.levelPlans},"2027-03");
    const before={"2026-12":decemberBefore,"2027-01":protectedSnapshot(await inspect("2027-01")),"2027-02":protectedSnapshot(await inspect("2027-02"))};
    const auditIndex=(await inspect("2027-03")).writePaths.length;
    await call("enrollment","PATCH",{regularSlots:[OLD],effectiveMonth:"2027-03"});
    await call("recalculate","POST",{syncRoster:false},"2027-03");
    const march=await inspect("2027-03");checkMonth(march,OLD.timeSlot,5);
    const hashes:Record<string,unknown>={};
    for(const month of Object.keys(before)){
      const after=protectedSnapshot(await inspect(month));
      assert.deepEqual(after,before[month as keyof typeof before],`${month} changed by March switch`);
      hashes[month]={before:hash(before[month as keyof typeof before]),after:hash(after),unchanged:true};
    }
    const writes=march.writePaths.slice(auditIndex);
    assert(writes.every((item:string)=>item===`tuition_v2_swimmer_enrollment/${SWIMMER}`||item.startsWith("tuition_v2_months/2027-03")||item==="training_rosters/2027-03"),"March switch touched an earlier month's records");
    events.push("March switched back to Monday 5-6PM. December, January and February snapshots identical; write audit contains March/enrollment only.");
    const report={passed:true,mode:HTTP?"original localhost HTTP endpoints":"original handlers with in-memory database",level:LEVEL,swimmer:SWIMMER,fixtureRate:60,
      notes:["Fictional data only; no production connection, email or deployment.","Removed only the sandbox January holiday-period example to isolate the weekly recurrence scenario.","Future level defaults are set through Level Templates; February is initialized from those defaults without reselecting the swimmer."],
      months:[{month:"2026-12",time:OLD.timeSlot,sessions:4,amount:240},{month:"2027-01",time:NEW.timeSlot,sessions:4,amount:240},{month:"2027-02",time:NEW.timeSlot,sessions:4,amount:240},{month:"2027-03",time:OLD.timeSlot,sessions:5,amount:300}],protectedMonths:hashes,marchWritePaths:writes,events};
    if(process.argv.includes("--report")){
      const filename=path.resolve(`output/same-day-switch-${HTTP?"http":"integration"}-report.json`);mkdirSync(path.dirname(filename),{recursive:true});writeFileSync(filename,JSON.stringify(report,null,2)+"\n");console.log(`Report: ${filename}`);
    }
    console.log(JSON.stringify(report.months));console.log("PASS: same-day time switch; January effective, February inherited; March-only change with December/January/February byte-for-byte unchanged.");
  } finally {loader._load=original;globalThis.Date=NativeDate;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

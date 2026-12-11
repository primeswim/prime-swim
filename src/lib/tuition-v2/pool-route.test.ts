import assert from "node:assert/strict";
import Module from "node:module";
async function main() {
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  let authorized = true;
  let record: Record<string, unknown> = {names:["Demo Pool"]};
  const writes: string[] = [];
  const db = {
    collection(name:string){assert.equal(name,"tuition_v2_settings");return {doc(id:string){assert.equal(id,"pools");return {path:`${name}/${id}`,get:async()=>({data:()=>record})};}};},
    async runTransaction(fn:(tx:unknown)=>Promise<unknown>){
      const pending:(()=>void)[]=[];
      const result=await fn({get:async()=>({data:()=>structuredClone(record)}),set:(ref:{path:string},value:Record<string,unknown>)=>pending.push(()=>{writes.push(ref.path);record=structuredClone(value);})});
      pending.forEach(fn=>fn());return result;
    },
  };
  loader._load=function(id,...args){
    if(id==="@/lib/firebaseAdmin")return {adminDb:db};
    if(id==="@/lib/tuition-v2/admin-auth")return {
      requireTuitionV2Admin:async()=>{if(!authorized)throw Error("Unauthorized");return "fixture@example.invalid";},
      authErrorResponse:(e:Error)=>e.message==="Unauthorized"?{error:e.message,status:401}:null,
    };
    return original.call(this,id,...args);
  };
  try {
    const {GET,POST}=await import("../../app/api/admin/tuition-v2/pools/route");
    const request=(name:unknown)=>new Request("http://localhost/api/admin/tuition-v2/pools",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});
    assert.deepEqual(await (await GET(new Request("http://localhost/api/admin/tuition-v2/pools"))).json(),{pools:["Demo Pool"]});
    assert.equal(writes.length,0);
    assert.equal((await POST(request(" Community Pool "))).status,200);
    assert.deepEqual(writes,["tuition_v2_settings/pools"]);
    for(const invalid of ["community pool","",null,"x".repeat(121)])assert.equal((await POST(request(invalid))).status,400);
    assert.equal(writes.length,1);
    authorized=false;
    assert.equal((await POST(request("Other Pool"))).status,401);
    assert.equal((await GET(new Request("http://localhost/api/admin/tuition-v2/pools"))).status,401);
    assert.equal(writes.length,1);
    console.log("pool route tests passed: authenticated, append-only catalog, no schedule or invoice access");
  } finally {loader._load=original;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

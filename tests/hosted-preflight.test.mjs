import test from "node:test";
import assert from "node:assert/strict";
import {checkLabPair} from "../scripts/hosted-preflight.mjs";

test("lab preflight compares deployment metadata without approving production",()=>{
  const a={mode:"hosted-lab",instanceId:"lab-00001",origin:"https://a.invalid",supabaseProjectRef:"a".repeat(20),releaseDigest:"a".repeat(64),schemaLevel:43,outboundDisabled:true};
  const b={...a,instanceId:"lab-00002",origin:"https://b.invalid",supabaseProjectRef:"b".repeat(20)};
  const accepted=checkLabPair([a,b],43);
  assert.equal(accepted.ok,true);
  assert.equal(accepted.providerVerified,false);
  assert.equal(accepted.paidInvites,false);
  for (const change of [{origin:"https://A.invalid:443/"},{instanceId:a.instanceId},{schemaLevel:41},
    {supabaseProjectRef:a.supabaseProjectRef},{mode:"hosted"},{outboundDisabled:false},
    {releaseDigest:"b".repeat(64)},{extra:"ignored-private-value"}]) {
    const result=checkLabPair([a,{...b,...change}],43);
    assert.equal(result.ok,false);
    assert.ok(!JSON.stringify(result).includes("ignored-private-value"));
  }
});

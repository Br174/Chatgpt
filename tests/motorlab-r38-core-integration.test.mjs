import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {executeApprovedContinuityGraphLab} from "../templates/execution/motorlab-r38-execution-bridge-lab.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("CORE entrypoint contract invokes canonical R38 decision",()=>{const s=read("MOTORLAB_CORE_ENTRYPOINT_V1.txt");assert.match(s,/R38 CONTINUITY PILLAR ENTRYPOINT ENFORCEMENT/);assert.match(s,/Execution Continuity R38 decision/);});
test("CORE release manifest truthfully distinguishes LAB tests and global activation",()=>{const s=read("MOTORLAB_RELEASE_MANIFEST_V1.txt");assert.match(s,/R38_EXECUTION_BRIDGE=templates\/execution\/motorlab-r38-execution-bridge-lab.mjs/);assert.match(s,/R38_RELEASE_ACTIVATION=NOT_VERIFIED/);});
test("integration proof executes graph and advances, not just text",async()=>{const visited=[];const result=await executeApprovedContinuityGraphLab({operationId:"core-op",checkpointId:"cp",approved:true,tasks:[{id:"one",kind:"read"},{id:"two",kind:"read",deps:["one"]}],worker:async t=>{visited.push(t.id);return {ok:true}},nextTaskId:"three"});assert.deepEqual(visited,["one","two"]);assert.equal(result.post.dispatchAllowed,true);assert.equal(result.post.nextTaskId,"three")});

import {runMotorLabOperationR38 as run} from '../templates/execution/motorlab-r38-operation-entrypoint-lab.mjs';
import {evaluateReleaseFanout} from '../templates/execution/motorlab-release-fanout-lab.mjs';

const A='a'.repeat(40), B='b'.repeat(40), C='c'.repeat(40);
const repo='Br174/StudyBook-AI', ref='lab/current';
const ledger={repository:repo,ref,operationId:'op',checkpointId:'cp',lastVerifiedHead:A,
  decisionId:'latest-50-percent',completedTaskIds:['edit'],nextTaskId:'verify'};
const live={verified:true,repository:repo,ref,head:B,comparedBase:A,comparedHead:B,relation:'descendant'};
const stalePollicino={...ledger,ref:'lab/old',checkpointId:'old',lastVerifiedHead:C};
const base={operationId:'op',checkpointId:'cp',approved:true,resume:true,repository:repo,
  phases:[{tasks:[{id:'edit',kind:'write'},{id:'verify',kind:'integration',deps:['edit']}]}]};
const verifiedWork={repository:repo,operationId:"op",head:A,decisionId:ledger.decisionId,verified:true};
const evidence={ledger,live,verifiedWork,pollicino:stalePollicino};

test('a resumed legacy checkpoint cannot redirect work; never repeats completed work',async()=>{
  const seen=[];
  const r=await run({...base,readResumeEvidence:async()=>evidence,worker:async(t,ctx)=>{seen.push([t.id,ctx.resume]);return true}});
  assert.equal(r.decision,'AWAITING_PROJECT_VERIFICATION');
  assert.deepEqual(seen.map(([id])=>id),['verify']);
  assert.deepEqual(seen[0][1],{repository:repo,ref,expectedHead:B,decisionId:'latest-50-percent'});
});

test('wrong ref, unverified ancestry and missing live data never invoke a worker',async()=>{
  for(const [fixture,reason] of [
    [{ledger,live:{...live,ref:'lab/old'}},'RESUME_REF_MISMATCH'],
    [{ledger:{...ledger,ref:'refs/heads/main'},live:{...live,ref:'refs/heads/main'}},'RESUME_REF_MISMATCH'],
    [{ledger,live:{...live,verified:false}},'RESUME_EVIDENCE_REQUIRED'],
    [{ledger,live:{...live,conflictingWrite:true}},'RESUME_WRITE_LOCKED'],
    [{ledger,live:{...live,relation:'diverged'}},'RESUME_ANCESTRY_UNVERIFIED'],
    [{ledger,live:{...live,comparedHead:C}},'RESUME_ANCESTRY_UNVERIFIED'],
    [{ledger:{...ledger,checkpointId:'old'},live},'RESUME_CHECKPOINT_CHANGED'],
    [{ledger:{...ledger,repository:'Br174/MusicLab'},live},'RESUME_PROJECT_MISMATCH'],
    [null,'RESUME_EVIDENCE_REQUIRED'],
  ]) {
    const r=await run({...base,readResumeEvidence:async()=>fixture&&({...fixture,verifiedWork}),worker:async()=>assert.fail('stale write attempted')});
    assert.equal(r.reason,reason);
  }
  const r=await run({...base,worker:async()=>assert.fail('missing evidence')});
  assert.equal(r.reason,'RESUME_EVIDENCE_REQUIRED');
});

test('branch change after initial verification blocks the first write',async()=>{
  let reads=0;
  const r=await run({...base,readResumeEvidence:async()=>++reads===1?evidence:{ledger,live:{...live,head:C},verifiedWork},
    worker:async()=>assert.fail('branch moved')});
  assert.equal(r.reason,'RESUME_ANCESTRY_UNVERIFIED');
});

const release='2026.12.03-r42';
const main={repository:repo,ref:'main',kind:'default',head:A,busy:false};
const active={...main,ref,kind:'active',head:B};
const old={...active,ref:'lab/old',kind:'archived',head:C};
const baseline={targets:[main,active,old],verifiedInventory:true,release};
const receipt=(x)=>({repository:x.repository,ref:x.ref,head:x.head,release,verified:true});

test('default verified and active LAB busy is not full rollout; archives not counted',()=>{
 const r=evaluateReleaseFanout({...baseline,targets:[main,{...active,busy:true},old],receipts:[receipt(main)]});
 assert.equal(r.status,'PENDING_SAFE_BOUNDARY');
 assert.deepEqual(r.targets.map(t=>t.status),['UPDATED_VERIFIED','PENDING_SAFE_BOUNDARY']);
});
test('first safe boundary becomes READY, and only exact ref/head readback can complete it',()=>{
 assert.equal(evaluateReleaseFanout({...baseline,receipts:[receipt(main)]}).targets[1].status,'READY');
 assert.equal(evaluateReleaseFanout({...baseline,receipts:[receipt(main),{...receipt(active),head:C}]}).status,'IN_PROGRESS');
 assert.equal(evaluateReleaseFanout({...baseline,receipts:[receipt(main),receipt(active)]}).status,'COMPLETE');
});
test('unverified inventory, duplicate refs and unknown locks never get a green rollout',()=>{
 assert.equal(evaluateReleaseFanout({...baseline,verifiedInventory:false,receipts:[receipt(main),receipt(active)]}).status,'BLOCKED');
 assert.equal(evaluateReleaseFanout({...baseline,targets:[main,main,active]}).status,'BLOCKED');
 assert.equal(evaluateReleaseFanout({...baseline,targets:[main,{...active,busy:undefined}],receipts:[receipt(main)]}).status,'BLOCKED');
});

test('two actual Git branches: an obsolete ref gets no mutation',async()=>{
 const {execFileSync}=await import('node:child_process');
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const folder=mkdtempSync(join(tmpdir(),'motorlab-git-resume-'));
 const git=(...args)=>execFileSync('git',['-C',folder,...args],{encoding:'utf8'}).trim();
 try{
  git('init','-q','-b','main');
  git('config','user.name','MotorLab Test');
  git('config','user.email','test@example.invalid');
  writeFileSync(join(folder,'state.txt'),'old');
  git('add','state.txt'); git('commit','-qm','old');
  git('branch','lab/old');
  git('switch','-qc',ref);
  writeFileSync(join(folder,'state.txt'),'recent');
  git('commit','-qam','recent');
  const verified=git('rev-parse',ref);
  writeFileSync(join(folder,'state.txt'),'latest');
  git('commit','-qam','latest');
  const old=git('rev-parse','lab/old');
  const head=git('rev-parse',ref);
  const isDescendant=()=>git('merge-base',verified,head)===verified;
  const receipt={ledger:{...ledger,lastVerifiedHead:verified},verifiedWork:{...verifiedWork,head:verified},live:{...live,head,comparedBase:verified,comparedHead:head,relation:isDescendant()?'descendant':'diverged'}};
  const touched=[];
  const result=await run({...base,readResumeEvidence:async()=>receipt,worker:async(t,ctx)=>{
    assert.equal(git('rev-parse',ctx.resume.ref),ctx.resume.expectedHead);
    touched.push(t.id);
  }});
  assert.equal(result.decision,'AWAITING_PROJECT_VERIFICATION');
  assert.deepEqual(touched,['verify']);
  assert.equal(git('rev-parse','lab/old'),old);
  assert.equal(git('rev-parse',ref),head);
 }finally{rmSync(folder,{recursive:true,force:true});}
});

test('agreement between an old ledger and an old branch is not enough',async()=>{
  const result=await run({...base,
    readResumeEvidence:async()=>({ledger,live:{...live,head:A},
      verifiedWork:{...verifiedWork,head:B}}),
    worker:async()=>assert.fail('stale ledger would permit a stale write')});
  assert.equal(result.reason,'RESUME_LEDGER_BEHIND_VERIFIED_WORK');
});


test('a same-head checkpoint with a superseded approved decision cannot write',async()=>{
 const r=await run({...base,readResumeEvidence:async()=>({...evidence,verifiedWork:{...verifiedWork,decisionId:'superseding-approved-choice'}}),
   worker:async()=>assert.fail('stale approved decision reused')});
 assert.equal(r.reason,'RESUME_LEDGER_BEHIND_VERIFIED_WORK');
});

test('missing independent current work evidence blocks resume',async()=>{
 const r=await run({...base,readResumeEvidence:async()=>({ledger,live}),
   worker:async()=>assert.fail('unverified current work used')});
 assert.equal(r.reason,'RESUME_CURRENT_WORK_UNVERIFIED');
});

test('the new release changes every pin and cannot claim completion without receipts',()=>{
 const manifest=read('MOTORLAB_RELEASE_MANIFEST_V1.txt');
 const current=manifest.match(/^CURRENT_RELEASE=(.+)$/m)?.[1];
 assert.equal(current,'2026.12.03-r42');
 assert.equal(read('MOTORLAB_BOOT_CAPSULE_V1.txt').match(/^RELEASE=(.+)$/m)?.[1],current);
 assert.equal(read('MOTORLAB_SATELLITE_BUNDLE_V1.txt').match(/^RELEASE=(.+)$/m)?.[1],current);
 assert.equal(read('MOTORLAB_RELEASE_FANOUT_STATE_V1.txt').match(/^R42_RELEASE=(.+)$/m)?.[1],current);
 const state=read('MOTORLAB_RELEASE_FANOUT_STATE_V1.txt');
 const rs=manifest.match(/^FANOUT_STATE=(.+)$/m)?.[1];
 assert.ok(['IN_PROGRESS','PENDING_SAFE_BOUNDARY','COMPLETE'].includes(rs));
 assert.equal(state.match(/^R42_GLOBAL_STATE=(.+)$/m)?.[1],rs);
 if(rs==='COMPLETE'){
  assert.match(manifest,/^R42_PROJECT_CHAT_EXECUTION=VERIFIED$/m);
  assert.match(manifest,/^FANOUT_MAIN_VERIFIED=6\/6$/m);
  assert.match(state,/^R42_REQUIRED_ACTIVE_TARGETS_ALL_VERIFIED=yes$/m);
 }
});

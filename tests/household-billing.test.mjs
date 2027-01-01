import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
import { createGuestRuntime } from './helpers/guest-runtime.mjs';

async function moduleURL(path, imports = {}) {
  let source = await fs.readFile(path, 'utf8');
  for (const [from, to] of Object.entries(imports)) source = source.replaceAll(from, to);
  return 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: {module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022} }).outputText).toString('base64');
}
const model = await moduleURL('lib/billing.ts');
const householdModel = await moduleURL('lib/householdBilling.ts', {'./billing.ts':model});
const parser = await moduleURL('supabase/functions/billing/csv.ts', {'../../../lib/billing.ts':model});
const { householdYear, householdCsv } = await import(householdModel);
const { createBillingHandler } = await import(await moduleURL('supabase/functions/billing/handler.ts', {'../../../lib/billing.ts':model,'../../../lib/householdBilling.ts':householdModel,'./csv.ts':parser}));
const mapping = {columns:{},order:'MDY',zone:'',usd:false,posted:false,feeSigned:true};
const header = 'Date,Time,Time Zone,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID,Reference Txn ID,Note\n';
const line = (id, amount=250, type='Payment', date='02/02/2026', status='Completed') => `${date},10:00:00,PST,Parent,${type},${status},USD,${amount},0,${amount},${id},,Tuition for Jan and Feb`;

test('household migration, receipt totals, lifecycle, corrections, refunds and imports end to end', async () => {
  const { db, client } = await createGuestRuntime();
  try {
    for (const file of ['20261231000000_billing_reconciliation.sql','20261231220000_billing_monthly_import.sql'])
      await db.exec(await fs.readFile('supabase/migrations/' + file,'utf8'));
    const students = (await db.query("insert into students(display_name) values('Sibling One'),('Sibling Two') returning id")).rows;
    await db.exec("select set_config('billing.action','fixture',false); insert into billing_households values('Family','{}');");
    for (const t of students) await db.query("insert into billing_profiles values($1,'Family',false,null,null,'{}','','{}')",[t.id]);
    const legacy = (await db.query("insert into billing_receipts(source,account,received,payer,currency,gross,kind,status,household) values('Manual','Check','2025-12-20','Parent','USD',20000,'payment','completed','Family') returning id")).rows[0].id;
    await db.exec("insert into billing_periods values('2025-12',true,'Legacy close')");
    await db.exec(await fs.readFile('supabase/migrations/20261231223000_billing_households.sql','utf8'));
    await db.exec("insert into billing_households values('Other','{}')");
    const ambiguous=(await db.query("insert into billing_receipts(source,account,received,payer,currency,gross,kind,status,household,recipient) values('Manual','Cash','2025-01-10','Ambiguous','USD',5000,'payment','completed','Other',$1) returning id",[students[0].id])).rows[0].id;
    const costume=(await db.query("insert into billing_charges(student,month,category,rate) values($1,'2025-01','costume',5000) returning id",[students[0].id])).rows[0].id;
    const mixed=(await db.query("insert into billing_receipts(source,account,received,payer,currency,gross,kind,status,household) values('Manual','Cash','2025-01-10','Costume payer','USD',5000,'payment','completed','Family') returning id")).rows[0].id;
    await db.query('insert into billing_allocations(receipt,charge,cents) values($1,$2,5000)',[mixed,costume]);
    await db.exec(await fs.readFile('supabase/migrations/20261231230000_household_tuition_control.sql','utf8'));
    await db.exec('set role service_role');
    const handler = createBillingHandler({client:()=>client,adminKey:()=> 'synthetic',allowedOrigins:[]});
    let s;
    const request = (action, p={}, key='synthetic') => handler(new Request('https://example.test/billing',{method:'POST',headers:{'content-type':'application/json','x-admin-key':key},body:JSON.stringify({action,month:'2026-02',version:s?.version,student_version:s?.studentVersions?.[p.student],...p})}));
    async function save(action,p={}) {
      const response = await request(action,p); const data = await response.json();
      assert.equal(response.status,200,action + ': ' + data.error); s=data; return data;
    }
    await save('state');
    assert.equal(s.households[0].monthly_tuition,null,'never sum the two student rates');
    assert.equal(s.receipts.find(r=>r.id===legacy).tuition_state,'confirmed','explicit historical household preserved even when legacy period closed');
    for(const id of [ambiguous,mixed]) assert.equal(s.receipts.find(r=>r.id===id).tuition_state,'review','ambiguous and non-tuition history must be reviewed');
    assert.equal(s.members.length,2);
    await save('control_household',{household:'Family',name:'Example family',tuition:25000});
    await save('control_manual',{household:'Family',received:'2026-02-01',amount:50000,method:'Check',note:'Jan–Apr'});
    let r=householdYear(s,'2026');
    assert.equal(r.rows.length,1); assert.equal(r.rows[0].active.length,2); assert.equal(r.monthly[1],50000); assert.equal(r.monthly[0],0);
    const manual=s.receipts.find(p=>p.gross===50000);
    for (const t of students) await save('control_status',{student:t.id,status:'inactive',effective:'2026-02-05'});
    r=householdYear(s,'2026'); assert.equal(r.total,50000); assert.equal(r.inactive.length,3); assert.equal(r.rows[0].active.length,0);
    await save('control_status',{student:students[0].id,status:'active',effective:'2026-03-01'});
    assert.equal(householdYear(s,'2026').rows[0].active.length,1); assert.equal(s.statusHistory.filter(x=>x.student===students[0].id).length,3);
    await save('control_refund',{original:manual.id,received:'2026-03-02',amount:10000,note:'Returned'});
    r=householdYear(s,'2026'); assert.equal(r.total,40000); assert.equal(r.monthly[2],-10000);
    assert.equal((await request('control_refund',{original:manual.id,received:'2026-03-03',amount:50000})).status,400);
    const before=s.version;
    await save('control_correct',{receipt:manual.id,household:'Family',classification:'not_tuition',note:'Changed',reason:'Wrong category'});
    assert.equal(householdYear(s,'2026').total,0);
    assert.equal((await request('control_manual',{version:before,household:'Family',received:'2026-01-01',amount:100,method:'Cash'})).status,409);
    const correction=s.corrections.find(c=>c.receipt===manual.id);
    await save('control_undo',{correction:correction.id,reason:'Undo test'});
    assert.equal(householdYear(s,'2026').total,40000);
    assert.equal(s.receipts.find(p=>p.id===manual.id).memo,'Jan–Apr');
    const upload = async (csv,choices=[]) => {
      const file={csv,source:'PayPal',account:'studio',mapping};
      const preview=await (await request('preview',file)).json(); assert.ok(preview.digest,preview.error);
      await save('control_import',{files:[{...file,digest:preview.digest,choices}]}); return preview;
    };
    await upload(header+line('unmatched'));
    assert.equal(householdYear(s,'2026').total,40000); assert.equal(householdYear(s,'2026').unmatchedIncoming,25000);
    const incoming=s.receipts.find(p=>p.external==='unmatched');
    await save('control_correct',{receipt:incoming.id,household:'Family',classification:'confirmed',note:'',reason:'Verified parent',remember:true});
    assert.equal(s.householdPayers.length,1);
    const rememberedCorrection=s.corrections.find(c=>c.receipt===incoming.id);
    await save('control_undo',{correction:rememberedCorrection.id,reason:'Undo saved match'});
    assert.equal(s.householdPayers.length,0,'undo also restores remembered payer mapping');
    await save('control_correct',{receipt:incoming.id,household:'Family',classification:'confirmed',note:'',reason:'Verified again',remember:true});
    await save('control_correct',{receipt:incoming.id,household:'Family',classification:'confirmed',note:'',reason:'Remember only',remember:true});
    await save('control_undo',{correction:s.corrections.find(c=>c.receipt===incoming.id).id,reason:'Undo remember-only correction'});
    assert.equal(s.householdPayers.length,1,'remember-only undo keeps a pre-existing mapping');
    await upload(header+line('next'));
    assert.equal(s.receipts.find(p=>p.external==='next').tuition_state,'confirmed');
    assert.equal(householdYear(s,'2026').total,90000);
    const batch=s.batches.find(b=>s.receipts.some(p=>p.external==='next' && p.batch===b.id));
    await save('control_void_import',{batch:batch.id,voided:true}); assert.equal(householdYear(s,'2026').total,65000);
    await save('control_void_import',{batch:batch.id,voided:false}); assert.equal(householdYear(s,'2026').total,90000);
    const file={csv:header+line('next'),source:'PayPal',account:'studio',mapping};
    const preview=await (await request('preview',file)).json(); assert.equal(preview.repeated,true);
    assert.equal((await request('control_import',{files:[{...file,digest:preview.digest,choices:[]}]})).status,409);
    await upload(header+line('payout',250,'Transfer'));
    assert.equal(householdYear(s,'2026').total,90000,'payout cannot count twice');
    await upload(header+line('pending',125,'Payment','02/10/2026','Pending'));
    await upload(header+line('pending',125,'Payment','02/10/2026'),[{line:2,household:'Family',classification:'confirmed',remember:false}]);
    assert.equal(householdYear(s,'2026').total,102500);
    const updateBatch=s.batches[0];
    await save('control_void_import',{batch:updateBatch.id,voided:true}); assert.equal(householdYear(s,'2026').total,90000);
    await save('control_void_import',{batch:updateBatch.id,voided:false}); assert.equal(householdYear(s,'2026').total,102500);
    const pending=s.receipts.find(p=>p.external==='pending');
    await save('control_correct',{receipt:pending.id,household:'Family',classification:'confirmed',note:'Later edit',reason:'Note test'});
    assert.equal((await request('control_void_import',{batch:updateBatch.id,voided:true})).status,400,'import undo must not clobber a later correction');
    await save('control_undo',{correction:s.corrections.find(c=>c.receipt===pending.id).id,reason:'Undo later note'});
    assert.equal(householdYear(s,'2026','Sibling Two').total,102500,'search never changes dashboard');
    const csv=householdCsv(s,'2026'); assert.match(csv,/Example family/); assert.match(csv,/1,025\.00/);
    const exported=await request('export',{mode:'household_year'}); assert.equal(await exported.text(),csv);
    await save('control_refund',{original:incoming.id,received:'2027-01-02',amount:5000,note:'Cross-year refund'});
    assert.equal(householdYear(s,'2026').total,102500); assert.equal(householdYear(s,'2027').total,-5000);
    assert.equal(householdYear(s,'2027').rows.reduce((n,h)=>n+h.total,0),-5000);
    const refund=s.receipts.find(p=>p.received==='2027-01-02');
    await save('control_correct',{receipt:refund.id,household:'Family',classification:'ignored',note:'Cancelled entry',reason:'Refund not issued'});
    assert.equal(householdYear(s,'2027').total,0);
    assert.equal(s.receipts.find(p=>p.id===refund.id).linked,null,'cancelled refund link remains in audit, outside the refund cap');
    await save('control_refund',{original:incoming.id,received:'2027-01-03',amount:25000,note:'Actual full refund'});
    assert.equal(householdYear(s,'2027').total,-25000);
    assert.equal((await request('state',{},'bad')).status,401);
    await db.exec('reset role');
    assert.ok((await db.query('select count(*) n from billing_audit')).rows[0].n>0);
    for (const role of ['anon','authenticated']) {
      await db.exec('set role '+role);
      for (const sql of ['select * from billing_profiles','select * from billing_status_history',"select billing_control('{}')", "select billing_state('2026-01')"])
        await assert.rejects(db.query(sql));
      await db.exec('reset role');
    }
  } finally { await db.close(); }
});

test('main Billing surface has one receipt year table and roster-only inactive section', async () => {
  const main=await fs.readFile('components/BillingAdmin.tsx','utf8');
  const page=await fs.readFile('components/billing/HouseholdYear.tsx','utf8');
  assert.match(main, /HouseholdYear/); assert.doesNotMatch(main,/const tabs|<Overview|<Monthly/);
  assert.match(page, /Inactive students/); assert.doesNotMatch(page,/<details open/);
  assert.doesNotMatch(page,/amounts due|overdue|projection|invoice|expected revenue/i);
});

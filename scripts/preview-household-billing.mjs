// Local-only synthetic preview. No production services or credentials are used.
import fs from 'node:fs/promises';
import http from 'node:http';
import ts from 'typescript';
import { createServer } from 'vite';
import { createGuestRuntime } from '../tests/helpers/guest-runtime.mjs';
async function moduleURL(path, imports={}) {
  let source=await fs.readFile(path,'utf8');
  for(const [a,b] of Object.entries(imports)) source=source.replaceAll(a,b);
  return 'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64');
}
const model=await moduleURL('lib/billing.ts');
const household=await moduleURL('lib/householdBilling.ts',{'./billing.ts':model});
const payments=await moduleURL('lib/paymentDashboard.ts',{'./billing.ts':model});
const csv=await moduleURL('supabase/functions/billing/csv.ts',{'../../../lib/billing.ts':model});
const {createBillingHandler}=await import(await moduleURL('supabase/functions/billing/handler.ts',{'../../../lib/billing.ts':model,'../../../lib/householdBilling.ts':household,'../../../lib/paymentDashboard.ts':payments,'./csv.ts':csv}));
const {db,client}=await createGuestRuntime();
for(const f of ['20261231000000_billing_reconciliation.sql','20261231220000_billing_monthly_import.sql','20261231223000_billing_households.sql','20261231230000_household_tuition_control.sql','20261231233000_individual_payment_dashboard.sql']) await db.exec(await fs.readFile('supabase/migrations/'+f,'utf8'));
let s=(await client.rpc('billing_state',{m:'2026-12'})).data;
async function save(action,p={}) {
  const r=await client.rpc('billing_control',{p:{action,month:'2026-12',version:s.version,student_version:s.studentVersions?.[p.student],...p}});
  if(r.error) throw Error(r.error.message); s=r.data;
}
await save('control_household',{name:'Example family',tuition:25000});
const family=s.households[0].household;
await save('control_student',{name:'Aanya Example',household:family});
await save('control_student',{name:'Ricky Example',household:family});
await save('control_household',{name:'Returning family',tuition:null});
const returning=s.households.find(h=>h.household!==family).household;
await save('control_student',{name:'Maya Example',household:returning});
const maya=s.students.find(t=>t.name==='Maya Example').id;
await save('control_status',{student:maya,status:'inactive',effective:'2026-08-01'});
await save('control_manual',{household:returning,received:'2026-01-10',amount:12500,method:'Cash',note:'January tuition'});
for(const [month,amount] of [[1,25000],[2,50000],[4,25000],[11,25000],[12,25000]]) await save('control_manual',{household:family,received:`2026-${String(month).padStart(2,'0')}-05`,amount,method:'Check',note:month===2?'Multi-month tuition':'Tuition'});
const original=s.receipts.find(r=>r.household===family && r.received.startsWith('2026-02'));
await save('control_refund',{original:original.id,received:'2026-03-02',amount:5000,note:'Linked tuition refund'});
const handler=createBillingHandler({client:()=>client,adminKey:()=> 'synthetic-preview',allowedOrigins:['http://127.0.0.1:5178']});
const api=http.createServer(async(req,res)=> {
  if(req.url==='/functions/v1/billing') {
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const reply=await handler(new Request('http://127.0.0.1:4199'+req.url,{method:req.method,headers:req.headers,body:req.method==='POST'?Buffer.concat(chunks):undefined}));
    res.writeHead(reply.status,Object.fromEntries(reply.headers));res.end(Buffer.from(await reply.arrayBuffer()));return;
  }
  res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:5178');
  res.setHeader('Access-Control-Allow-Headers','content-type,x-admin-key');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({requests:[],albums:[]}));
});
api.listen(4199,'127.0.0.1');
const vite=await createServer({cacheDir:'tmp/household-vite-cache',server:{host:'127.0.0.1',port:5178,strictPort:true},define:{'import.meta.env.VITE_SUPABASE_URL':JSON.stringify('http://127.0.0.1:4199')}});
await vite.listen();
console.log('Synthetic preview: http://127.0.0.1:5178/admin · access code: synthetic-preview');
async function stop(){await vite.close();api.close();await db.close();process.exit(0);}
process.on('SIGINT',stop);process.on('SIGTERM',stop);

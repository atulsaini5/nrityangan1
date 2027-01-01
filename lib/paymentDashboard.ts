import { dollars, normalize, type State, type Receipt, type Student } from './billing.ts';

export const paymentMonths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const wholeDollars = (value: number) => new Intl.NumberFormat('en-US', {style:'currency',currency:'USD',maximumFractionDigits:0}).format(Math.sign(value) * Math.ceil(Math.abs(value) / 100));
export const studentHousehold = (s: State, id: string) => s.members?.find(m => m.student===id)?.household || s.profiles.find(p => p.student===id)?.household || '';
export type PaymentRow = { id:string; kind:'student'|'household'; name:string; active:boolean; students:Student[]; payments:Receipt[]; cells:Receipt[][]; monthly:number[]; total:number };

export function paymentDashboard(s: State, year:string, query='') {
  const homes = new Map(s.households.map(h => [h.household,h]));
  const students = new Map(s.students.map(t => [t.id,t]));
  const receipts = new Map(s.receipts.map(p => [p.id,p]));
  const voided = new Set(s.batches.filter(b => b.voided).map(b => b.id));
  const eligible = (p:Receipt) => !p.batch || !voided.has(p.batch);
  const owner = (p:Receipt): string | null => {
    if (!eligible(p) || p.kind!=='payment' || p.status!=='completed' || p.currency!=='USD' || !p.received || (p.gross||0)<=0 || ['not_tuition','ignored'].includes(p.tuition_state||'')) return null;
    if (p.tuition_state!=='confirmed' && s.allocations.some(a=>a.receipt===p.id&&s.charges.some(c=>c.id===a.charge&&c.category!=='tuition'))) return null;
    const person = p.recipient && students.get(p.recipient);
    const memberHome = person && studentHousehold(s,person.id);
    // Previously confirmed student matches remain valid without a household.
    // Conflicting legacy household links still need an explicit correction.
    if (p.household && homes.has(p.household)) {
      if (p.tuition_state!=='confirmed' && memberHome && memberHome!==p.household) return null;
      return 'household:'+p.household;
    }
    if (person) return memberHome && homes.has(memberHome) ? 'household:'+memberHome : 'student:'+person.id;
    return null;
  };
  const owners = new Map<string,string>();
  for (const p of s.receipts) { const id=owner(p); if(id) owners.set(p.id,id); }
  for (const p of s.receipts) if (eligible(p) && p.kind==='refund' && p.currency==='USD' && p.status==='completed' && p.linked && p.received && (p.gross||0)<0 && !['not_tuition','ignored'].includes(p.tuition_state||'')) {
    const original=receipts.get(p.linked); const id=original && owners.get(original.id); if(id) owners.set(p.id,id);
  }
  const entries=s.receipts.filter(p=>p.received?.startsWith(year+'-') && owners.has(p.id));
  const build=(id:string,kind:PaymentRow['kind'],name:string,people:Student[],active:boolean):PaymentRow=>{
    const payments=entries.filter(p=>owners.get(p.id)===id);
    const cells=paymentMonths.map((_,i)=>payments.filter(p=>Number(p.received!.slice(5,7))===i+1));
    return {id,kind,name,active,students:people,payments,cells,monthly:cells.map(c=>c.reduce((n,p)=>n+p.gross!,0)),total:payments.reduce((n,p)=>n+p.gross!,0)};
  };
  const allRows:PaymentRow[]=[
    ...s.students.filter(t=>!studentHousehold(s,t.id)).map(t=>build('student:'+t.id,'student',t.name,[t],t.status==='active')),
    ...s.households.map(h=>{const people=s.students.filter(t=>studentHousehold(s,t.id)===h.household);return build('household:'+h.household,'household',h.display_name||h.household,people,people.some(t=>t.status==='active'));}),
  ].sort((a,b)=>a.name.localeCompare(b.name));
  const q=normalize(query);
  const rows=allRows.filter(r=>!q || normalize([r.name,...r.students.map(t=>t.name),...r.payments.map(p=>p.payer),...s.payers.filter(p=>s.payerLinks.some(l=>l.payer===p.id&&r.students.some(t=>t.id===l.student))).map(p=>p.name)].join(' ')).includes(q));
  const review=s.receipts.filter(p=>eligible(p)&&(!p.received||p.received.startsWith(year+'-'))&&!owners.has(p.id)&&!['not_tuition','ignored'].includes(p.tuition_state||'')&&!['transfer','excluded'].includes(p.kind));
  const monthly=paymentMonths.map((_,i)=>allRows.reduce((n,r)=>n+r.monthly[i],0));
  return {rows,allRows,entries,monthly,total:monthly.reduce((a,b)=>a+b,0),review,
    unmatchedIncoming:review.filter(p=>p.status==='completed'&&(p.gross||0)>0).reduce((n,p)=>n+p.gross!,0),
    inactiveMembers:s.students.filter(t=>t.status==='inactive'&&!!studentHousehold(s,t.id))};
}

export function paymentCsv(s:State,year:string) {
  const result=paymentDashboard(s,year);
  const cell=(value:unknown)=>{let text=String(value??'');if(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
  const rows:unknown[][]=[['Payments received',year,'Exact USD amounts; receipt date; whole year'],['Type','Student / household','Status',...paymentMonths,'Received'],
    ...result.allRows.map(r=>[r.kind,r.name,r.active?'Active':'Inactive',...r.monthly.map((n,i)=>r.cells[i].length?dollars(n):''),dollars(r.total)]),
    ['Whole year total','','',...result.monthly.map(dollars),dollars(result.total)]];
  return rows.map(row=>row.map(cell).join(',')).join('\r\n');
}

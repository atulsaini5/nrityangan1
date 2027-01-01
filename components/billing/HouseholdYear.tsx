import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { cents, dollars, type Receipt } from '../../lib/billing';
import { householdName, householdOf, monthNames, pacificDate } from '../../lib/householdBilling';
import { useLedger, type Payload } from './Workspace';
import HouseholdImport from './HouseholdImport';
import ReceiptLists from './ReceiptLists';
import { paymentDashboard, type PaymentRow } from '../../lib/paymentDashboard';
import PaymentTarget, { targetFields } from './PaymentTarget';
import { BillingContacts } from './Payers';

function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { message } = useLedger();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => { ref.current?.close(); previous?.focus(); };
  }, []);
  return <dialog className="receipt-dialog billing" ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); close(); }}>
    <div className="bar dialog-title"><h2>{title}</h2><button className="ml-auto" onClick={close}>Close</button></div>{message && <p role="status">{message}</p>}{children}
  </dialog>;
}

type Panel = { type: string; id?: string; month?: number; reactivate?: boolean; household?: string };
export default function HouseholdYear({ changeMonth, openStudent }: { changeMonth: (month: string) => void; openStudent?: {student:string} }) {
  const { s, save, download, dirty, discard, error } = useLedger();
  const year = s.month.slice(0, 4), current = pacificDate();
  const chooseYear = (y: string) => changeMonth(y + (y === current.slice(0,4) ? current.slice(4,7) : '-01'));
  const [query, search] = useState(''), [panel, setPanel] = useState<Panel>();
  const result = paymentDashboard(s, year, query);
  const [undoStatus,setUndoStatus]=useState<{student:string;version:number;status:string}[]>();
  const open = (p?: Panel) => { if (discard()) setPanel(p); };
  useEffect(() => { if (openStudent?.student) setPanel({ type: 'student', id: openStudent.student }); }, [openStudent]);
  const submit = (action: string, build: (f: Record<string, string>) => Payload, close = true) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { const ok = await save(action, build(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>)); if (ok && close) setPanel(undefined); }
    catch (e) { error((e as Error).message); }
  };
  const homeSelect = (value = '', required = true) => <label>Household<select name="household" defaultValue={value} required={required}>
    <option value="">{required?'Choose household':'Track individually'}</option>{s.households.map(h => <option key={h.household} value={h.household}>{householdName(s, h.household)}</option>)}
  </select></label>;
  const listPayments = (payments: Receipt[]) => payments.length ? <ul>{payments.map(p => <li key={p.id}>
    <button onClick={() => open({ type: 'payment', id: p.id })}>{p.received || 'Date needs review'} · {p.payer || 'Unknown payer'} · {dollars(p.gross)}</button>
    <span> {p.kind === 'refund' ? 'Refund' : p.source} · {p.tuition_state === 'confirmed' ? 'Matched payment' : p.tuition_state?.replace('_',' ')} · {p.reason} {p.memo}</span>
  </li>)}</ul> : <p>No receipts recorded.</p>;
  const household = s.households.find(h => h.household === panel?.id);
  const student = s.students.find(t => t.id === panel?.id);
  const payment = s.receipts.find(p => p.id === panel?.id);
  const rowId = (row:PaymentRow) => row.id.slice(row.id.indexOf(':')+1);
  const changeStatus = async (row:PaymentRow) => {
    if(!discard()) return;
    const people=row.students.filter(t=>row.active?t.status==='active':t.status==='inactive');
    if(!people.length) { error('Add a student before changing household status.'); return; }
    const prior=people.map(t=>({student:t.id,version:s.studentVersions![t.id],status:t.status}));
    const ok=await save('control_status_many',{items:prior.map(t=>({...t,status:row.active?'inactive':'active'})),effective:current});
    if(ok) setUndoStatus(prior.map(t=>({...t,version:t.version+1})));
  };
  const undo = async () => {
    if(!undoStatus||!discard()) return;
    if(undoStatus.some(t=>s.studentVersions?.[t.student]!==t.version)){error('A student changed again. Review status before undoing.');return;}
    if(await save('control_status_many',{items:undoStatus,effective:current}))setUndoStatus(undefined);
  };
  return <>
    <section>
      <div className="bar"><h2>Billing Year</h2>
        <button aria-label="Previous year" disabled={Number(year) <= 2000} onClick={() => chooseYear(String(Number(year) - 1))}>←</button>
        <label>Year<select value={year} onChange={e => chooseYear(e.target.value)}>
          {Array.from(new Set([Number(year), ...Array.from({ length: Math.max(8, Number(current.slice(0, 4)) - 2019) }, (_, i) => 2020 + i), ...s.receipts.flatMap(p => p.received ? [Number(p.received.slice(0, 4))] : [])])).sort().map(y => <option key={y}>{y}</option>)}
        </select></label>
        <button aria-label="Next year" disabled={Number(year) >= 2099} onClick={() => chooseYear(String(Number(year) + 1))}>→</button>
        <button onClick={() => discard() && save('state', {})}>Refresh</button>
      </div>
      <div className="bar"><button onClick={() => open({ type: 'household' })}>Add household</button><button onClick={() => open({ type: 'student' })}>Add student</button>
        <button onClick={() => open({ type: 'roster' })}>Manage households & students</button><button className="primary" onClick={() => open({ type: 'import' })}>Import payments</button>
        <button onClick={() => open({ type: 'manual' })}>Record payment</button><button onClick={() => open({ type: 'review' })}>Unmatched payments <span className="receipt-badge">{result.review.length}</span></button>
        <button onClick={() => open({ type: 'all' })}>Payment history & imports</button><button onClick={() => download('household_year')}>Export {year} CSV</button>
      </div>
    </section>
    {undoStatus && <div role="status" className="bar rounded-xl bg-emerald-50 p-3">Status updated. <button onClick={undo}>Undo</button></div>}
    <section><label>Search student, household or payer<input type="search" value={query} onChange={e=>search(e.target.value)} /></label>
      <p className="text-xs text-slate-500">Green tiles show payments received by receipt date. “–” means no receipts recorded. Tiles round up to whole dollars; payment details and CSV retain exact cents.</p>
      {query&&<p className="text-xs text-slate-500">Lists reflect search. CSV includes the whole year.</p>}
    </section>
    <ReceiptLists s={s} rows={result.rows} inactiveMembers={result.inactiveMembers.filter(t=>!query||[t.name,householdOf(s,t.id)].join(' ').toLowerCase().includes(query.toLowerCase()))}
      edit={row=>open({type:row.kind,id:rowId(row)})} cell={(row,month)=>open({type:'cell',id:row.id,month})} status={changeStatus} history={id=>open({type:'row-history',id})} />
    {panel && <Dialog key={[panel.type,panel.id,panel.month].join(':')} title={panel.type === 'cell' ? (result.allRows.find(r=>r.id===panel.id)?.name||'Payments') + ' · ' + monthNames[panel.month!] + ' ' + year : ({household:'Household',student:'Student',manual:'Record payment',import:'Import payments',payment:'Payment details',review:'Payments needing review',all:'Payment history & imports',roster:'Households & students'}[panel.type] || 'Billing')} close={() => open()}>
      {panel.type === 'import' && <HouseholdImport done={() => setPanel(undefined)} />}
      {panel.type === 'household' && <>
        <form onChange={dirty} onSubmit={submit('control_household', f => ({ household: household?.household, name:f.name, tuition:household?.monthly_tuition ?? null }))}>
          <label>Household name<input name="name" required maxLength={120} defaultValue={household && householdName(s,household.household)} /></label>
          <button className="primary">Save household</button>
        </form>
        {household && <><h3>Students</h3>{s.students.filter(t => householdOf(s,t.id) === household.household).map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · {t.status}</button></p>)}<button onClick={() => open({type:'student',household:household.household})}>Add student</button></>}
      </>}
      {panel.type === 'student' && <>
        <form onChange={dirty} onSubmit={submit('control_student', f => ({student:student?.id,student_version:student && s.studentVersions?.[student.id],name:f.name,household:f.household}))}>
          <label>Student name<input name="name" required maxLength={160} defaultValue={student?.name} /></label>{homeSelect(student ? householdOf(s,student.id) : panel.household,false)}
          <button className="primary">Save student</button>
        </form>
        {student && <><form onChange={dirty} onSubmit={submit('control_status', f => ({student:student.id,student_version:s.studentVersions?.[student.id],status:f.status,effective:f.effective}))}>
          <label>Status<select name="status" defaultValue={panel.reactivate ? 'active' : student.status}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
          <label>Effective date<input type="date" name="effective" required max={current} defaultValue={current} /></label>
          <button className="primary">Save status</button>
        </form><details><summary>Status history</summary><ul>{s.statusHistory?.filter(e => e.student === student.id).map(e => <li key={e.id}>{e.effective} · {e.status}{e.baseline ? ' · Baseline observation' : ''}</li>)}</ul></details>
        <details><summary>Contacts & payers</summary><BillingContacts key={s.version} student={student.id} /></details></>}
      </>}
      {panel.type === 'manual' && <form onChange={dirty} onSubmit={submit('control_manual', f => ({...targetFields(f.target),received:f.received,amount:cents(f.amount),method:f.method,note:f.note}))}>
        <PaymentTarget s={s} required /><label>Receipt date<input type="date" name="received" required defaultValue={current} /></label>
        <label>Amount (USD)<input name="amount" inputMode="decimal" required /></label>
        <label>Method<select name="method">{['Cash','Check','Zelle','Venmo','PayPal','Other'].map(m => <option key={m}>{m}</option>)}</select></label>
        <label>Reference / note (optional)<input name="note" maxLength={1000} /></label><button className="primary">Record payment</button>
      </form>}
      {panel.type === 'cell' && <>
        <p>Receipts and linked refunds by receipt date. Payments received: {dollars(result.allRows.find(h => h.id === panel.id)!.monthly[panel.month!])}</p>
        {listPayments(result.allRows.find(h => h.id === panel.id)!.cells[panel.month!])}
      </>}
      {panel.type === 'row-history' && <><h3>{result.allRows.find(r=>r.id===panel.id)?.name} · {year}</h3><p>Shared household receipts, counted once. Status changes preserve this history.</p>{listPayments(result.allRows.find(r=>r.id===panel.id)?.payments||[])}</>}
      {panel.type === 'roster' && <>
        <p>Students can be tracked individually. Group students only when their household pays together.</p>
        {s.households.map(h => <div className="entry" key={h.household}><button onClick={() => open({type:'household',id:h.household})}>{householdName(s,h.household)}</button>
          {s.students.filter(t => householdOf(s,t.id) === h.household).map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · {t.status}</button></p>)}</div>)}
        <h3>Individual students</h3>{s.students.filter(t=>!householdOf(s,t.id)).map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · Individual payments</button></p>)}
      </>}
      {panel.type === 'review' && <><p>Selected-year activity and undated items. Unmatched, ambiguous, duplicate, pending and invalid items stay outside matched payment.</p>{listPayments(result.review)}</>}
      {panel.type === 'all' && <>
        {listPayments(s.receipts.filter(p => !p.received || p.received.startsWith(year + '-')))}
        <h3>Imports</h3><p>Undo excludes imported receipts and reverses pending transaction updates, retaining original evidence. Restore brings them back. Later corrections must be undone first.</p>
        {s.batches.map(b => <div className="entry" key={b.id}>{b.source} · {b.account} · {b.month} · {b.voided ? 'Undone' : 'Saved'} <button onClick={() => save('control_void_import',{batch:b.id,voided:!b.voided})}>{b.voided ? 'Restore import' : 'Undo import'}</button></div>)}
        <h3>Saved payer matches</h3>{s.householdPayers?.map(p => <div className="entry" key={p.identity}>{JSON.parse(p.identity).filter(Boolean).join(' · ')} → {householdName(s,p.household)}
          <button onClick={() => save('control_payer',{identity:p.identity,household:null})}>Forget match</button></div>)}
      </>}
      {panel.type === 'payment' && payment && <>
        <dl className="fields">{Object.entries({'Receipt date':payment.received,Amount:dollars(payment.gross),Source:payment.source,Method:payment.account,Payer:payment.payer,'Original description':payment.memo,'Original date / time':payment.original,Reference:payment.external,Status:payment.status,Kind:payment.kind}).map(([k,v]) => <div key={k}><dt className="font-semibold">{k}</dt><dd>{v || '—'}</dd></div>)}</dl>
        {payment.batch && s.batches.find(b => b.id === payment.batch)?.voided && <p>This import has been undone and is outside payment totals.</p>}
        <form key={payment.id + payment.tuition_state + payment.household + payment.note} onChange={dirty} onSubmit={submit('control_correct', f => ({receipt:payment.id,...targetFields(f.classification==='review'?'':f.target),classification:f.classification,note:f.note,reason:f.reason,remember:f.remember==='on'}),false)}>
          <PaymentTarget s={s} initial={payment.household?'household:'+payment.household:payment.recipient?'student:'+payment.recipient:''} /><label>Classification<select name="classification" defaultValue={payment.tuition_state || 'review'}><option value="review">Needs review</option>
            {payment.status === 'completed' && ((['payment','review','duplicate'].includes(payment.kind) && (payment.gross || 0)>0 && payment.currency==='USD' && payment.received) || (payment.kind==='refund' && payment.linked)) && <option value="confirmed">{payment.kind==='refund' ? 'Confirmed linked refund' : 'Confirmed tuition'}</option>}<option value="not_tuition">Not tuition</option><option value="ignored">Ignore</option></select></label>
          <label>Short note<input name="note" maxLength={1000} defaultValue={payment.note} /></label><label>Correction reason<input name="reason" required maxLength={500} /></label>
          {payment.kind !== 'refund' && payment.household && <label><input type="checkbox" name="remember" /> Remember this confirmed tuition match</label>}<button className="primary">Save correction</button>
        </form>
        {payment.kind === 'payment' && (payment.household||payment.recipient)&&!['not_tuition','ignored'].includes(payment.tuition_state||'') && <details><summary>Record linked refund</summary>
          <p>Refunds are shown separately and reduce payments in the month the refund was issued.</p>
          <form onChange={dirty} onSubmit={submit('control_refund', f => ({original:payment.id,received:f.received,amount:cents(f.amount),note:f.note}),false)}>
            <label>Refund date<input type="date" name="received" required defaultValue={current} /></label><label>Refund amount (USD)<input name="amount" required inputMode="decimal" /></label><label>Note<input name="note" maxLength={1000} /></label><button>Record refund</button>
          </form>
        </details>}
        {payment.kind === 'payment' && <><h3>Linked refunds</h3>{listPayments(s.receipts.filter(p => p.linked === payment.id))}</>}
        {payment.kind === 'refund' && (payment.linked ? <button onClick={() => open({type:'payment',id:payment.linked!})}>View original receipt</button> : <form onChange={dirty} onSubmit={submit('control_refund', f => ({receipt:payment.id,original:f.original,amount:Math.abs(payment.gross || 0)}),false)}>
          <label>Original payment receipt<select name="original" required><option value="">Choose receipt</option>{s.receipts.filter(p => p.kind==='payment' && (p.household||p.recipient)&&!['not_tuition','ignored'].includes(p.tuition_state||'')).map(p => <option value={p.id} key={p.id}>{p.received} · {p.payer} · {dollars(p.gross)}</option>)}</select></label><button>Link imported refund</button>
        </form>)}
        <details><summary>Correction history</summary><ul>{s.corrections?.filter(c => c.receipt === payment.id).map(c => <li key={c.id}>{new Date(c.created).toLocaleString()} · {c.reason}
          <p>{String(c.previous?.tuition_state || '')} → {String(c.current_value?.tuition_state || '')} · Household: {c.previous?.household ? householdName(s,String(c.previous.household)) : 'Unmatched'} → {c.current_value?.household ? householdName(s,String(c.current_value.household)) : 'Unmatched'}</p>
          {c.undone ? '· Undone' : <button onClick={() => save('control_undo',{correction:c.id,reason:'Undo correction'})}>Undo correction</button>}</li>)}</ul></details>
      </>}
    </Dialog>}
  </>;
}

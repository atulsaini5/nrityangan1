import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { cents, dollars, type Receipt } from '../../lib/billing';
import { householdYear, householdName, householdOf, monthNames, pacificDate } from '../../lib/householdBilling';
import { useLedger, type Payload } from './Workspace';
import HouseholdImport from './HouseholdImport';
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
  const result = householdYear(s, year, query);
  const open = (p?: Panel) => { if (discard()) setPanel(p); };
  useEffect(() => { if (openStudent?.student) setPanel({ type: 'student', id: openStudent.student }); }, [openStudent]);
  const submit = (action: string, build: (f: Record<string, string>) => Payload, close = true) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { const ok = await save(action, build(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>)); if (ok && close) setPanel(undefined); }
    catch (e) { error((e as Error).message); }
  };
  const homeSelect = (value = '', required = true) => <label>Household<select name="household" defaultValue={value} required={required}>
    <option value="">Choose household</option>{s.households.map(h => <option key={h.household} value={h.household}>{householdName(s, h.household)}</option>)}
  </select></label>;
  const listPayments = (payments: Receipt[]) => payments.length ? <ul>{payments.map(p => <li key={p.id}>
    <button onClick={() => open({ type: 'payment', id: p.id })}>{p.received || 'Date needs review'} · {p.payer || 'Unknown payer'} · {dollars(p.gross)}</button>
    <span> {p.kind === 'refund' ? 'Refund' : p.source} · {p.tuition_state === 'confirmed' ? 'Confirmed tuition' : p.tuition_state?.replace('_',' ')} · {p.reason} {p.memo}</span>
  </li>)}</ul> : <p>No receipts recorded.</p>;
  const household = s.households.find(h => h.household === panel?.id);
  const student = s.students.find(t => t.id === panel?.id);
  const payment = s.receipts.find(p => p.id === panel?.id);
  const max = Math.max(1, ...result.monthly.map(Math.abs));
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
      <p>Actual tuition received · America/Los_Angeles · All dashboard totals cover the whole selected year, including inactive households.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="receipt-card"><span>{year} tuition received</span><strong>{dollars(result.total)}</strong></div>
        <div className="receipt-card"><label>Tuition received in<select value={s.month.slice(5)} onChange={e => changeMonth(year + '-' + e.target.value)}>{monthNames.map((m,i) => <option key={m} value={String(i + 1).padStart(2,'0')}>{m}</option>)}</select></label><strong>{dollars(result.monthly[Number(s.month.slice(5)) - 1])}</strong></div>
        <div className="receipt-card"><span>Unmatched incoming · outside tuition totals</span><strong>{dollars(result.unmatchedIncoming)}</strong><button onClick={() => open({ type: 'review' })}>Review payments ({result.review.length})</button></div>
      </div>
      <figure aria-label="Monthly actual tuition received"><div className="receipt-chart">{result.monthly.map((v,i) => <div key={i} title={monthNames[i] + ': ' + dollars(v)}>
        <span className="sr-only">{monthNames[i]} {dollars(v)}</span><div className={'receipt-bar ' + (v < 0 ? 'refund-bar' : '')} style={{ height: Math.abs(v) / max * 80 + 'px' }} /><small>{monthNames[i]}</small>
      </div>)}</div><figcaption>Jan–Dec actual tuition received, less linked refunds. Hover a bar for its amount.</figcaption></figure>
      <div className="bar"><button onClick={() => open({ type: 'household' })}>Add household</button><button onClick={() => open({ type: 'student' })}>Add student</button>
        <button onClick={() => open({ type: 'roster' })}>Manage households & students</button><button className="primary" onClick={() => open({ type: 'import' })}>Import payments</button>
        <button onClick={() => open({ type: 'manual' })}>Record payment</button><button onClick={() => open({ type: 'review' })}>Unmatched payments <span className="receipt-badge">{result.review.length}</span></button>
        <button onClick={() => open({ type: 'all' })}>Payment history & imports</button><button onClick={() => download('household_year')}>Export {year} CSV</button>
      </div>
    </section>
    <section>
      <label>Search household, student or payer<input type="search" value={query} onChange={e => search(e.target.value)} /></label>
      <p>{query ? 'Table filtered by search. Dashboard and export cover the whole year.' : 'Table covers all households with active students or confirmed receipts this year.'} Household Tuition / month is a reference only. A dash means “No receipts recorded.”</p>
      <div className="household-scroll"><table className="household-year"><thead><tr><th>Household</th><th>Students</th><th>Household Tuition / month</th>{monthNames.map(m => <th key={m}>{m}</th>)}<th>Year Received</th></tr></thead>
        <tbody>{result.rows.map(h => <tr key={h.household}>
          <th scope="row"><button onClick={() => open({ type: 'household', id: h.household })}>{householdName(s, h.household)}</button></th>
          <td>{h.active.length ? <ul>{h.active.map(t => <li key={t.id}><button onClick={() => open({ type: 'student', id: t.id })}>{t.name} · Active</button></li>)}</ul> : 'No active students'}</td>
          <td><form key={String(h.monthly_tuition)} onChange={dirty} onSubmit={submit('control_household', f => ({ household: h.household, name: householdName(s,h.household), tuition: f.tuition.trim() ? cents(f.tuition) : null }), false)}>
            <label className="sr-only" htmlFor={'tuition-' + h.household}>Household Tuition / month for {householdName(s,h.household)}</label>
            <input id={'tuition-' + h.household} name="tuition" inputMode="decimal" placeholder="Unset — review" defaultValue={h.monthly_tuition == null ? '' : String(h.monthly_tuition / 100)} />
            <button>Save</button></form></td>
          {h.cells.map((payments,i) => <td key={i}>{payments.length ? <button className="year-cell" onClick={() => open({ type: 'cell', id: h.household, month: i })}>{dollars(h.monthly[i])}</button> : <span title="No receipts recorded">—</span>}</td>)}
          <td className="font-semibold">{dollars(h.total)}</td>
        </tr>)}</tbody>
        <tfoot><tr><th>{query ? 'Filtered table total' : 'Whole year total'}</th><td /><td />{monthNames.map((m,i) => <td key={m}>{dollars(result.rows.reduce((n,h) => n + h.monthly[i],0))}</td>)}<td>{dollars(result.rows.reduce((n,h) => n + h.total,0))}</td></tr></tfoot>
      </table></div>
      {!result.rows.length && <p>No households match this view. Add a household or review student relationships.</p>}
    </section>
    <section><details><summary>Inactive students ({result.inactive.length})</summary>
      {[...s.households.map(h => ({ id:h.household, name:householdName(s,h.household) })), {id:'',name:'Household needs review'}].map(h => {
        const students = result.inactive.filter(t => (householdOf(s,t.id) || '') === h.id);
        return students.length ? <div className="entry" key={h.id}><h3>{h.name}</h3><ul>{students.map(t => <li key={t.id}>{t.name} <button onClick={() => open({type:'student',id:t.id,reactivate:true})}>Reactivate</button></li>)}</ul></div> : null;
      })}
    </details></section>
    {!!result.unassigned.length && <section><p>{result.unassigned.length} students need a confirmed household relationship.</p><button onClick={() => open({type:'roster'})}>Review student relationships</button></section>}
    {panel && <Dialog key={[panel.type,panel.id,panel.month].join(':')} title={panel.type === 'cell' ? householdName(s,panel.id!) + ' · ' + monthNames[panel.month!] + ' ' + year : ({household:'Household',student:'Student',manual:'Record payment',import:'Import payments',payment:'Payment details',review:'Payments needing review',all:'Payment history & imports',roster:'Households & students'}[panel.type] || 'Billing')} close={() => open()}>
      {panel.type === 'import' && <HouseholdImport done={() => setPanel(undefined)} />}
      {panel.type === 'household' && <>
        <form onChange={dirty} onSubmit={submit('control_household', f => ({ household: household?.household, name:f.name, tuition:f.tuition.trim() ? cents(f.tuition) : null }))}>
          <label>Household name<input name="name" required maxLength={120} defaultValue={household && householdName(s,household.household)} /></label>
          <label>Household Tuition / month<input name="tuition" inputMode="decimal" placeholder="Leave blank if unknown" defaultValue={household?.monthly_tuition == null ? '' : String(household.monthly_tuition / 100)} /></label>
          <p>A reference amount only. It does not create charges or change recorded receipts.</p><button className="primary">Save household</button>
        </form>
        {household && <><h3>Students</h3>{s.students.filter(t => householdOf(s,t.id) === household.household).map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · {t.status}</button></p>)}<button onClick={() => open({type:'student',household:household.household})}>Add student</button></>}
      </>}
      {panel.type === 'student' && <>
        <form onChange={dirty} onSubmit={submit('control_student', f => ({student:student?.id,student_version:student && s.studentVersions?.[student.id],name:f.name,household:f.household}))}>
          <label>Student name<input name="name" required maxLength={160} defaultValue={student?.name} /></label>{homeSelect(student ? householdOf(s,student.id) : panel.household)}
          <button className="primary">Save student</button>
        </form>
        {student && <><form onChange={dirty} onSubmit={submit('control_status', f => ({student:student.id,student_version:s.studentVersions?.[student.id],status:f.status,effective:f.effective}))}>
          <label>Status<select name="status" defaultValue={panel.reactivate ? 'active' : student.status}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
          <label>Effective date<input type="date" name="effective" required max={current} defaultValue={current} /></label>
          <button className="primary">Save status</button>
        </form><details><summary>Status history</summary><ul>{s.statusHistory?.filter(e => e.student === student.id).map(e => <li key={e.id}>{e.effective} · {e.status}{e.baseline ? ' · Baseline observation' : ''}</li>)}</ul></details>
        <details><summary>Contacts & payers</summary><BillingContacts key={s.version} student={student.id} /></details></>}
      </>}
      {panel.type === 'manual' && <form onChange={dirty} onSubmit={submit('control_manual', f => ({household:f.household,received:f.received,amount:cents(f.amount),method:f.method,note:f.note}))}>
        {homeSelect()}<label>Receipt date<input type="date" name="received" required defaultValue={current} /></label>
        <label>Amount (USD)<input name="amount" inputMode="decimal" required /></label>
        <label>Method<select name="method">{['Cash','Check','Zelle','Venmo','PayPal','Other'].map(m => <option key={m}>{m}</option>)}</select></label>
        <label>Reference / note (optional)<input name="note" maxLength={1000} /></label><button className="primary">Record payment</button>
      </form>}
      {panel.type === 'cell' && <>
        <p>Receipts and linked refunds by receipt date. Net tuition received: {dollars(result.allRows.find(h => h.household === panel.id)!.monthly[panel.month!])}</p>
        {listPayments(result.allRows.find(h => h.household === panel.id)!.cells[panel.month!])}
      </>}
      {panel.type === 'roster' && <>
        <p>Households without active students or receipts remain available here. Household relationships are confirmed manually.</p>
        {s.households.map(h => <div className="entry" key={h.household}><button onClick={() => open({type:'household',id:h.household})}>{householdName(s,h.household)}{h.monthly_tuition == null ? ' · Tuition reference unset' : ''}</button>
          {s.students.filter(t => householdOf(s,t.id) === h.household).map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · {t.status}</button></p>)}</div>)}
        <h3>Household needs review ({result.unassigned.length})</h3>{result.unassigned.map(t => <p key={t.id}><button onClick={() => open({type:'student',id:t.id})}>{t.name} · Choose household</button></p>)}
      </>}
      {panel.type === 'review' && <><p>Selected-year activity and undated items. Unmatched, ambiguous, duplicate, pending and invalid items stay outside confirmed tuition.</p>{listPayments(result.review)}</>}
      {panel.type === 'all' && <>
        {listPayments(s.receipts.filter(p => !p.received || p.received.startsWith(year + '-')))}
        <h3>Imports</h3><p>Undo excludes imported receipts and reverses pending transaction updates, retaining original evidence. Restore brings them back. Later corrections must be undone first.</p>
        {s.batches.map(b => <div className="entry" key={b.id}>{b.source} · {b.account} · {b.month} · {b.voided ? 'Undone' : 'Saved'} <button onClick={() => save('control_void_import',{batch:b.id,voided:!b.voided})}>{b.voided ? 'Restore import' : 'Undo import'}</button></div>)}
        <h3>Saved payer matches</h3>{s.householdPayers?.map(p => <div className="entry" key={p.identity}>{JSON.parse(p.identity).filter(Boolean).join(' · ')} → {householdName(s,p.household)}
          <button onClick={() => save('control_payer',{identity:p.identity,household:null})}>Forget match</button></div>)}
      </>}
      {panel.type === 'payment' && payment && <>
        <dl className="fields">{Object.entries({'Receipt date':payment.received,Amount:dollars(payment.gross),Source:payment.source,Method:payment.account,Payer:payment.payer,'Original description':payment.memo,'Original date / time':payment.original,Reference:payment.external,Status:payment.status,Kind:payment.kind}).map(([k,v]) => <div key={k}><dt className="font-semibold">{k}</dt><dd>{v || '—'}</dd></div>)}</dl>
        {payment.batch && s.batches.find(b => b.id === payment.batch)?.voided && <p>This import has been undone and is outside tuition totals.</p>}
        <form key={payment.id + payment.tuition_state + payment.household + payment.note} onChange={dirty} onSubmit={submit('control_correct', f => ({receipt:payment.id,household:f.household || null,classification:f.classification,note:f.note,reason:f.reason,remember:f.remember==='on'}),false)}>
          {homeSelect(payment.household || '',false)}<label>Classification<select name="classification" defaultValue={payment.tuition_state || 'review'}><option value="review">Needs review</option>
            {payment.status === 'completed' && ((['payment','review','duplicate'].includes(payment.kind) && (payment.gross || 0)>0 && payment.currency==='USD' && payment.received) || (payment.kind==='refund' && payment.linked)) && <option value="confirmed">{payment.kind==='refund' ? 'Confirmed linked refund' : 'Confirmed tuition'}</option>}<option value="not_tuition">Not tuition</option><option value="ignored">Ignore</option></select></label>
          <label>Short note<input name="note" maxLength={1000} defaultValue={payment.note} /></label><label>Correction reason<input name="reason" required maxLength={500} /></label>
          {payment.kind !== 'refund' && <label><input type="checkbox" name="remember" /> Remember this confirmed tuition match</label>}<button className="primary">Save correction</button>
        </form>
        {payment.kind === 'payment' && payment.tuition_state === 'confirmed' && <details><summary>Record linked refund</summary>
          <p>Refunds are shown separately and reduce tuition in the month the refund was issued.</p>
          <form onChange={dirty} onSubmit={submit('control_refund', f => ({original:payment.id,received:f.received,amount:cents(f.amount),note:f.note}),false)}>
            <label>Refund date<input type="date" name="received" required defaultValue={current} /></label><label>Refund amount (USD)<input name="amount" required inputMode="decimal" /></label><label>Note<input name="note" maxLength={1000} /></label><button>Record refund</button>
          </form>
        </details>}
        {payment.kind === 'payment' && <><h3>Linked refunds</h3>{listPayments(s.receipts.filter(p => p.linked === payment.id))}</>}
        {payment.kind === 'refund' && (payment.linked ? <button onClick={() => open({type:'payment',id:payment.linked!})}>View original receipt</button> : <form onChange={dirty} onSubmit={submit('control_refund', f => ({receipt:payment.id,original:f.original,amount:Math.abs(payment.gross || 0)}),false)}>
          <label>Original tuition receipt<select name="original" required><option value="">Choose receipt</option>{s.receipts.filter(p => p.kind==='payment' && p.tuition_state==='confirmed').map(p => <option value={p.id} key={p.id}>{p.received} · {p.payer} · {dollars(p.gross)}</option>)}</select></label><button>Link imported refund</button>
        </form>)}
        <details><summary>Correction history</summary><ul>{s.corrections?.filter(c => c.receipt === payment.id).map(c => <li key={c.id}>{new Date(c.created).toLocaleString()} · {c.reason}
          <p>{String(c.previous?.tuition_state || '')} → {String(c.current_value?.tuition_state || '')} · Household: {c.previous?.household ? householdName(s,String(c.previous.household)) : 'Unmatched'} → {c.current_value?.household ? householdName(s,String(c.current_value.household)) : 'Unmatched'}</p>
          {c.undone ? '· Undone' : <button onClick={() => save('control_undo',{correction:c.id,reason:'Undo correction'})}>Undo correction</button>}</li>)}</ul></details>
      </>}
    </Dialog>}
  </>;
}

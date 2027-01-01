import { dollars, type State } from '../../lib/billing';
import { paymentMonths, wholeDollars, studentHousehold, type PaymentRow } from '../../lib/paymentDashboard';

export default function ReceiptLists({s,rows,inactiveMembers,edit,cell,status,history}:{
  s:State; rows:PaymentRow[]; inactiveMembers:State['students'];
  edit:(row:PaymentRow)=>void; cell:(row:PaymentRow,month:number)=>void; status:(row:PaymentRow)=>void;
  history:(id:string)=>void;
}) {
  const groups:[string,PaymentRow['kind'],boolean][]=[['Active Students','student',true],['Active Households','household',true],['Inactive Students','student',false],['Inactive Households','household',false]];
  return <div className="receipt-lists">{groups.map(([label,kind,active])=>{
    const items=rows.filter(r=>r.kind===kind&&r.active===active);
    const members=kind==='student'&&!active?inactiveMembers:[];
    return <section key={label}><details open={active}>
      <summary>{label} ({items.length+members.length})</summary>
      {items.length>0 && <div className="receipt-grid-scroll"><table className="receipt-grid">
        <colgroup><col className="entity-column" />{paymentMonths.map(m=><col key={m} />)}<col /></colgroup>
        <thead><tr><th>{kind==='student'?'Student':'Household'}</th>{paymentMonths.map(m=><th key={m}>{m}</th>)}<th>Received</th></tr></thead>
        <tbody>{items.map(r=><tr key={r.id}>
          <th scope="row"><button className="entity-link" onClick={()=>edit(r)}>{r.name}</button>
            {r.kind==='household'&&<small>{r.students.filter(t=>t.status==='active').map(t=>t.name).join(', ')||r.students.map(t=>t.name).join(', ')||'No students'}</small>}
            <button className="roster-status" onClick={()=>status(r)} title={r.kind==='household'?'Change status for all household students':'Change student status'}>{active?'Inactivate':'Reactivate'}</button>
          </th>
          {r.cells.map((payments,i)=><td key={i}>{payments.length?<button className={'receipt-tile '+(r.monthly[i]<0?'receipt-refund':'receipt-green')} title={dollars(r.monthly[i])+' · '+payments.length+' payment line(s)'} aria-label={r.name+' '+paymentMonths[i]+' '+wholeDollars(r.monthly[i])} onClick={()=>cell(r,i)}>{wholeDollars(r.monthly[i])}</button>:<span className="receipt-empty" title="No receipts recorded">–</span>}</td>)}
          <td className="receipt-total" title={dollars(r.total)}>{wholeDollars(r.total)}</td>
        </tr>)}</tbody>
      </table></div>}
      {!items.length&&!members.length&&<p className="py-3 text-slate-500">No {label.toLowerCase()}.</p>}
      {members.length>0&&<ul className="inactive-member-roster">{members.map(t=>{
        const h=studentHousehold(s,t.id); const row:PaymentRow={id:'student:'+t.id,kind:'student',name:t.name,active:false,students:[t],payments:[],cells:[],monthly:[],total:0};
        return <li key={t.id}><button className="entity-link" onClick={()=>edit(row)}>{t.name}</button><button onClick={()=>history('household:'+h)}>View payments with {s.households.find(x=>x.household===h)?.display_name||h}</button><button className="roster-status" onClick={()=>status(row)}>Reactivate</button></li>;
      })}</ul>}
    </details></section>;
  })}</div>;
}

import { type State } from '../../lib/billing';
import { studentHousehold } from '../../lib/paymentDashboard';
export const targetFields=(target:string)=>target.startsWith('student:')?{recipient:target.slice(8),household:null}:target.startsWith('household:')?{household:target.slice(10),recipient:null}:{household:null,recipient:null};
export default function PaymentTarget({s,value,initial='',change,required=false}:{s:State;value?:string;initial?:string;change?:(value:string)=>void;required?:boolean}) {
  return <label>Student / household<select name="target" required={required} {...(value===undefined?{defaultValue:initial}:{value})} onChange={e=>change?.(e.target.value)}>
    <option value="">Choose student or household</option>
    <optgroup label="Individual students">{s.students.filter(t=>!studentHousehold(s,t.id)).map(t=><option key={t.id} value={'student:'+t.id}>{t.name}{t.status==='inactive'?' (inactive)':''}</option>)}</optgroup>
    <optgroup label="Shared households">{s.households.map(h=><option key={h.household} value={'household:'+h.household}>{h.display_name||h.household}</option>)}</optgroup>
  </select></label>;
}

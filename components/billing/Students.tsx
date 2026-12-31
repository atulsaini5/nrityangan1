import { useState } from 'react';
import PaymentYear from './PaymentYear';
import { BillingContacts } from './Payers';
import { StudentHousehold } from './Households';
import { cents, dollars } from '../../lib/billing';
import { Allocations, lines, name, useForm, useLedger } from './Workspace';

export function Editor({ student, payers }: { student: string; payers: boolean }) {
  const { s, r, download, discard } = useLedger(),
    form = useForm();
  const [mode, select] = useState(payers ? 'Billing contacts & payers' : 'Profile');
  const p = s.profiles.find((x) => x.student === student);
  const [enabled, setEnabled] = useState(!!p?.enabled);
  const h = s.households.find((x) => x.household === p?.household);
  const rates = s.rates.filter((x) => x.student === student);
  return (
    <section>
      <h2>{name(s, student)}</h2>
      <p>
        Household · <strong>{p?.household || 'Not assigned'}</strong>
      </p>
      <div className="bar">
        {['Profile', 'Household', 'Billing contacts & payers', 'Household aliases', 'Other charge', 'History'].map(
          (v) => (
            <button
              aria-pressed={v === mode}
              key={v}
              onClick={() => {
                if (mode !== v && discard()) select(v);
              }}
            >
              {v}
            </button>
          ),
        )}
      </div>
      {mode === 'Profile' && (
        <form
          {...form('profile', (f) => {
            if (
              p?.household &&
              f.household.trim() !== p.household &&
              !window.confirm(
                'Leave ' + p.household + '? Earlier payments and credits stay with their original household.',
              )
            )
              throw Error('Profile changes have not been saved.');
            return {
              student,
              household: f.household,
              starts: f.starts,
              ends: f.ends,
              pauses: lines(f.pauses),
              holds: lines(f.holds),
              enabled: !!f.enabled,
              notes: f.notes,
              ...(f.effective || (f.starts && f.rate) || f.discount
                ? { effective: f.effective || f.starts, rate: cents(f.rate), discount: cents(f.discount || '0') }
                : {}),
            };
          })}
        >
          <label>
            <input
              type="checkbox"
              name="enabled"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />{' '}
            Enable tuition for this student
          </label>
          <p>
            {p?.inferred
              ? 'Start suggested from the first linked payment. Saving this profile confirms the date. '
              : ''}
            Use Review for uncertain months and Paused for confirmed breaks. Neither generates charges. Existing
            charges stay posted.
          </p>
          <div className="fields">
            <label>
              Household · choose or create
              <input
                list="households"
                name="household"
                maxLength={120}
                placeholder="Optional"
                defaultValue={p?.household || ''}
              />
            </label>
            <datalist id="households">
              {s.households.map((h) => (
                <option key={h.household}>{h.household}</option>
              ))}
            </datalist>
            <label>
              First month
              <input type="month" name="starts" required={enabled} defaultValue={p?.starts || ''} />
            </label>
            <label>
              Last month (inclusive)
              <input type="month" name="ends" defaultValue={p?.ends || ''} />
            </label>
            <label>
              Paused months · comma separated
              <input name="pauses" placeholder="YYYY-MM, YYYY-MM" defaultValue={p?.pauses.join(', ')} />
            </label>
            <label>
              Review months · comma separated
              <input name="holds" placeholder="YYYY-MM, YYYY-MM" defaultValue={p?.holds.join(', ')} />
            </label>
            <label>
              Notes
              <textarea name="notes" defaultValue={p?.notes} />
            </label>
          </div>
          <h3>Effective tuition rates</h3>
          {rates.map((a) => (
            <p key={a.effective}>
              From {a.effective} · {dollars(a.rate)} less {dollars(a.discount)}
            </p>
          ))}
          <p>
            Leave the effective month blank to start the rate in the first month. To waive tuition, discount the
            full rate. A new rate replaces the same effective month and leaves posted charges intact.
          </p>
          <div className="fields">
            <label>
              Effective month
              <input type="month" name="effective" />
            </label>
            <label>
              Monthly tuition (USD)
              <input
                inputMode="decimal"
                name="rate"
                defaultValue={
                  !rates.length ? (s.students.find((x) => x.id === student)?.default_rate ?? 15000) / 100 : ''
                }
                required={enabled && !rates.length}
              />
            </label>
            <label>
              Monthly discount (USD)
              <input name="discount" inputMode="decimal" />
            </label>
          </div>
          <button className="primary">Save billing profile</button>
        </form>
      )}
      {mode === 'Billing contacts & payers' && <BillingContacts student={student} />}
      {mode === 'Household' && <StudentHousehold student={student} />}
      {mode === 'Household aliases' &&
        (h ? (
          <form
            {...form('aliases', (f) => ({
              household: h.household,
              aliases: f.aliases.split('\n').filter(Boolean),
            }))}
          >
            <label>
              Confirmed names or provider identifiers for {h.household} · one per line
              <textarea rows={5} name="aliases" defaultValue={h.aliases.join('\n')} />
            </label>
            <p>
              Changes affect future suggestions for everyone in this household. Receipt matches and allocations
              stay intact.
            </p>
            <button className="primary">Save payer list</button>
          </form>
        ) : (
          <p>Select Household to join or create a family first.</p>
        ))}
      {mode === 'Other charge' && (
        <form
          {...form(
            'charge',
            (f) => ({ student, category: f.category, rate: cents(f.rate), notes: f.notes, as_of: f.as_of }),
            'Post this separate charge?',
          )}
        >
          <div className="fields">
            <label>
              Category
              <select name="category">
                {['opening', 'costume', 'exam', 'recital', 'other'].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Amount (USD)
              <input name="rate" required inputMode="decimal" />
            </label>
            <label>
              As of · required for opening balance
              <input name="as_of" type="date" min={s.month + '-01'} />
            </label>
            <label>
              Notes
              <input name="notes" />
            </label>
          </div>
          <button className="primary">Post for {s.month}</button>
        </form>
      )}
      {mode === 'History' && (
        <>
          <button onClick={() => download('student', student)}>Student history CSV</button>
          <h3>Matched receipts still awaiting allocation</h3>
          {s.receipts
            .filter((x) => x.recipient === student && r.available(x))
            .map((x) => (
              <p key={x.id}>
                {x.received} · {x.source} · {x.payer} · {dollars(r.available(x))}
              </p>
            ))}
          <h3>All charges</h3>
          {s.charges
            .filter((c) => c.student === student)
            .map((c) => (
              <p key={c.id}>
                {c.month} · {c.category} {c.as_of} · {dollars(c.rate)} less {dollars(c.discount)} ·{' '}
                {dollars(r.due(c))} due {c.due_on} · {c.notes}
              </p>
            ))}
          <h3>Payment allocations and adjustments</h3>
          <Allocations student={student} />
        </>
      )}
    </section>
  );
}
export default function Students({ payerStudent, initial = '' }: { payerStudent: string; initial?: string }) {
  const { s, r, discard } = useLedger();
  const [annual, toggle] = useState(false);
  const [student, setStudent] = useState(payerStudent || initial),
    [q, search] = useState(''),
    [status, setStatus] = useState(''),
    [session, setClass] = useState('');
  const visible = r.students.filter(
    (x) =>
      (!status || x.statusLabel === status) &&
      (!session || x.classes.includes(session)) &&
      [x.name, x.profile?.household].join(' ').toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <>
      <section>
        <div className="fields">
          <label>
            Student or household
            <input type="search" value={q} onChange={(e) => search(e.target.value)} />
          </label>
          <label>
            Class
            <select value={session} onChange={(e) => setClass(e.target.value)}>
              <option value="">All classes</option>
              {Array.from(new Set(s.students.flatMap((x) => x.classes))).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Status for {s.month}
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {['Paid', 'Partial', 'Unpaid', 'Credit', 'Waived', 'Not billed'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="bar">
          <button aria-pressed={!annual} onClick={() => toggle(false)}>
            Month list
          </button>
          <button aria-pressed={annual} onClick={() => toggle(true)}>
            Year view
          </button>
        </div>
        {annual ? (
          <PaymentYear
            visible={new Set(visible.map((x) => x.id))}
            choose={(id) => {
              if (id === student || discard()) setStudent(id);
            }}
          />
        ) : (
          <>
            <p>
              Posted tuition for {s.month}. Shared credit covers all months and is available once per household.
            </p>
            <div className="max-h-80 overflow-auto">
              {visible.map((x) => (
                <div key={x.id} className="entry">
                  <button
                    aria-pressed={student === x.id}
                    onClick={() => {
                      if (student !== x.id && discard()) setStudent(x.id);
                    }}
                  >
                    {name(s, x.id)} · {x.statusLabel}
                  </button>
                  <p>
                    {x.profile?.household || 'No profile'} · {x.status} ·{' '}
                    {x.profile?.enabled ? 'Enabled' : 'Disabled'}{' '}
                    {x.profile &&
                      s.households.find((h) => h.household === x.profile?.household)?.aliases.join(', ')}
                  </p>
                  <p>
                    Expected {dollars(x.amount)} · Allocated {dollars(x.allocated)} · Balance{' '}
                    {dollars(x.remaining)} · Shared credit {dollars(x.householdCredit)}
                  </p>
                </div>
              ))}
              {!visible.length && <p>No matching students.</p>}
            </div>
          </>
        )}
      </section>
      {student ? (
        <Editor key={student} student={student} payers={payerStudent === student} />
      ) : (
        <p>Select a student to open settings or history.</p>
      )}
    </>
  );
}

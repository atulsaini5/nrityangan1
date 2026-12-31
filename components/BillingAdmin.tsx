import { useEffect, useState } from 'react';
import { dollars, report, monthTitle, type State } from '../lib/billing';
import Monthly from './billing/Monthly';
import Import from './billing/Import';
import { Context, name, useLedger, type Workspace, type Payload } from './billing/Workspace';
import Students from './billing/Students';
import Activity from './billing/Activity';
import { PayerMapping } from './billing/Payers';
import Households from './billing/Households';
import './billing/billing.css';

const endpoint = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '') + '/functions/v1/billing';
const tabs = [
  'Monthly Tuition',
  'Students',
  'Import payments',
  'Payer mapping',
  'Payments to review',
  'All payments',
  'Accounting',
  'Households',
];
function Overview() {
  const { s, r, save, download, dirty } = useLedger();
  const period = s.periods.find((p) => p.month === s.month);
  const cards = (values: Record<string, number | null>) => (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      {Object.entries(values).map(([k, v]) => (
        <div className="rounded-xl bg-slate-50 p-3" key={k}>
          <dt>{k}</dt>
          <dd className="text-lg font-semibold tabular-nums text-slate-900">{dollars(v)}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <section>
        <div className="bar">
          <h2>Tuition for {s.month}</h2>
          <button onClick={() => download('month')}>Monthly CSV</button>
        </div>
        {cards({ 'Expected · posted': r.expected, Allocated: r.allocated, Outstanding: r.outstanding })}
        {!period?.finalized && (
          <details>
            <summary>
              Preview tuition · {s.quote.length} new charges ·{' '}
              {dollars(s.quote.reduce((v, c) => v + c.rate - c.discount, 0))}
            </summary>
            {s.quote.length ? (
              <>
                <ul>
                  {s.quote.map((c) => (
                    <li key={c.student}>
                      {name(s, c.student)} · {dollars(c.rate)} less {dollars(c.discount)} ={' '}
                      {dollars(c.rate - c.discount)}
                    </li>
                  ))}
                </ul>
                <form
                  onChange={dirty}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const due_on = new FormData(e.currentTarget).get('due_on');
                    if (
                      window.confirm(
                        'Post the displayed tuition charges for ' +
                          s.month +
                          (due_on ? ' due ' + due_on : ' without a due date') +
                          '?',
                      )
                    )
                      save('generate', { quote: s.quote, due_on });
                  }}
                >
                  <label>
                    Due date for these charges · optional, Pacific
                    <input name="due_on" type="date" />
                  </label>
                  <button className="primary">Confirm generation</button>
                </form>
              </>
            ) : (
              <p>No new eligible students. Review profiles and effective rates under Students.</p>
            )}
          </details>
        )}
        <details>
          <summary>Other charges and opening balances</summary>
          {r.charges
            .filter((c) => c.category !== 'tuition')
            .map((c) => (
              <p key={c.id}>
                {name(s, c.student)} · {c.category} · {dollars(c.rate)} · {dollars(r.due(c))} due
              </p>
            ))}
        </details>
      </section>
      <section>
        <h2>Cash received in {s.month}</h2>
        {cards({
          'Gross receipts': r.gross,
          Refunds: r.refunds,
          Fees: r.fees,
          'Net receipts': r.net,
          'Unapplied credit': r.credit,
          'Unassigned funds': r.unassigned,
        })}
        <p>
          Credit and unassigned funds here are the remaining amounts from this month’s receipts. Unknown means at
          least one amount is missing. Refunds count once linked.
        </p>
      </section>
      <section>
        <h2>Source coverage</h2>
        {r.accounts.map((a) => (
          <div className="bar" key={a.source + a.account}>
            <p>
              {a.source} {a.account} ·{' '}
              <strong>{a.activity === 'none' ? 'Confirmed no activity' : a.activity}</strong>
            </p>
            {a.activity === 'missing' &&
              r.receipts.some((p) => p.source === a.source && p.account === a.account) && (
                <button
                  onClick={() => {
                    if (
                      window.confirm(
                        'Do the imports cover the entire month for ' + a.source + ' ' + a.account + '?',
                      )
                    )
                      save('cover', { source: a.source, account: a.account });
                  }}
                >
                  Confirm full coverage
                </button>
              )}
          </div>
        ))}
        <p>{r.issues.length} unresolved items. Use Payments to review to resolve activity.</p>
        {!!r.holds.length && (
          <p>
            Confirm attendance in Students before closing · {r.holds.map((p) => name(s, p.student)).join(', ')}
          </p>
        )}
        {period && (
          <p>
            Last {period.finalized ? 'finalization' : 'reopening'} reason · {period.reason}
          </p>
        )}
        <form
          className="bar"
          onChange={dirty}
          onSubmit={(e) => {
            e.preventDefault();
            const reason = new FormData(e.currentTarget).get('reason');
            if (window.confirm((period?.finalized ? 'Reopen ' : 'Finalize ') + s.month + '?'))
              save(period?.finalized ? 'reopen' : 'finalize', { reason });
          }}
        >
          <label>
            Reason
            <input name="reason" required />
          </label>
          <button className="primary" disabled={!period?.finalized && (!r.complete || !!s.quote.length)}>
            {period?.finalized ? 'Reopen month' : 'Finalize reviewed month'}
          </button>
        </form>
      </section>
    </>
  );
}

export default function BillingAdmin({
  accessCode,
  active,
  openPayers,
}: {
  accessCode: string;
  active: boolean;
  openPayers?: { student: string; household?: boolean };
}) {
  const [payerStudent, setPayerStudent] = useState('');
  const [target, focus] = useState('');
  const [s, setState] = useState<State>(),
    [tab, setTab] = useState(0);
  const [month, setMonth] = useState(() =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date()).slice(0, 7),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [dirty, setDirty] = useState(false);
  const [generation, reset] = useState(0);
  const discard = () => {
    if (dirty && !window.confirm('Discard unsaved changes in ' + tabs[tab] + '?')) return false;
    setDirty(false);
    setError('');
    setNotice('');
    return true;
  };
  const go = (i: number, id = '') => {
    if (discard()) {
      setPayerStudent('');
      focus(id);
      setTab(i);
    }
  };
  async function request(action: string, p: Payload = {}, done?: (value: any) => void) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': accessCode },
        body: JSON.stringify({ ...p, month: p.month || month, action, version: s?.version }),
      });
      if (!response.ok)
        throw Error(
          (await response.json().catch(() => ({}))).error || 'Billing unavailable. Refresh before retrying.',
        );
      if (action === 'export') {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await response.blob());
        link.download = 'billing-' + p.mode + '-' + month + '.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } else if (done) done(await response.json());
      else {
        const data = await response.json();
        setState(data);
        if (['save_payer', 'link_payer', 'unlink_payer'].includes(action)) setPayerStudent(String(p.student));
        else if (action !== 'state') setPayerStudent('');
        setMonth(data.month);
        setDirty(false);
        reset((v) => v + 1);
        if (action === 'save_statements') {
          setTab(0);
          focus('');
          const n = report(data).students.filter((t) => t.remaining > 0).length;
          setNotice(
            'Payments saved. ' +
              n +
              (n === 1 ? ' student still has' : ' students still have') +
              ' an outstanding balance on posted tuition.',
          );
        } else if (action === 'save_household' || action === 'assign_household') {
          setTab(7);
          focus(action === 'assign_household' ? String(p.student) : '');
          setNotice(p.household ? 'Saved household · ' + p.household : 'Household membership removed.');
        } else if (action !== 'state') setNotice('Saved. Totals updated.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (active && !dirty && !busy) void request('state');
  }, [active]);
  useEffect(() => {
    if (openPayers && discard()) {
      document.getElementById('admin-billing')?.scrollIntoView({ block: 'start' });
      setPayerStudent(openPayers.household ? '' : openPayers.student);
      focus(openPayers.household ? openPayers.student : '');
      setTab(openPayers.household ? 7 : 1);
      reset((v) => v + 1);
      if (dirty && !busy) void request('state');
    }
  }, [openPayers]);
  useEffect(() => {
    function guard(e: BeforeUnloadEvent) {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const r = s && report(s);
  const context: Workspace | null =
    s && r
      ? {
          s,
          r,
          save: request,
          discard,
          dirty: () => setDirty(true),
          error: setError,
          download: (mode, student) => request('export', { mode, student }),
          preview: (p, done) => request('preview', p, done),
        }
      : null;
  return (
    <fieldset className="billing" disabled={busy}>
      <div className="bar">
        <label>
          {monthTitle(month)} · Pacific
          <input
            type="month"
            min="2000-01"
            max="2099-12"
            value={month}
            onChange={(e) => {
              if (e.target.validity.valid && e.target.value && discard())
                void request('state', { month: e.target.value });
            }}
          />
        </label>
        <button onClick={() => discard() && request('state')}>Refresh</button>
        {s && <strong>{s.periods.some((p) => p.month === month && p.finalized) ? 'Finalized' : 'Open'}</strong>}
      </div>
      <div className="bar">
        {[0, 1, 7, 2, 3, 4, 5, 6].map((i) => (
          <button
            key={tabs[i]}
            aria-pressed={i === tab}
            onClick={() => {
              if (tab !== i) go(i);
            }}
          >
            {tabs[i]}
          </button>
        ))}
      </div>
      {tab === 6 && r && !r.complete && (
        <p className="rounded-xl bg-amber-50 p-3 text-amber-900">
          Incomplete reconciliation · {r.accounts.filter((a) => a.activity === 'missing').length} missing exports ·{' '}
          {r.issues.length} unresolved · {r.holds.length} attendance checks. Recorded balances may change.
        </p>
      )}
      {(busy || error || dirty || notice) && (
        <div
          role={error ? 'alert' : 'status'}
          className={
            'sticky top-2 z-10 rounded-xl border bg-white p-3 shadow ' +
            (error ? 'text-red-800' : 'text-slate-800')
          }
        >
          {busy ? 'Working…' : error || notice || 'Unsaved changes in ' + tabs[tab]}
        </div>
      )}
      {context && (
        <Context.Provider value={context}>
          <div key={generation + '-' + tab} className="space-y-4">
            {tab === 0 ? (
              <Monthly go={go} />
            ) : tab === 7 ? (
              <Households student={target} openStudent={(id) => go(1, id)} />
            ) : tab === 2 ? (
              <Import />
            ) : tab === 6 ? (
              <Overview />
            ) : tab === 1 ? (
              <Students payerStudent={payerStudent} initial={target} />
            ) : tab === 3 ? (
              <PayerMapping />
            ) : (
              <Activity review={tab === 4} initial={target} />
            )}
          </div>
        </Context.Provider>
      )}
    </fieldset>
  );
}

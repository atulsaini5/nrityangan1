import { useState } from 'react';
import { dollars, monthTitle, monthlyStudents, normalize, funded, tuitionHint } from '../../lib/billing';
import { name, useLedger, receiptName } from './Workspace';
import { Manual, Editor as ReceiptEditor } from './Activity';
import { Editor as Profile } from './Students';
import { StudentHousehold } from './Households';

export function Sources() {
  const { s, r, save, discard } = useLedger();
  return (
    <div>
      <div className="grid gap-2 sm:grid-cols-3">
        {r.accounts.map((a) => {
          const found = r.receipts.some((x) => x.source === a.source && x.account === a.account && x.batch);
          const label =
            a.activity === 'none'
              ? 'No activity'
              : found || a.activity === 'imported'
                ? 'Imported'
                : 'Not imported';
          return (
            <div key={a.source + '-' + a.account} className="rounded-xl border border-slate-200 p-3">
              <h3>
                {a.source} {a.account && a.account !== 'studio' && ' · ' + a.account}
              </h3>
              <span className={label === 'Imported' ? 'text-emerald-800' : 'text-slate-600'}>{label}</span>
              {label === 'Not imported' && (
                <button
                  className="block mt-2 text-xs"
                  onClick={() => {
                    if (
                      window.confirm('Confirm no activity for ' + a.source + ' in ' + monthTitle(s.month) + '?') &&
                      discard()
                    )
                      save('none', { source: a.source, account: a.account || 'studio' });
                  }}
                >
                  No activity this month
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs">
        Imported means a statement includes activity this month. Confirm full coverage separately in Accounting.
      </p>
    </div>
  );
}

export default function Monthly({ go }: { go: (i: number, id?: string) => void }) {
  const { s, r, save, discard } = useLedger();
  const [filter, set] = useState('Attention'),
    [q, search] = useState(''),
    [student, select] = useState(''),
    [detail, open] = useState('');
  const rows = monthlyStudents(s, r);
  const pending = r.receipts.filter((p) => funded(p) && !p.recipient && !p.household && r.available(p) > 0);
  const other = r.issues.filter((p) => !funded(p) && (!p.received || p.received.startsWith(s.month)));
  const reviews = [...pending, ...other];
  // Only offer a quick action for an exact, uncontested, explicitly linked
  // payment. Split and cross-month receipts remain editable individually.
  const exact = rows.flatMap((t) => {
    if (!t.charge || !t.balance) return [];
    const candidates = s.receipts.filter((p) => p.recipient === t.id && r.available(p) > 0);
    const p = candidates[0];
    if (
      candidates.length !== 1 ||
      !p.received?.startsWith(s.month) ||
      p.gross !== t.balance ||
      r.available(p) !== t.balance ||
      s.charges.some((c) => c.student === t.id && c.id !== t.charge?.id && r.due(c) > 0)
    )
      return [];
    const hint = tuitionHint(p.memo || '', p.received);
    if (hint && hint !== s.month) return [];
    return [
      { receipt: p.id, charge: t.charge.id, cents: t.balance, label: name(s, t.id) + ' · ' + receiptName(p) },
    ];
  });
  const count = rows.filter((x) => x.attention).length;
  const expected = rows.reduce((n, x) => n + (x.amount || 0), 0);
  const cards = [
    ['Expected tuition', dollars(expected), 'Expected'],
    ['Payments applied', dollars(r.allocated), 'Applied'],
    ['Outstanding balance', dollars(r.outstanding), 'Balance'],
    ['Students needing attention', String(count), 'Attention'],
  ];
  const visible = rows.filter(
    (t) =>
      (filter === 'All' ||
        (filter === 'Attention'
          ? t.attention
          : filter === 'Applied'
            ? t.allocated > 0
            : filter === 'Balance'
              ? !!t.balance && !!t.charge
              : t.amount !== null)) &&
      t.search.includes(normalize(q)),
  );
  const current = rows.find((t) => t.id === student);
  const ids = new Set(
    s.allocations
      .filter((a) => s.charges.some((c) => c.student === student && c.id === a.charge))
      .map((a) => a.receipt),
  );
  const history = s.receipts.filter((p) => p.recipient === student || ids.has(p.id));
  const setDetail = (id: string) => {
    if (discard()) open(detail === id ? '' : id);
  };
  if (current)
    return (
      <>
        <section>
          <div className="bar">
            <button
              onClick={() => {
                if (discard()) {
                  select('');
                  open('');
                }
              }}
            >
              ← Monthly Tuition
            </button>
            <h2>{name(s, student)}</h2>
          </div>
          <p>
            {monthTitle(s.month)} · {current.status} · {dollars(current.allocated)} applied{' '}
            {current.balance != null
              ? ' · ' + dollars(current.balance) + (current.charge ? ' outstanding' : ' planned')
              : ''}
          </p>
          <div className="bar">
            <button onClick={() => setDetail('record')}>Record a payment</button>
            <button onClick={() => setDetail('household')}>
              Household{current.profile?.household ? ' · ' + current.profile.household : ''}
            </button>
            <button onClick={() => setDetail('profile')}>Tuition settings</button>
          </div>
          {detail === 'record' && <Manual student={student} />}
          {detail === 'household' && <StudentHousehold student={student} />}
          {detail === 'profile' && <Profile student={student} payers={false} />}
          <h3>Payments across all months</h3>
          {!history.length && <p>No payments linked yet.</p>}
          {history.map((p) => (
            <div className="entry" key={p.id}>
              <button aria-expanded={detail === p.id} onClick={() => setDetail(p.id)}>
                {receiptName(p)}
              </button>
              {detail === p.id && <ReceiptEditor p={p} />}
            </div>
          ))}
        </section>
      </>
    );
  return (
    <>
      <section>
        <div className="flex flex-wrap justify-between items-center gap-3">
          <h2>Monthly Tuition</h2>
          <button className="primary" onClick={() => go(2)}>
            Import payments
          </button>
        </div>
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-2">
          {cards.map(([label, total, key]) => (
            <button key={key} className="text-left" aria-pressed={filter === key} onClick={() => set(key)}>
              <span className="text-xs">{label}</span>
              <strong className="block tabular-nums text-lg">{total}</strong>
            </button>
          ))}
        </div>
        {!!s.quote.length && (
          <p className="text-xs">Expected includes planned tuition. Balances cover posted charges only.</p>
        )}
        {s.quote.length > 0 && (
          <details>
            <summary>
              {s.quote.length} tuition charges ready to post · {dollars(expected - r.expected)}
            </summary>
            <p>
              Expected tuition includes these estimates. Outstanding balances include posted tuition only. Check
              starts, discounts and pauses before posting.
            </p>
            {s.quote.map((a) => (
              <p key={a.student}>
                {name(s, a.student)} · {dollars(a.rate - a.discount)}
              </p>
            ))}
            <button
              onClick={() => {
                if (window.confirm('Post all displayed tuition for ' + monthTitle(s.month) + '?'))
                  save('generate', { quote: s.quote });
              }}
            >
              Post reviewed tuition
            </button>
          </details>
        )}
        {!!exact.length && (
          <details>
            <summary>Review {exact.length} exact payments for posted tuition</summary>
            {exact.map((a) => (
              <p key={a.receipt}>{a.label}</p>
            ))}
            <button
              onClick={() => {
                if (window.confirm('Apply all listed payments to ' + monthTitle(s.month) + ' tuition?'))
                  save('allocate', {
                    items: exact.map(({ receipt, charge, cents }) => ({ receipt, charge, cents })),
                  });
              }}
            >
              Apply listed payments
            </button>
          </details>
        )}
        <Sources />
      </section>
      <section>
        <div className="bar">
          <button aria-pressed={filter === 'Attention'} onClick={() => set('Attention')}>
            Needs attention ({count})
          </button>
          <button aria-pressed={filter === 'All'} onClick={() => set('All')}>
            All students ({rows.length})
          </button>
          <label className="flex-1 min-w-48">
            Search student or payer
            <input type="search" value={q} onChange={(e) => search(e.target.value)} />
          </label>
        </div>
        <p className="text-xs">
          Paid shows tuition applied. Received shows linked money still available from this month. A dash means the
          amount is unconfirmed.
        </p>
        <table className="tuition-grid">
          <thead>
            <tr>
              {['Student', 'Class', 'Tuition due', 'Paid', 'Balance', 'Status'].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => (
              <tr key={t.id} onClick={() => select(t.id)} className="cursor-pointer hover:bg-rose-50">
                <td data-label="Student">
                  <button className="student-link" onClick={() => select(t.id)}>
                    {name(s, t.id)}
                  </button>
                  {t.profile?.starts && (
                    <small className="block">
                      {t.profile.inferred ? 'First payment' : 'Start'} · {monthTitle(t.profile.starts)}
                    </small>
                  )}
                </td>
                <td data-label="Class">{t.classes.join(', ') || t.level || '—'}</td>
                <td data-label="Tuition due">
                  {t.amount === null ? '—' : dollars(t.amount)}
                  {t.amount === null && !t.profile && (
                    <small className="block">{dollars(t.default_rate ?? 15000)} default</small>
                  )}
                </td>
                <td data-label="Paid">
                  {t.charge ? dollars(t.allocated) : '—'}
                  {!!t.extra && <small className="block text-emerald-800">Received {dollars(t.extra)}</small>}
                </td>
                <td data-label="Balance">{t.charge ? dollars(t.balance) : '—'}</td>
                <td data-label="Status">
                  <span
                    className={
                      'inline-block rounded-lg px-2 py-1 text-xs font-semibold ' +
                      (t.balance && t.charge
                        ? 'bg-rose-100 text-rose-900'
                        : t.attention
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-emerald-100 text-emerald-900')
                    }
                  >
                    {t.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <p>No students in this view. Choose All students or clear your search.</p>}
      </section>
      <section>
        <div className="bar">
          <h2>Payments to review ({reviews.length})</h2>
          <button onClick={() => go(3)}>Match by payer · all months</button>
          <button onClick={() => go(4)}>Review all receipts</button>
        </div>
        {reviews.map((p) => (
          <div key={p.id}>
            <button onClick={() => go(4, p.id)}>
              {receiptName(p)} · {funded(p) ? 'Choose student' : p.kind}
            </button>
          </div>
        ))}
        {!reviews.length && <p>No unmatched payments for this month.</p>}
      </section>
    </>
  );
}

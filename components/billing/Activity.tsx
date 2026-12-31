import { useState } from 'react';
import { cents, dollars, funded, matches, type Receipt } from '../../lib/billing';
import { Allocations, chargeName, Household, receiptName, useForm, useLedger } from './Workspace';
import Import from './Import';

function Manual() {
  const form = useForm();
  return (
    <section>
      <h2>Record a payment</h2>
      <form
        {...form(
          'manual',
          (f) => ({ ...f, gross: cents(f.gross), fee: f.fee ? cents(f.fee) : null }),
          'Record this completed payment?',
        )}
      >
        <div className="fields">
          <label>
            Received
            <input type="date" name="received" required />
          </label>
          <label>
            Payer
            <input name="payer" required />
          </label>
          <label>
            Method
            <input name="account" placeholder="Cash, check or missing receipt" required />
          </label>
          <label>
            Gross (USD)
            <input name="gross" inputMode="decimal" required />
          </label>
          <label>
            Fee (blank if unknown)
            <input name="fee" inputMode="decimal" />
          </label>
          <Household />
          <label>
            Memo
            <input name="memo" />
          </label>
        </div>
        <button className="primary">Record receipt</button>
      </form>
    </section>
  );
}
function Split({ p }: { p: Receipt }) {
  const { s, r } = useLedger(),
    form = useForm();
  const [count, setCount] = useState(1);
  const open = s.charges.filter((c) => r.due(c) > 0);
  const same = (id: string) =>
    !!p.household && s.profiles.some((x) => x.student === id && x.household === p.household);
  open.sort((a, b) => Number(same(b.student)) - Number(same(a.student)));
  return (
    <form
      {...form(
        'allocate',
        (f) => ({
          items: Array.from({ length: count }, (_, i) => ({
            receipt: p.id,
            charge: f['charge' + i],
            cents: cents(f['amount' + i]),
          })),
        }),
        'Confirm the displayed allocations?',
      )}
    >
      <h3>Available · {dollars(r.available(p))}</h3>
      <p>
        Household and exact amount are suggestions only. Choose each student and month.{' '}
        {p.household ? 'A remainder stays as household credit.' : 'A remainder stays unassigned.'}
      </p>
      {Array.from({ length: count }, (_, i) => (
        <div className="fields" key={i}>
          <label className="sm:col-span-2">
            Charge
            <select name={'charge' + i} required>
              <option value="">Choose a charge</option>
              {open.map((c) => (
                <option key={c.id} value={c.id}>
                  {chargeName(s, c)} · {dollars(r.due(c))} due {same(c.student) ? ' · Household' : ''}
                  {r.due(c) === r.available(p) ? ' · Exact amount' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            Apply (USD)
            <input inputMode="decimal" required name={'amount' + i} />
          </label>
        </div>
      ))}
      <div className="bar">
        <button type="button" onClick={() => setCount(count + 1)}>
          Add split
        </button>
        {count > 1 && (
          <button type="button" onClick={() => setCount(count - 1)}>
            Remove last
          </button>
        )}
        <button className="primary" disabled={!open.length}>
          Confirm allocation
        </button>
      </div>
      {!open.length && <p>No outstanding charges.</p>}
    </form>
  );
}
function Editor({ p }: { p: Receipt }) {
  const { s, r, discard } = useLedger(),
    form = useForm();
  const [mode, setMode] = useState('Details');
  const candidates = matches(s, p);
  const originals = s.receipts.filter((x) => funded(x) && x.gross! >= -p.gross!);
  const suggested = originals.find(
    (x) => p.related && x.external === p.related && x.source === p.source && x.account === p.account,
  );
  const applied = s.charges
    .map((c) => ({
      c,
      total: s.allocations.filter((a) => a.charge === c.id && a.receipt === p.id).reduce((v, a) => v + a.cents, 0),
    }))
    .filter((x) => x.total > 0);
  const actions = [
    'Details',
    ...(p.kind === 'payment' ? ['Match household'] : []),
    ...(r.available(p) ? ['Allocate'] : []),
    ...(applied.length ? ['Correct allocation'] : []),
    ...(p.kind === 'refund' && !p.linked && p.status === 'completed' ? ['Link refund'] : []),
    ...(!p.linked && !applied.length ? ['Classify'] : []),
  ];
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 p-4">
      <div className="bar">
        {actions.map((v) => (
          <button
            key={v}
            aria-pressed={mode === v}
            onClick={() => {
              if (mode !== v && discard()) setMode(v);
            }}
          >
            {v}
          </button>
        ))}
      </div>
      {mode === 'Details' && (
        <>
          <p>
            {p.original} {p.zone} · {p.type} · {p.identifier} · {p.memo} · {p.reason}
          </p>
          {p.batch && (
            <p>
              Import for {s.batches.find((b) => b.id === p.batch)?.month} · Row {p.line}{' '}
              {p.external && ' · Reference ' + p.external}
            </p>
          )}
          <p>
            Household · {p.household || 'Unassigned'}{' '}
            {candidates.length ? ' · Confirmed payer matches ' + candidates.join(', ') : ''}
          </p>
          {p.linked && <p>Reverses {receiptName(s.receipts.find((x) => x.id === p.linked)!)}</p>}
          <Allocations receipt={p.id} />
        </>
      )}
      {mode === 'Match household' && (
        <form {...form('match', (f) => ({ receipt: p.id, household: f.household, remember: !!f.remember }))}>
          <p>
            {candidates.length
              ? 'Exact confirmed payer match · ' + candidates.join(', ')
              : 'No confirmed payer match.'}{' '}
            Matching does not allocate funds.
          </p>
          <Household value={p.household || ''} />
          <label>
            <input type="checkbox" name="remember" /> Remember {p.identifier || p.payer} for future suggestions
          </label>
          <button className="primary">Save receipt match</button>
        </form>
      )}
      {mode === 'Allocate' && <Split p={p} />}
      {mode === 'Correct allocation' && (
        <form
          {...form(
            'allocate',
            (f) => ({
              reason: f.reason,
              items: [
                { receipt: p.id, charge: f.charge, cents: -applied.find((x) => x.c.id === f.charge)!.total },
              ],
            }),
            'Reverse this allocation and restore the funds?',
          )}
        >
          <label>
            Allocation
            <select name="charge">
              {applied.map((x) => (
                <option key={x.c.id} value={x.c.id}>
                  {chargeName(s, x.c)} · {dollars(x.total)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reason
            <input name="reason" required />
          </label>
          <button>Reverse selected allocation</button>
        </form>
      )}
      {mode === 'Link refund' && (
        <form
          {...form(
            'refund',
            (f) => ({ receipt: p.id, original: f.original }),
            'Apply refund to unused funds, then reverse allocations newest first?',
          )}
        >
          <p>
            {suggested
              ? 'Related provider reference found. Verify the original receipt.'
              : 'Choose the original receipt.'}{' '}
            Unused funds are consumed first, then allocations reopen newest first.
          </p>
          <label>
            Original payment
            <select required name="original" defaultValue={suggested?.id || ''}>
              <option value="">Choose a payment</option>
              {originals.map((x) => (
                <option key={x.id} value={x.id}>
                  {receiptName(x)}
                </option>
              ))}
            </select>
          </label>
          <button className="primary">Confirm refund</button>
        </form>
      )}
      {mode === 'Classify' && (
        <form {...form('classify', (f) => ({ receipt: p.id, ...f }))}>
          <label>
            Classification
            <select name="kind" required>
              <option value="">Select classification</option>
              {(p.kind === 'invalid' ? ['excluded'] : ['payment', 'excluded', 'transfer', 'refund']).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          {p.kind === 'invalid' && <p>Correct the source and reimport before excluding this invalid row.</p>}
          <label>
            Reason
            <input required name="reason" />
          </label>
          <button>Save classification</button>
        </form>
      )}
    </div>
  );
}
export default function Activity({ review }: { review: boolean }) {
  const { s, r, save, download, discard } = useLedger();
  const [selected, select] = useState(''),
    [q, search] = useState(''),
    [filter, change] = useState(review ? 'Review' : 'All');
  const visible = s.receipts.filter(
    (p) =>
      (filter === 'All' ||
        (filter === 'Review' && (r.unresolved(p) || r.available(p) > 0)) ||
        (filter === 'Selected month' && (r.receipts.includes(p) || r.issues.includes(p)))) &&
      [p.source, p.account, p.received, p.payer, p.external, p.identifier, p.memo, p.household, p.kind, p.status]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  return (
    <>
      {selected ? (
        <button
          onClick={() => {
            if (discard()) select('');
          }}
        >
          Close receipt
        </button>
      ) : review ? (
        <Import />
      ) : (
        <Manual />
      )}
      {review && !selected && !!r.suggestions.length && (
        <section>
          <h2>Suggested allocations for {s.month}</h2>
          <p>Confirmed household, one open charge, exact amount and no competing exact receipt.</p>
          {r.suggestions.map((a) => (
            <p key={a.receipt}>
              {receiptName(s.receipts.find((p) => p.id === a.receipt)!)} →{' '}
              {chargeName(
                s,
                s.charges.find((c) => c.id === a.charge)!,
              )}
            </p>
          ))}
          <button
            className="primary"
            onClick={() => {
              if (window.confirm('Allocate all displayed suggestions?') && discard())
                save('allocate', { items: r.suggestions });
            }}
          >
            Confirm {r.suggestions.length} suggestions
          </button>
        </section>
      )}
      <section>
        <div className="bar">
          <h2>Receipt activity</h2>
          <button onClick={() => download('payments')}>All payments CSV</button>
        </div>
        <div className="fields">
          <label>
            Search receipts
            <input type="search" value={q} onChange={(e) => search(e.target.value)} />
          </label>
          <label>
            Show
            <select value={filter} onChange={(e) => change(e.target.value)}>
              {['Review', 'Selected month', 'All'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        </div>
        <p>
          {visible.length ? visible.length + ' entries' : 'No matching entries.'}{' '}
          {filter === 'Review' && 'Review includes unresolved items and usable funds across all months.'}
        </p>
        {visible.map((p) => (
          <div className="entry" key={p.id}>
            <button
              aria-pressed={selected === p.id}
              onClick={() => {
                if (discard()) select(p.id === selected ? '' : p.id);
              }}
            >
              {p.received || 'Check date'} · {p.source} · {p.payer || p.identifier || 'Unknown payer'}
            </button>
            <p>
              {p.status} · {p.kind} · {p.account} · {p.household || 'Unassigned'} · {p.reason}{' '}
              {p.line && ' · Row ' + p.line}
            </p>
            <p>
              {p.currency === 'USD' ? (
                <>
                  Gross {dollars(p.gross)} · Fee {dollars(p.fee)} · Net {dollars(p.net)} · Available{' '}
                  {dollars(r.available(p))}
                </>
              ) : (
                <>Review currency {p.currency}</>
              )}
            </p>
            {selected === p.id ? <Editor p={p} /> : <Allocations receipt={p.id} />}
          </div>
        ))}
      </section>
    </>
  );
}

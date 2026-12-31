import { useState } from 'react';
import {
  cents,
  dollars,
  funded,
  matches,
  contactIndex,
  proposedRecipients,
  type Receipt,
} from '../../lib/billing';
import { Allocations, chargeName, Household, receiptName, useForm, useLedger, name } from './Workspace';

export function Manual({ student }: { student?: string }) {
  const form = useForm(),
    { s, r } = useLedger();
  return (
    <section>
      <h2>Record a payment</h2>
      <form
        {...form(
          'manual',
          (f) => ({
            ...f,
            student,
            charge: f.charge || undefined,
            gross: cents(f.gross),
            fee: f.fee ? cents(f.fee) : null,
          }),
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
          {student ? (
            <label>
              Apply to tuition
              <select name="charge">
                <option value="">Record for this student only</option>
                {s.charges
                  .filter((c) => c.student === student && c.category === 'tuition' && r.due(c) > 0)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.month} · {dollars(r.due(c))} due
                    </option>
                  ))}
              </select>
            </label>
          ) : (
            <Household />
          )}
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
export function Editor({ p }: { p: Receipt }) {
  const { s, r, discard } = useLedger(),
    form = useForm();
  const [mode, setMode] = useState('Details');
  const [studentQuery, findStudent] = useState('');
  const [recipient, choose] = useState(p.recipient || '');
  const candidates = matches(s, p);
  const contacts = contactIndex(s)(p);
  const contactList = contacts.length > 0 && (
    <div>
      <h3>Payer and enrollment contact suggestions</h3>
      {contacts.map((x) => (
        <p key={x.student}>
          {name(s, x.student)} · Exact {x.reasons.join(' and ')} match
        </p>
      ))}
      {contacts.length > 1 && (
        <p>Shared or conflicting details. Confirm the child or leave the amount at household level.</p>
      )}
    </div>
  );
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
    ...(funded(p) ? ['Match household'] : []),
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
            {p.original} {p.zone} · {p.type} ·{' '}
            {[...new Set([p.identifier, p.phone, p.email].filter(Boolean))].join(' · ')} · {p.memo} · {p.reason}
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
          {funded(p) && contactList}
          {p.linked && <p>Reverses {receiptName(s.receipts.find((x) => x.id === p.linked)!)}</p>}
          <Allocations receipt={p.id} />
        </>
      )}
      {mode === 'Match household' && (
        <form
          {...form('match', (f) => ({
            receipt: p.id,
            household: f.household,
            recipient: f.recipient,
            remember: !!f.remember,
          }))}
        >
          {contactList}
          <p>
            {candidates.length
              ? 'Exact confirmed payer match · ' + candidates.join(', ')
              : 'No confirmed payer match.'}{' '}
            Matching does not allocate funds.
          </p>
          <Household value={p.household || ''} />
          <label>
            Search students
            <input type="search" value={studentQuery} onChange={(e) => findStudent(e.target.value)} />
          </label>
          <label>
            Student for the unallocated amount
            <select name="recipient" value={recipient} onChange={(e) => choose(e.target.value)}>
              <option value="">No individual assignment</option>
              {s.students
                .filter(
                  (t) => t.id === recipient || t.name.toLowerCase().includes(studentQuery.trim().toLowerCase()),
                )
                .map((student) => (
                  <option key={student.id} value={student.id}>
                    {name(s, student.id)}
                  </option>
                ))}
            </select>
          </label>
          <p>
            This uses the student’s saved household when available. Leave the student blank for shared payments.
            Split the payment under Allocate after confirming tuition.
          </p>
          <label>
            <input type="checkbox" name="remember" /> Remember {p.identifier || p.email || p.phone || p.payer} for
            future household suggestions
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
function ContactReview() {
  const { s, save, discard } = useLedger();
  const [picked, setPicked] = useState<string[]>([]);
  const year = s.month.slice(0, 4);
  const proposals = proposedRecipients(s)
    .filter((x) => x.p.received?.startsWith(year))
    .slice(0, 500);
  if (!proposals.length) return null;
  return (
    <section>
      <h2>Review {year} contact matches</h2>
      <p>
        One student matched by email or phone. Confirm the student and any saved household. Tuition months stay
        unassigned.
      </p>
      <label>
        <input
          type="checkbox"
          checked={picked.length === proposals.length}
          onChange={(e) => setPicked(e.target.checked ? proposals.map((x) => x.receipt) : [])}
        />{' '}
        Select all displayed matches
      </label>
      <div className="max-h-72 overflow-auto">
        {proposals.map(({ p, recipient, household, reasons }) => (
          <label className="entry" key={p.id}>
            <input
              type="checkbox"
              checked={picked.includes(p.id)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))
              }
            />{' '}
            {receiptName(p)} → {name(s, recipient)} · {household || 'No household'} · Exact {reasons.join(' and ')}
          </label>
        ))}
      </div>
      <button
        className="primary"
        disabled={!picked.length}
        onClick={() => {
          if (window.confirm('Confirm these student matches without applying tuition?') && discard())
            save('match_many', {
              items: proposals
                .filter((x) => picked.includes(x.receipt))
                .map(({ receipt, recipient, household }) => ({ receipt, recipient, household })),
            });
        }}
      >
        Confirm {picked.length} student matches
      </button>
    </section>
  );
}
export default function Activity({ review, initial = '' }: { review: boolean; initial?: string }) {
  const { s, r, save, download, discard } = useLedger();
  const [selected, select] = useState(initial),
    [q, search] = useState(''),
    [filter, change] = useState(review ? 'Review' : 'All');
  const visible = s.receipts.filter(
    (p) =>
      (filter === 'All' ||
        (filter === 'Review' && (r.unresolved(p) || r.available(p) > 0)) ||
        (filter === 'Selected month' && (r.receipts.includes(p) || r.issues.includes(p)))) &&
      [
        p.source,
        p.account,
        p.received,
        p.payer,
        p.external,
        p.identifier,
        p.phone,
        p.email,
        p.recipient && name(s, p.recipient),
        p.memo,
        p.household,
        p.kind,
        p.status,
      ]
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
      ) : review ? null : (
        <Manual />
      )}
      {review && !selected && <ContactReview />}
      {review && !selected && !!r.suggestions.length && (
        <section>
          <h2>Suggested allocations for {s.month}</h2>
          <p>
            Confirmed household, same receipt month and exact total. Review every proposed split before confirming.
          </p>
          {r.suggestions.map((a) => (
            <p key={a.receipt + a.charge}>
              {receiptName(s.receipts.find((p) => p.id === a.receipt)!)} →{' '}
              {chargeName(
                s,
                s.charges.find((c) => c.id === a.charge)!,
              )}{' '}
              · Apply {dollars(a.cents)}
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
              {p.received || 'Check date'} · {p.source} ·{' '}
              {p.payer || p.identifier || p.email || p.phone || 'Unknown payer'}
            </button>
            <p>
              {p.status} · {p.kind} · {p.account} · {p.household || 'Unassigned'} · {p.reason}{' '}
              {p.line && ' · Row ' + p.line}
              {p.recipient && r.available(p) > 0 && ' · Matched to ' + name(s, p.recipient)}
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

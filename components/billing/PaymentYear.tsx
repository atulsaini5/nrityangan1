import { useMemo, useState } from 'react';
import { studentYear, dollars, monthTitle, normalize } from '../../lib/billing';
import { name, useLedger } from './Workspace';

const tones: Record<string, string> = {
  Paid: 'bg-emerald-100 text-emerald-900',
  Partial: 'bg-amber-100 text-amber-950',
  Paused: 'bg-indigo-100 text-indigo-900',
  Review: 'bg-orange-100 text-orange-950',
  Open: 'bg-rose-100 text-rose-900',
  Waived: 'bg-teal-100 text-teal-900',
};
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const labels = {
  covered: 'At or above rate',
  below: 'Below rate',
  received: 'Received without a rate',
  none: 'No linked payment',
};
function PauseMark() {
  return (
    <span className="year-pause" aria-label="Paused" role="img">
      <span />
      <span />
    </span>
  );
}
export default function PaymentYear({
  visible,
  choose,
}: {
  visible?: Set<string>;
  choose: (student: string) => void;
}) {
  const { s, r } = useLedger();
  const [year, setYear] = useState(() => {
      const selected = s.month.slice(0, 4);
      const years = s.receipts
        .filter((p) => p.kind === 'payment' && p.status === 'completed' && p.received)
        .map((p) => p.received!.slice(0, 4));
      return visible || years.includes(selected) || !years.length ? selected : years.sort().pop()!;
    }),
    [q, search] = useState(''),
    [onlyPayments, filter] = useState(false),
    [cash, setCash] = useState(true);
  const annual = useMemo(() => studentYear(s, r, year), [s, r, year]);
  const monthNames = useMemo(
    () => months.map((_, i) => monthTitle(year + '-' + String(i + 1).padStart(2, '0'))),
    [year],
  );
  const rows = annual
    .map((row) => ({ ...row, total: row.cells.reduce((total, c) => total + (cash ? c.received : c.paid), 0) }))
    .filter((row) =>
      visible
        ? visible.has(row.student.id)
        : (!onlyPayments || row.total > 0) &&
          normalize(
            [
              row.student.name,
              row.student.profile?.household,
              ...(row.student.contacts || []).map((c) => c.name),
            ].join(' '),
          ).includes(normalize(q)),
    )
    .sort((a, b) => Number(b.total > 0) - Number(a.total > 0));
  const [focus, setFocus] = useState<{ student: string; index: number }>();
  const selected = focus && rows.find((row) => row.student.id === focus.student);
  const cell = selected && focus && selected.cells[focus.index];
  const format = (v: number) => dollars(v).replace(/\.00$/, '');
  return (
    <div className="space-y-3">
      <div className="bar">
        <button
          aria-label="Previous year"
          disabled={year === '2000'}
          onClick={() => {
            setFocus(undefined);
            setYear(String(+year - 1));
          }}
        >
          ‹
        </button>
        <strong className="px-2 py-2 text-lg">{year}</strong>
        <button
          aria-label="Next year"
          disabled={year === '2099'}
          onClick={() => {
            setFocus(undefined);
            setYear(String(+year + 1));
          }}
        >
          ›
        </button>
        <button aria-pressed={cash} onClick={() => setCash(true)}>
          Payments received
        </button>
        <button aria-pressed={!cash} onClick={() => setCash(false)}>
          Tuition months
        </button>
        {!visible && (
          <label className="sm:ml-auto">
            Find student or household
            <input type="search" value={q} onChange={(e) => search(e.target.value)} />
          </label>
        )}
      </div>
      {cash ? (
        <div className="space-y-2">
          <p>Money received by month, including payments you haven’t applied to tuition yet.</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            {(['covered', 'below', 'received'] as const).map((key) => (
              <span className="inline-flex items-center gap-1.5" key={key}>
                <i className={'year-dot ' + key} />
                {labels[key]}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <PauseMark /> Paused
            </span>
            <span>— No linked payment</span>
          </div>
        </div>
      ) : (
        <p>
          Amounts applied to tuition by service month. Open means a recorded balance. Check source coverage before
          following up.
        </p>
      )}
      {!visible && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>
            {rows.length} students · {format(rows.reduce((v, row) => v + row.total, 0))}{' '}
            {cash ? 'received' : 'applied'}
          </strong>
          <label>
            <input type="checkbox" checked={onlyPayments} onChange={(e) => filter(e.target.checked)} />{' '}
            {cash ? 'With payments only' : 'With applied tuition only'}
          </label>
        </div>
      )}
      <div className="year-scroll" role="region" aria-label="Monthly payments by student" tabIndex={0}>
        <table className="year-grid w-full border-separate border-spacing-0 text-sm tabular-nums">
          <thead className="sticky top-0 z-10 bg-white">
            <tr>
              <th scope="col" className="sticky left-0 bg-white p-2 text-left">
                Student
              </th>
              {months.map((m) => (
                <th key={m} scope="col" className="p-2">
                  {m}
                </th>
              ))}
              <th className="p-2">{cash ? 'Received' : 'Applied'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ student, cells, total }) => (
              <tr key={student.id}>
                <th scope="row" className="sticky left-0 bg-white px-2 text-left font-medium">
                  <div className="w-24 sm:w-36">{name(s, student.id)}</div>
                </th>
                {cells.map((c, i) => {
                  const amount = cash ? c.received : c.paid;
                  const tone = cash ? 'text-slate-800' : tones[c.status] || 'bg-slate-50 text-slate-600';
                  const description = [
                    name(s, student.id),
                    monthNames[i],
                    cash ? labels[c.marker] : c.status,
                    dollars(amount),
                    cash && c.status === 'Paused' ? 'Paused' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <td key={c.month} className="p-0">
                      <button
                        type="button"
                        aria-label={description}
                        title={description}
                        aria-pressed={selected?.student.id === student.id && cell?.month === c.month}
                        onClick={() => setFocus({ student: student.id, index: i })}
                        className={
                          'year-cell ' +
                          tone +
                          (selected?.student.id === student.id && cell?.month === c.month
                            ? ' ring-2 ring-rose-700'
                            : '')
                        }
                      >
                        {cash ? (
                          <span className="inline-flex items-center justify-center gap-1.5">
                            {c.status === 'Paused' && <PauseMark />}
                            {amount > 0 ? (
                              <>
                                <i className={'year-dot ' + c.marker} />
                                {format(amount)}
                              </>
                            ) : c.status === 'Paused' ? null : (
                              <span className="text-slate-400">—</span>
                            )}
                          </span>
                        ) : (
                          <>
                            {c.status}
                            {amount > 0 && <span className="block">{format(amount)}</span>}
                          </>
                        )}
                      </button>
                    </td>
                  );
                })}
                <td className="px-3 font-bold">{format(total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>No students match the filters.</p>}
      {selected && cell ? (
        <div className="rounded-lg bg-slate-50 p-3" aria-live="polite">
          <h3>
            {name(s, selected.student.id)} · {monthTitle(cell.month)}
          </h3>
          <p>
            Received {dollars(cell.received)} ·{' '}
            {cell.expected !== null && <>Monthly rate {dollars(cell.expected)} · </>}
            {cell.status === 'Unposted' ? (
              'Tuition hasn’t been recorded for this month.'
            ) : ['Open', 'Partial', 'Paid', 'Waived'].includes(cell.status) ? (
              <>
                Tuition {cell.status} · Applied {dollars(cell.paid)} · Recorded balance {dollars(cell.due)}
              </>
            ) : (
              cell.status
            )}
          </p>
          <button onClick={() => choose(selected.student.id)}>Open student</button>
        </div>
      ) : (
        <p className="text-xs">
          Select a month for details. Dots compare receipts with that month’s rate. A payment can cover a different
          month. Unassigned family payments stay separate.
        </p>
      )}
    </div>
  );
}

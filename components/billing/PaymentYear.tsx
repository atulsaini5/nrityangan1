import { useMemo, useState } from 'react';
import { studentYear, dollars } from '../../lib/billing';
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
export default function PaymentYear({
  visible,
  choose,
}: {
  visible: Set<string>;
  choose: (student: string) => void;
}) {
  const { s, r } = useLedger();
  const [year, setYear] = useState(s.month.slice(0, 4)),
    [cash, setCash] = useState(true);
  const rows = useMemo(() => studentYear(s, r, year), [s, r, year]).filter((row) => visible.has(row.student.id));
  const [focus, setFocus] = useState<{ student: string; index: number }>();
  const selected = focus && rows.find((row) => row.student.id === focus.student);
  const cell = selected && focus && selected.cells[focus.index];
  const format = (v: number) => dollars(v).replace(/\.00$/, '');
  return (
    <div className="space-y-3">
      <div className="bar">
        <button aria-label="Previous year" disabled={year === '2000'} onClick={() => setYear(String(+year - 1))}>
          ‹
        </button>
        <strong className="px-2 py-2 text-lg">{year}</strong>
        <button aria-label="Next year" disabled={year === '2099'} onClick={() => setYear(String(+year + 1))}>
          ›
        </button>
        <button aria-pressed={cash} onClick={() => setCash(true)}>
          Payments received
        </button>
        <button aria-pressed={!cash} onClick={() => setCash(false)}>
          Tuition months
        </button>
      </div>
      <p>
        {cash
          ? 'Payments attributed to each student by receipt date, after linked refunds and before fees. Includes matched funds awaiting allocation. A dash means no amount attributed.'
          : 'Amounts applied to posted tuition by service month. Open means a recorded balance. Check source coverage before following up.'}
      </p>
      <div className="max-h-96 overflow-auto rounded-xl border border-slate-200">
        <table className="w-full border-separate border-spacing-1 text-xs tabular-nums">
          <thead className="sticky top-0 z-10 bg-white">
            <tr>
              <th className="sticky left-0 bg-white p-2 text-left">Student</th>
              {months.map((m) => (
                <th key={m} className="p-2">
                  {m}
                </th>
              ))}
              <th className="p-2">{cash ? 'Received' : 'Applied'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ student, cells }) => (
              <tr key={student.id}>
                <th className="sticky left-0 bg-white px-2 text-left">
                  <div className="w-28">{name(s, student.id)}</div>
                </th>
                {cells.map((c, i) => {
                  const amount = cash ? c.received : c.paid;
                  const tone = tones[cash ? (amount ? 'Paid' : '') : c.status] || 'bg-slate-50 text-slate-600';
                  return (
                    <td key={c.month} className="p-0">
                      <button
                        type="button"
                        aria-label={[
                          name(s, student.id),
                          c.month,
                          cash ? 'received' : c.status,
                          dollars(amount),
                        ].join(' ')}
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
                          amount ? (
                            format(amount)
                          ) : (
                            '—'
                          )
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
                <td className="px-3 font-bold">
                  {format(cells.reduce((v, c) => v + (cash ? c.received : c.paid), 0))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>No students match the filters.</p>}
      {selected && cell ? (
        <div className="rounded-lg bg-slate-50 p-3" aria-live="polite">
          <h3>
            {name(s, selected.student.id)} · {cell.month}
          </h3>
          <p>
            Received {dollars(cell.received)} · Tuition {cell.status} · Applied {dollars(cell.paid)} · Recorded
            balance {dollars(cell.due)}
          </p>
          <button onClick={() => choose(selected.student.id)}>Open student</button>
        </div>
      ) : (
        <p>Select a month cell for details. Shared household funds stay separate until assigned.</p>
      )}
    </div>
  );
}

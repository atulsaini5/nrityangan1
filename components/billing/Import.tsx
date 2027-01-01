import { useState } from 'react';
import {
  fields,
  dollars,
  sources,
  cents,
  contactIndex,
  normalize,
  monthTitle,
  tuitionHint,
  matches,
  type Mapping,
  type Receipt,
  type State,
} from '../../lib/billing';
import { inspectStatement, prepareStatements, type Statement } from '../../supabase/functions/billing/csv';
import { name, useLedger } from './Workspace';
import { Sources } from './Monthly';

type Upload = Statement & { filename: string; saved: boolean };
type Batch = Awaited<ReturnType<typeof prepareStatements>>[number];
type Part = { charge: string; cents: number };
type Choice = { student?: string; remember?: boolean; parts: Part[] };
type Row = {
  id: string;
  index: number;
  p: Receipt;
  hint: string;
  options: { student: string; reasons: string[] }[];
  reason: string;
};
export function configure(s: State, csv: string, filename: string, provider?: string, label?: string): Upload {
  const info = inspectStatement(csv);
  const source = provider ?? info.source;
  const accounts = [
    ...new Set([...s.batches, ...s.coverage].filter((x) => x.source === source).map((x) => x.account)),
  ];
  const account = label ?? (accounts.length > 1 ? '' : accounts[0] || 'studio');
  const prev = s.batches.find((b) => b.source === source && b.account === account.trim().toLowerCase())?.mapping;
  const saved = !!prev?.headers && JSON.stringify(prev.headers) === JSON.stringify(info.headers);
  const mapping: Mapping = saved
    ? { ...prev }
    : { columns: {}, order: 'ISO', zone: '', usd: false, posted: false, feeSigned: true };
  mapping.headers = info.headers;
  if (info.order) mapping.order = info.order;
  if (!info.zone) mapping.zone = '';
  return { filename, csv, source, account, mapping, saved };
}
export function FileCard({ file, change, remove }: { file: Upload; change: (f: Upload) => void; remove: () => void }) {
  const { s } = useLedger();
  const { csv, source, account, mapping: m, filename } = file;
  const info = inspectStatement(csv, m.columns);
  const patch = (v: Partial<Mapping>) => change({ ...file, mapping: { ...m, ...v } });
  const order = (
    <label>
      Date format
      <select value={m.order} onChange={(e) => patch({ order: e.target.value as Mapping['order'] })}>
        <option value="ISO">{info.samples.length ? 'Choose date format' : 'Year first'}</option>
        <option value="MDY">Month/day/year</option>
        <option value="DMY">Day/month/year</option>
      </select>
    </label>
  );
  const zone = (
    <label>
      Time zone in the statement
      <input
        list="statement-zones"
        placeholder="Choose the source time zone"
        value={m.zone}
        onChange={(e) => patch({ zone: e.target.value.trim() })}
      />
    </label>
  );
  const usd = (
    <label>
      <input type="checkbox" checked={m.usd} onChange={(e) => patch({ usd: e.target.checked })} /> Amounts without
      currency are USD
    </label>
  );
  const posted = (
    <label>
      <input type="checkbox" checked={m.posted} onChange={(e) => patch({ posted: e.target.checked })} /> Rows
      without status are completed
    </label>
  );
  const accountField = (
    <label>
      Account label
      <input
        list={'accounts-' + source}
        placeholder="Choose the account"
        value={account}
        onChange={(e) => change(configure(s, csv, filename, source, e.target.value))}
      />
    </label>
  );
  const askAccount =
    new Set([...s.batches, ...s.coverage].filter((b) => b.source === source).map((b) => b.account)).size > 1;
  return (
    <div className="entry">
      <div className="bar">
        <strong>{filename}</strong>
        <label>
          Provider
          <select value={source} onChange={(e) => change(configure(s, csv, filename, e.target.value))}>
            <option value="">Select provider</option>
            {sources.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        {file.saved && <span>Saved settings loaded</span>}
        <button onClick={remove}>Remove</button>
      </div>
      {askAccount && accountField}
      {info.conflict ? (
        <p role="alert">Mixed date formats. Separate month-first and day-first rows.</p>
      ) : (
        !info.order && (
          <div>
            Confirm date format once for this statement · {info.samples.join(', ')}
            {order}
          </div>
        )
      )}
      {info.zone && (!file.saved || !m.zone) && zone}
      {info.currency && (!file.saved || !m.usd) && usd}
      {info.status && (!file.saved || !m.posted) && posted}
      <details>
        <summary>Advanced settings</summary>
        <div className="fields">
          {!askAccount && accountField}
          {!!info.order && order}
          {(!info.zone || (file.saved && m.zone)) && zone}
        </div>
        {(!info.currency || (file.saved && m.usd)) && usd}
        {(!info.status || (file.saved && m.posted)) && posted}
        <label>
          <input type="checkbox" checked={m.feeSigned} onChange={(e) => patch({ feeSigned: e.target.checked })} />{' '}
          Fees are negative
        </label>
        <details>
          <summary>Column mapping</summary>
          <div className="fields">
            {fields.map((k) => (
              <label key={k}>
                {k}
                <input
                  placeholder="Automatic"
                  value={m.columns[k] || ''}
                  onChange={(e) => patch({ columns: { ...m.columns, [k]: e.target.value } })}
                />
              </label>
            ))}
          </div>
        </details>
        <details>
          <summary>Original rows</summary>
          <pre className="whitespace-pre-wrap max-h-48 overflow-auto">{csv}</pre>
        </details>
      </details>
    </div>
  );
}
function reviewRows(s: State, batches: Batch[]) {
  const lookup = contactIndex(s),
    rows: Row[] = [];
  batches.forEach((b, index) => {
    for (const x of b.rows) {
      if (x.kind !== 'payment' || x.status !== 'completed' || x.decision === 'skip') continue;
      const id = index + '-' + x.line;
      const p: Receipt = {
        ...x,
        source: b.source,
        account: b.account,
        id,
        batch: null,
        recipient: null,
        linked: null,
        household: null,
      };
      const options = lookup(p);
      const households = matches(s, p);
      for (const t of s.students) {
        const exact = !!p.payer && normalize(p.payer) === normalize(t.name);
        const household = s.profiles.find((v) => v.student === t.id)?.household;
        if ((exact || (household && households.includes(household))) && !options.some((o) => o.student === t.id))
          options.push({ student: t.id, reasons: [exact ? 'student name' : 'household payer'] });
      }
      const hint = tuitionHint(p.memo || '', p.received!);
      const reason =
        options.length > 1
          ? 'Possible siblings or shared payer'
          : options.length
            ? 'Confirm student'
            : 'Choose student';
      rows.push({ id, index, p, hint, options, reason });
    }
  });
  return rows.sort((a, b) => Number(a.options.length === 1) - Number(b.options.length === 1));
}
function EditMatch({ row, choice, set }: { row: Row; choice?: Choice; set: (choice?: Choice) => void }) {
  const { s, r } = useLedger();
  const [student, pick] = useState(choice?.student || ''),
    [query, search] = useState('');
  const [parts, split] = useState(
    choice?.parts.map((a) => ({ charge: a.charge, amount: String(a.cents / 100) })) || [],
  );
  const [remember, keep] = useState(!!choice?.remember),
    [error, warn] = useState('');
  const charges = s.charges.filter(
    (c) => c.category === 'tuition' && r.due(c) > 0 && !s.periods.some((p) => p.month === c.month && p.finalized),
  );
  const choose = (id: string) => {
    pick(id);
    split([]);
    search('');
    keep(false);
  };
  const add = () => split([...parts, { charge: '', amount: parts.length ? '' : String(row.p.gross! / 100) }]);
  const save = () => {
    try {
      const lines = parts.map((a) => ({ charge: a.charge, cents: cents(a.amount) }));
      const total = lines.reduce((v, a) => v + a.cents, 0);
      if (!student && (!lines.length || total !== row.p.gross))
        throw Error('Choose a student or split the full payment.');
      if (total > row.p.gross! || lines.some((a) => !a.charge || a.cents <= 0))
        throw Error('Check the amounts and tuition months.');
      set({ student: student || undefined, parts: lines, remember: !!student && remember });
    } catch (e) {
      warn((e as Error).message);
    }
  };
  return (
    <div className="space-y-3 bg-slate-50 p-3 rounded-xl">
      <h3>
        {row.p.payer} · {dollars(row.p.gross)} received {row.p.received}
      </h3>
      {row.options.length > 1 && <p>Shared or conflicting details. Choose the child or split the payment.</p>}
      <div className="bar">
        {row.options.map((o) => (
          <button key={o.student} aria-pressed={student === o.student} onClick={() => choose(o.student)}>
            {name(s, o.student)} · {o.reasons.join(', ')} match
          </button>
        ))}
      </div>
      <div className="fields">
        <label>
          Search student
          <input type="search" value={query} onChange={(e) => search(e.target.value)} />
        </label>
        <label>
          Student
          <select value={student} onChange={(e) => choose(e.target.value)}>
            <option value="">Choose or split across students</option>
            {s.students
              .filter((t) => t.id === student || normalize(t.name).includes(normalize(query)))
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {name(s, t.id)}
                </option>
              ))}
          </select>
        </label>
      </div>
      {student && [row.p.payer, row.p.email, row.p.phone, row.p.identifier].some(Boolean) && (
        <label>
          <input type="checkbox" checked={remember} onChange={(e) => keep(e.target.checked)} /> Remember this payer
          for future suggestions
        </label>
      )}
      {row.hint && (
        <p>
          From description ·{' '}
          {row.hint === 'Check months'
            ? 'Several dates, review manually'
            : monthTitle(row.hint) + ' suggested. Check before applying.'}
        </p>
      )}
      <p>
        Link a student now, or apply to posted tuition. Dates received stay unchanged. To split across siblings,
        clear the individual student.
      </p>
      {parts.map((a, i) => (
        <div key={i} className="fields">
          <label>
            Tuition month
            <select
              value={a.charge}
              onChange={(e) => split(parts.map((x, j) => (j === i ? { ...x, charge: e.target.value } : x)))}
            >
              <option value="">Choose an open charge</option>
              {charges
                .filter((c) => !student || c.student === student)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {name(s, c.student)} · {monthTitle(c.month)} · {dollars(r.due(c))}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Amount (USD)
            <input
              inputMode="decimal"
              value={a.amount}
              onChange={(e) => split(parts.map((x, j) => (i === j ? { ...x, amount: e.target.value } : x)))}
            />
          </label>
          <button onClick={() => split(parts.filter((_, j) => j !== i))}>Remove split</button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      <div className="bar">
        {charges.some((c) => !student || c.student === student) && (
          <button onClick={add}>{parts.length ? 'Add split' : 'Apply to tuition or split'}</button>
        )}
        <button className="primary" onClick={save}>
          Confirm match
        </button>
        <button onClick={() => set()}>Leave for review</button>
      </div>
    </div>
  );
}
export default function Import() {
  const { s, r, save, dirty } = useLedger();
  const [files, upload] = useState<Upload[]>([]),
    [batches, preview] = useState<Batch[]>([]);
  const [busy, work] = useState(false),
    [error, warn] = useState(''),
    [choices, confirm] = useState<Record<string, Choice>>({});
  const [editing, edit] = useState(''),
    [all, toggle] = useState(false),
    [step, move] = useState(1);
  const pick = async (list: File[]) => {
    if (!list.length) return;
    work(true);
    warn('');
    try {
      if (files.length + list.length > 12 || list.some((f) => f.size > 1048576))
        throw Error('Choose up to 12 files of 1 MiB or less each.');
      const added = await Promise.all(
        list.map(async (file) =>
          configure(s, new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), file.name),
        ),
      );
      upload([...files, ...added]);
      dirty();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      work(false);
    }
  };
  const review = async () => {
    work(true);
    warn('');
    try {
      for (const f of files) {
        if (!f.source || !f.account.trim()) throw Error('Choose provider and account for ' + f.filename);
        const info = inspectStatement(f.csv, f.mapping.columns);
        if (info.currency && !f.mapping.usd) throw Error('Check the currency for ' + f.filename);
        if (info.status && !f.mapping.posted) throw Error('Check the missing status for ' + f.filename);
      }
      if (new TextEncoder().encode(JSON.stringify(files)).length > 2700000)
        throw Error('Please split these files into smaller uploads.');
      const data = await prepareStatements(files, s);
      preview(data);
      move(2);
      confirm({});
      edit('');
      toggle(false);
    } catch (e) {
      warn((e as Error).message);
    } finally {
      work(false);
    }
  };
  const rows = reviewRows(s, batches),
    matched = rows.filter((x) => choices[x.id]);
  const others = batches.flatMap((b) => b.rows);
  const skipped = others.filter((x) => x.decision === 'skip').length;
  const problems = others.filter(
    (x) => x.decision !== 'skip' && ['invalid', 'review', 'duplicate', 'refund'].includes(x.kind),
  );
  const issues = [...new Set(problems.map((x) => x.reason || x.kind))];
  const applied = matched.filter((x) => choices[x.id].parts.length);
  const amounts = new Map<string, number>();
  for (const a of applied.flatMap((x) => choices[x.id].parts))
    amounts.set(a.charge, (amounts.get(a.charge) || 0) + a.cents);
  const over = s.charges.find((c) => (amounts.get(c.id) || 0) > r.due(c));
  const outside = rows.filter((row) => !row.p.received?.startsWith(s.month)).length;
  const suggestions = rows.filter(
    (row) =>
      !choices[row.id] &&
      row.options.length === 1 &&
      !matches(s, row.p).length &&
      (!row.hint || row.hint === row.p.received?.slice(0, 7)) &&
      (row.options[0].reasons.some((k) => ['email', 'phone', 'Venmo username', 'saved payer'].includes(k)) ||
        normalize(row.p.payer || '').split(' ').length > 1),
  );
  const post = () =>
    save('save_statements', {
      files: files.map(({ csv, source, account, mapping }, i) => ({
        csv,
        source,
        account,
        mapping,
        digest: batches[i].digest,
        choices: matched.filter((x) => x.index === i).map((x) => ({ line: x.p.line, ...choices[x.id] })),
      })),
    });
  const change = (v: Upload[]) => {
    upload(v);
    warn('');
    dirty();
  };
  return (
    <section>
      <p className="font-semibold text-rose-800">
        Step {step} of 3 · {monthTitle(s.month)}
      </p>
      <h2>{['Upload statements', 'Review matches', 'Save and return to checklist'][step - 1]}</h2>
      {error && <p role="alert">{error}</p>}
      {step === 1 ? (
        <>
          <Sources />
          <label
            className="rounded-xl p-6 border-2 border-dashed border-rose-200 text-center bg-rose-50"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!busy) void pick(Array.from(e.dataTransfer.files));
            }}
          >
            Drop Zelle, Venmo or PayPal CSVs here, or choose files
            <input
              type="file"
              accept=".csv,text/csv"
              multiple
              disabled={busy}
              onChange={(e) => {
                void pick(Array.from(e.target.files || []));
                e.target.value = '';
              }}
            />
          </label>
          {sources.map((source) => (
            <datalist key={source} id={'accounts-' + source}>
              {[
                ...new Set([...s.coverage, ...s.batches].filter((x) => x.source === source).map((x) => x.account)),
              ].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </datalist>
          ))}
          <datalist id="statement-zones">
            <option>America/Los_Angeles</option>
            <option>America/New_York</option>
            <option>UTC</option>
          </datalist>
          {files.map((f, i) => (
            <FileCard
              key={i}
              file={f}
              change={(v) => change(files.map((a, j) => (j === i ? v : a)))}
              remove={() => change(files.filter((_, j) => j !== i))}
            />
          ))}
          <button className="primary" disabled={!files.length || busy} onClick={review}>
            {busy ? 'Reading…' : 'Review matches'}
          </button>
        </>
      ) : (
        <>
          <p>
            <strong>
              {matched.length} payments matched · {rows.length - matched.length + problems.length} need review ·{' '}
              {skipped} duplicates skipped
            </strong>
          </p>
          {batches.map((b, i) => (
            <p key={i}>
              {files[i].filename} ·{' '}
              {b.repeated
                ? 'Already imported'
                : b.source +
                  ' · ' +
                  dollars(rows.filter((x) => x.index === i).reduce((v, x) => v + x.p.gross!, 0)) +
                  ' incoming'}
            </p>
          ))}
          {outside > 0 && (
            <p>
              {outside} payments outside {monthTitle(s.month)} will keep their original dates.
            </p>
          )}
          {issues.map((msg) => (
            <p key={msg} className="text-amber-900">
              {problems.filter((x) => (x.reason || x.kind) === msg).length} requiring review · {msg}. No tuition
              applied.
            </p>
          ))}
          <details>
            <summary>Advanced settings · inspect original rows and exclusions</summary>
            <div className="max-h-72 overflow-auto">
              {batches.map((b, i) => (
                <div key={i}>
                  <h3>{files[i].filename}</h3>
                  {b.rows.map((row) => (
                    <p key={row.line} className="entry">
                      {row.line} · {row.decision} · {row.kind} · {row.status} · {row.reason} · Fee{' '}
                      {dollars(row.fee)} · {row.raw.join(' | ')}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          </details>
          {step === 2 ? (
            <>
              {!editing && !!suggestions.length && (
                <details>
                  <summary>Review {suggestions.length} single-student suggestions together</summary>
                  <p>Check each name and date. Confirming links these payments and leaves tuition months open.</p>
                  <div className="max-h-64 overflow-auto">
                    {suggestions.map((row) => (
                      <p key={row.id} className="entry">
                        {row.p.received} · {row.p.payer || row.p.identifier || row.p.email || row.p.phone} ·{' '}
                        {dollars(row.p.gross)} · {row.p.memo} → {name(s, row.options[0].student)} (
                        {row.options[0].reasons.join(', ')})
                      </p>
                    ))}
                  </div>
                  <button
                    onClick={() => {
                      if (window.confirm('Link all listed payments in this draft?')) {
                        const draft = { ...choices };
                        for (const row of suggestions)
                          draft[row.id] = { student: row.options[0].student, parts: [] };
                        confirm(draft);
                        dirty();
                      }
                    }}
                  >
                    Confirm listed matches
                  </button>
                </details>
              )}
              <div className="bar">
                <button aria-pressed={!all} disabled={!!editing} onClick={() => toggle(false)}>
                  Needs review
                </button>
                <button aria-pressed={all} disabled={!!editing} onClick={() => toggle(true)}>
                  All incoming
                </button>
              </div>
              {editing && (
                <EditMatch
                  key={editing}
                  row={rows.find((x) => x.id === editing)!}
                  choice={choices[editing]}
                  set={(value) => {
                    const copy = { ...choices };
                    if (value) copy[editing] = value;
                    else delete copy[editing];
                    confirm(copy);
                    edit('');
                    dirty();
                  }}
                />
              )}
              {over && (
                <p role="alert">
                  Too much applied for {name(s, over.student)} in {monthTitle(over.month)}. Review All incoming.
                </p>
              )}
              {!editing && (
                <div className="max-h-[55vh] overflow-auto">
                  <table className="tuition-grid">
                    <thead>
                      <tr>
                        {[
                          'Payment date',
                          'Payer',
                          'Description',
                          'Amount',
                          'Student(s)',
                          'Tuition month',
                          'Result',
                        ].map((t) => (
                          <th key={t}>{t}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows
                        .filter((x) => all || !choices[x.id])
                        .sort((a, b) => Number(!!choices[a.id]) - Number(!!choices[b.id]))
                        .map((x) => {
                          const ch = choices[x.id],
                            charges = ch?.parts.map((a) => s.charges.find((c) => c.id === a.charge)!);
                          return (
                            <tr key={x.id}>
                              <td data-label="Payment date">{x.p.received}</td>
                              <td data-label="Payer">
                                {x.p.payer || x.p.identifier || 'Unknown'} · {x.p.source}
                              </td>
                              <td data-label="Description">{x.p.memo || '—'}</td>
                              <td data-label="Amount">{dollars(x.p.gross)}</td>
                              <td data-label="Student(s)">
                                {ch
                                  ? ch.student
                                    ? name(s, ch.student)
                                    : charges.map((c) => name(s, c.student)).join(', ')
                                  : x.options
                                      .map((o) => name(s, o.student) + ' (' + o.reasons.join(', ') + ')')
                                      .join(', ') || '—'}
                              </td>
                              <td data-label="Tuition month">
                                {charges?.length
                                  ? charges
                                      .map((c, j) => monthTitle(c.month) + ' ' + dollars(ch.parts[j].cents))
                                      .join(', ')
                                  : x.hint
                                    ? x.hint === 'Check months'
                                      ? x.hint
                                      : monthTitle(x.hint) + '?'
                                    : 'Unassigned'}
                              </td>
                              <td data-label="Result">
                                <button onClick={() => edit(x.id)}>{ch ? 'Matched · edit' : x.reason}</button>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="bar">
                <button
                  disabled={!!editing}
                  onClick={() => {
                    if (!matched.length || window.confirm('Clear these draft matches and return to upload?'))
                      move(1);
                  }}
                >
                  Back to files
                </button>
                <button
                  className="primary"
                  disabled={!!editing || !!over || batches.every((b) => b.repeated)}
                  onClick={() => move(3)}
                >
                  Review and save
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                {applied.length} payments will be applied to tuition (
                {dollars([...amounts.values()].reduce((a, b) => a + b, 0))}). {matched.length - applied.length}{' '}
                will be linked without applying tuition. {rows.length - matched.length} incoming payments will
                remain unassigned for later review.
              </p>
              <p>Unassigned payments stay available in Payer mapping. You can return without uploading again.</p>
              <div className="bar">
                <button onClick={() => move(2)}>Back to matches</button>
                <button className="primary" onClick={post}>
                  Save payments
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

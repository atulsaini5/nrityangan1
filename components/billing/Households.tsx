import { useEffect, useState } from 'react';
import { Users, Plus, ArrowRight } from 'lucide-react';
import { dollars, normalize, type State } from '../../lib/billing';
import { name, useLedger } from './Workspace';

const endpoint = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '') + '/functions/v1/billing';

// The directory needs a label, not the student's private payment history.
export function StudentHouseholdLink({
  student,
  accessCode,
  active,
  open,
}: {
  student: string;
  accessCode: string;
  active: boolean;
  open: () => void;
}) {
  const [label, setLabel] = useState('Loading…');
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    setLabel('Loading…');
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-key': accessCode },
      body: JSON.stringify({
        action: 'household_directory',
        student,
        month: new Date().toISOString().slice(0, 7),
      }),
      signal: abort.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!abort.signal.aborted) setLabel(data.current || 'Not assigned');
      })
      .catch(() => {
        if (!abort.signal.aborted) setLabel('Open to check membership');
      });
    return () => abort.abort();
  }, [active, student, accessCode]);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-rose-50 px-4 py-3">
      <div>
        <h3 className="flex items-center gap-2 font-semibold text-slate-900">
          <Users size={17} />
          Household
        </h3>
        <p className="break-words text-sm text-slate-700">{label}</p>
      </div>
      <button
        type="button"
        className="flex items-center gap-2 rounded-lg border border-rose-700 bg-white px-3 py-2 text-sm font-semibold text-rose-800"
        onClick={open}
      >
        Manage household <ArrowRight size={15} />
      </button>
    </div>
  );
}

function home(s: State, id: string) {
  return s.profiles.find((p) => p.student === id)?.household || '';
}
const clean = (v: string) => v.trim().replace(/\s+/g, ' ');
function familyNames(s: State) {
  return s.households.map((h) => h.household).sort((a, b) => a.localeCompare(b));
}
function membersOf(s: State, h: string) {
  return s.profiles.filter((p) => p.household === h).map((p) => p.student);
}
function duplicate(s: State, h: string) {
  return s.households.some((x) => normalize(x.household) === normalize(h));
}

export function StudentHousehold({ student }: { student: string }) {
  const { s, dirty, save } = useLedger();
  const current = home(s, student);
  const [value, choose] = useState(current),
    [create, toggle] = useState(!current && !s.households.length);
  const [draft, change] = useState('');
  const target = create ? clean(draft) : value;
  const exists = create && duplicate(s, target);
  const other = target && !create ? membersOf(s, target).filter((id) => id !== student) : [];
  return (
    <form
      className="rounded-xl border border-rose-100 bg-rose-50/40 p-4"
      onChange={dirty}
      onSubmit={(e) => {
        e.preventDefault();
        if (exists || target === current || (create && !target)) return;
        if (
          current &&
          !window.confirm(
            'Remove ' +
              name(s, student) +
              ' from ' +
              current +
              (target ? ' and move to ' + target : '') +
              '? Earlier payments stay with their original household.',
          )
        )
          return;
        save('assign_household', { student, household: target, create, moves: current ? [student] : [] });
      }}
    >
      <h3>Household for {name(s, student)}</h3>
      <p>
        Current household · <strong>{current || 'Not assigned'}</strong>
      </p>
      <div className="bar">
        <button type="button" aria-pressed={!create} onClick={() => toggle(false)}>
          Choose household
        </button>
        <button type="button" aria-pressed={create} onClick={() => toggle(true)}>
          New household
        </button>
      </div>
      {create ? (
        <label>
          Household name
          <input
            value={draft}
            maxLength={120}
            required
            placeholder="e.g. Sharma Family"
            onChange={(e) => change(e.target.value)}
          />
        </label>
      ) : (
        <label>
          Household
          <select value={value} onChange={(e) => choose(e.target.value)}>
            <option value="">No household</option>
            {familyNames(s).map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        </label>
      )}
      {exists && <p role="alert">This household already exists. Choose it from the list.</p>}
      {!!other.length && <p>Other members · {other.map((id) => name(s, id)).join(', ')}</p>}
      <p className="text-xs">Rates, enrollment dates, pauses and previously recorded payments stay unchanged.</p>
      <button className="primary" disabled={exists || target === current || (create && !target)}>
        {target || create ? 'Save household' : 'Remove from household'}
      </button>
    </form>
  );
}

function FamilyEditor({ existing, cancel }: { existing?: string; cancel: () => void }) {
  const { s, save, dirty } = useLedger();
  const family = s.households.find((h) => h.household === existing);
  const [draft, title] = useState(existing || ''),
    [aliases, edit] = useState(family?.aliases.join('\n') || ''),
    [query, search] = useState('');
  const [ids, set] = useState(() => (existing ? membersOf(s, existing) : []));
  const label = clean(draft),
    exists = !existing && duplicate(s, label);
  const moves = ids.filter((id) => home(s, id) && home(s, id) !== existing);
  const removed = existing ? membersOf(s, existing).filter((id) => !ids.includes(id)) : [];
  const available = s.students.filter(
    (t) =>
      !ids.includes(t.id) &&
      normalize([t.name, t.level, home(s, t.id), ...(t.contacts || []).map((c) => c.name)].join(' ')).includes(
        normalize(query),
      ),
  );
  const update = (next: string[]) => {
    set(next);
    dirty();
  };
  return (
    <section>
      <div className="flex items-center justify-between">
        <h2>{existing ? 'Manage ' + existing : 'Create household'}</h2>
        <button onClick={cancel}>Cancel</button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!label || exists) return;
          if (
            (moves.length || removed.length) &&
            !window.confirm(
              'Change household membership for ' +
                [...moves, ...removed].map((id) => name(s, id)).join(', ') +
                '? Past payments and credits stay with their original household.',
            )
          )
            return;
          save('save_household', {
            household: label,
            create: !existing,
            members: ids,
            moves,
            aliases: aliases
              .split('\n')
              .map((a) => a.trim())
              .filter(Boolean),
          });
        }}
      >
        {!existing && (
          <label>
            Household name
            <input
              required
              maxLength={120}
              placeholder="e.g. Sharma Family"
              value={draft}
              onChange={(e) => {
                title(e.target.value);
                dirty();
              }}
            />
          </label>
        )}
        {exists && <p role="alert">This household already exists. Open it from the household list.</p>}
        <label>
          Shared payer names or identifiers · optional
          <textarea
            rows={2}
            placeholder="One name, email or phone per line"
            value={aliases}
            onChange={(e) => {
              edit(e.target.value);
              dirty();
            }}
          />
        </label>
        <p>These names help suggest family payments. You decide how to split them.</p>
        <h3>Members ({ids.length})</h3>
        {ids.map((id) => (
          <div key={id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 p-2">
            <span>
              {name(s, id)}
              {moves.includes(id) && <strong className="block text-amber-900">Moving from {home(s, id)}</strong>}
            </span>
            <button
              type="button"
              aria-label={'Remove ' + name(s, id)}
              onClick={() => update(ids.filter((x) => x !== id))}
            >
              Remove
            </button>
          </div>
        ))}
        {!ids.length && <p>Add siblings now or save an empty household and add them later.</p>}
        {removed.length > 0 && <p>Leaving this household · {removed.map((id) => name(s, id)).join(', ')}</p>}
        <label>
          Find students to add
          <input
            type="search"
            placeholder="Student, parent or household"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
        </label>
        <div className="max-h-56 overflow-auto rounded-lg border px-3">
          {available.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-2 border-b py-2">
              <div>
                <strong>{name(s, t.id)}</strong>
                <p className="text-xs">
                  {home(s, t.id) || 'No household'} · {t.status}
                </p>
              </div>
              <button
                type="button"
                aria-label={'Add ' + name(s, t.id)}
                onClick={() => {
                  update([...ids, t.id]);
                  search('');
                }}
              >
                + Add
              </button>
            </div>
          ))}
          {!available.length && <p className="py-3">No other students match this search.</p>}
        </div>
        <p>
          Saving changes membership and shared payer names only. Earlier payments and household credits stay where
          they were recorded.
        </p>
        <button className="primary" disabled={!label || exists}>
          Save household
        </button>
      </form>
    </section>
  );
}

export default function Households({
  student,
  openStudent,
}: {
  student: string;
  openStudent: (id: string) => void;
}) {
  const { s, r, discard } = useLedger();
  const [editing, edit] = useState<string | null>(null),
    [q, search] = useState('');
  const [focused, focus] = useState(student);
  const active = s.students.some((t) => t.id === focused);
  const entries = familyNames(s)
    .map((h) => ({
      h,
      members: membersOf(s, h),
      aliases: s.households.find((x) => x.household === h)!.aliases,
      credit: s.receipts.filter((p) => p.household === h).reduce((n, p) => n + r.available(p), 0),
    }))
    .filter((x) =>
      normalize([x.h, ...x.members.map((id) => name(s, id)), ...x.aliases].join(' ')).includes(normalize(q)),
    );
  if (editing !== null)
    return (
      <FamilyEditor
        existing={editing || undefined}
        cancel={() => {
          if (discard()) edit(null);
        }}
      />
    );
  return (
    <>
      {active && (
        <section>
          <div className="bar">
            <button
              onClick={() => {
                if (discard()) focus('');
              }}
            >
              ← All households
            </button>
          </div>
          <StudentHousehold student={focused} />
        </section>
      )}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2>Households</h2>
          <button
            className="primary inline-flex items-center gap-2"
            onClick={() => {
              if (discard()) edit('');
            }}
          >
            <Plus size={16} />
            Create household
          </button>
        </div>
        <p>Group siblings and shared payers in one place. Each student keeps their own tuition settings.</p>
        {s.households.length > 0 && (
          <label>
            Find a household
            <input
              type="search"
              placeholder="Family, student or payer"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
        )}
        {!entries.length && (
          <p className="rounded-xl bg-slate-50 p-4">
            {s.households.length
              ? 'No matching households.'
              : 'No households yet. Choose Create household, give the family a name and add students.'}
          </p>
        )}
        {entries.map(({ h, members, aliases, credit }) => (
          <div key={h} className="entry">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3>{h}</h3>
              <button
                onClick={() => {
                  if (discard()) edit(h);
                }}
              >
                Manage members &amp; payers
              </button>
            </div>
            <p>
              {members.length} {members.length === 1 ? 'student' : 'students'} · {dollars(credit)} available from
              household payments
            </p>
            <div className="bar">
              {members.map((id) => (
                <button key={id} onClick={() => openStudent(id)}>
                  {name(s, id)}
                </button>
              ))}
            </div>
            {!!aliases.length && <p>Shared payers · {aliases.join(', ')}</p>}
          </div>
        ))}
      </section>
    </>
  );
}

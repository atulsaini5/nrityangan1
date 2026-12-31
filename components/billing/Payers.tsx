import { useState } from 'react';
import { dollars, payerGroups, sources, type Payer } from '../../lib/billing';
import { name, useForm, useLedger } from './Workspace';

export function BillingContacts({ student }: { student: string }) {
  const { s, discard, save } = useLedger(),
    form = useForm();
  const [draft, edit] = useState<Partial<Payer> | null>(null);
  const links = s.payerLinks.filter((l) => l.student === student);
  const link = links.find((l) => l.payer === draft?.id);
  const available = s.payers.filter((p) => !links.some((l) => l.payer === p.id));
  const contacts = s.students.find((x) => x.id === student)?.contacts || [];
  const shared = draft?.id ? s.payerLinks.filter((l) => l.payer === draft.id && l.student !== student) : [];
  return (
    <div className="space-y-4">
      <p>Optional. Billing contacts do not change enrollment details, messaging consent or tuition.</p>
      {links.map((l) => {
        const p = s.payers.find((x) => x.id === l.payer)!;
        return (
          <div className="entry" key={p.id}>
            <h3>
              {p.name}
              {l.is_primary ? ' · Primary billing contact' : ''}
            </h3>
            <p>{[l.relationship, p.method, p.email, p.phone, p.venmo].filter(Boolean).join(' · ')}</p>
            {!!p.aliases.length && <p>Also pays as {p.aliases.join(', ')}</p>}
            <div className="bar">
              <button
                onClick={() => {
                  if (discard()) edit(p);
                }}
              >
                Edit payer
              </button>
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      'Unlink ' +
                        p.name +
                        ' from ' +
                        name(s, student) +
                        '? Other links and payment history stay intact.',
                    ) &&
                    discard()
                  )
                    save('unlink_payer', { student, payer_id: p.id });
                }}
              >
                Unlink
              </button>
            </div>
          </div>
        );
      })}
      {!draft ? (
        <>
          <div className="bar">
            <button className="primary" onClick={() => edit({})}>
              Add another payer
            </button>
            {!!available.length && <button onClick={() => edit({ id: 'link' })}>Link existing payer</button>}
          </div>
          {!!contacts.length && (
            <>
              <h3>From enrollment or student contact</h3>
              {contacts.map((c, i) => (
                <button key={i} onClick={() => edit(c)}>
                  Use {[c.name, c.email, c.phone].filter(Boolean).join(' · ')}
                </button>
              ))}
            </>
          )}
        </>
      ) : (
        <form
          key={JSON.stringify(draft)}
          {...form(
            draft.id === 'link' ? 'link_payer' : 'save_payer',
            (f) => ({
              ...f,
              student,
              payer_id: f.payer_id || draft.id,
              aliases: (f.aliases || '')
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
              is_primary: !!f.is_primary,
            }),
            shared.length ? 'Update this shared contact for all linked students?' : undefined,
          )}
        >
          {shared.length > 0 && (
            <p role="note">
              Shared with {shared.map((l) => name(s, l.student)).join(', ')}. Relationship and primary status apply
              only to this student.
            </p>
          )}
          {draft.id === 'link' ? (
            <label>
              Saved payer
              <select name="payer_id" required>
                <option value="">Select an existing contact</option>
                {available.map((p) => (
                  <option key={p.id} value={p.id}>
                    {[
                      p.name,
                      p.email,
                      p.phone,
                      ...s.payerLinks.filter((l) => l.payer === p.id).map((l) => name(s, l.student)),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="fields">
              <label>
                Payer name
                <input name="name" maxLength={250} required defaultValue={draft.name} />
              </label>
              <label>
                Email
                <input name="email" type="email" maxLength={254} defaultValue={draft.email} />
              </label>
              <label>
                Phone
                <input type="tel" name="phone" maxLength={40} defaultValue={draft.phone} />
              </label>
              <label>
                Venmo username
                <input name="venmo" maxLength={100} defaultValue={draft.venmo} />
              </label>
              <label>
                Preferred payment method
                <select name="method" defaultValue={draft.method}>
                  <option value="">No preference</option>
                  {[...sources, 'Cash', 'Check', 'Other'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label>
                Alternate payer names · one per line
                <textarea name="aliases" rows={3} defaultValue={draft.aliases?.join('\n')} />
              </label>
            </div>
          )}
          <label>
            Relationship to student
            <input name="relationship" maxLength={100} defaultValue={link?.relationship} />
          </label>
          <label>
            <input type="checkbox" name="is_primary" defaultChecked={link?.is_primary} /> Primary billing contact
            for {name(s, student)}
          </label>
          <div className="bar">
            <button className="primary">Save payer</button>
            <button
              type="button"
              onClick={() => {
                if (discard()) edit(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

type Group = ReturnType<typeof payerGroups>[number];
function GroupReview({ group }: { group: Group }) {
  const { s, dirty, save } = useLedger();
  const [ids, setIds] = useState<string[]>([]),
    [destination, setDestination] = useState('');
  const eligible = group.open.slice(0, 500);
  const selected = eligible.filter((p) => ids.includes(p.id));
  const household = destination.startsWith('h:') ? destination.slice(2) : undefined;
  const student = destination.startsWith('s:') ? destination.slice(2) : undefined;
  const recipient = student ? name(s, student) : household;
  const remembered = student
    ? group.candidates.some(
        (c) => c.student === student && c.reasons.some((r) => r === 'saved payer' || r === 'Venmo username'),
      )
    : household && group.households.includes(household);
  const choices = group.candidates.map((c) => c.student);
  const sorted = [...s.students].sort((a, b) => Number(choices.includes(b.id)) - Number(choices.includes(a.id)));
  const total = dollars(selected.reduce((n, p) => n + p.gross!, 0));
  return (
    <form
      className="rounded-xl bg-slate-50 p-4"
      onChange={dirty}
      onSubmit={(e) => {
        e.preventDefault();
        const remember = !!new FormData(e.currentTarget).get('remember');
        if (
          recipient &&
          ids.length &&
          window.confirm(
            'Match ' +
              ids.length +
              ' payments totaling ' +
              total +
              ' to ' +
              recipient +
              '? No tuition will be applied.',
          )
        )
          save('map_payer', { receipts: ids, student, household, remember });
      }}
    >
      <p>
        Review every date and memo. Shared names may refer to different people. Already matched, adjusted or locked
        payments are read-only here.
      </p>
      {!!eligible.length && (
        <label>
          <input
            type="checkbox"
            checked={ids.length === eligible.length}
            onChange={(e) => setIds(e.target.checked ? eligible.map((p) => p.id) : [])}
          />{' '}
          Select all {eligible.length} available payments
        </label>
      )}
      <div className="max-h-64 overflow-auto">
        {group.rows.map((p) => (
          <label className="entry" key={p.id}>
            <input
              type="checkbox"
              disabled={!eligible.includes(p)}
              checked={ids.includes(p.id)}
              onChange={(e) => setIds(e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id))}
            />{' '}
            {p.received} · {dollars(p.gross)} {p.memo} {p.line && ' · Row ' + p.line}
            {p.recipient ? ' · ' + name(s, p.recipient) : p.household ? ' · ' + p.household : ''}
          </label>
        ))}
      </div>
      {!!eligible.length && (
        <>
          <label>
            Assign selected payments to
            <select required value={destination} onChange={(e) => setDestination(e.target.value)}>
              <option value="">Choose a student or household</option>
              <optgroup label="Students">
                {sorted.map((x) => (
                  <option key={x.id} value={'s:' + x.id}>
                    {name(s, x.id)} {choices.includes(x.id) ? ' · Suggested' : ''}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Shared households">
                {s.households.map((h) => (
                  <option key={h.household} value={'h:' + h.household}>
                    {h.household}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <p>
            For siblings, choose their shared household. Confirm any allocation separately under Import and review.
          </p>
          {destination &&
            !remembered &&
            [group.first.payer, group.first.identifier, group.first.email, group.first.phone].some(Boolean) && (
              <label key={destination}>
                <input name="remember" type="checkbox" />{' '}
                {student
                  ? 'Add this sender as a billing contact for future suggestions'
                  : 'Remember this sender for the whole household'}
              </label>
            )}
          <button className="primary" disabled={!destination || !ids.length}>
            Confirm {ids.length} {ids.length === 1 ? 'match' : 'matches'} · {total}
          </button>
        </>
      )}
    </form>
  );
}
export function PayerMapping() {
  const { s, discard } = useLedger();
  const [query, search] = useState(''),
    [selected, select] = useState(''),
    [onlyOpen, filter] = useState(true);
  const groups = payerGroups(s).filter(
    (g) =>
      (!onlyOpen || g.open.length) &&
      [
        g.first.source,
        g.first.account,
        g.first.payer,
        g.first.identifier,
        g.first.email,
        g.first.phone,
        ...g.candidates.map((c) => name(s, c.student)),
        ...g.households,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <section>
      <h2>Payer mapping</h2>
      <p>
        Completed receipts across all months, grouped by source, account and sender details. A match does not pay a
        charge.
      </p>
      <div className="bar">
        <label>
          Find payer or suggested student
          <input
            type="search"
            value={query}
            onChange={(e) => {
              if (!selected || discard()) {
                select('');
                search(e.target.value);
              }
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => {
              if (discard()) {
                select('');
                filter(e.target.checked);
              }
            }}
          />{' '}
          Needs matching
        </label>
      </div>
      <h3>
        {groups.length
          ? groups.length + ' payer groups'
          : 'No matching payments. Upload monthly CSVs in Import and review.'}
      </h3>
      {groups.map((g) => (
        <div className="entry" key={g.key}>
          <div className="bar">
            <button
              aria-expanded={selected === g.key}
              onClick={() => {
                if (discard()) select(selected === g.key ? '' : g.key);
              }}
            >
              {[
                ...new Set([g.first.payer, g.first.identifier, g.first.email, g.first.phone].filter(Boolean)),
              ].join(' · ') || 'Unknown sender'}{' '}
              · {g.first.source} · {g.first.account}
            </button>
            <strong>
              {g.rows.length} payments · {dollars(g.total)} gross · {g.open.length} available
            </strong>
          </div>
          {g.candidates.map((c) => (
            <p key={c.student}>
              {name(s, c.student)} · {c.reasons.join(', ')}
            </p>
          ))}
          {!!g.households.length && <p>Confirmed household · {g.households.join(', ')}</p>}
          {g.candidates.length > 1 && <p>Shared or conflicting details. Review before matching.</p>}
          {!g.candidates.length && !g.households.length && <p>No saved match</p>}
          {selected === g.key && <GroupReview group={g} />}
        </div>
      ))}
    </section>
  );
}

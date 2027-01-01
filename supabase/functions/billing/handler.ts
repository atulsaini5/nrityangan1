import {
  report,
  sources,
  dollars,
  proposedRecipients,
  type State,
  type Receipt,
  type Charge,
} from '../../../lib/billing.ts';
import { parseImport, prepareStatements, type Statement } from './csv.ts';
import { paymentCsv } from '../../../lib/paymentDashboard.ts';

export function csvCell(value: unknown) {
  let v = String(value ?? '');
  if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(v)) v = "'" + v;
  return '"' + v.replace(/"/g, '""') + '"';
}
export function exportCsv(s: State, mode: string, student?: string) {
  const r = report(s),
    rows: unknown[][] = [];
  if (mode === 'month') {
    rows.push(
      [
        'Service month',
        s.month,
        r.complete ? 'Reconciled' : 'Incomplete',
        s.periods.some((p) => p.month === s.month && p.finalized) ? 'Finalized' : 'Open',
      ],
      ['Expected', 'Allocated', 'Outstanding', 'Gross receipts', 'Refunds', 'Fees', 'Net', 'Credit', 'Unassigned'],
      [r.expected, r.allocated, r.outstanding, r.gross, r.refunds, r.fees, r.net, r.credit, r.unassigned].map(
        dollars,
      ),
      ...r.accounts.map((a) => [a.source, a.account, a.activity]),
      ['Unresolved', r.issues.length],
      ['Enrollment months under review', r.holds.length],
      [],
    );
  }
  const receipt = (p: Receipt) => [
    p.received,
    p.source,
    p.account,
    p.external,
    p.payer,
    p.household,
    s.students.find((x) => x.id === p.recipient)?.name,
    p.kind,
    p.status,
    p.currency,
    ...[p.gross, p.fee, p.net].map((n) =>
      p.currency === 'USD' ? dollars(n) : n == null ? 'Unknown' : String(n) + ' minor units',
    ),
    dollars(r.available(p)),
    p.memo,
    p.reason,
  ];
  if (mode !== 'student') {
    rows.push(
      [
        'Received',
        'Source',
        'Account',
        'Reference',
        'Payer',
        'Household',
        'Recipient of unallocated funds',
        'Kind',
        'Status',
        'Currency',
        'Gross',
        'Fee',
        'Net',
        'Available',
        'Memo',
        'Reason',
      ],
      ...(mode === 'month' ? [...new Set([...r.receipts, ...r.issues])] : s.receipts).map(receipt),
      [],
    );
  }
  if (mode === 'student' && student) {
    rows.push(
      ['Received', 'Source', 'Payer', 'Matched, still unallocated'],
      ...s.receipts
        .filter((p) => p.recipient === student && r.available(p) > 0)
        .map((p) => [p.received, p.source, p.payer, dollars(r.available(p))]),
      [],
    );
  }
  const name = (c: Charge) => s.students.find((x) => x.id === c.student)?.name;
  const charges =
    mode === 'student' ? s.charges.filter((c) => c.student === student) : mode === 'month' ? r.charges : s.charges;
  if (mode !== 'payments') {
    rows.push(
      [
        'Student',
        'Service month',
        'Category',
        'Original rate',
        'Discount',
        'Allocated',
        'Balance',
        'As of',
        'Due date (Pacific)',
        'Notes',
      ],
      ...charges.map((c) => [
        name(c),
        c.month,
        c.category,
        dollars(c.rate),
        dollars(c.discount),
        dollars(r.paid(c)),
        dollars(r.due(c)),
        c.as_of,
        c.due_on,
        c.notes,
      ]),
      [],
    );
  }
  rows.push([
    'Student',
    'Service month',
    'Category',
    'Received',
    'Payer',
    'Source',
    'Reference',
    'Allocation',
    'Reason',
    'Refund date',
  ]);
  for (const a of s.allocations) {
    const c = s.charges.find((x) => x.id === a.charge)!;
    const p = s.receipts.find((x) => x.id === a.receipt)!;
    if (mode === 'student' && c.student !== student) continue;
    if (
      mode === 'month' &&
      c.month !== s.month &&
      !r.receipts.includes(p) &&
      !r.receipts.some((x) => x.id === a.adjustment)
    )
      continue;
    rows.push([
      name(c),
      c.month,
      c.category,
      p.received,
      p.payer,
      p.source,
      p.external,
      dollars(a.cents),
      a.reason,
      s.receipts.find((x) => x.id === a.adjustment)?.received,
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}
type Dependencies = { client: () => any; adminKey: () => string; allowedOrigins: string[] };
const limit = 3 * 1024 * 1024;
const actions = [
  'state',
  'household_directory', 'save_household', 'assign_household',
  'preview',
  'import',
  'save_statements',
  'none',
  'cover',
  'profile',
  'aliases',
  'map_payer',
  'save_payer',
  'link_payer',
  'unlink_payer',
  'generate',
  'charge',
  'manual',
  'match',
  'match_many',
  'classify',
  'allocate',
  'refund',
  'finalize',
  'reopen',
  'export',
  'control_household', 'control_student', 'control_status', 'control_manual', 'control_correct',
  'control_refund', 'control_undo', 'control_void_import', 'control_import',
  'control_payer',
  'control_status_many',
];
export function createBillingHandler(deps: Dependencies) {
  return async (req: Request) => {
    const origin = req.headers.get('origin') || '';
    const headers = {
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      'Access-Control-Allow-Origin': deps.allowedOrigins.includes(origin)
        ? origin
        : deps.allowedOrigins[0] || 'https://www.kathakseattle.com',
      'Access-Control-Allow-Headers': 'x-admin-key, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    };
    const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
    const fail = (error: string, status = 400) => reply({ error }, status);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST') return fail('Method not allowed', 405);
    const key = deps.adminKey(),
      supplied = req.headers.get('x-admin-key') || '';
    let diff = key.length ^ supplied.length;
    for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ (supplied.charCodeAt(i) || 0);
    if (!key || diff) return fail('Invalid access code', 401);
    let body;
    try {
      const reader = req.body?.getReader();
      if (!reader) return fail('Missing request.');
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let raw = '',
        size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel();
          return fail('Request too large.', 413);
        }
        raw += decoder.decode(value, { stream: true });
      }
      body = JSON.parse(raw + decoder.decode());
    } catch {
      return fail('Invalid request.');
    }
    if (!actions.includes(body?.action) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(body.month))
      return fail('Choose an action and month.');
    const { action, month } = body;
    try {
      const db = deps.client();
      async function read(): Promise<State> {
        const result = await db.rpc('billing_state', { m: month });
        if (result.error) throw Error();
        return result.data;
      }
      if (action === 'state') return reply(await read());
      if (action === 'household_directory') {
        if (typeof body.student !== 'string' || body.student.length !== 36) return fail('Choose a saved student.');
        const result = await db.rpc('billing_student_household', { sid: body.student });
        if (result.error) throw Error();
        return reply({ current: result.data || '' });
      }
      if (action === 'export') {
        if (!['student', 'month', 'payments', 'household_year'].includes(body.mode)) return fail('Choose an export.');
        const state = await read();
        return new Response(body.mode === 'household_year' ? paymentCsv(state, month.slice(0, 4)) : exportCsv(state, body.mode, body.student), {
          headers: {
            ...headers,
            'Content-Type': 'text/csv;charset=utf-8',
            'Content-Disposition': 'attachment; filename="billing.csv"',
          },
        });
      }
      if (!Number.isSafeInteger(body.version)) return fail('Refresh before editing.');
      if (action === 'save_household' || action === 'assign_household') {
        const validIds = (ids: unknown) => Array.isArray(ids) && ids.length <= 1000 && ids.every(id => typeof id === 'string' && id.length === 36);
        if (typeof body.household !== 'string' || body.household.length > 120 || typeof body.create !== 'boolean' ||
          !validIds(body.moves) || ((action === 'save_household' || body.create) && !body.household.trim())) return fail('Check household membership changes.');
        if (action === 'save_household' && (!validIds(body.members) || !Array.isArray(body.aliases) || body.aliases.some((a: unknown) => typeof a !== 'string' || a.length > 250))) return fail('Check students and payer names.');
        if (action === 'assign_household' && !validIds([body.student])) return fail('Choose a saved student.');
      }
      if (action === 'control_import') {
        if (!Array.isArray(body.files) || !body.files.length || body.files.length > 12 || body.files.some((f: Statement) =>
          !f || !sources.some(x => x === f.source) || typeof f.account !== 'string' || !f.account.trim() || f.account.length > 100 ||
          typeof f.csv !== 'string' || new TextEncoder().encode(f.csv).length > 1048576)) return fail('Choose up to 12 supported CSV statements.');
        const state = await read();
        if (state.version !== body.version) return fail('Refresh and preview again.', 409);
        let prepared;
        try { prepared = await prepareStatements(body.files, state); } catch (e) { return fail((e as Error).message); }
        const files = [];
        for (const [i, batch] of prepared.entries()) {
          const original = body.files[i];
          if (batch.repeated || batch.digest !== original.digest) return fail('Already imported or statement changed. Preview again.', 409);
          if (!Array.isArray(original.choices)) return fail('Review the preview.');
          const seen = new Set();
          for (const c of original.choices) {
            const row = batch.rows.find(r => r.line === c?.line && r.decision !== 'skip');
            if (!row || seen.has(c.line) || !['review','confirmed','not_tuition','ignored'].includes(c.classification) || (c.remember && c.classification !== 'confirmed') ||
              (c.household && !state.households.some(h => h.household === c.household)) ||
              (c.recipient && !state.students.some(t=>t.id===c.recipient)) || (c.household && c.recipient) ||
              (c.classification === 'confirmed' && ((!c.household && !c.recipient) || row.kind !== 'payment' || row.status !== 'completed')))
              return fail('Check household matches and classifications.');
            seen.add(c.line);
          }
          files.push({ ...batch, choices: original.choices });
        }
        body = { action, month, version: state.version, files };
      }
      if (action === 'control_manual' || (action === 'control_refund' && !body.receipt)) {
        if (!/^20\d\d-\d\d-\d\d$/.test(body.received) || !Number.isSafeInteger(body.amount) || body.amount <= 0 || body.amount > 2147483647 ||
          (action === 'control_manual' && ((!body.household && !body.recipient) || (body.household && body.recipient) || !['Cash','Check','Zelle','Venmo','PayPal','Other'].includes(body.method))))
          return fail('Check household, receipt date, amount and method.');
      }
      if (action === 'control_student' && (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 160)) return fail('Enter a student name.');
      if (action === 'control_status_many' && (!Array.isArray(body.items)||!body.items.length||body.items.length>500||new Set(body.items.map((i:any)=>i?.student)).size!==body.items.length||body.items.some((i:any)=>!i||typeof i.student!=='string'||!Number.isInteger(i.version)||!['active','inactive'].includes(i.status)))) return fail('Check selected students and statuses.');
      if (action === 'control_correct' && !['review','confirmed','not_tuition','ignored'].includes(body.classification)) return fail('Choose a classification.');
      if (action === 'save_statements') {
        const files = body.files;
        if (
          !Array.isArray(files) ||
          !files.length ||
          files.length > 12 ||
          files.some(
            (f: Statement) =>
              !f ||
              !sources.some((x) => x === f.source) ||
              typeof f.account !== 'string' ||
              !f.account.trim() ||
              f.account.length > 100 ||
              typeof f.csv !== 'string' ||
              new TextEncoder().encode(f.csv).length > 1048576,
          )
        )
          return fail('Choose up to 12 CSVs of 1 MiB or less, with a provider and account for each.');
        const state = await read();
        if (state.version !== body.version) return fail('Refresh and review the statements again.', 409);
        let prepared;
        try {
          prepared = await prepareStatements(files, state);
        } catch (e) {
          return fail((e as Error).message);
        }
        const confirmed = [];
        for (const [i, batch] of prepared.entries()) {
          if (batch.digest !== files[i].digest) return fail('Statement changed. Please review again.', 409);
          if (batch.repeated) continue;
          const choices = files[i].choices;
          const seen = new Set<number>();
          if (!Array.isArray(choices)) return fail('Review the selected payments.');
          for (const choice of choices) {
            const row = batch.rows.find((r) => r.line === choice?.line);
            if (
              !row ||
              seen.has(row.line) ||
              row.decision === 'skip' ||
              row.kind !== 'payment' ||
              row.status !== 'completed' ||
              !Array.isArray(choice.parts) ||
              choice.parts.length > 100 ||
              choice.parts.some((a: { cents: number }) => !Number.isSafeInteger(a?.cents) || a.cents <= 0) ||
              choice.parts.reduce((n: number, a: { cents: number }) => n + a.cents, 0) > row.gross!
            )
              return fail('Check the selected payments and split amounts.');
            seen.add(row.line);
          }
          confirmed.push({ ...batch, choices });
        }
        if (!confirmed.length) return fail('All statements are already saved.', 409);
        body = { action, month, version: state.version, files: confirmed };
      }
      if (action === 'save_payer') {
        if (
          typeof body.name !== 'string' ||
          !body.name.trim() ||
          body.name.length > 250 ||
          !Array.isArray(body.aliases) ||
          body.aliases.length > 50 ||
          body.aliases.some((a: unknown) => typeof a !== 'string' || a.length > 250) ||
          (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) ||
          (body.phone && !/^\+?[\d ().-]{7,40}$/.test(body.phone)) ||
          (body.venmo && !/^@?[\w.-]{1,99}$/.test(body.venmo))
        )
          return fail('Check payer name, aliases, email, phone and Venmo username.');
      }
      if (
        action === 'map_payer' &&
        (!Array.isArray(body.receipts) || !body.receipts.length || body.receipts.length > 500)
      )
        return fail('Choose between 1 and 500 payments from one payer.');
      if (['preview', 'import', 'none', 'cover'].includes(action)) {
        if (
          !sources.includes(body.source) ||
          typeof body.account !== 'string' ||
          !body.account.trim() ||
          body.account.length > 100
        )
          return fail('Choose a source and account.');
        body.account = body.account.trim().toLowerCase();
      }
      if (action === 'preview' || action === 'import') {
        if (typeof body.csv !== 'string' || new TextEncoder().encode(body.csv).length > 1048576)
          return fail('CSV limit is 1 MiB.', 413);
        const state = await read();
        if (state.version !== body.version) return fail('Refresh and preview again.', 409);
        let preview;
        try {
          preview = await parseImport(body.csv, body.source, body.account, body.mapping, state);
        } catch (e) {
          return fail((e as Error).message);
        }
        if (action === 'preview') return reply(preview);
        if (preview.rows.every((x) => x.kind === 'invalid'))
          return fail('Correct the mapping or source file and preview again.');
        if (preview.repeated || preview.digest !== body.digest)
          return fail('Already imported or file changed. Review again.', 409);
        if (body.covered === true && !preview.rows.some((r) => r.received?.startsWith(month)))
          return fail('No dated activity in this month. Check coverage.');
        body = {
          action,
          month,
          version: state.version,
          source: body.source,
          account: body.account,
          digest: preview.digest,
          covered: body.covered === true,
          mapping: body.mapping,
          rows: preview.rows,
        };
      }
      if (
        action === 'manual' &&
        (!body.payer?.trim() ||
          !body.account?.trim() ||
          !/^20\d\d-\d\d-\d\d$/.test(body.received) ||
          !Number.isInteger(body.gross) ||
          body.gross <= 0 ||
          (body.fee != null && (!Number.isInteger(body.fee) || body.fee < 0 || body.fee > body.gross)))
      )
        return fail('Check date, payment method, payer and amounts.');
      if (action === 'match_many') {
        const proposals = proposedRecipients(await read());
        if (
          !Array.isArray(body.items) ||
          !body.items.length ||
          body.items.length > 500 ||
          body.items.some(
            (item: { receipt: string; recipient: string; household?: string }) =>
              !proposals.some(
                (p) =>
                  p.receipt === item?.receipt && p.recipient === item.recipient && p.household === item.household,
              ),
          )
        )
          return fail('Contact matches changed. Refresh and review again.', 409);
      }
      if (action === 'allocate' && (!Array.isArray(body.items) || !body.items.length || body.items.length > 500))
        return fail('Choose allocations.');
      if (action === 'finalize') {
        const state = await read();
        if (!report(state).complete || state.quote.length)
          return fail('Resolve coverage, activity and tuition preview first.');
      }
      const rpc =
        action.startsWith('control_') ? 'billing_control' : action === 'save_statements' || (action === 'manual' && body.student) ? 'billing_import' : 'billing_post';
      const { data, error } = await db.rpc(rpc, { p: body });
      if (!error) return reply(data);
      if (error.code === '40001') return fail('Another edit was saved. Refresh and review again.', 409);
      if (error.code === '23505') return fail('This entry has already been posted.', 409);
      if (error.code === 'P0001') return fail(error.message);
      if (/^(22|23|P0002)/.test(error.code))
        return fail('Check required fields, dates, amounts and eligible entries.');
      return fail('Billing could not be saved. Refresh before retrying.', 500);
    } catch {
      return fail('Billing unavailable. Refresh before retrying.', 503);
    }
  };
}

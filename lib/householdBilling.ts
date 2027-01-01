import { type State, type Receipt, normalize, dollars } from './billing.ts';

export const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const pacificDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date());
export const householdName = (s: State, id: string) => s.households.find(h => h.household === id)?.display_name || id;
export const householdOf = (s: State, student: string) => s.members?.find(m => m.student === student)?.household;
export const payerKey = (p: Pick<Receipt, 'source' | 'account' | 'payer' | 'identifier' | 'email' | 'phone'>) =>
  JSON.stringify([p.source, p.account, ...[p.payer, p.identifier, p.email, p.phone].map(v => (v || '').trim().toLowerCase())]);

export function householdYear(s: State, year: string, query = '') {
  const voided = new Set(s.batches.filter(b => b.voided).map(b => b.id));
  const eligible = (p: Receipt) => !p.batch || !voided.has(p.batch);
  const confirmed = (p: Receipt) => eligible(p) && p.kind === 'payment' && p.status === 'completed' &&
    p.currency === 'USD' && p.gross != null && p.gross > 0 && p.tuition_state === 'confirmed' &&
    s.households.some(h => h.household === p.household);
  const entries = s.receipts.filter(p => {
    if (!p.received?.startsWith(year + '-') || !eligible(p)) return false;
    if (confirmed(p)) return true;
    return p.kind === 'refund' && p.tuition_state === 'confirmed' && p.status === 'completed' && p.gross != null && p.gross < 0 &&
      !!p.linked && s.receipts.some(original => original.id === p.linked && confirmed(original));
  });
  const owner = (p: Receipt) => p.kind === 'refund' ? s.receipts.find(r => r.id === p.linked)!.household! : p.household!;
  const monthly = monthNames.map((_, i) => entries.filter(p => Number(p.received!.slice(5, 7)) === i + 1).reduce((n, p) => n + p.gross!, 0));
  const review = s.receipts.filter(p => eligible(p) && (!p.received || p.received.startsWith(year + '-')) &&
    !['not_tuition', 'ignored'].includes(p.tuition_state || '') && !['transfer', 'excluded'].includes(p.kind) &&
    !confirmed(p) && !(p.kind === 'refund' && p.tuition_state === 'confirmed' && p.linked && s.receipts.some(o => o.id === p.linked && confirmed(o))));
  const q = normalize(query);
  const rows = s.households.map(h => {
    const students = s.students.filter(t => householdOf(s, t.id) === h.household);
    const payments = entries.filter(p => owner(p) === h.household);
    const active = students.filter(t => t.status === 'active');
    const cells = monthNames.map((_, i) => payments.filter(p => Number(p.received!.slice(5, 7)) === i + 1));
    const payers = s.payers.filter(p => s.payerLinks.some(l => l.payer===p.id && students.some(t => t.id===l.student)));
    const matches = !q || normalize([householdName(s, h.household), ...students.map(t => t.name),
      ...payers.flatMap(p => [p.name,...p.aliases]), ...h.aliases,
      ...s.receipts.filter(p => p.household === h.household).map(p => p.payer)].join(' ')).includes(q);
    return { ...h, students, active, payments, cells, monthly: cells.map(c => c.reduce((n, p) => n + p.gross!, 0)),
      total: payments.reduce((n, p) => n + p.gross!, 0), visible: matches && (active.length > 0 || payments.length > 0) };
  });
  return { rows: rows.filter(r => r.visible), allRows: rows, entries, monthly, total: monthly.reduce((a, b) => a + b, 0), review,
    unmatchedIncoming: review.filter(p => p.status === 'completed' && (p.gross || 0) > 0).reduce((n, p) => n + p.gross!, 0),
    inactive: s.students.filter(t => t.status === 'inactive'),
    unassigned: s.students.filter(t => !householdOf(s, t.id)) };
}

export function householdCsv(s: State, year: string) {
  const r = householdYear(s, year);
  const cell = (v: unknown) => {
    let text = String(v ?? '');
    if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const rows = [
    ['Household receipts', year, 'Whole year; receipt date; confirmed tuition less linked refunds; USD'],
    ['Household', 'Students (all statuses)', 'Household Tuition / month', ...monthNames, 'Year Received'],
    ...r.rows.map(h => [householdName(s, h.household), h.students.map(t => t.name + (t.status === 'inactive' ? ' (inactive)' : '')).join('; '),
      h.monthly_tuition == null ? '' : dollars(h.monthly_tuition), ...h.monthly.map(dollars), dollars(h.total)]),
    ['Whole year total', '', '', ...r.monthly.map(dollars), dollars(r.total)],
  ];
  return rows.map(row => row.map(cell).join(',')).join('\r\n');
}

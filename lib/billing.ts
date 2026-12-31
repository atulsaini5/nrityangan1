export const sources = ['PayPal', 'Venmo', 'Zelle'] as const;
export const fields = [
  'date',
  'time',
  'zone',
  'external',
  'related',
  'payer',
  'identifier',
  'memo',
  'type',
  'status',
  'currency',
  'gross',
  'fee',
  'net',
] as const;
export type Mapping = {
  columns: Partial<Record<(typeof fields)[number], string>>;
  order: 'ISO' | 'MDY' | 'DMY';
  zone: string;
  usd: boolean;
  posted: boolean;
  feeSigned: boolean;
};
export type Student = { id: string; name: string; status: string; level: string; classes: string[] };
export type Quote = { student: string; rate: number; discount: number };
export type Charge = Quote & {
  id: string;
  month: string;
  category: string;
  as_of: string | null;
  due_on: string | null;
  notes: string;
};
export type Allocation = { receipt: string; charge: string; cents: number };
export type Payment = {
  received: string | null;
  original: string;
  zone: string;
  external: string | null;
  related: string;
  payer: string;
  identifier: string;
  memo: string;
  type: string;
  status: string;
  currency: string;
  gross: number | null;
  fee: number | null;
  net: number | null;
  kind: string;
  reason: string;
  fingerprint: string;
};
export type Account = { source: string; account: string };
export type Receipt = Payment &
  Account & {
    id: string;
    batch: string | null;
    line: number | null;
    household: string | null;
    linked: string | null;
  };
export type PreviewRow = Payment & { line: number; decision: string; raw: string[] };
export type Preview = { rows: PreviewRow[]; headers: string[]; digest: string; repeated: boolean };
export type State = {
  month: string;
  version: number;
  students: Student[];
  profiles: {
    student: string;
    household: string;
    enabled: boolean;
    starts: string;
    ends: string | null;
    pauses: string[];
    notes: string;
  }[];
  households: { household: string; aliases: string[] }[];
  rates: (Quote & { effective: string })[];
  quote: Quote[];
  charges: Charge[];
  receipts: Receipt[];
  allocations: (Allocation & { id: number; adjustment: string | null; reason: string })[];
  periods: { month: string; finalized: boolean; reason: string }[];
  batches: (Account & { id: string; digest: string; month: string; mapping: Mapping })[];
  coverage: (Account & { month: string; activity: string })[];
};

export function cents(value: string) {
  const v = value
    .trim()
    .replace(/\u2212/g, '-')
    .replace(/^\((.*)\)$/, '-$1')
    .replace(/^\$\s*([+-])/, '$1$');
  const parts = /^([+-]?)\s*\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(v);
  if (!parts) throw Error('Use a USD amount with up to two decimal places.');
  const result = Number(parts[2].replace(/,/g, '') + (parts[3] || '').padEnd(2, '0'));
  if (result > 2147483647) throw Error('Amount is too large.');
  return parts[1] === '-' ? -result : result;
}
export function dollars(value: number | null) {
  if (value == null) return 'Unknown';
  const n = Math.abs(value);
  return (
    (value < 0 ? '-' : '') +
    '$' +
    Math.trunc(n / 100).toLocaleString('en-US') +
    '.' +
    String(n % 100).padStart(2, '0')
  );
}
export const funded = (r: Receipt) => r.kind === 'payment' && r.status === 'completed';
export const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
export function matches(state: State, r: Receipt) {
  const keys = [r.identifier, r.payer].filter(Boolean).map(normalize);
  return state.households
    .filter((h) => h.aliases.some((alias) => keys.includes(normalize(alias))))
    .map((h) => h.household);
}
export function report(s: State) {
  const { month } = s;
  const charges = s.charges.filter((c) => c.month === month);
  const tuition = charges.filter((c) => c.category === 'tuition');
  const byCharge = new Map<string, number>(),
    byReceipt = new Map<string, number>();
  for (const a of s.allocations) {
    byCharge.set(a.charge, (byCharge.get(a.charge) || 0) + a.cents);
    byReceipt.set(a.receipt, (byReceipt.get(a.receipt) || 0) + a.cents);
  }
  for (const r of s.receipts) if (r.linked) byReceipt.set(r.linked, (byReceipt.get(r.linked) || 0) - r.gross!);
  const paid = (c: Charge) => byCharge.get(c.id) || 0;
  const due = (c: Charge) => c.rate - c.discount - paid(c);
  const available = (r: Receipt) => (funded(r) ? r.gross! - (byReceipt.get(r.id) || 0) : 0);
  const accounts = sources.flatMap((source) => {
    const closed = s.periods.some((p) => p.month === month && p.finalized);
    const names = new Set(
      s.coverage.filter((a) => a.source === source && a.month === month).map((a) => a.account),
    );
    if (!closed) {
      for (const a of [...s.batches, ...s.coverage])
        if (a.source === source && a.month <= month) names.add(a.account);
      for (const p of s.receipts)
        if (p.source === source && p.received && p.received.slice(0, 7) <= month) names.add(p.account);
    }
    if (!names.size) names.add('');
    return [...names].map((account) => ({
      source,
      account,
      activity:
        s.coverage.find((a) => a.source === source && a.account === account && a.month === month)?.activity ||
        'missing',
    }));
  });
  const receipts = s.receipts.filter((r) => r.received?.slice(0, 7) === month);
  const cash = receipts.filter((r) => funded(r) || r.linked);
  const unresolved = (r: Receipt) =>
    !['excluded', 'transfer'].includes(r.kind) &&
    (['duplicate', 'review', 'invalid'].includes(r.kind) ||
      ['pending', 'unknown'].includes(r.status) ||
      (r.kind === 'refund' && !r.linked && r.status === 'completed') ||
      (available(r) > 0 && !r.household));
  const issues = s.receipts.filter(
    (r) =>
      unresolved(r) &&
      (r.received?.slice(0, 7) === month || s.batches.some((b) => b.id === r.batch && b.month === month)),
  );
  const complete = !issues.length && !accounts.some((a) => a.activity === 'missing');
  const balance = (list: Charge[]) => list.reduce((v, c) => v + due(c), 0);
  const expected = tuition.reduce((v, c) => v + c.rate - c.discount, 0);
  const outstanding = balance(tuition);
  const credit = receipts.reduce((v, r) => v + (r.household ? available(r) : 0), 0);
  const unassigned = receipts.reduce((v, r) => v + (!r.household ? available(r) : 0), 0);
  const gross = cash.reduce((v, r) => v + (funded(r) ? r.gross! : 0), 0);
  const refunds = cash.reduce((v, r) => v - (r.linked ? r.gross! : 0), 0);
  const total = (key: 'fee' | 'net') =>
    cash.some((r) => r[key] == null) ? null : cash.reduce((v, r) => v + r[key]!, 0);
  const students = s.students.map((student) => {
    const profile = s.profiles.find((p) => p.student === student.id);
    const c = tuition.find((x) => x.student === student.id);
    const amount = c ? c.rate - c.discount : 0,
      allocated = c ? paid(c) : 0;
    const householdCredit = profile
      ? s.receipts.reduce((v, r) => v + (r.household === profile.household ? available(r) : 0), 0)
      : 0;
    const status = !c
      ? 'Not billed'
      : !amount
        ? 'Waived'
        : amount === allocated
          ? householdCredit
            ? 'Credit'
            : 'Paid'
          : allocated
            ? 'Partial'
            : 'Unpaid';
    return {
      ...student,
      profile,
      amount,
      allocated,
      remaining: amount - allocated,
      statusLabel: status,
      householdCredit,
    };
  });
  // Only explicit receipt matches qualify. Exclude competing receipts and other open months.
  const candidates = s.receipts.flatMap((r) => {
    if (!r.household || !available(r) || available(r) !== r.gross) return [];
    const open = s.charges.filter(
      (c) => due(c) > 0 && s.profiles.some((p) => p.student === c.student && p.household === r.household),
    );
    return open.length === 1 &&
      open[0].month === month &&
      open[0].category === 'tuition' &&
      due(open[0]) === available(r)
      ? [{ receipt: r.id, charge: open[0].id, cents: available(r) }]
      : [];
  });
  const suggestions = candidates.filter((a) => candidates.filter((b) => b.charge === a.charge).length === 1);
  return {
    accounts,
    issues,
    complete,
    unresolved,
    charges,
    students,
    receipts,
    expected,
    allocated: expected - outstanding,
    outstanding,
    credit,
    unassigned,
    gross,
    refunds,
    fees: total('fee'),
    net: total('net'),
    paid,
    due,
    available,
    suggestions,
  };
}
export function previewTotals(rows: PreviewRow[]) {
  const groups = new Map<string, { count: number; amount: number; unknown: number }>();
  for (const r of rows) {
    const category =
      r.decision === 'skip'
        ? 'duplicate'
        : ['invalid', 'duplicate', 'review', 'excluded', 'transfer'].includes(r.kind)
          ? r.kind
          : r.status !== 'completed'
            ? r.status
            : r.kind;
    const label = category + ' · ' + (r.currency || 'unknown currency');
    const group = groups.get(label) || { count: 0, amount: 0, unknown: 0 };
    group.count++;
    if (r.gross == null) group.unknown++;
    else group.amount += r.gross;
    groups.set(label, group);
  }
  return Array.from(groups);
}

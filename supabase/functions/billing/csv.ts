import {
  cents,
  fields,
  normalize,
  type Mapping,
  type State,
  type PreviewRow,
  type Preview,
  type Payment,
} from '../../../lib/billing.ts';

const names: Record<(typeof fields)[number], string[]> = {
  date: [
    'date',
    'datetime',
    'date time',
    'transaction date',
    'posting date',
    'posted date',
    'completed date',
    'effective date',
  ],
  time: ['time'],
  zone: ['time zone', 'timezone'],
  external: [
    'transaction id',
    'id',
    'confirmation or transaction number',
    'confirmation number',
    'reference number',
    'reference',
  ],
  related: ['reference txn id', 'related transaction id', 'original transaction id'],
  payer: ['from', 'name', 'payer', 'sender', 'sender name', 'counterparty', 'description'],
  identifier: ['from email address', 'payer email', 'email', 'username', 'from username', 'phone'],
  email: ['from email address', 'payer email', 'sender email', 'email', 'email address'],
  phone: ['from phone number', 'payer phone', 'sender phone', 'phone', 'phone number'],
  memo: ['note', 'memo', 'description', 'subject', 'transaction description', 'item title'],
  type: ['type', 'transaction type', 'transaction', 'payment type'],
  status: ['status', 'transaction status'],
  currency: ['currency', 'currency code'],
  gross: ['gross', 'amount (total)', 'amount', 'transaction amount', 'credit', 'deposit'],
  fee: ['fee', 'amount (fee)', 'fees'],
  net: ['net', 'net amount', 'total'],
};
function records(input: string) {
  const result: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false,
    closed = false;
  const csv = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (csv.includes('\0')) throw Error('Use a UTF-8 CSV.');
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i] ?? '\n';
    if (quoted) {
      if (c === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
    } else if (c === ',' || c === '\n') {
      row.push(cell);
      cell = '';
      closed = false;
      if (row.length > 100) throw Error('Maximum 100 columns.');
      if (c === '\n') {
        if (row.some((v) => v.trim())) result.push(row);
        row = [];
      }
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"') throw Error('Check CSV quoting near record ' + (result.length + 1) + '.');
    else cell += c;
  }
  if (quoted) throw Error('Unclosed quoted field.');
  if (result.length > 2010) throw Error('Split this file into at most 2,000 activity rows.');
  return result;
}
// Infer only from columns and unambiguous dates, never the filename or the selected month.
export function inspectStatement(csv: string, columns: Mapping['columns'] = {}) {
  const lines = records(csv);
  const column = (row: string[], f: keyof Mapping['columns']) =>
    (columns[f] ? [normalize(columns[f]!)] : names[f]).map((x) => row.indexOf(x)).find((i) => i >= 0) ?? -1;
  const start = lines.findIndex(
    (row) => column(row.map(normalize), 'date') >= 0 && column(row.map(normalize), 'gross') >= 0,
  );
  const headers = (lines[start] || []).map(normalize);
  const has = (...keys: string[]) => keys.every((x) => headers.includes(x));
  const source = has('payment type', 'effective date', 'confirmation or transaction number')
    ? 'Zelle'
    : has('datetime', 'id', 'amount (total)', 'from')
      ? 'Venmo'
      : has('transaction id', 'currency', 'type', 'status') &&
          (has('gross', 'fee', 'net') || has('amount', 'fees', 'total'))
        ? 'PayPal'
        : '';
  const get = (row: string[], field: keyof Mapping['columns']) => row[column(headers, field)]?.trim() || '';
  const rows = start < 0 ? [] : lines.slice(start + 1).filter((row) => /^\d/.test(get(row, 'date')));
  const dates = rows.map((row) => get(row, 'date'));
  const local = dates.map((d) => /^(\d{1,2})[.\/-](\d{1,2})[.\/-]\d{4}/.exec(d)).filter(Boolean);
  const md = local.some((m) => Number(m![2]) > 12),
    dm = local.some((m) => Number(m![1]) > 12);
  const order: Mapping['order'] | '' = !local.length ? 'ISO' : md === dm ? '' : md ? 'MDY' : 'DMY';
  return {
    source,
    order,
    headers,
    conflict: md && dm,
    samples: local.slice(0, 3).map((m) => m![0]),
    zone: rows.some((row) => {
      const t = [get(row, 'date'), get(row, 'time')].join(' ').trim();
      return t.includes(':') && !get(row, 'zone') && !/(?:Z|[+-]\d\d:?\d\d|[A-Z]{3,4})$/i.test(t);
    }),
    currency: rows.some((row) => !get(row, 'currency')),
    status: rows.some((row) => !get(row, 'status')),
  };
}
const pacific = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' });
const wallClocks = new Map(
  ['America/Los_Angeles', 'America/New_York'].map((timeZone) => [
    timeZone.toUpperCase(),
    new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }),
  ]),
);
function dateOf(raw: string, zone: string, order: string) {
  const match =
    /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})(?:[T ](\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?\s*(AM|PM)?\s*(Z|[+-]\d\d:?\d\d|[A-Z]{2,4})?)?$/i.exec(
      raw,
    );
  if (!match) throw Error('Check date and time.');
  const [, a, b, c, hr, min, sec, ampm, tz] = match;
  if (a.length !== 4 && !['MDY', 'DMY'].includes(order)) throw Error('Choose month/day or day/month.');
  const [y, m, d] = a.length === 4 ? [a, b, c] : order === 'MDY' ? [c, a, b] : [c, b, a];
  const day = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
  if (
    !/^20\d\d-/.test(day) ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    throw Error('Invalid date.');
  if (!hr) return day;
  if (+hr > 23 || +min > 59 || +(sec || 0) > 59 || (ampm && (+hr < 1 || +hr > 12))) throw Error('Invalid time.');
  const hour = ampm ? (+hr % 12) + (/pm/i.test(ampm) ? 12 : 0) : +hr;
  const local = day + 'T' + String(hour).padStart(2, '0') + ':' + min + ':' + (sec || '00');
  const z = (tz || zone).toUpperCase();
  const clock = wallClocks.get(z);
  if (clock) {
    // Round-trip both possible offsets. Never choose silently at DST gaps or folds.
    const offsets = z === 'AMERICA/LOS_ANGELES' ? ['-07:00', '-08:00'] : ['-04:00', '-05:00'];
    const instants = offsets
      .map((offset) => new Date(local + offset))
      .filter((d) => clock.format(d).replace(' ', 'T') === local);
    if (instants.length !== 1) throw Error('Ambiguous or nonexistent local time. Supply an explicit offset.');
    return pacific.format(instants[0]);
  }
  const offset =
    ({ UTC: 'Z', GMT: 'Z', PST: '-08:00', PDT: '-07:00', EST: '-05:00', EDT: '-04:00' } as Record<string, string>)[
      z
    ] || z;
  if (!/^(Z|[+-]\d\d:?\d\d)$/.test(offset) || !Number.isFinite(Date.parse(local + offset)))
    throw Error('Specify a UTC offset or supported time zone.');
  return pacific.format(new Date(local + offset));
}
// This is a payments export, not a signed account ledger. "Paid" and a
// positive amount occur on both sides of the transaction.
function bankActivity(row: Payment, to: string, from: string) {
  const type = normalize(row.type);
  if (type === 'between my bofa accounts') return ['transfer', 'Transfer between own accounts'];
  if (['bank of america bills', 'other bills'].includes(type)) return ['excluded', 'Bill payment'];
  if (!/^zelle®?$/.test(type)) return ['review', 'Check bank payment type'];
  const ownAccount = /\s-\s*\d{4}$/.test(from);
  if (ownAccount && to) return ['excluded', 'Outgoing Zelle payment'];
  if (!from || ownAccount || to || !row.gross || row.gross < 0) return ['review', 'Check Zelle direction'];
  return ['payment', 'Incoming Zelle pattern · sender present and To blank'];
}
function classify(r: Payment, source: string) {
  const info = [r.type, r.memo, r.payer].join(' ');
  if (!r.gross) return ['review', 'Check zero amount'];
  if (source === 'PayPal') {
    if (/authorization/i.test(r.type)) return ['excluded', 'Authorization only'];
    if (/^bank deposit to (pp|paypal) account$/i.test(r.type)) return ['transfer', 'Bank funding'];
    if (r.gross < 0 && /payment$/i.test(r.type) && !/refund|reversal|chargeback/i.test(r.type))
      return ['excluded', 'Outgoing PayPal payment'];
  }
  if (/refund|chargeback|reversal|reversed/i.test([r.type, r.memo, source === 'Zelle' ? r.payer : ''].join(' ')))
    return r.gross < 0 ? ['refund', 'Link original payment'] : ['review', 'Check refund direction'];
  if (
    /withdraw|cash ?out|bank transfer|transfer to bank|add funds|payout|instant transfer|standard transfer/i.test(
      r.type,
    ) ||
    (source === 'Zelle' && /\b(paypal|venmo)\b/i.test(info))
  )
    return ['transfer', 'Provider payout or transfer'];
  if (r.gross < 0) return ['review', 'Check outgoing activity'];
  if (source === 'Zelle' && !/\bzelle\b/i.test(info)) return ['review', 'Confirm incoming Zelle activity'];
  if (source !== 'Zelle' && !/payment|^sale$|^charge$|^money received$/i.test(r.type))
    return ['review', 'Confirm payment type'];
  if (/personal|friends and family/i.test(r.type)) return ['review', 'Check personal activity'];
  return ['payment', ''];
}
export async function parseImport(
  csv: string,
  source: string,
  account: string,
  map: Mapping,
  state: State,
): Promise<Preview> {
  if (
    !map?.columns ||
    !['ISO', 'MDY', 'DMY'].includes(map.order) ||
    typeof map.zone !== 'string' ||
    [map.usd, map.posted, map.feeSigned].some((v) => typeof v !== 'boolean')
  )
    throw Error('Choose CSV settings.');
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csv))),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
  const repeated = state.batches.some((b) => b.source === source && b.account === account && b.digest === digest);
  const lines = records(csv);
  function indexes(row: string[]) {
    const header = row.map(normalize);
    return Object.fromEntries(
      fields.map((f) => {
        const col = map.columns[f];
        const choices = col ? [normalize(col)] : names[f];
        const index = choices.map((x) => header.indexOf(x)).find((i) => i >= 0) ?? -1;
        return [f, index];
      }),
    );
  }
  const start = lines.findIndex((row) => {
    const idx = indexes(row);
    return idx.date >= 0 && idx.gross >= 0;
  });
  if (start < 0) throw Error('Map date and gross to exact column headings, then preview again.');
  const headers = lines[start],
    idx = indexes(headers);
  const labels = headers.map(normalize);
  const has = (...columns: string[]) => columns.every((k) => labels.includes(k));
  const paymentsExport =
    source === 'Zelle' &&
    has('payment type', 'from', 'to', 'effective date', 'confirmation or transaction number', 'amount', 'status');
  const statement = source === 'Venmo' && has('id', 'datetime', 'from', 'to', 'amount (total)', 'type', 'status');
  const balanceColumns = [
    'beginning balance',
    'ending balance',
    'statement period venmo fees',
    'year to date venmo fees',
    'disclaimer',
  ];
  for (const f of fields) {
    if (map.columns[f] && idx[f] < 0) throw Error('Column not found for ' + f + '.');
    if (idx[f] >= 0 && headers.map(normalize).lastIndexOf(normalize(headers[idx[f]])) !== idx[f])
      throw Error('Duplicate heading for ' + f + '.');
  }
  const known = state.receipts.filter((r) => r.source === source && r.account === account);
  const ids = new Map<string, Payment>(known.filter((r) => r.external).map((r) => [r.external!, r]));
  const fingerprints = new Set(known.map((r) => r.fingerprint));
  const rows: PreviewRow[] = [];
  for (const [i, raw] of lines.entries()) {
    if (i <= start) continue;
    const get = (f: (typeof fields)[number]) => raw[idx[f]]?.trim() || '';
    if (
      statement &&
      raw.length === headers.length &&
      raw.every((v, j) => !v.trim() || balanceColumns.includes(labels[j]))
    )
      continue;
    if (
      /^(total(s)?|summary|beginning balance|ending balance|account statement)(\b|:)/i.test(
        raw.find((v) => v.trim())!.trim(),
      ) &&
      !/^\d/.test(get('date'))
    )
      continue;
    const status = normalize(get('status'));
    const issuedTransfer = statement && status === 'issued' && /^(standard|instant) transfer$/i.test(get('type'));
    const r: PreviewRow = {
      line: i + 1,
      raw,
      decision: 'insert',
      received: null,
      original: [get('date'), get('time')].filter(Boolean).join(' '),
      zone: get('zone') || map.zone,
      external: get('external') || null,
      related: get('related'),
      payer: get('payer'),
      identifier: get('identifier'),
      email: get('email'),
      phone: get('phone'),
      memo: get('memo'),
      type: get('type'),
      currency: get('currency').toUpperCase() || (map.usd ? 'USD' : ''),
      status:
        /^(completed?|posted|settled|success(ful)?)$/.test(status) ||
        (!status && map.posted) ||
        (paymentsExport && ['paid', 'received'].includes(status))
          ? 'completed'
          : issuedTransfer || /^(pending|processing|held|on hold)$/.test(status)
            ? 'pending'
            : /^(failed|denied|declined)$/.test(status)
              ? 'failed'
              : /^(cancelled|canceled|voided)$/.test(status)
                ? 'cancelled'
                : 'unknown',
      gross: null,
      fee: null,
      net: null,
      kind: 'invalid',
      reason: '',
      fingerprint: '',
    };
    try {
      if (raw.length !== headers.length) throw Error('Column count differs from header.');
      r.gross = cents(get('gross'));
      r.received = dateOf(r.original, r.zone, map.order);
      if (!r.original.includes(':')) r.zone = get('zone');
      if (r.currency !== 'USD' || /[€£¥]/.test(get('gross'))) throw Error('Verify currency. Only USD supported.');
      if (get('fee')) r.fee = cents(get('fee')) * (map.feeSigned ? -1 : 1) || 0;
      if (get('net')) r.net = cents(get('net'));
      if (r.fee !== null) {
        if (r.net !== null && r.net !== r.gross - r.fee)
          throw Error('Gross, fee and net disagree. Check fee sign.');
        r.net = r.gross - r.fee;
        if (Math.abs(r.net) > 2147483647) throw Error('Net is too large.');
      }
      if (r.status === 'unknown') throw Error('Check provider status or confirm posted export.');
      if (!r.payer && !r.identifier && !r.email && !r.phone && !r.memo && !r.external)
        throw Error('Missing payer or reference.');
      [r.kind, r.reason] = paymentsExport
        ? bankActivity(r, raw[labels.indexOf('to')].trim(), raw[labels.indexOf('from')].trim())
        : classify(r, source);
      if (statement && r.gross < 0 && r.kind === 'review' && /^(payment|merchant transaction)$/i.test(r.type)) {
        r.kind = 'excluded';
        r.reason = 'Outgoing Venmo ' + normalize(r.type);
      }
      if (issuedTransfer) r.reason = 'Issued Venmo transfer';
      r.fingerprint = JSON.stringify([r.received, normalize(r.payer || r.identifier), r.gross, r.currency]);
      const old = r.external && ids.get(r.external);
      if (old) {
        if (
          old.gross !== r.gross ||
          old.currency !== r.currency ||
          (old.identifier && r.identifier && normalize(old.identifier) !== normalize(r.identifier)) ||
          (old.status !== 'pending' &&
            r.status === 'completed' &&
            (old.status !== 'completed' ||
              old.received !== r.received ||
              (r.fee !== null && r.fee !== old.fee) ||
              (r.net !== null && r.net !== old.net)))
        ) {
          throw Error('Conflicting provider ID. Check original activity.');
        }
        if (old.status === 'pending' && r.status !== 'pending') {
          r.decision = 'update';
          r.reason = 'Update pending activity';
        } else {
          r.decision = 'skip';
          r.reason = 'Existing provider ID';
        }
      } else if (!r.external && fingerprints.has(r.fingerprint)) {
        r.kind = 'duplicate';
        r.reason = 'Similar date, payer and amount. Verify separately.';
      }
      if (r.external && r.decision !== 'skip') ids.set(r.external, r);
      fingerprints.add(r.fingerprint);
    } catch (e) {
      r.kind = 'invalid';
      r.reason = (e as Error).message;
      r.external = null;
    }
    if (repeated) {
      r.decision = 'skip';
      r.reason = 'Repeated file';
    }
    rows.push(r);
  }
  if (!rows.length || rows.length > 2000) throw Error('Choose a file with 1–2,000 activity rows.');
  return { headers, rows, digest, repeated };
}

export type Statement = { csv: string; account: string; source: string; mapping: Mapping };
// The client previews and the authenticated server independently replays the
// same ordered files. Include earlier rows so overlapping exports are safe.
export async function prepareStatements(files: Statement[], s: State) {
  const state = { ...s, batches: [...s.batches], receipts: [...s.receipts] };
  const output = [];
  for (const file of files) {
    const { csv, source, mapping } = file,
      account = file.account.trim().toLowerCase();
    const info = inspectStatement(csv, mapping.columns);
    if (info.source && info.source !== source)
      throw Error('This statement looks like ' + info.source + '. Check the provider.');
    if (info.conflict || (info.order && info.order !== 'ISO' && info.order !== mapping.order))
      throw Error('Check the date order in ' + source + '.');
    if (!info.order && mapping.order === 'ISO') throw Error('Choose month/day or day/month for ' + source + '.');
    if (info.zone && !mapping.zone) throw Error('Confirm the time zone for ' + source + '.');
    const preview = await parseImport(csv, source, account, mapping, state);
    const id = String(output.length);
    output.push({ ...preview, account, source, mapping });
    state.batches.push({ id, source, account, mapping, digest: preview.digest, month: s.month });
    for (const row of preview.rows) {
      if (row.decision === 'skip') continue;
      state.receipts.push({
        ...row,
        source,
        account,
        recipient: null,
        household: null,
        linked: null,
        batch: id,
        id: id + '-' + row.line,
      });
    }
  }
  return output;
}

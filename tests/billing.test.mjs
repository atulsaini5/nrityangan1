import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createGuestRuntime } from './helpers/guest-runtime.mjs';
import ts from 'typescript';

async function moduleURL(file, imports = {}) {
  let source = await fs.readFile(file, 'utf8');
  for (const [path, url] of Object.entries(imports)) source = source.replace(path, url);
  return (
    'data:text/javascript;base64,' +
    Buffer.from(
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    ).toString('base64')
  );
}
const model = await moduleURL('lib/billing.ts');
const { report, cents, matches, contactIndex, payerGroups, proposedRecipients, studentYear } = await import(model);
const householdModel = await moduleURL('lib/householdBilling.ts', { './billing.ts': model });
const paymentModel = await moduleURL('lib/paymentDashboard.ts', {'./billing.ts':model});
const imports = { '../../../lib/billing.ts': model, '../../../lib/householdBilling.ts': householdModel, '../../../lib/paymentDashboard.ts':paymentModel };
const parser = await moduleURL('supabase/functions/billing/csv.ts', imports);
const { parseImport } = await import(parser);
const { inspectStatement, prepareStatements } = await import(parser);
const { monthlyStudents, tuitionHint } = await import(model);
const { createBillingHandler, csvCell } = await import(
  await moduleURL('supabase/functions/billing/handler.ts', { ...imports, './csv.ts': parser })
);
const mapping = { columns: {}, order: 'MDY', zone: '', usd: false, posted: false, feeSigned: true };
const bank = { ...mapping, usd: true, posted: true };
const header =
  'Date,Time,Time Zone,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID,Reference Txn ID,Note\n';
const payment = '02/02/2026,10:00:00,PST,Parent,Payment,Completed,USD,125,-4,121,p1,,Tuition';
const zelle = 'Posting Date,Description,Amount\n01/04/2026,Zelle Test,125';
const empty = { batches: [], receipts: [] };
test('CSV preambles, quoted notes, money, provider formats, mapping, dates and transfer review', async () => {
  assert.equal(cents('($1,234.56)'), -123456);
  assert.equal(cents('+$0.09'), 9);
  assert.throws(() => cents('1.009'));
  const paypal = await parseImport(
    'Summary\n' +
      header +
      payment
        .replace('Parent', '"Last, First"')
        .replace('Tuition', '"two\nlines"')
        .replace('02/02/2026,10:00:00,PST', '02/01/2026,01:00:00,UTC') +
      '\nTotal,125',
    'PayPal',
    'a',
    mapping,
    empty,
  );
  const [p] = paypal.rows;
  assert.equal(p.received, '2026-01-31');
  assert.equal(p.payer, 'Last, First');
  assert.equal(p.memo, 'two\nlines');
  assert.equal(p.fee, 400);
  assert.equal(p.net, 12100);
  const venmo = await parseImport(
    'Venmo Statement\n,ID,Datetime,Type,Status,Note,From,Amount (total),Amount (fee)\n,v,2026-03-01T04:00:00Z,Payment,Complete,Class,Test,+ $125.00,\n,w,2026-03-02T03:00Z,Standard Transfer,Complete,Bank,Test,- $125,',
    'Venmo',
    'a',
    bank,
    empty,
  );
  assert.equal(venmo.rows[0].received, '2026-02-28');
  assert.equal(venmo.rows[0].fee, null);
  assert.equal(venmo.rows[1].kind, 'transfer');
  const csv =
    zelle.replace('Amount', 'Funds') +
    '\n01/10/2026,Venmo deposit,25\n01/10/2026,Unknown,30\n02/30/2026,Zelle test,10';
  const rows = (await parseImport(csv, 'Zelle', 'a', { ...bank, columns: { gross: 'Funds' } }, empty)).rows;
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['payment', 'transfer', 'review', 'invalid'],
  );
  assert.equal(rows[0].received, '2026-01-04');
  for (const [value, map] of [
    [payment, { ...mapping, order: 'ISO' }],
    [payment.replace('PST', ''), mapping],
    [payment.replace('USD', 'CAD'), mapping],
    [payment.replace('121', '120'), mapping],
  ]) {
    assert.equal((await parseImport(header + value, 'PayPal', 'a', map, empty)).rows[0].kind, 'invalid');
  }
  assert.equal(csvCell('  =1+1'), '"\'  =1+1"');
});
test('payment history uses effective dates and direction, not the sign or Paid status alone', async () => {
  const columns =
    'Payment Type,Frequency,From,To,Amount Type,Amount,Additional Amount,Setup Date,Status,Effective Date,Confirmation or Transaction Number,Reference Number,Canceled Date or Failed Date,Reason for Cancellation';
  const line = (type, from, to, status, id) =>
    [type, 'Immediate', from, to, '', '$ 42.55', '', '02.27.2026', status, '03.01.2026', id, '', '', ''].join(',');
  const csv = [
    columns,
    line('Zelle®', 'Test Sender', '', 'Paid', 'X1'),
    line('Zelle®', 'Test Sender', '', 'Paid', 'X2'),
    line('Zelle®', 'Example Account - 0000', 'Other Person', 'Paid', 'X3'),
    line('Other Bills', 'Example Account - 0000', 'Vendor', 'Paid', 'X4'),
    line('Bank of America Bills', 'Example Account - 0000', 'Vendor', 'Received', 'X5'),
    line('Between My BofA accounts', 'Example Account - 0000', 'Checking', 'Completed', 'X6'),
    line('Zelle®', 'Unknown', 'Someone', 'Paid', 'X7'),
    line('Zelle®', 'Example Account - 0000', '', 'Paid', 'X8'),
  ].join('\r\n');
  const { rows } = await parseImport(csv, 'Zelle', 'example', { ...mapping, usd: true }, empty);
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['payment', 'payment', 'excluded', 'excluded', 'excluded', 'transfer', 'review', 'review'],
  );
  assert.equal(rows[0].received, '2026-03-01');
  assert.equal(rows[0].original, '03.01.2026');
  assert.equal(rows[0].external, 'X1');
  assert.equal(rows[1].external, 'X2');
  assert.equal(rows[0].gross, 4255);
  assert.equal(rows[0].fee, null);
  assert.equal(rows[0].net, null);
  assert.ok(
    (await parseImport(csv, 'Zelle', 'example', { ...bank, order: 'ISO' }, empty)).rows.every(
      (r) => r.kind === 'invalid',
    ),
  );
});
test('Venmo balance lines, transfer status and explicitly selected seasonal zones', async () => {
  const columns =
    ',ID,Datetime,Type,Status,Note,From,To,Amount (total),Amount (fee),Beginning Balance,Ending Balance,Statement Period Venmo Fees,Year to Date Venmo Fees,Disclaimer';
  const line = (id, date, type, status, amount) =>
    ['', id, date, type, status, '', 'Test', 'Studio', amount, '', '', '', '', '', ''].join(',');
  const csv = [
    'Account Statement',
    columns,
    ',,,,,,,,,,$0.00,,,,',
    line('0000123456789012345', '2026-07-01T07:30:00', 'Payment', 'Complete', '+ $42.55'),
    line('b', '2026-01-01T07:30:00', 'Payment', 'Complete', '+ $10.00'),
    line('c', '2026-01-02T12:00:00', 'Payment', 'Complete', '- $10.00'),
    line('d', '2026-01-03T12:00:00', 'Merchant Transaction', 'Complete', '- $8.00'),
    line('e', '2026-01-04T12:00:00', 'Standard Transfer', 'Issued', '- $20.00'),
    ',,,,,,,,,,,$14.55,$0.00,$0.00,"Example, only"',
  ].join('\n');
  const parse = async (zone) =>
    (await parseImport(csv, 'Venmo', 'example', { ...mapping, zone, usd: true }, empty)).rows;
  const rows = await parse('UTC');
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['payment', 'payment', 'excluded', 'excluded', 'transfer'],
  );
  assert.equal(rows[0].external, '0000123456789012345');
  assert.equal(rows[0].fee, null);
  assert.equal(rows[0].received, '2026-07-01');
  assert.equal(rows[1].received, '2025-12-31');
  assert.equal((await parse('America/Los_Angeles'))[1].received, '2026-01-01');
  assert.equal((await parse('America/New_York'))[0].received, '2026-07-01');
  assert.ok((await parse('')).every((r) => r.kind === 'invalid'));
  const dst = await parseImport(
    [
      columns,
      ...['2026-03-08T02:30:00', '2026-11-01T01:30:00'].map((d, i) =>
        line('dst' + i, d, 'Payment', 'Complete', '+ $10.00'),
      ),
    ].join('\n'),
    'Venmo',
    'a',
    { ...bank, zone: 'America/Los_Angeles' },
    empty,
  );
  assert.ok(dst.rows.every((r) => r.kind === 'invalid' && r.reason.includes('offset')));
});
const request = (body, key = 'synthetic') =>
  new Request('https://example.test/billing', {
    method: 'POST',
    headers: { 'x-admin-key': key },
    body: JSON.stringify(body),
  });
test('admin authorization precedes all data access, including preview and export', async () => {
  const handler = createBillingHandler({
    client() {
      assert.fail('client accessed');
    },
    adminKey: () => 'synthetic',
    allowedOrigins: [],
  });
  for (const action of [
    'state',
    'preview',
    'import',
    'save_statements',
    'export',
    'manual',
    'allocate',
    'finalize',
    'save_payer',
    'link_payer',
    'unlink_payer',
    'map_payer',
  ])
    for (const key of ['', 'ordinary']) {
      const res = await handler(request({ action, month: '2026-01' }, key));
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
  assert.equal((await handler(new Request('https://example.test/billing'))).status, 405);
  assert.equal((await handler(request({ csv: 'x'.repeat(3145728) }))).status, 413);
});
test('provider setup, dates, zero fees, outgoing money and conflicting tuition months', async () => {
  const csv =
    'Date,Time,TimeZone,Name,Type,Status,Currency,Amount,Fees,Total,Transaction ID\n' +
    '01/03/2026,13:00:00,PST,Sender,Mobile Payment,Completed,USD,125,0.00,125,x1';
  const info = inspectStatement(csv);
  assert.equal(info.source, 'PayPal');
  assert.equal(info.order, '');
  assert.equal(info.zone, false);
  assert.deepEqual(info.samples, ['01/03/2026']);
  assert.equal(inspectStatement(csv.replace('01/03', '13/01')).order, 'DMY');
  assert.equal(inspectStatement(csv.replace('01/03', '01/13')).order, 'MDY');
  const file = { source: 'PayPal', account: 'studio', mapping, csv };
  await assert.rejects(
    prepareStatements([{ ...file, mapping: { ...mapping, order: 'ISO' } }], empty),
    /month\/day/,
  );
  const [first, again] = await prepareStatements([file, file], empty);
  assert.equal(first.rows[0].fee, 0);
  assert.equal(first.rows[0].net, 12500);
  assert.ok(again.repeated);
  assert.equal(again.rows[0].decision, 'skip');
  const [bad] = await prepareStatements([{ ...file, csv: csv.replace('0.00,125', '0.00,120') }], empty);
  assert.equal(bad.rows[0].kind, 'invalid');
  assert.equal(tuitionHint('Dec tuition', '2026-01-05'), '2025-12');
  assert.equal(tuitionHint('Jan and Feb tuition', '2026-01-05'), 'Check months');
});
test('monthly import is atomic, links first payments and applies three sources across students and months', async () => {
  const { db, client } = await createGuestRuntime();
  try {
    const [{ id: a }, { id: b }, { id: c }] = (
      await db.query("insert into students(display_name) values ('First'),('Second'),('Third') returning id")
    ).rows;
    await db.exec(await fs.readFile('supabase/migrations/20261231000000_billing_reconciliation.sql', 'utf8'));
    await db.exec(await fs.readFile('supabase/migrations/20261231220000_billing_monthly_import.sql', 'utf8'));
    const [{ id: newbie }] = (await db.query("insert into students(display_name) values ('New') returning id"))
      .rows;
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      for (const query of [
        "select billing_import('{}')",
        'select * from billing_student_defaults',
        'select * from billing_starts()',
        "select billing_state('2026-02')",
      ])
        await assert.rejects(db.query(query), /permission denied/);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    const handler = createBillingHandler({
      client: () => client,
      adminKey: () => 'synthetic',
      allowedOrigins: [],
    });
    let s;
    const call = (action, p = {}) =>
      handler(request({ month: s?.month || '2026-01', version: s?.version, action, ...p }));
    const save = async (action, p) => {
      const res = await call(action, p),
        v = await res.json();
      assert.equal(res.status, 200, action + ' ' + v.error);
      s = v;
    };
    await save('state');
    assert.equal(s.students.find((t) => t.id === a).default_rate, 12500);
    assert.equal(s.students.find((t) => t.id === newbie).default_rate, 15000);
    for (const student of [a, b, c])
      await save('profile', {
        student,
        household: 'Example',
        starts: s.month,
        enabled: true,
        rate: 12500,
        discount: student === b ? 2500 : 0,
        effective: s.month,
        pauses: student === c ? ['2026-02'] : [],
      });
    await save('generate', { quote: s.quote });
    assert.equal(monthlyStudents(s).filter((t) => t.status === 'Unpaid').length, 3);
    await save('state', { month: '2026-02' });
    await save('generate', { quote: s.quote });
    assert.equal(monthlyStudents(s).find((t) => t.id === c).status, 'Paused');
    const part = (id, month, amount) => ({
      charge: s.charges.find((x) => x.student === id && x.month === '2026-0' + month).id,
      cents: amount,
    });
    const statements = [
      { source: 'PayPal', csv: header + payment, mapping },
      { source: 'Zelle', csv: zelle.replace('01/04', '02/04') + '\n02/05/2026,Zelle Unknown,25', mapping: bank },
      {
        source: 'Venmo',
        csv: 'ID,Datetime,From,To,Type,Status,Amount (total)\nv1,2026-02-07T01:00:00Z,Parent,Studio,Payment,Complete,+ $100.00',
        mapping: bank,
      },
    ].map((f) => ({ ...f, account: 'studio' }));
    const prepared = await prepareStatements(statements, s);
    const choices = [
      [{ line: 2, student: a, remember: true, parts: [part(a, 1, 12500)] }],
      [{ line: 2, parts: [part(a, 2, 5000), part(b, 1, 7500)] }],
      [{ line: 2, student: b, parts: [part(b, 1, 2500), part(b, 2, 7500)] }],
    ];
    const files = statements.map((f, i) => ({ ...f, digest: prepared[i].digest, choices: choices[i] }));
    const invalid = structuredClone(files);
    invalid[2].choices[0].parts = [part(b, 1, 5000)];
    assert.equal((await call('save_statements', { files: invalid })).status, 400);
    await save('state');
    assert.equal(s.receipts.length, 0);
    await save('save_statements', { files });
    assert.equal(s.batches.length, 3);
    assert.equal(s.receipts.length, 4);
    assert.equal(s.coverage.length, 0);
    assert.equal(s.payers.length, 1);
    assert.equal(payerGroups(s).flatMap((g) => g.open).length, 1);
    assert.equal(monthlyStudents(s).find((t) => t.id === a).status, 'Partially paid');
    assert.equal(report(s).outstanding, 10000);
    assert.equal((await call('save_statements', { files })).status, 409);
    await save('state', { month: '2026-01' });
    assert.equal(report(s).allocated, 22500);
    assert.equal(monthlyStudents(s).find((t) => t.id === a).status, 'Paid');
    const receipt = s.receipts.find((t) => t.payer === 'Zelle Unknown').id;
    await save('map_payer', { student: newbie, receipts: [receipt] });
    assert.equal(s.profiles.find((t) => t.student === newbie).starts, '2026-02');
    assert.equal(s.quote.length, 0);
    await save('manual', {
      student: newbie,
      received: '2026-01-01',
      gross: 1000,
      payer: 'Parent',
      account: 'Cash',
    });
    assert.equal(s.profiles.find((t) => t.student === newbie).starts, '2026-01');
    assert.equal(s.quote[0].rate, 15000);
    assert.equal(s.charges.filter((x) => x.student === newbie).length, 0);
    await save('generate', { quote: s.quote });
    assert.equal(s.charges.find((x) => x.student === newbie).rate, 15000);
  } finally {
    await db.close();
  }
});
test('household changes preserve tuition, first payments, siblings and ledger history', async () => {
  const { db, client, guest } = await createGuestRuntime();
  try {
    const [{ id: a }, { id: b }, { id: c }] = (
      await db.query("insert into students(display_name) values('First'),('Second'),('Third') returning id")
    ).rows;
    for (const file of ['20261231000000_billing_reconciliation', '20261231220000_billing_monthly_import'])
      await db.exec(await fs.readFile('supabase/migrations/' + file + '.sql', 'utf8'));
    const handler = createBillingHandler({
      client: () => client,
      adminKey: () => 'synthetic',
      allowedOrigins: [],
    });
    let s;
    const call = (action, p = {}) => handler(request({ month: '2026-05', version: s?.version, action, ...p }));
    const save = async (action, p) => {
      const res = await call(action, p),
        v = await res.json();
      assert.equal(res.status, 200, action + ' ' + v.error);
      s = v;
    };
    const profile = (id) => s.profiles.find((p) => p.student === id);
    const payment = (student, received) =>
      save('manual', { student, account: 'Cash', payer: 'Parent', received, gross: 12500, fee: 0 });
    await save('state');
    await save('profile', {
      student: a,
      household: 'Original',
      starts: '2026-01',
      enabled: true,
      rate: 12500,
      discount: 500,
      effective: '2026-01',
      pauses: ['2026-03'],
      holds: ['2026-06'],
      notes: 'Preserve',
    });
    await save('generate', { quote: s.quote });
    await payment(a, '2026-05-01');
    await payment(b, '2026-04-01');
    const prior = s;
    await db.exec(await fs.readFile('supabase/migrations/20261231223000_billing_households.sql', 'utf8'));
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      for (const query of [
        "select billing_post('{}')",
        'select billing_student_household(null)',
        "select billing_state('2026-05')",
      ])
        await assert.rejects(db.query(query), /permission denied/);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    await save('state');
    const family = {
      household: 'Example Family',
      create: true,
      members: [a, b],
      moves: [a],
      aliases: [' Parent ', 'Parent'],
    };
    for (const invalid of [{ household: '  ' }, { members: [a, guest] }, { moves: [] }]) {
      assert.equal((await call('save_household', { ...family, ...invalid })).status, 400);
    }
    await save('save_household', family);
    assert.deepEqual(s.households.find((h) => h.household === family.household).aliases, ['Parent']);
    assert.equal((await call('save_household', { ...family, household: 'example   FAMILY' })).status, 400);
    assert.equal((await call('save_household', { ...family, create: false, version: prior.version })).status, 409);
    assert.deepEqual(await (await call('household_directory', { student: a })).json(), {
      current: family.household,
    });
    assert.equal(profile(b).starts, '2026-04');
    assert.deepEqual(s.quote, prior.quote);
    assert.deepEqual(s.receipts, prior.receipts);
    const join = { student: c, household: family.household, create: false, moves: [] };
    await save('assign_household', join);
    assert.equal(profile(c).enabled, false);
    assert.deepEqual(s.quote, prior.quote);
    await payment(c, '2026-03-01');
    assert.equal(profile(c).starts, '2026-03');
    assert.equal(s.quote.find((q) => q.student === c).rate, 12500);
    const receipts = s.receipts;
    await save('assign_household', { ...join, create: true, household: 'Another', moves: [c] });
    assert.equal(profile(c).household, 'Another');
    assert.equal(profile(a).household, family.household);
    await save('save_household', { ...family, create: false, members: [b], moves: [], aliases: [] });
    assert.deepEqual(profile(a), {
      ...prior.profiles.find((p) => p.student === a),
      household: '',
      membership_only: false,
    });
    assert.equal(profile(b).household, family.household);
    assert.deepEqual(s.rates, prior.rates);
    assert.deepEqual(s.charges, prior.charges);
    await save('assign_household', { ...join, household: '', moves: [c] });
    assert.equal(profile(c).household, '');
    assert.equal(profile(c).starts, '2026-03');
    assert.deepEqual(s.receipts, receipts);
    await save('profile', { student: c, household: '', enabled: false, pauses: [], holds: [] });
    await save('assign_household', join);
    assert.equal(profile(c).enabled, false);
    assert.equal(
      s.quote.some((q) => q.student === c),
      false,
    );
    await save('save_household', { ...family, household: 'Empty', members: [], moves: [] });
  } finally {
    await db.close();
  }
});
test('optional payers, sibling links, historical matching and separate tuition confirmation', async () => {
  const { db, client } = await createGuestRuntime();
  try {
    await db.exec(await fs.readFile('supabase/migrations/20261231000000_billing_reconciliation.sql', 'utf8'));
    const [{ id: a }, { id: b }] = (
      await db.query("insert into students(display_name) values('First'),('Second') returning id")
    ).rows;
    await db.exec('set role service_role');
    const handler = createBillingHandler({
      client: () => client,
      adminKey: () => 'synthetic',
      allowedOrigins: [],
    });
    const month = '2026-05';
    let s;
    const call = (action, p = {}) => handler(request({ month, version: s?.version, action, ...p }));
    const save = async (action, p) => {
      const res = await call(action, p);
      const result = await res.json();
      assert.equal(res.status, 200, action + ' ' + result.error);
      s = result;
    };
    await save('state');
    const contact = {
      student: a,
      name: 'Guardian',
      aliases: ['Joint Account'],
      email: 'test@example.test',
      phone: '+14255550123',
      venmo: '@guardian123',
      method: 'Venmo',
      is_primary: true,
    };
    assert.equal((await call('save_payer', { ...contact, email: 'bad' })).status, 400);
    await save('save_payer', contact);
    const payer_id = s.payers[0].id;
    await save('link_payer', { student: b, payer_id, is_primary: true, relationship: 'Parent' });
    await save('save_payer', { student: a, name: 'Other', aliases: [], is_primary: true });
    assert.equal(s.profiles.length, 0);
    assert.equal(s.payers.length, 2);
    assert.equal(s.payerLinks.filter((l) => l.is_primary).length, 2);
    assert.equal(s.payerLinks.find((l) => l.student === a && l.payer === payer_id).is_primary, false);
    for (const p of [
      { payer: 'JOINT Account' },
      { source: 'Venmo', identifier: 'guardian123' },
      { email: 'TEST@example.test' },
      { phone: '425-555-0123' },
    ])
      assert.equal(contactIndex(s)(p).length, 2);
    assert.equal(contactIndex(s)({ source: 'Zelle', identifier: 'guardian123' }).length, 0);
    await save('save_payer', { ...contact, payer_id, name: 'Edited', is_primary: false });
    assert.equal(contactIndex(s)({ payer: 'edited' }).length, 2);
    await save('unlink_payer', { student: a, payer_id });
    assert.equal(contactIndex(s)({ payer: 'edited' })[0].student, b);
    assert.equal((await call('save_payer', { ...contact, payer_id })).status, 400);
    const manual = (payer, received, gross = 25000) =>
      save('manual', { account: 'Check', payer, received, gross, fee: 0 });
    await manual('Repeat', '2026-01-03');
    await manual('Repeat', '2026-02-03');
    await manual('Shared', '2026-05-03');
    const [repeat, shared] = payerGroups(s);
    const receipts = repeat.open.map((p) => p.id);
    const joint = shared.first.id;
    assert.equal(receipts.length, 2);
    assert.equal((await call('map_payer', { student: a, receipts: [receipts[0], joint] })).status, 400);
    await save('map_payer', { student: a, receipts, remember: true });
    assert.equal(s.receipts.filter((r) => r.recipient === a).length, 2);
    assert.equal(s.allocations.length, 0);
    assert.equal(contactIndex(s)({ payer: 'repeat' })[0].student, a);
    assert.equal((await call('map_payer', { student: b, receipts })).status, 400);
    const household = 'Family';
    for (const student of [a, b])
      await save('profile', {
        student,
        household,
        enabled: true,
        starts: month,
        effective: month,
        rate: 12500,
        discount: 0,
      });
    await save('generate', { quote: s.quote });
    await save('map_payer', { household, receipts: [joint], remember: true });
    assert.deepEqual(matches(s, shared.first), [household]);
    assert.equal(payerGroups(s).flatMap((g) => g.open).length, 0);
    assert.equal(report(s).outstanding, 25000);
    const items = report(s).suggestions;
    assert.deepEqual(
      items.map((i) => i.cents),
      [12500, 12500],
    );
    const duplicate = { ...s.receipts.find((r) => r.id === joint), id: 'competing' };
    assert.deepEqual(report({ ...s, receipts: [...s.receipts, duplicate] }).suggestions, []);
    await save('allocate', { items });
    assert.equal(report(s).outstanding, 0);
    assert.equal(s.allocations.length, 2);
  } finally {
    await db.close();
  }
});
test('private atomic ledger and end-to-end shared admin workflow', async () => {
  const { db, client, guest: g, before } = await createGuestRuntime();
  try {
    for (const file of (await fs.readdir('supabase/migrations'))
      .filter((f) => /trial_class_requests|class_schedule_management|billing_reconciliation/.test(f))
      .sort())
      await db.exec(
        (await fs.readFile('supabase/migrations/' + file, 'utf8')).replace(
          'create extension if not exists pgcrypto;',
          '',
        ),
      );
    const [{ id: a }, { id: b }] = (
      await db.query("insert into students(display_name) values('One'),('Two') returning id")
    ).rows;
    await db.query(
      "update students set contact_name='Test Parent',contact_phone='+14255550101' where id in ($1,$2)",
      [a, b],
    );
    await db.query(
      `insert into enrollment_requests(request_key,student_name,contact_name,relationship,email,student_id,status,academic_year,token_hash,fingerprint,consent_version,adult_attestation_text,source_url,network_hash)
      select gen_random_uuid(),'One','Prior contact','parent_guardian',label||'@example.test',$1,label,'2026-27',label,'synthetic','v1','test','https://example.test/enroll','synthetic'
      from unnest(array['approved','declined','pending']) label`,
      [a],
    );
    const tables = (
      await db.query(
        "select tablename,rowsecurity from pg_tables where schemaname='public' and tablename like 'billing_%'",
      )
    ).rows;
    assert.ok(tables.length >= 10);
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      for (const t of tables) {
        assert.ok(t.rowsecurity);
        await assert.rejects(db.query('select * from ' + t.tablename), /permission denied/);
      }
      for (const fn of ["billing_post('{}')", "billing_state('2026-01')", "billing_quote('2026-01')"])
        await assert.rejects(db.query('select ' + fn), /permission denied/);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    await assert.rejects(db.query('delete from billing_allocations'), /permission denied/);
    const handler = createBillingHandler({
      client: () => client,
      adminKey: () => 'synthetic',
      allowedOrigins: [],
    });
    const jan = '2026-01',
      feb = '2026-02';
    let s;
    const call = (action, p = {}) =>
      handler(request({ month: s?.month || jan, version: s?.version, action, ...p }));
    async function save(action, p = {}) {
      const response = await call(action, p);
      const result = await response.json();
      assert.equal(response.status, 200, action + ' ' + result.error);
      s = result;
    }
    const upload = async (csv, source = 'PayPal', map = mapping, covered = false) => {
      const data = { csv, source, mapping: map, account: 'studio', covered };
      const preview = await (await call('preview', data)).json();
      assert.ok(preview.digest, preview.error);
      await save('import', { ...data, digest: preview.digest, rows: [] });
      return preview;
    };
    await save('state');
    assert.equal(s.students.length, 4);
    assert.equal(report(s).complete, false);
    const lookup = contactIndex(s);
    assert.equal(lookup({ payer: ' test   PARENT ' }).length, 2);
    assert.equal(lookup({ identifier: '(425) 555-0101' }).length, 2);
    assert.equal(lookup({ identifier: 'declined@example.test' }).length, 0);
    assert.equal(lookup({ identifier: 'pending@example.test' }).length, 0);
    assert.deepEqual(lookup({ identifier: 'APPROVED@Example.test' }), [{ student: a, reasons: ['email'] }]);
    assert.deepEqual(lookup({ payer: 'One' }), []);
    const cell = (student, index) =>
      studentYear(s, report(s), '2026').find((row) => row.student.id === student).cells[index];
    await save('profile', { student: a, household: 'Family', enabled: false, starts: '', holds: ['2026-05'] });
    assert.equal(s.quote.length, 0);
    assert.equal(cell(a, 0).status, 'Unknown');
    assert.equal(cell(a, 4).status, 'Review');
    assert.equal(
      (await call('profile', { student: a, household: 'Family', enabled: true, starts: '' })).status,
      400,
    );
    const setup = {
      household: 'Family',
      enabled: true,
      starts: jan,
      pauses: ['2026-03'],
      effective: jan,
      rate: 12500,
      discount: 0,
    };
    assert.equal((await call('profile', { ...setup, student: g })).status, 400);
    for (const student of [a, b]) await save('profile', { ...setup, student });
    await save('profile', {
      ...setup,
      student: a,
      effective: feb,
      rate: 15000,
      discount: 2500,
      holds: ['2026-05'],
    });
    await save('state', { month: '2026-05' });
    assert.equal(report(s).holds.length, 1);
    assert.ok(!s.quote.some((x) => x.student === a));
    assert.equal(cell(a, 2).status, 'Paused');
    await save('state', { month: jan });
    await save('generate', { quote: s.quote, due_on: '2026-01-12' });
    await save('generate', { quote: s.quote });
    assert.equal(s.charges.length, 2);
    assert.equal(s.charges[0].due_on, '2026-01-12');
    await save('state', { month: '2026-03' });
    assert.equal(s.quote.length, 0);
    await save('state', { month: '2025-12' });
    assert.equal(s.quote.length, 0);
    await save('state', { month: feb });
    assert.equal(s.quote.find((x) => x.student === a).rate, 15000);
    await save('generate', { quote: s.quote });
    const charge = (student, month = jan) => s.charges.find((c) => c.student === student && c.month === month).id;
    const line = (receipt, student, cents, month) => ({ receipt, charge: charge(student, month), cents });
    await upload(header + payment.replace('Completed', 'Pending'));
    const first = s.receipts[0].id;
    assert.equal((await call('allocate', { items: [line(first, a, 1)] })).status, 400);
    const preview = await upload(header + payment, 'PayPal', mapping, true);
    assert.equal(preview.rows[0].decision, 'update');
    assert.equal(s.receipts.length, 1);
    assert.equal(s.receipts[0].id, first);
    assert.equal(
      (
        await call('import', {
          csv: header + payment,
          source: 'PayPal',
          mapping,
          account: 'studio',
          digest: preview.digest,
        })
      ).status,
      409,
    );
    await upload(header + payment + '\n' + payment.replace('p1', 'p2').replace('Payment', 'Withdrawal'));
    assert.equal(s.receipts.length, 2);
    assert.equal(report(s).net, 12100);
    assert.equal(
      (await call('allocate', { items: [line(s.receipts.find((r) => r.kind === 'transfer').id, a, 1)] })).status,
      400,
    );
    await save('match', { receipt: first, household: 'Family', remember: true });
    assert.deepEqual(
      matches(
        s,
        s.receipts.find((r) => r.id === first),
      ),
      ['Family'],
    );
    assert.equal(report(s).credit, 12500);
    const results = await Promise.all([
      call('allocate', { items: [line(first, a, 10000)] }),
      call('allocate', { items: [line(first, a, 10000)] }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    await save('state', { month: jan });
    assert.equal(report(s).students.find((x) => x.id === a).remaining, 2500);
    assert.equal(cell(a, 0).status, 'Partial');
    assert.equal(cell(a, 0).paid, 10000);
    assert.equal(cell(a, 1).received, 10000);
    assert.equal((await call('allocate', { items: [line(first, b, 1000), line(first, b, 2000)] })).status, 400);
    await save('state');
    assert.equal(s.allocations.length, 1);
    await save('manual', {
      account: 'Check',
      received: '2026-01-12',
      payer: 'Two',
      gross: 25000,
      fee: 0,
      household: 'Family',
    });
    const second = s.receipts.find((x) => x.source === 'Manual').id;
    await save('allocate', {
      items: [line(second, a, 2500), line(second, b, 12500), line(second, b, 10000, feb)],
    });
    assert.equal(report(s).outstanding, 0);
    assert.equal(report(s).gross, 25000);
    assert.equal((await call('allocate', { items: [line(first, b, 1)] })).status, 400);
    await save('none', { source: 'Zelle', account: 'studio' });
    const twins = await upload(zelle + '\n01/04/2026,Zelle Test,125', 'Zelle', bank);
    assert.equal(report(s).accounts.find((x) => x.source === 'Zelle').activity, 'missing');
    await save('cover', { source: 'Zelle', account: 'studio' });
    assert.deepEqual(
      twins.rows.map((x) => x.kind),
      ['payment', 'duplicate'],
    );
    assert.equal((await call('finalize', { reason: 'checked' })).status, 400);
    await save('classify', {
      receipt: s.receipts.find((x) => x.kind === 'duplicate').id,
      kind: 'payment',
      reason: 'Verified separate reference',
    });
    for (const r of s.receipts.filter((x) => x.source === 'Zelle'))
      await save('match', { receipt: r.id, household: 'Family' });
    for (const source of ['Venmo', 'PayPal']) await save('none', { source, account: 'studio' });
    assert.equal(report(s).complete, true);
    assert.equal(report(s).credit, 25000);
    await save('finalize', { reason: 'Reviewed' });
    assert.equal(
      (await call('manual', { account: 'Cash', payer: 'Parent', received: '2026-01-03', gross: 12500 })).status,
      400,
    );
    await save('state', { month: feb });
    await upload(header + payment.replace('Payment', 'Refund').replace('125,-4,121,p1,,', '-125,0,-125,r1,p1,'));
    const refund = s.receipts.find((r) => r.kind === 'refund').id;
    assert.equal((await call('refund', { receipt: refund, original: first })).status, 400);
    await save('reopen', { month: jan, reason: 'Chargeback' });
    await save('refund', { receipt: refund, original: first });
    assert.equal(report(s).outstanding, 10000);
    assert.equal(report(s).gross, 50000);
    await save('state', { month: feb });
    assert.equal(report(s).refunds, 12500);
    assert.equal(cell(a, 1).received, 0);
    assert.equal(report(s).net, -400);
    const history = await (await call('export', { mode: 'student', student: a })).text();
    assert.match(history, /Refund or reversal/);
    assert.doesNotMatch(history, /"Two","2026-/);
    await save('profile', { ...setup, student: b, ends: feb });
    await save('profile', { ...setup, student: a, effective: '2026-04', discount: 12500 });
    await save('state', { month: '2026-04' });
    assert.equal(s.quote.length, 1);
    await save('generate', { quote: s.quote });
    assert.equal(report(s).students.find((x) => x.id === a).statusLabel, 'Waived');
    assert.equal(s.charges.find((x) => x.student === a && x.month === jan).discount, 0);
    assert.equal(
      (await call('charge', { student: a, category: 'opening', as_of: '2026-01-01', rate: 2500 })).status,
      400,
    );
    await save('charge', { student: a, category: 'opening', as_of: '2026-04-01', rate: 2500 });
    assert.equal(report(s).expected, 0);
    await save('manual', { account: 'Cash', payer: 'Parent', received: '2026-04-01', gross: 2500 });
    assert.equal(report(s).net, null);
    assert.equal(report(s).unassigned, 2500);
    const unassigned = s.receipts.find((r) => r.account === 'Cash').id;
    const opening = s.charges.find((c) => c.category === 'opening').id;
    const allocation = { receipt: unassigned, charge: opening, cents: 2500 };
    await save('allocate', { items: [allocation] });
    await save('allocate', { items: [{ ...allocation, cents: -2500 }], reason: 'Mistaken allocation' });
    assert.equal(report(s).unassigned, 2500);
    await upload(
      'Date,Type,Status,Name,Sender Email,Sender Phone,Amount,Currency,Transaction ID\n2026-04-05,Payment,Completed,Other,approved@example.test,,25,USD,h1\n2026-04-06,Payment,Completed,Other,,425-555-0101,25,USD,h2\n2026-04-07,Payment,Completed,Prior contact,,,25,USD,h3',
    );
    const candidates = proposedRecipients(s);
    assert.equal(candidates.length, 1);
    const { receipt, recipient, household } = candidates[0];
    assert.equal(recipient, a);
    assert.equal(household, 'Family');
    assert.equal((await call('match_many', { items: [{ receipt, recipient: b, household }] })).status, 409);
    await save('match_many', { items: [{ receipt, recipient, household }] });
    assert.equal(cell(a, 3).received, 2500);
    assert.equal(cell(b, 3).received, 0);
    assert.equal(cell(a, 3).paid, 0);
    assert.equal(report(s).credit, 2500);
    await save('allocate', { items: [{ receipt, charge: opening, cents: 1000 }] });
    assert.equal(cell(a, 3).received, 2500);
    assert.equal(report(s).credit, 1500);
    await db.exec('reset role');
    assert.deepEqual((await db.query("select recital_agenda('2026') agenda")).rows[0].agenda, before);
    assert.ok(!JSON.stringify((await db.query('select student_detail($1) student', [a])).rows).includes('Family'));
    await db.query("update students set status='inactive' where id=$1", [a]);
    await save('state', { month: '2026-05' });
    assert.equal(s.quote.length, 0);
    assert.ok(s.charges.some((c) => c.student === a));
    assert.ok(
      (
        await db.query(
          "select * from billing_audit where action='import' and previous->>'status'='pending' and current_value->>'status'='completed'",
        )
      ).rows.length,
    );
    assert.equal(
      (await db.query("select count(*)::int n from billing_audit where entity='billing_periods'")).rows[0].n,
      2,
    );
  } finally {
    await db.close();
  }
});

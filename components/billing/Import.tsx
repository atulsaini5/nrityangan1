import { useState } from 'react';
import { fields, previewTotals, dollars, sources, type Mapping, type Preview } from '../../lib/billing';
import { useLedger } from './Workspace';

export default function Import() {
  const { s, save, preview, error, dirty } = useLedger();
  const [source, setSource] = useState<string>('PayPal'),
    [account, setAccount] = useState(''),
    [csv, setCsv] = useState('');
  const [parsed, setParsed] = useState<Preview>(),
    [reading, setReading] = useState(false);
  const [map, setMap] = useState<Mapping>({
    columns: {},
    order: 'ISO',
    zone: '',
    usd: false,
    posted: false,
    feeSigned: true,
  });
  const [covered, cover] = useState(false);
  const template = s.batches.find((b) => b.source === source && b.account === account.trim().toLowerCase());
  const payload = { csv, source, account, mapping: map };
  const change = (patch: Partial<Mapping>) => setMap({ ...map, ...patch });
  return (
    <section>
      <h2>Import activity for {s.month}</h2>
      <div
        onChange={() => {
          dirty();
          setParsed(undefined);
          cover(false);
        }}
        className="space-y-3"
      >
        <div className="fields">
          <label>
            Source
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {sources.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Account label
            <input
              list="accounts"
              placeholder="Use the same label each month"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            />
          </label>
          <datalist id="accounts">
            {Array.from(
              new Set([...s.batches, ...s.coverage].filter((b) => b.source === source).map((b) => b.account)),
            ).map((v) => (
              <option key={v}>{v}</option>
            ))}
          </datalist>
          <label>
            UTF-8 CSV · up to 1 MiB
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={reading}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                setCsv('');
                if (!file) return;
                if (file.size > 1048576) return error('Split uploads into files of 1 MiB or less.');
                setReading(true);
                try {
                  setCsv(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
                } catch {
                  error('Cannot read this UTF-8 file.');
                } finally {
                  setReading(false);
                }
              }}
            />
          </label>
        </div>
        {template && (
          <button
            onClick={() => {
              setMap(template.mapping);
              setParsed(undefined);
              dirty();
            }}
          >
            Load saved {source} mapping for {template.account}
          </button>
        )}
        <details>
          <summary>Map column names · optional overrides</summary>
          <p>Enter exact header names for custom exports. Successful imports save these settings per account.</p>
          <div className="fields">
            {fields.map((f) => (
              <label key={f}>
                {f}
                <input
                  placeholder="Automatic"
                  value={map.columns[f] || ''}
                  onChange={(e) => change({ columns: { ...map.columns, [f]: e.target.value } })}
                />
              </label>
            ))}
          </div>
        </details>
        <div className="fields">
          <label>
            Date interpretation
            <select value={map.order} onChange={(e) => change({ order: e.target.value as Mapping['order'] })}>
              <option value="ISO">Year first only</option>
              <option value="MDY">Month / day / year</option>
              <option value="DMY">Day / month / year</option>
            </select>
          </label>
          <label>
            Missing time zone · confirm source
            <input
              list="billing-zones"
              placeholder="Zone or UTC offset"
              value={map.zone}
              onChange={(e) => change({ zone: e.target.value.trim() })}
            />
            <datalist id="billing-zones">
              <option value="UTC" />
              <option value="America/Los_Angeles" />
              <option value="America/New_York" />
            </datalist>
          </label>
        </div>
        <label>
          <input type="checkbox" checked={map.usd} onChange={(e) => change({ usd: e.target.checked })} /> I
          verified missing currency values are USD
        </label>
        <label>
          <input type="checkbox" checked={map.posted} onChange={(e) => change({ posted: e.target.checked })} /> I
          verified rows without status are posted
        </label>
        <label>
          <input
            type="checkbox"
            checked={map.feeSigned}
            onChange={(e) => change({ feeSigned: e.target.checked })}
          />{' '}
          Fee deductions are negative in this export
        </label>
      </div>
      <div className="bar">
        <button
          className="primary"
          disabled={reading || !csv || !account.trim()}
          onClick={() => preview(payload, setParsed)}
        >
          Preview CSV
        </button>
        <button
          disabled={!account.trim() || !!csv}
          onClick={() => {
            if (window.confirm('Confirm no activity for ' + source + ' ' + account + ' in ' + s.month + '?'))
              save('none', { source, account });
          }}
        >
          Confirm no activity
        </button>
      </div>
      {parsed && (
        <>
          <h3>
            {parsed.repeated ? 'Already imported' : parsed.rows.length + ' rows'} · {map.order} · Times converted
            to Pacific
          </h3>
          <p>Headers · {parsed.headers.join(' / ')}</p>
          {source === 'Zelle' && parsed.headers.some((h) => h.trim().toLowerCase() === 'effective date') && (
            <p>
              Check direction before confirming. In bank payment history, even money sent may show a positive
              amount. Compare the From and To columns with the classification.
            </p>
          )}
          {previewTotals(parsed.rows).map(([k, v]) => (
            <p key={k}>
              {k} · {v.count} rows · {k.endsWith('· USD') ? dollars(v.amount) : v.amount + ' minor units'}
              {v.unknown ? ' + ' + v.unknown + ' unknown' : ''}
            </p>
          ))}
          <div className="max-h-96 overflow-auto">
            {parsed.rows.map((row) => (
              <div key={row.line} className="entry">
                <strong>
                  Row {row.line} · {row.decision} · {row.kind} · {row.status}
                </strong>
                <p>
                  {row.original} {row.zone} → {row.received || 'Check date'} · {row.payer}{' '}
                  {[...new Set([row.identifier, row.email, row.phone].filter(Boolean))].join(' · ')} · {row.memo}
                </p>
                <p>
                  {row.currency} ·{' '}
                  {row.currency === 'USD' ? (
                    <>
                      Gross {dollars(row.gross)} · Fee {dollars(row.fee)} · Net {dollars(row.net)}
                    </>
                  ) : (
                    'Verify currency'
                  )}{' '}
                  · {row.reason}
                </p>
                <details>
                  <summary>Original row</summary>
                  {row.raw.join(' | ')}
                </details>
              </div>
            ))}
          </div>
          <p>Invalid and uncertain rows remain in review. No allocations are made during import.</p>
          <label>
            <input type="checkbox" checked={covered} onChange={(e) => cover(e.target.checked)} /> These exports
            cover the entire month of {s.month} for this account
          </label>
          <button
            className="primary"
            disabled={parsed.repeated || parsed.rows.every((x) => x.kind === 'invalid')}
            onClick={() => save('import', { ...payload, digest: parsed.digest, covered })}
          >
            Confirm import
          </button>
          {parsed.rows.every((x) => x.kind === 'invalid') && (
            <p>Correct the mapping or source file and preview again.</p>
          )}
        </>
      )}
    </section>
  );
}

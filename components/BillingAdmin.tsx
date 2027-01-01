import { useEffect, useRef, useState } from 'react';
import { report, type State } from '../lib/billing';
import { pacificDate } from '../lib/householdBilling';
import { Context, type Workspace, type Payload } from './billing/Workspace';
import HouseholdYear from './billing/HouseholdYear';
import './billing/billing.css';

const endpoint = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '') + '/functions/v1/billing';
export default function BillingAdmin({ accessCode, active, openPayers }: {
  accessCode: string; active: boolean; openPayers?: { student: string };
}) {
  const [s, setState] = useState<State>();
  const [month, setMonth] = useState(() => pacificDate().slice(0, 7));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const inFlight = useRef(false);
  const discard = () => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return false;
    setDirty(false); setError(''); return true;
  };
  async function request(action: string, p: Payload = {}, done?: (value: any) => void): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(endpoint, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': accessCode },
        body: JSON.stringify({ ...p, month: p.month || month, action, version: s?.version }) });
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || 'Billing unavailable. Refresh before retrying.');
      if (action === 'export') {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a'); link.href = url;
        link.download = 'household-receipts-' + month.slice(0, 4) + '.csv'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if (done) done(await response.json());
      else {
        const data = await response.json(); setState(data); setMonth(data.month); setDirty(false);
        if (action !== 'state') setNotice('Saved. Receipt totals updated.');
      }
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { inFlight.current = false; setBusy(false); }
  }
  useEffect(() => { if (active && !dirty) void request('state'); }, [active]);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const context: Workspace | null = s ? { s, r: report(s), save: request, discard, dirty: () => setDirty(true), error: setError, message: error || notice,
    download: mode => { void request('export', { mode }); }, preview: (p, done) => request('preview', p, done) } : null;
  return <fieldset className="billing" disabled={busy} aria-busy={busy}>
    {(busy || error || notice) && <div role={error ? 'alert' : 'status'} className="rounded-xl border bg-white p-3">{busy ? 'Working…' : error || notice}</div>}
    {context && <Context.Provider value={context}><HouseholdYear openStudent={openPayers} changeMonth={m => { if (discard()) void request('state', { month: m }); }} /></Context.Provider>}
    {!s && !busy && <button onClick={() => request('state')}>Load Billing Year</button>}
  </fieldset>;
}

import { useState } from 'react';
import { dollars, contactIndex, matches, type Preview } from '../../lib/billing';
import { householdOf, payerKey } from '../../lib/householdBilling';
import PaymentTarget, { targetFields } from './PaymentTarget';
import { useLedger } from './Workspace';
import { configure, FileCard } from './Import';

type File = ReturnType<typeof configure>;
type Choice = { line: number; household: string; recipient?:string; classification: string; remember: boolean };
export default function HouseholdImport({ done }: { done: () => void }) {
  const { s, preview, save, error, dirty } = useLedger();
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [reading, setReading] = useState(false);
  const change = (next: File[]) => { setFiles(next); setPreviews([]); setChoices({}); dirty(); };
  const loadPreview = async () => {
    setReading(true);
    const results: Preview[] = [];
    // The endpoint re-parses and validates every file again on confirmation.
    for (const f of files) {
      let parsed: Preview | undefined;
      const ok = await preview(f, value => { parsed = value; });
      if (!ok || !parsed) { setReading(false); return; }
      const p: Preview = parsed;
      if (p.repeated) { error(f.filename + ' is already imported.'); setReading(false); return; }
      results.push(p);
    }
    const suggested: Record<string, Choice> = {};
    results.forEach((p, i) => p.rows.forEach(row => {
      const receipt = { ...row, source: files[i].source, account: files[i].account.trim().toLowerCase(), id:'preview', batch:null, household:null, recipient:null, linked:null };
      const remembered = s.householdPayers?.find(x => JSON.stringify(JSON.parse(x.identity)) === payerKey(receipt));
      if (remembered && row.kind === 'payment' && row.status === 'completed' && row.decision !== 'skip')
        suggested[i + ':' + row.line] = { line: row.line, household: remembered.household, classification: 'confirmed', remember: false };
      else {
        const homes = [...new Set([...matches(s,receipt), ...contactIndex(s)(receipt).map(c => householdOf(s,c.student))].filter((h): h is string => !!h))];
        if (homes.length === 1 && row.kind === 'payment' && row.status === 'completed' && row.decision !== 'skip')
          suggested[i + ':' + row.line] = {line:row.line,household:homes[0],classification:'review',remember:false};
        else { const candidates=contactIndex(s)(receipt).filter(c=>!householdOf(s,c.student)); if(candidates.length===1&&row.kind==='payment'&&row.status==='completed'&&row.decision!=='skip') suggested[i+':'+row.line]={line:row.line,household:'',recipient:candidates[0].student,classification:'review',remember:false}; }
      }
    }));
    setChoices(suggested); setPreviews(results); setReading(false);
  };
  const totals = previews.flatMap((p, i) => p.rows.filter(r => r.decision !== 'skip').map(r => ({ r, c: choices[i + ':' + r.line] })));
  return <div className="space-y-4">
    <p>Upload → Preview → Confirm. Match each payment line to an individual student or a shared household.</p>
    {!previews.length ? <>
      <label>Upload Zelle, Venmo or PayPal CSV files<input type="file" accept=".csv,text/csv" multiple disabled={reading} onChange={async e => {
        const selected = Array.from(e.target.files || []);
        if (selected.length + files.length > 12 || selected.some(f => f.size > 1048576)) { error('Choose up to 12 files of 1 MiB or less.'); return; }
        try { change([...files, ...await Promise.all(selected.map(async f => configure(s, await f.text(), f.name)))]); }
        catch (e) { error((e as Error).message); }
      }} /></label>
      {files.map((file, i) => <FileCard key={i} file={file} change={f => change(files.map((x, j) => i === j ? f : x))} remove={() => change(files.filter((_, j) => j !== i))} />)}
      <button className="primary" disabled={!files.length || reading || files.some(f => !f.source || !f.account)} onClick={loadPreview}>{reading ? 'Reading statements…' : 'Preview'}</button>
    </> : <>
      <p>Matched payments: <strong>{dollars(totals.filter(x => x.c?.classification === 'confirmed').reduce((n, x) => n + x.r.gross!, 0))}</strong> · Incoming awaiting review: <strong>{dollars(totals.filter(x => (!x.c || x.c.classification === 'review') && !['transfer','excluded'].includes(x.r.kind) && (x.r.gross || 0) > 0).reduce((n, x) => n + x.r.gross!, 0))}</strong></p>
      {previews.map((p, i) => <div key={i}><h3>{files[i].filename}</h3>
        {p.rows.map(row => {
          const key = i + ':' + row.line;
          const c = choices[key] || { line: row.line, household: '', classification: 'review', remember: false };
          const update = (patch: Partial<Choice>) => { dirty(); setChoices({ ...choices, [key]: { ...c, ...patch } }); };
          return <div className="entry" key={row.line}>
            <p>{row.received || 'Date needs review'} · {dollars(row.gross)} · {row.payer} · {row.memo}</p>
            {row.decision === 'skip' ? <p>Already recorded — skipped</p> : <>
              <p>{row.kind} · {row.status} · {row.reason}</p>
              {c.household && c.classification === 'review' && <p>Match suggested from saved contacts. Confirm after review.</p>}
              <div className="fields"><label>Classification<select value={c.classification} onChange={e => update({ classification: e.target.value, remember:e.target.value === 'confirmed' && c.remember })}>
                <option value="review">Needs review</option>
                {row.kind === 'payment' && row.status === 'completed' && <option value="confirmed">Payment received</option>}
                <option value="not_tuition">Not tuition</option><option value="ignored">Ignore</option>
              </select></label>
              <PaymentTarget s={s} value={c.household?'household:'+c.household:c.recipient?'student:'+c.recipient:''} change={value=>{const match=targetFields(value);update({household:match.household||'',recipient:match.recipient||'',remember:false});}} /></div>
              {c.classification === 'confirmed' && c.household && <label><input type="checkbox" checked={c.remember} onChange={e => update({ remember: e.target.checked })} /> Remember this payer for this household</label>}
            </>}
          </div>;
        })}
      </div>)}
      <div className="bar"><button onClick={() => setPreviews([])}>Back to upload</button>
      <button className="primary" disabled={totals.some(x => x.c?.classification === 'confirmed' && !x.c.household && !x.c.recipient)} onClick={async () => {
        const ok = await save('control_import', { files: files.map((f, i) => ({ ...f, digest: previews[i].digest,
          choices: Object.entries(choices).filter(([key]) => key.startsWith(i + ':')).map(([, c]) => c) })) });
        if (ok) done();
      }}>Confirm import</button></div>
    </>}
  </div>;
}

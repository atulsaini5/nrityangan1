import { createContext, useContext, type FormEvent } from 'react';
import { report, type State, type Preview, type Receipt, type Charge, dollars } from '../../lib/billing';
export type Payload = Record<string, unknown>;
export type Workspace = {
  s: State;
  r: ReturnType<typeof report>;
  save: (action: string, p: Payload) => Promise<boolean>;
  preview: (p: Payload, done: (v: Preview) => void) => Promise<boolean>;
  download: (mode: string, student?: string) => void;
  error: (message: string) => void;
  discard: () => boolean;
  dirty: () => void;
  message?: string;
};
export const Context = createContext<Workspace | null>(null);
export const useLedger = () => useContext(Context)!;
export const lines = (v: string) =>
  v
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
export const name = (s: State, id: string) => {
  const student = s.students.find((x) => x.id === id);
  if (!student) return 'Former student';
  const same = s.students.filter((x) => x.name === student.name);
  return same.length === 1
    ? student.name
    : student.name + ' · ' + (student.level || 'Student') + ' #' + (same.indexOf(student) + 1);
};
export const chargeName = (s: State, c: Charge) =>
  [name(s, c.student), c.month, c.category, c.notes].filter(Boolean).join(' · ');
export const receiptName = (p: Receipt) =>
  [p.received, p.payer || p.identifier || p.email || p.phone, p.source, p.account, dollars(p.gross), p.memo]
    .filter(Boolean)
    .join(' · ');
export function useForm() {
  const { save, error, dirty } = useLedger();
  return (action: string, build: (fields: Record<string, string>) => Payload, confirm?: string) => ({
    onChange: dirty,
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      try {
        const p = build(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
        if (!confirm || window.confirm(confirm)) save(action, p);
      } catch (e) {
        error((e as Error).message);
      }
    },
  });
}
export function Household({ value, required = false }: { value?: string; required?: boolean }) {
  const { s } = useLedger();
  return (
    <label>
      Household
      <select name="household" defaultValue={value || ''} required={required}>
        <option value="">Unassigned</option>
        {s.households.map((h) => (
          <option key={h.household}>{h.household}</option>
        ))}
      </select>
    </label>
  );
}
export function Allocations({ receipt, student }: { receipt?: string; student?: string }) {
  const { s } = useLedger();
  const items = s.allocations.flatMap((a) => {
    const c = s.charges.find((c) => c.id === a.charge)!;
    const p = s.receipts.find((r) => r.id === a.receipt)!;
    return (student && c.student !== student) || (receipt && a.receipt !== receipt)
      ? []
      : [
          <li key={a.id}>
            {chargeName(s, c)} · {dollars(a.cents)} {a.reason}{' '}
            {student && (
              <>
                {' '}
                · Received {p.received} via {p.source} from {p.payer}
              </>
            )}
          </li>,
        ];
  });
  return items.length ? <ul>{items}</ul> : <p>No allocations yet.</p>;
}

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';

const EMPTY = { code: '', type: 'PERCENT', value: '', maxDiscount: '', minFare: '', validFrom: '', validTo: '', maxRedemptions: '', perUserLimit: '1' };
// Rupee inputs -> paise integers; blank stays null.
const paise = (v) => (v === '' ? null : Math.round(Number(v) * 100));
const intOrNull = (v) => (v === '' ? null : parseInt(v, 10));
// Backend schema is strict with optional (not nullable) fields: drop blanks instead of sending null.
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

export default function Promos() {
  const [items, setItems] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('admin', '/promos').then(setItems).catch((e) => setMsg({ err: e.message })), []);
  useEffect(() => { load(); }, [load]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('admin', '/promos', {
        method: 'POST',
        body: compact({
          code: form.code.trim().toUpperCase(),
          type: form.type,
          // PERCENT value is a whole percentage; FLAT value is paise.
          value: form.type === 'PERCENT' ? parseInt(form.value, 10) : paise(form.value),
          maxDiscountPaise: paise(form.maxDiscount),
          minFarePaise: paise(form.minFare) ?? 0,
          validFrom: form.validFrom ? new Date(form.validFrom).toISOString() : null,
          validTo: form.validTo ? new Date(form.validTo).toISOString() : null,
          maxRedemptions: intOrNull(form.maxRedemptions),
          perUserLimit: intOrNull(form.perUserLimit) ?? 1,
        }),
      });
      setForm(EMPTY);
      setMsg({ ok: 'Promo created' });
      await load();
    } catch (e2) {
      setMsg({ err: e2.message });
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(p) {
    if (!window.confirm(`Deactivate ${p.code}?`)) return;
    try {
      await api('admin', `/promos/${p.id}/deactivate`, { method: 'POST' });
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  const input = 'w-full rounded-lg border px-3 py-2';
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Promo codes</h1>

      <form onSubmit={create} className="grid gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm sm:grid-cols-3">
        <label>Code<input required maxLength={20} pattern="[A-Za-z0-9]{3,20}" value={form.code} onChange={set('code')} className={`${input} uppercase`} /></label>
        <label>Type
          <select value={form.type} onChange={set('type')} className={input}>
            <option value="PERCENT">Percent</option>
            <option value="FLAT">Flat (₹)</option>
          </select>
        </label>
        <label>{form.type === 'PERCENT' ? 'Percent off' : 'Amount off (₹)'}
          <input required type="number" min="1" max={form.type === 'PERCENT' ? 100 : undefined} step={form.type === 'PERCENT' ? 1 : 0.01} value={form.value} onChange={set('value')} className={input} />
        </label>
        <label>Max discount (₹)<input type="number" min="0" step="0.01" value={form.maxDiscount} onChange={set('maxDiscount')} placeholder="No cap" className={input} /></label>
        <label>Min fare (₹)<input type="number" min="0" step="0.01" value={form.minFare} onChange={set('minFare')} placeholder="0" className={input} /></label>
        <label>Per-user limit<input type="number" min="1" step="1" value={form.perUserLimit} onChange={set('perUserLimit')} className={input} /></label>
        <label>Valid from<input type="datetime-local" value={form.validFrom} onChange={set('validFrom')} className={input} /></label>
        <label>Valid to<input type="datetime-local" value={form.validTo} onChange={set('validTo')} className={input} /></label>
        <label>Max redemptions<input type="number" min="1" step="1" value={form.maxRedemptions} onChange={set('maxRedemptions')} placeholder="Unlimited" className={input} /></label>
        <div className="sm:col-span-3">
          <button disabled={busy || !form.code.trim() || !form.value} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">Create promo</button>
        </div>
        {msg && <p role="status" className={`rounded-lg p-3 text-sm sm:col-span-3 ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>}
      </form>

      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr><th className="p-3">Code</th><th className="p-3">Discount</th><th className="p-3">Min fare</th><th className="p-3">Validity</th><th className="p-3">Used</th><th className="p-3">Status</th><th className="p-3" /></tr>
          </thead>
          <tbody className="divide-y">
            {!items && <tr><td colSpan={7} className="p-3 text-slate-500">Loading…</td></tr>}
            {items?.length === 0 && <tr><td colSpan={7} className="p-3 text-slate-500">No promos yet</td></tr>}
            {items?.map((p) => (
              <tr key={p.id}>
                <td className="p-3 font-mono">{p.code}</td>
                <td className="p-3">{p.type === 'PERCENT' ? `${p.value}%` : rupees(p.value)}{p.maxDiscountPaise ? ` (max ${rupees(p.maxDiscountPaise)})` : ''}</td>
                <td className="p-3">{p.minFarePaise ? rupees(p.minFarePaise) : '—'}</td>
                <td className="p-3 text-xs">{p.validFrom ? new Date(p.validFrom).toLocaleDateString('en-IN') : '—'} → {p.validTo ? new Date(p.validTo).toLocaleDateString('en-IN') : 'no end'}</td>
                <td className="p-3">{p.redemptions ?? 0}{p.maxRedemptions ? ` / ${p.maxRedemptions}` : ''} <span className="text-xs text-slate-500">({p.perUserLimit}/user)</span></td>
                <td className="p-3">{p.active ? <span className="text-emerald-700">active</span> : <span className="text-slate-500">inactive</span>}</td>
                <td className="p-3">{p.active && <button onClick={() => deactivate(p)} className="rounded-lg border border-red-300 px-3 py-1 text-red-700">Deactivate</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

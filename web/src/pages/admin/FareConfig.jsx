import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { dt, Msg } from '../../lib/format';

const FIELDS = [
  ['baseFarePaise', 'Base fare (₹)', 0, 1000],
  ['perKmPaise', 'Per km (₹)', 1, 100],
  ['perMinPaise', 'Per minute (₹)', 0, 10],
  ['minFarePaise', 'Minimum fare (₹)', 10, 1000],
  ['cancellationFeePaise', 'Cancellation fee (₹)', 0, 200],
];

// Editable fixed rates. There is deliberately no surge/peak control anywhere.
export default function FareConfig() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = await api('admin', '/fare-config');
    setData(d);
    if (d.active) {
      const f = {};
      for (const [k] of FIELDS) f[k] = (d.active[k] / 100).toString();
      f.freeCancelWindowSec = String(d.active.freeCancelWindowSec);
      setForm(f);
    }
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  async function save(e) {
    e.preventDefault();
    const body = {};
    for (const [k] of FIELDS) body[k] = Math.round(Number(form[k]) * 100);
    body.freeCancelWindowSec = Math.round(Number(form.freeCancelWindowSec));
    const sample = Math.max(body.minFarePaise, body.baseFarePaise + body.perKmPaise * 5 + body.perMinPaise * 15);
    if (!window.confirm(`Publish new fares? Example 5 km / 15 min trip: ${rupees(Math.round(sample / 100) * 100)}. Applies to new estimates immediately.`)) return;
    setBusy(true);
    setMsg(null);
    try {
      await api('admin', '/fare-config', { method: 'POST', body });
      setMsg({ ok: 'New fare version is live' });
      await load();
    } catch (e2) {
      setMsg({ err: e2.details?.map((d) => `${d.path}: ${d.message}`).join('; ') || e2.message });
    } finally {
      setBusy(false);
    }
  }

  if (!data || !form) return <p className="p-8 text-slate-500">{msg?.err || 'Loading…'}</p>;
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-xl font-semibold">Fare configuration</h1>
      <p className="rounded-lg bg-brand-50 p-3 text-sm text-brand-700">
        fare = max(minimum, base + per&nbsp;km × distance + per&nbsp;min × duration). Fixed rates only: no surge or peak pricing exists in the system.
        Rides keep the version they were booked with.
      </p>
      <form onSubmit={save} className="grid gap-3 rounded-2xl bg-white p-5 shadow-sm sm:grid-cols-2">
        {FIELDS.map(([k, label, min, max]) => (
          <label key={k} className="text-sm font-medium">{label}
            <input type="number" required step="0.01" min={min} max={max} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
          </label>
        ))}
        <label className="text-sm font-medium">Free cancellation window (seconds)
          <input type="number" required step="1" min="0" max="900" value={form.freeCancelWindowSec} onChange={(e) => setForm({ ...form, freeCancelWindowSec: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
        </label>
        <div className="sm:col-span-2">
          <button disabled={busy} className="rounded-lg bg-brand-600 px-4 py-2 font-medium text-white disabled:opacity-50">{busy ? 'Publishing…' : 'Publish new version'}</button>
        </div>
      </form>
      <Msg msg={msg} />
      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold">Version history</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500"><tr><th className="py-2">Version</th><th>Base</th><th>/km</th><th>/min</th><th>Min</th><th>Cancel fee</th><th>Created</th></tr></thead>
            <tbody className="divide-y">
              {data.history.map((c) => (
                <tr key={c.id} className={c.isActive ? 'font-medium' : 'text-slate-500'}>
                  <td className="py-2">v{c.id} {c.isActive && <span className="ml-1 rounded bg-emerald-100 px-1.5 text-xs text-emerald-800">active</span>}</td>
                  <td>{rupees(c.baseFarePaise)}</td><td>{rupees(c.perKmPaise)}</td><td>{rupees(c.perMinPaise)}</td>
                  <td>{rupees(c.minFarePaise)}</td><td>{rupees(c.cancellationFeePaise)}</td><td className="whitespace-nowrap">{dt(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { Msg, titleCase } from '../../lib/format';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

const Stat = ({ label, value, hint }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm">
    <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-1 text-2xl font-bold">{value}</p>
    {hint && <p className="text-xs text-slate-500">{hint}</p>}
  </div>
);

const Card = ({ title, children }) => (
  <section className="rounded-2xl bg-white p-4 shadow-sm">
    <h2 className="mb-3 font-semibold">{title}</h2>
    {children}
  </section>
);

// Stacked bars per day: completed (green) + cancelled (grey) + other (blue) = total rides.
function RidesChart({ daily }) {
  const max = Math.max(1, ...daily.map((d) => d.rides));
  return (
    <div>
      <div className="flex h-48 items-end gap-px" role="img" aria-label="Daily rides bar chart">
        {daily.map((d) => {
          const other = Math.max(0, d.rides - d.completed - d.cancelled);
          return (
            <div key={d.date} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${d.date}: ${d.rides} rides, ${d.completed} completed, ${d.cancelled} cancelled`}>
              <div className="bg-sky-400" style={{ height: `${(other / max) * 100}%` }} />
              <div className="bg-slate-300" style={{ height: `${(d.cancelled / max) * 100}%` }} />
              <div className="bg-emerald-500" style={{ height: `${(d.completed / max) * 100}%` }} />
            </div>
          );
        })}
      </div>
      <AxisLabels daily={daily} />
      <div className="mt-2 flex gap-4 text-xs text-slate-600">
        <span><span className="mr-1 inline-block h-2 w-2 bg-emerald-500" />Completed</span>
        <span><span className="mr-1 inline-block h-2 w-2 bg-slate-300" />Cancelled</span>
        <span><span className="mr-1 inline-block h-2 w-2 bg-sky-400" />Other</span>
        <span className="ml-auto">max {max}/day</span>
      </div>
    </div>
  );
}

function RevenueChart({ daily }) {
  const W = 600;
  const H = 180;
  const max = Math.max(1, ...daily.map((d) => d.revenuePaise));
  const x = (i) => (daily.length <= 1 ? W / 2 : (i / (daily.length - 1)) * W);
  const y = (v) => H - (v / max) * (H - 10);
  const line = daily.map((d, i) => `${x(i)},${y(d.revenuePaise)}`).join(' ');
  const disc = daily.map((d, i) => `${x(i)},${y(d.discountPaise || 0)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-48 w-full" role="img" aria-label="Daily revenue line chart">
        {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} stroke="#e2e8f0" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        {daily.length > 0 && <polygon points={`0,${H} ${line} ${x(daily.length - 1)},${H}`} fill="#10b98122" />}
        <polyline points={disc} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        <polyline points={line} fill="none" stroke="#059669" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {daily.map((d, i) => <circle key={d.date} cx={x(i)} cy={y(d.revenuePaise)} r="6" fill="transparent"><title>{`${d.date}: ${rupees(d.revenuePaise)} revenue, ${rupees(d.discountPaise || 0)} discounts`}</title></circle>)}
      </svg>
      <AxisLabels daily={daily} />
      <div className="mt-2 flex gap-4 text-xs text-slate-600">
        <span><span className="mr-1 inline-block h-0.5 w-3 bg-emerald-600 align-middle" />Revenue</span>
        <span><span className="mr-1 inline-block h-0.5 w-3 bg-amber-500 align-middle" />Discounts</span>
        <span className="ml-auto">peak {rupees(max)}</span>
      </div>
    </div>
  );
}

const AxisLabels = ({ daily }) => daily.length > 0 && (
  <div className="mt-1 flex justify-between text-xs text-slate-500">
    <span>{daily[0].date}</span>
    {daily.length > 2 && <span>{daily[Math.floor(daily.length / 2)].date}</span>}
    <span>{daily[daily.length - 1].date}</span>
  </div>
);

function PaymentMix({ mix }) {
  const total = mix.reduce((s, m) => s + m.count, 0) || 1;
  return (
    <ul className="space-y-2 text-sm">
      {mix.length === 0 && <li className="text-slate-500">No payments in range</li>}
      {mix.map((m) => (
        <li key={m.method}>
          <div className="flex justify-between"><span>{titleCase(m.method)}</span><span>{m.count} ({Math.round((m.count / total) * 100)}%)</span></div>
          <div className="h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-brand-600" style={{ width: `${(m.count / total) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

function exportCsv(daily, from, to) {
  const head = ['date', 'rides', 'completed', 'cancelled', 'revenue_inr', 'discount_inr'];
  const rows = daily.map((d) => [d.date, d.rides, d.completed, d.cancelled, (d.revenuePaise / 100).toFixed(2), ((d.discountPaise || 0) / 100).toFixed(2)]);
  const csv = [head, ...rows].map((r) => r.join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `analytics_${from}_${to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Analytics() {
  const [range, setRange] = useState({ from: ymd(daysAgo(29)), to: ymd(new Date()) });
  const [d, setD] = useState(null);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (!range.from || !range.to || range.from > range.to) return;
    setMsg(null);
    api('admin', `/analytics?${new URLSearchParams(range)}`).then(setD).catch((e) => setMsg({ err: e.message }));
  }, [range]);

  const set = (k) => (e) => setRange({ ...range, [k]: e.target.value });
  const t = d?.totals;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <label>From<input type="date" value={range.from} max={range.to} onChange={set('from')} className="block rounded-lg border px-2 py-1.5" /></label>
          <label>To<input type="date" value={range.to} min={range.from} onChange={set('to')} className="block rounded-lg border px-2 py-1.5" /></label>
          <button disabled={!d?.daily?.length} onClick={() => exportCsv(d.daily, range.from, range.to)} className="rounded-lg border px-3 py-1.5 disabled:opacity-40">Export CSV</button>
        </div>
      </div>
      <Msg msg={msg} />
      {!d && !msg && <p className="p-8 text-slate-500">Loading...</p>}
      {t && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Rides" value={t.rides} hint={`${t.completed} completed / ${t.cancelled} cancelled`} />
            <Stat label="Completion rate" value={t.rides ? `${Math.round((t.completed / t.rides) * 100)}%` : '-'} />
            <Stat label="Revenue" value={rupees(t.revenuePaise)} hint={`${rupees(t.discountPaise)} discounts`} />
            <Stat label="Avg fare" value={rupees(t.avgFarePaise)} />
            <Stat label="Active captains" value={t.activeCaptains} />
            <Stat label="New users" value={t.newUsers} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Daily rides"><RidesChart daily={d.daily} /></Card>
            <Card title="Daily revenue"><RevenueChart daily={d.daily} /></Card>
          </div>
          <Card title="Payment mix"><PaymentMix mix={d.paymentMix || []} /></Card>
        </>
      )}
    </div>
  );
}

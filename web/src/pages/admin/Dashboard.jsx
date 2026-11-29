import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';

const Stat = ({ label, value, hint }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm">
    <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-1 text-2xl font-bold">{value}</p>
    {hint && <p className="text-xs text-slate-500">{hint}</p>}
  </div>
);

export default function AdminDashboard() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const load = () => api('admin', '/dashboard').then(setD).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);
  if (!d) return <p className="p-8 text-slate-500">{err || 'Loading…'}</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Dashboard</h1>
      {d.openSosCount > 0 && (
        <Link to="/admin/sos" className="flex items-center justify-between rounded-2xl bg-red-600 p-4 font-semibold text-white shadow-sm">
          <span>{d.openSosCount} open SOS alert{d.openSosCount === 1 ? '' : 's'}</span>
          <span className="rounded-full bg-white px-3 py-1 text-sm text-red-700">Review</span>
        </Link>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total rides" value={d.rides.total} hint={`${d.rides.today} today`} />
        <Stat label="Active rides" value={d.rides.active} />
        <Stat label="Online captains" value={d.onlineCaptains} />
        <Stat label="Revenue" value={rupees(d.revenue.totalPaise)} hint={`${rupees(d.revenue.todayPaise)} today · net of refunds`} />
        <Stat label="Completed" value={d.rides.completed} hint={`${d.rides.cancelled} cancelled`} />
        <Stat label="New users (7 days)" value={d.newUsers7d.passengers + d.newUsers7d.captains} hint={`${d.newUsers7d.passengers} passengers · ${d.newUsers7d.captains} captains`} />
        <Stat label="Pending approvals" value={d.pendingApprovals} />
        <Stat label="Open disputes" value={d.openDisputes} />
        <Stat label="Open SOS" value={d.openSosCount ?? 0} />
      </div>
    </div>
  );
}

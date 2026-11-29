import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { dt, Pager, Msg } from '../../lib/format';

const Stat = ({ label, value }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm">
    <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-1 text-2xl font-bold">{value}</p>
  </div>
);

export default function Referrals() {
  const [summary, setSummary] = useState(null);
  const [board, setBoard] = useState(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    api('admin', '/referrals/summary').then(setSummary).catch((e) => setMsg({ err: e.message }));
    api('admin', '/referrals/leaderboard').then(setBoard).catch((e) => setMsg({ err: e.message }));
  }, []);
  useEffect(() => {
    api('admin', `/referrals?page=${page}`).then(setData).catch((e) => setMsg({ err: e.message }));
  }, [page]);

  const items = data?.items || [];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Referrals</h1>
      <Msg msg={msg} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Total referrals" value={summary?.totalReferrals ?? '-'} />
        <Stat label="Rewarded" value={summary?.rewardedReferrals ?? '-'} />
        <Stat label="Total paid" value={summary ? rupees(summary.totalPaidPaise || 0) : '-'} />
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold">Top referrers</h2>
        {!board && <p className="text-sm text-slate-500">Loading...</p>}
        {board?.length === 0 && <p className="text-sm text-slate-500">No referrals yet</p>}
        <ol className="divide-y text-sm">
          {board?.map((b, i) => (
            <li key={b.email} className="flex items-center justify-between py-2">
              <span><span className="mr-2 text-slate-400">{i + 1}.</span>{b.name} <span className="text-slate-500">{b.email}</span></span>
              <span>{b.count} referrals / {rupees(b.earnedPaise || 0)}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Referrer</th><th>Referee</th><th>Applied</th><th>Rewarded</th><th className="text-right">Amount</th><th className="pr-3">Flag</th></tr></thead>
          <tbody className="divide-y">
            {!data && <tr><td colSpan={6} className="p-3 text-slate-500">Loading...</td></tr>}
            {data && items.length === 0 && <tr><td colSpan={6} className="p-3 text-slate-500">No referrals</td></tr>}
            {items.map((r, i) => (
              <tr key={`${r.refereeEmail}-${i}`} className={r.suspicious ? 'bg-amber-50' : ''}>
                <td className="p-3"><p>{r.referrerName}</p><p className="text-xs text-slate-500">{r.referrerEmail}</p></td>
                <td><p>{r.refereeName}</p><p className="text-xs text-slate-500">{r.refereeEmail}</p></td>
                <td className="whitespace-nowrap">{dt(r.appliedAt)}</td>
                <td className="whitespace-nowrap">{r.rewardedAt ? dt(r.rewardedAt) : <span className="text-slate-500">pending</span>}</td>
                <td className="text-right">{r.amountPaise ? rupees(r.amountPaise) : '-'}</td>
                <td className="pr-3">{r.suspicious && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800" title={r.suspiciousReason || ''}>suspicious{r.suspiciousReason ? `: ${r.suspiciousReason}` : ''}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={data ? data.page * data.pageSize < data.total : false} />
    </div>
  );
}

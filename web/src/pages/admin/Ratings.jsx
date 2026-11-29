import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dt, Pager, Msg, titleCase } from '../../lib/format';
import Modal from '../../components/Modal';

const stars = (n) => '\u2605'.repeat(n) + '\u2606'.repeat(Math.max(0, 5 - n));

export default function Ratings() {
  const [filters, setFilters] = useState({ minStars: '', maxStars: '', role: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [lowest, setLowest] = useState(null);
  const [hiding, setHiding] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    Object.entries(filters).forEach(([k, v]) => v && p.set(k, v));
    setData(await api('admin', `/ratings?${p}`));
  }, [filters, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);
  useEffect(() => { api('admin', '/ratings/lowest-captains').then(setLowest).catch((e) => setMsg({ err: e.message })); }, []);

  const set = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setPage(1); };

  async function unhide(r) {
    try {
      await api('admin', `/ratings/${r.id}/unhide`, { method: 'POST' });
      setMsg({ ok: 'Review restored' });
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  const sel = 'rounded-lg border px-2 py-1.5 text-sm';
  const items = data?.items || [];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Ratings &amp; reviews</h1>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold">Lowest-rated captains</h2>
        {!lowest && <p className="text-sm text-slate-500">Loading...</p>}
        {lowest?.length === 0 && <p className="text-sm text-slate-500">No rated captains yet</p>}
        <ul className="divide-y text-sm">
          {lowest?.map((c) => (
            <li key={c.captainId} className="flex items-center justify-between py-2">
              <span>{c.name} <span className="text-slate-500">{c.email}</span></span>
              <span className={Number(c.ratingAvg) < 3.5 ? 'font-semibold text-red-700' : ''}>{Number(c.ratingAvg).toFixed(2)} <span className="text-xs text-slate-500">({c.ratingCount})</span></span>
            </li>
          ))}
        </ul>
      </section>

      <div className="flex flex-wrap gap-2">
        <select value={filters.role} onChange={set('role')} className={sel}>
          <option value="">All raters</option>
          <option value="PASSENGER">Rated by passenger</option>
          <option value="CAPTAIN">Rated by captain</option>
        </select>
        <select value={filters.minStars} onChange={set('minStars')} className={sel}>
          <option value="">Min stars</option>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}+</option>)}
        </select>
        <select value={filters.maxStars} onChange={set('maxStars')} className={sel}>
          <option value="">Max stars</option>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{'<='} {n}</option>)}
        </select>
      </div>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Date</th><th>Rater</th><th>Ratee</th><th>Stars</th><th>Comment</th><th>Ride</th><th className="pr-3" /></tr></thead>
          <tbody className="divide-y">
            {!data && <tr><td colSpan={7} className="p-3 text-slate-500">Loading...</td></tr>}
            {data && items.length === 0 && <tr><td colSpan={7} className="p-3 text-slate-500">No reviews</td></tr>}
            {items.map((r) => (
              <tr key={r.id} className={r.hidden ? 'bg-slate-50 text-slate-400' : ''}>
                <td className="whitespace-nowrap p-3">{dt(r.createdAt)}</td>
                <td>{r.raterName} <span className="text-xs text-slate-500">({titleCase(r.raterRole)})</span></td>
                <td>{r.rateeName} <span className="text-xs text-slate-500">({titleCase(r.rateeRole)})</span></td>
                <td className={`whitespace-nowrap ${r.stars <= 2 ? 'text-red-600' : 'text-amber-500'}`}>{stars(r.stars)}</td>
                <td className="max-w-[260px] truncate" title={r.comment || ''}>{r.comment || '-'}{r.hidden && <span className="ml-1 text-xs">(hidden)</span>}</td>
                <td className="font-mono text-xs">{r.ridePublicId}</td>
                <td className="pr-3">
                  {r.hidden
                    ? <button onClick={() => unhide(r)} className="rounded-lg border px-3 py-1">Unhide</button>
                    : <button onClick={() => setHiding(r)} className="rounded-lg border border-red-300 px-3 py-1 text-red-700">Hide</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={data ? data.page * data.pageSize < data.total : false} />
      {hiding && <HideModal rating={hiding} onClose={() => setHiding(null)} onDone={() => { setHiding(null); setMsg({ ok: 'Review hidden' }); load(); }} />}
    </div>
  );
}

function HideModal({ rating, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('admin', `/ratings/${rating.id}/hide`, { method: 'POST', body: { reason: reason.trim() } });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Hide review" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p>{rating.raterName} on {rating.rateeName}: &ldquo;{rating.comment || 'no comment'}&rdquo;</p>
        <textarea required minLength={3} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required, audited)" className="w-full rounded-lg border p-2" />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button disabled={busy || reason.trim().length < 3} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">Hide review</button>
      </form>
    </Modal>
  );
}

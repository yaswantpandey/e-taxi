import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dt, Pager, Msg, titleCase } from '../../lib/format';
import StatusBadge from '../../components/StatusBadge';
import Modal from '../../components/Modal';

const TABS = ['', 'SCHEDULED', 'DISPATCHED', 'FAILED', 'CANCELLED'];

export default function ScheduledRides() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    if (status) p.set('status', status);
    setData(await api('admin', `/scheduled-rides?${p}`));
  }, [status, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  const items = data?.items || [];
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Scheduled rides</h1>
      <div className="flex flex-wrap gap-1" role="tablist">
        {TABS.map((s) => (
          <button key={s} role="tab" aria-selected={status === s} onClick={() => { setStatus(s); setPage(1); }}
            className={`rounded-lg px-3 py-1.5 text-sm ${status === s ? 'bg-brand-600 text-white' : 'bg-white text-slate-700 shadow-sm hover:bg-slate-100'}`}>
            {s ? titleCase(s) : 'All'}
          </button>
        ))}
      </div>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Pickup at</th><th>Passenger</th><th>Route</th><th>Status</th><th>Ride</th><th className="pr-3" /></tr></thead>
          <tbody className="divide-y">
            {!data && <tr><td colSpan={6} className="p-3 text-slate-500">Loading...</td></tr>}
            {data && items.length === 0 && <tr><td colSpan={6} className="p-3 text-slate-500">No scheduled rides</td></tr>}
            {items.map((r) => (
              <tr key={r.id} className={r.status === 'FAILED' ? 'bg-red-50' : ''}>
                <td className="whitespace-nowrap p-3">{dt(r.pickupAt)}<p className="text-xs text-slate-500">booked {dt(r.createdAt)}</p></td>
                <td><p>{r.passengerName}</p><p className="text-xs text-slate-500">{r.passengerEmail}</p></td>
                <td className="max-w-[240px] truncate">{r.pickup?.address} {'\u2192'} {r.drop?.address}</td>
                <td><StatusBadge status={r.status} />{r.failReason && <p className="text-xs text-red-700">{r.failReason}</p>}</td>
                <td className="font-mono text-xs">{r.ridePublicId || '-'}</td>
                <td className="pr-3">{r.status === 'SCHEDULED' && <button onClick={() => setCancelling(r)} className="rounded-lg border border-red-300 px-3 py-1 text-red-700">Cancel</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={data ? data.page * data.pageSize < data.total : false} />
      {cancelling && <CancelModal ride={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); setMsg({ ok: 'Scheduled ride cancelled' }); load(); }} />}
    </div>
  );
}

function CancelModal({ ride, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('admin', `/scheduled-rides/${ride.id}/cancel`, { method: 'POST', body: { reason: reason.trim() } });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Cancel scheduled ride" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p>{ride.passengerName} at {dt(ride.pickupAt)}</p>
        <textarea required minLength={3} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required, audited)" className="w-full rounded-lg border p-2" />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button disabled={busy || reason.trim().length < 3} className="w-full rounded-xl bg-red-600 py-3 font-semibold text-white disabled:opacity-40">Cancel ride</button>
      </form>
    </Modal>
  );
}

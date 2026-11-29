import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { dt, Pager, Msg, titleCase } from '../../lib/format';
import StatusBadge from '../../components/StatusBadge';
import Modal from '../../components/Modal';

const STATUSES = ['', 'SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED', 'COMPLETED', 'CANCELLED', 'NO_CAPTAIN'];

export default function Rides() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [detail, setDetail] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: '25' });
    if (status) p.set('status', status);
    setItems((await api('admin', `/rides?${p}`)).items);
  }, [status, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  async function open(id) {
    setDetail(await api('admin', `/rides/${id}`));
  }
  async function cancel() {
    const reason = window.prompt('Reason for cancelling this ride? (audited)');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api('admin', `/rides/${detail.id}/cancel`, { method: 'POST', body: { reason: reason.trim() } });
      setMsg({ ok: 'Ride cancelled' });
      await Promise.all([open(detail.id), load()]);
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Rides</h1>
      <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
        {STATUSES.map((s) => <option key={s} value={s}>{s ? titleCase(s) : 'All statuses'}</option>)}
      </select>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Requested</th><th>Passenger / Captain</th><th>Route</th><th>Status</th><th>Payment</th><th className="pr-3 text-right">Fare</th></tr></thead>
          <tbody className="divide-y">
            {items.map((r) => (
              <tr key={r.id} onClick={() => open(r.id)} className="cursor-pointer hover:bg-slate-50">
                <td className="whitespace-nowrap p-3">{dt(r.requestedAt)}</td>
                <td><p>{r.passengerEmail}</p><p className="text-xs text-slate-500">{r.captainEmail || '—'}</p></td>
                <td className="max-w-[220px] truncate">{r.pickupAddress} → {r.dropAddress}</td>
                <td><StatusBadge status={r.status} /></td>
                <td>{r.paymentMethod.toLowerCase()} <StatusBadge status={r.paymentStatus} /></td>
                <td className="pr-3 text-right">{rupees(r.farePaise || 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={items.length === 25} />

      {detail && (
        <Modal title="Ride detail" wide onClose={() => setDetail(null)}>
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2"><StatusBadge status={detail.status} /><span className="font-mono text-xs text-slate-500">{detail.id}</span></div>
            <p><b>Passenger:</b> {detail.passenger?.name} ({detail.passenger?.email})</p>
            <p><b>Captain:</b> {detail.captain ? `${detail.captain.name} (${detail.captain.email})` : '—'}</p>
            <p><b>Route:</b> {detail.pickup.address} → {detail.drop.address}</p>
            <p><b>Fare:</b> est {rupees(detail.estFarePaise)}{detail.finalFarePaise ? ` · final ${rupees(detail.finalFarePaise)}` : ''} (config v{detail.fareConfigId})</p>
            <p><b>Payment:</b> {detail.paymentMethod.toLowerCase()} · {titleCase(detail.paymentStatus)}</p>
            <p><b>Offers sent:</b> {detail.offers} · <b>GPS points:</b> {detail.trackPoints} · <b>OTP attempts:</b> {detail.otpAttempts}</p>
            {detail.cancelledBy && <p><b>Cancelled by:</b> {detail.cancelledBy.toLowerCase()} — {detail.cancelReason || 'no reason'} {detail.cancellationFeePaise ? `(fee ${rupees(detail.cancellationFeePaise)})` : ''}</p>}
            <div className="grid grid-cols-2 gap-x-4 text-xs text-slate-600">
              {Object.entries(detail.timestamps).map(([k, v]) => <p key={k}>{titleCase(k)}: {dt(v)}</p>)}
            </div>
            {detail.payments.length > 0 && (
              <div><b>Payments</b>{detail.payments.map((p) => <p key={p.id}>{titleCase(p.purpose)} · {p.method.toLowerCase()} · {rupees(p.amountPaise)} · {titleCase(p.status)}</p>)}</div>
            )}
            <Link to={`/admin/chat?ride=${encodeURIComponent(detail.id)}`} className="mr-2 mt-2 inline-block rounded-lg border px-4 py-2 text-brand-700">Chat</Link>
            {['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED'].includes(detail.status) && (
              <button onClick={cancel} className="mt-2 rounded-lg border border-red-300 px-4 py-2 text-red-700">Cancel ride (admin)</button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

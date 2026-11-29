import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { dt, Pager, Msg, titleCase } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/razorpay';
import StatusBadge from '../../components/StatusBadge';
import Modal from '../../components/Modal';

export default function Disputes() {
  const [status, setStatus] = useState('OPEN');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [active, setActive] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: '25' });
    if (status) p.set('status', status);
    setItems((await api('admin', `/disputes?${p}`)).items);
  }, [status, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Disputes</h1>
      <div className="flex gap-2">
        {['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED', ''].map((s) => (
          <button key={s} onClick={() => { setStatus(s); setPage(1); }} className={`rounded-full px-3 py-1 text-sm ${status === s ? 'bg-brand-600 text-white' : 'bg-white shadow-sm'}`}>{s ? titleCase(s) : 'All'}</button>
        ))}
      </div>
      <Msg msg={msg} />
      <ul className="space-y-2">
        {items.length === 0 && <li className="text-sm text-slate-500">Nothing here.</li>}
        {items.map((d) => (
          <li key={d.id} className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><StatusBadge status={d.status} /><span className="font-medium">{titleCase(d.category)}</span><span className="text-xs text-slate-500">{dt(d.createdAt)}</span></div>
              <span className="text-sm text-slate-600">{d.raisedBy.email} ({d.raisedBy.role.toLowerCase()}) · ride fare {rupees(d.farePaise || 0)}</span>
            </div>
            <p className="mt-2 whitespace-pre-line text-sm">{d.description}</p>
            {d.resolution && <p className="mt-2 rounded bg-slate-50 p-2 text-sm"><b>Resolution:</b> {d.resolution}</p>}
            {['OPEN', 'IN_REVIEW'].includes(d.status) && <button onClick={() => setActive(d)} className="mt-3 rounded-lg bg-brand-600 px-3 py-1.5 text-sm text-white">Resolve</button>}
          </li>
        ))}
      </ul>
      <Pager page={page} setPage={setPage} hasMore={items.length === 25} />
      {active && <ResolveModal dispute={active} onClose={() => setActive(null)} onDone={(m) => { setActive(null); setMsg({ ok: m }); load(); }} />}
    </div>
  );
}

function ResolveModal({ dispute, onClose, onDone }) {
  const [status, setStatus] = useState('RESOLVED');
  const [resolution, setResolution] = useState('');
  const [payments, setPayments] = useState([]);
  const [refundPayment, setRefundPayment] = useState('');
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState('WALLET');
  const [err, setErr] = useState('');
  const [key] = useState(newIdempotencyKey);

  useEffect(() => {
    api('admin', `/rides/${dispute.rideId}`).then((r) => setPayments(r.payments.filter((p) => ['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status)))).catch(() => {});
  }, [dispute.rideId]);

  async function submit(e) {
    e.preventDefault();
    setErr('');
    const body = { status, resolution: resolution.trim() };
    if (status === 'RESOLVED' && refundPayment) {
      const paise = Math.round(Number(amount) * 100);
      if (!Number.isFinite(paise) || paise < 100) return setErr('Enter a refund amount of at least ₹1');
      body.refund = { paymentId: refundPayment, amountPaise: paise, destination };
    }
    try {
      const r = await api('admin', `/disputes/${dispute.id}/resolve`, { method: 'POST', body, headers: { 'Idempotency-Key': key } });
      onDone(r.refund ? `Resolved with ${rupees(r.refund.amountPaise)} refund` : `Dispute ${status.toLowerCase()}`);
    } catch (e2) {
      setErr(e2.message);
    }
  }

  return (
    <Modal title="Resolve dispute" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <div className="flex gap-3">
          <label><input type="radio" checked={status === 'RESOLVED'} onChange={() => setStatus('RESOLVED')} /> Resolve (in user's favour)</label>
          <label><input type="radio" checked={status === 'REJECTED'} onChange={() => { setStatus('REJECTED'); setRefundPayment(''); }} /> Reject</label>
        </div>
        <textarea required minLength={5} maxLength={1000} value={resolution} onChange={(e) => setResolution(e.target.value)} rows={3} placeholder="Resolution note (shown to the user, audited)" className="w-full rounded-lg border p-2" />
        {status === 'RESOLVED' && payments.length > 0 && (
          <fieldset className="space-y-2 rounded-lg border p-3">
            <legend className="px-1 font-medium">Optional refund</legend>
            <select value={refundPayment} onChange={(e) => setRefundPayment(e.target.value)} className="w-full rounded border p-1.5">
              <option value="">No refund</option>
              {payments.map((p) => <option key={p.id} value={p.id}>{titleCase(p.purpose)} · {p.method.toLowerCase()} · {rupees(p.amountPaise - p.refundedPaise)} refundable</option>)}
            </select>
            {refundPayment && (
              <>
                <input type="number" step="0.01" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (₹)" className="w-full rounded border p-1.5" />
                <div className="flex gap-3">
                  <label><input type="radio" checked={destination === 'WALLET'} onChange={() => setDestination('WALLET')} /> Wallet</label>
                  <label><input type="radio" checked={destination === 'SOURCE'} onChange={() => setDestination('SOURCE')} /> Original UPI</label>
                </div>
              </>
            )}
          </fieldset>
        )}
        {err && <p className="text-red-700">{err}</p>}
        <button disabled={resolution.trim().length < 5} className="w-full rounded-xl bg-brand-600 py-2 font-medium text-white disabled:opacity-40">Submit</button>
      </form>
    </Modal>
  );
}

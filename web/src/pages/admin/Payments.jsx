import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { dt, Pager, Msg, titleCase } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/razorpay';
import StatusBadge from '../../components/StatusBadge';
import Modal from '../../components/Modal';

export default function Payments() {
  const [status, setStatus] = useState('');
  const [purpose, setPurpose] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [refundFor, setRefundFor] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: '25' });
    if (status) p.set('status', status);
    if (purpose) p.set('purpose', purpose);
    setItems((await api('admin', `/payments?${p}`)).items);
  }, [status, purpose, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Payments</h1>
      <div className="flex flex-wrap gap-2">
        <select value={purpose} onChange={(e) => { setPurpose(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
          <option value="">All purposes</option><option value="RIDE">Ride</option><option value="WALLET_TOPUP">Wallet top-up</option><option value="CANCELLATION_FEE">Cancellation fee</option>
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
          <option value="">Any status</option>
          {['CREATED', 'PENDING', 'CAPTURED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </select>
      </div>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">When</th><th>User</th><th>Purpose</th><th>Method</th><th>Status</th><th className="text-right">Amount</th><th /></tr></thead>
          <tbody className="divide-y">
            {items.map((p) => (
              <tr key={p.id}>
                <td className="whitespace-nowrap p-3">{dt(p.createdAt)}</td>
                <td>{p.userEmail}</td>
                <td>{titleCase(p.purpose)}</td>
                <td>{p.method.toLowerCase()} <span className="text-xs text-slate-500">({p.provider.toLowerCase()})</span></td>
                <td><StatusBadge status={p.status} /></td>
                <td className="text-right">{rupees(p.amountPaise)}{p.refundedPaise > 0 && <p className="text-xs text-slate-500">−{rupees(p.refundedPaise)} refunded</p>}</td>
                <td className="pr-3 text-right">
                  {['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status) && <button onClick={() => setRefundFor(p)} className="rounded-lg border px-3 py-1 text-xs">Refund</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={items.length === 25} />
      {refundFor && <RefundModal payment={refundFor} onClose={() => setRefundFor(null)} onDone={(m) => { setRefundFor(null); setMsg({ ok: m }); load(); }} />}
    </div>
  );
}

export function RefundModal({ payment, onClose, onDone }) {
  const remaining = payment.amountPaise - payment.refundedPaise;
  const isTopup = payment.purpose === 'WALLET_TOPUP';
  const canSource = payment.provider === 'RAZORPAY';
  const [amount, setAmount] = useState((remaining / 100).toFixed(2));
  const [destination, setDestination] = useState(isTopup ? 'SOURCE' : 'WALLET');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per modal: double-clicks / retries cannot refund twice.
  const [key] = useState(newIdempotencyKey);

  async function submit(e) {
    e.preventDefault();
    const paise = Math.round(Number(amount) * 100);
    if (!Number.isFinite(paise) || paise < 100 || paise > remaining) return setErr(`Enter ₹1 – ${rupees(remaining)}`);
    setBusy(true);
    try {
      const r = await api('admin', `/payments/${payment.id}/refund`, { method: 'POST', body: { amountPaise: paise, destination, reason: reason.trim() }, headers: { 'Idempotency-Key': key } });
      onDone(r.duplicate ? 'Refund was already processed' : `Refunded ${rupees(r.amountPaise)} to ${r.destination.toLowerCase()}`);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Issue refund" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p>{payment.userEmail} · {titleCase(payment.purpose)} · refundable <b>{rupees(remaining)}</b></p>
        <label className="block">Amount (₹)
          <input type="number" step="0.01" min="1" max={remaining / 100} value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
        </label>
        <fieldset className="flex gap-3">
          <label className={isTopup ? 'opacity-40' : ''}><input type="radio" disabled={isTopup} checked={destination === 'WALLET'} onChange={() => setDestination('WALLET')} /> E-Taxi wallet</label>
          <label className={!canSource ? 'opacity-40' : ''}><input type="radio" disabled={!canSource} checked={destination === 'SOURCE'} onChange={() => setDestination('SOURCE')} /> Original UPI source</label>
        </fieldset>
        {isTopup && <p className="text-xs text-amber-700">Top-up refunds go back to the bank and are deducted from the wallet.</p>}
        <textarea required minLength={3} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (audited)" className="w-full rounded-lg border p-2" />
        {err && <p className="text-red-700">{err}</p>}
        <button disabled={busy || reason.trim().length < 3} className="w-full rounded-xl bg-brand-600 py-2 font-medium text-white disabled:opacity-40">{busy ? 'Processing…' : 'Refund'}</button>
      </form>
    </Modal>
  );
}

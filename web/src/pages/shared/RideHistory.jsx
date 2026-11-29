import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { km, mins, rupees } from '../../lib/geo';
import { dt, Msg } from '../../lib/format';
import { payWithRazorpay, newIdempotencyKey } from '../../lib/razorpay';
import { useT } from '../../i18n';
import Modal from '../../components/Modal';
import StatusBadge from '../../components/StatusBadge';

// Ride history for passenger or captain: receipts, rating, report an issue, and (passenger) pay.
export default function RideHistory({ role }) {
  const t = useT();
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [done, setDone] = useState(false);
  const [modal, setModal] = useState(null); // { type, ride }
  const [msg, setMsg] = useState(null);

  const load = useCallback(async (reset) => {
    const q = new URLSearchParams({ limit: '15' });
    if (!reset && cursor) q.set('before', cursor);
    const d = await api(role, `/history?${q}`);
    setItems((cur) => (reset ? d.items : [...cur, ...d.items]));
    setCursor(d.nextCursor);
    setDone(!d.nextCursor);
  }, [role, cursor]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(true).catch((e) => setMsg({ err: e.message })); }, [role]);
  const refresh = () => load(true).catch(() => {});

  async function pay(ride, method) {
    setMsg(null);
    try {
      const r = await api('passenger', `/rides/${ride.id}/pay`, { method: 'POST', body: { method }, headers: { 'Idempotency-Key': newIdempotencyKey() } });
      if (method === 'UPI' && r.orderId) await payWithRazorpay(r, { description: 'E-Taxi ride' });
      setMsg({ ok: t('history.paid') });
      refresh();
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-3 p-4 sm:p-8">
      <h1 className="text-xl font-semibold">{t('history.title')}</h1>
      <Msg msg={msg} />
      {items.length === 0 && <p className="text-slate-500">{t('history.empty')}</p>}
      <ul className="space-y-3">
        {items.map((r) => (
          <li key={r.id} className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">{dt(r.completedAt || r.cancelledAt || r.requestedAt)}</p>
                <p className="truncate text-sm"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500" />{r.pickupAddress || t('ride.pickup')}</p>
                {r.stops?.length > 0 && <p className="truncate text-xs text-slate-500"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-500" />{t('stop.count', { n: r.stops.length })}</p>}
                <p className="truncate text-sm"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-600" />{r.dropAddress || t('ride.drop')}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-semibold">{rupees(r.status === 'COMPLETED' ? r.farePaise : r.cancellationFeePaise)}</p>
                <StatusBadge status={r.status === 'COMPLETED' ? r.paymentStatus : r.status} />
                <p className="mt-1 text-xs text-slate-500">{t(`ride.status.${r.status}`)} · {t(`pay.${r.paymentMethod}`)}</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 text-sm">
              {r.status === 'COMPLETED'
                ? <Link to={`/${role}/receipt/${r.id}`} className="rounded-lg border px-3 py-1.5">{t('history.receipt')}</Link>
                : <button onClick={() => setModal({ type: 'receipt', ride: r })} className="rounded-lg border px-3 py-1.5">{t('history.receipt')}</button>}
              {r.canRate && <button onClick={() => setModal({ type: 'rate', ride: r })} className="rounded-lg border px-3 py-1.5">★ {t('history.rate')}</button>}
              <button onClick={() => setModal({ type: 'dispute', ride: r })} className="rounded-lg border px-3 py-1.5">{t('history.report')}</button>
              {role === 'passenger' && r.canPay && r.paymentMethod !== 'CASH' && (
                <>
                  <button onClick={() => pay(r, 'UPI')} className="rounded-lg bg-brand-600 px-3 py-1.5 text-white">{t('pay.viaUpi')}</button>
                  <button onClick={() => pay(r, 'WALLET')} className="rounded-lg border px-3 py-1.5">{t('pay.fromWallet')}</button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!done && items.length > 0 && <button onClick={() => load(false)} className="w-full rounded-xl border py-2 text-sm">{t('common.loadMore')}</button>}

      {modal?.type === 'receipt' && <ReceiptModal role={role} ride={modal.ride} onClose={() => setModal(null)} />}
      {modal?.type === 'rate' && <RateModal role={role} ride={modal.ride} onClose={() => setModal(null)} onDone={() => { setModal(null); setMsg({ ok: t('history.thanksRating') }); refresh(); }} />}
      {modal?.type === 'dispute' && <DisputeModal role={role} ride={modal.ride} onClose={() => setModal(null)} onDone={() => { setModal(null); setMsg({ ok: t('history.reported') }); }} />}
    </div>
  );
}

// Cancelled-ride summary (cancellation fee, payments). Completed rides use the full Receipt page.
function ReceiptModal({ role, ride, onClose }) {
  const t = useT();
  const [rc, setRc] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api(role, `/rides/${ride.id}/receipt`).then(setRc).catch((e) => setErr(e.message)); }, [role, ride.id]);
  return (
    <Modal title={t('history.receipt')} onClose={onClose}>
      {!rc && <p className="text-sm text-slate-500">{err || t('common.loading')}</p>}
      {rc && (
        <div className="space-y-3 text-sm">
          <div className="flex justify-between text-slate-500"><span>{rc.receiptNo}</span><span>{dt(rc.completedAt || rc.cancelledAt)}</span></div>
          <p className="text-3xl font-bold">{rupees(rc.totalPaise)}</p>
          {rc.vehicle && <p>⚡ {rc.vehicle.model} · <span className="font-mono">{rc.vehicle.number}</span>{rc.captainName ? ` · ${rc.captainName}` : ''}</p>}
          <p>{rc.pickup.address} → {rc.drop.address}</p>
          <p className="text-slate-500">{km(rc.distanceM)} · {mins(rc.durationS)}</p>
          <div>
            <p className="font-medium">{t('history.payments')}</p>
            {rc.payments.length === 0 && <p className="text-slate-500">{rc.paymentStatus === 'PAID' ? t('status.PAID') : t('history.notPaid')}</p>}
            {rc.payments.map((p) => (
              <p key={p.id} className="flex justify-between"><span>{p.purpose.toLowerCase().replace(/_/g, ' ')} · {t(`pay.${p.method}`)} · <StatusBadge status={p.status} /></span><span>{rupees(p.amountPaise)}{p.refundedPaise ? ` (−${rupees(p.refundedPaise)} ${t('history.refunded')})` : ''}</span></p>
            ))}
          </div>
          <button onClick={() => window.print()} className="w-full rounded-xl border py-2">{t('receipt.download')}</button>
        </div>
      )}
    </Modal>
  );
}

function RateModal({ role, ride, onClose, onDone }) {
  const t = useT();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  async function submit(e) {
    e.preventDefault();
    try {
      await api(role, `/rides/${ride.id}/rating`, { method: 'POST', body: { stars, ...(comment.trim() ? { comment: comment.trim() } : {}) } });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    }
  }
  return (
    <Modal title={t(role === 'passenger' ? 'rate.captain' : 'rate.passenger')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div className="flex justify-center gap-1" role="radiogroup" aria-label={t('rate.stars')}>
          {[1, 2, 3, 4, 5].map((s) => (
            <button type="button" key={s} role="radio" aria-checked={stars === s} aria-label={t(s > 1 ? 'rate.nStars' : 'rate.oneStar', { n: s })} onClick={() => setStars(s)}
              className={`text-4xl ${s <= stars ? 'text-amber-400' : 'text-slate-300'}`}>★</button>
          ))}
        </div>
        <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} rows={3} placeholder={t('rate.comment')} className="w-full rounded-lg border p-2 text-sm" />
        {err && <p className="text-sm text-red-700">{err}</p>}
        <button disabled={!stars} className="w-full rounded-xl bg-brand-600 py-2 font-medium text-white disabled:opacity-40">{t('common.submit')}</button>
      </form>
    </Modal>
  );
}

function DisputeModal({ role, ride, onClose, onDone }) {
  const t = useT();
  const [category, setCategory] = useState('FARE');
  const [description, setDescription] = useState('');
  const [err, setErr] = useState('');
  async function submit(e) {
    e.preventDefault();
    try {
      await api(role, `/rides/${ride.id}/disputes`, { method: 'POST', body: { category, description: description.trim() } });
      onDone();
    } catch (e2) {
      setErr(e2.details?.[0]?.message || e2.message);
    }
  }
  return (
    <Modal title={t('dispute.title')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full rounded-lg border p-2 text-sm">
          {['FARE', 'BEHAVIOUR', 'SAFETY', 'PAYMENT', 'OTHER'].map((c) => <option key={c} value={c}>{t(`dispute.${c}`)}</option>)}
        </select>
        <textarea required minLength={10} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} rows={4} placeholder={t('dispute.placeholder')} className="w-full rounded-lg border p-2 text-sm" />
        {err && <p className="text-sm text-red-700">{err}</p>}
        <button disabled={description.trim().length < 10} className="w-full rounded-xl bg-brand-600 py-2 font-medium text-white disabled:opacity-40">{t('common.submit')}</button>
      </form>
    </Modal>
  );
}

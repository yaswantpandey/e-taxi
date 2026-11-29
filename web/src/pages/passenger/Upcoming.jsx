import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { getSocket } from '../../lib/socket';
import { useT } from '../../i18n';

const STATUS_STYLE = {
  SCHEDULED: 'bg-brand-50 text-brand-700',
  DISPATCHED: 'bg-emerald-50 text-emerald-800',
  CANCELLED: 'bg-slate-100 text-slate-600',
  FAILED: 'bg-red-50 text-red-700',
};

// Scheduled rides; the server dispatches them shortly before pickup and pushes 'scheduled:update'.
export default function Upcoming() {
  const t = useT();
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => api('passenger', '/scheduled-rides').then(setItems).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    load();
    const s = getSocket('passenger');
    s.on('scheduled:update', load);
    return () => s.off('scheduled:update', load);
  }, [load]);

  async function cancel(id) {
    if (!window.confirm(t('upcoming.cancelConfirm'))) return;
    setErr('');
    try {
      await api('passenger', `/scheduled-rides/${id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setErr(e.message);
    }
  }

  if (!items) return <p className="p-8 text-center text-slate-500">{err || t('common.loading')}</p>;
  return (
    <div className="mx-auto max-w-xl space-y-3 p-4 sm:p-8">
      <h1 className="text-xl font-semibold">{t('upcoming.title')}</h1>
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
      {items.length === 0 && <p className="text-sm text-slate-500">{t('upcoming.empty')}</p>}
      {items.map((r) => (
        <section key={r.id} className="space-y-1 rounded-2xl bg-white p-4 text-sm shadow-sm">
          <div className="flex items-center justify-between">
            <p className="font-semibold">{new Date(r.pickupAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
            <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[r.status] || ''}`}>{t(`upcoming.status.${r.status}`)}</span>
          </div>
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />{r.pickup?.address || t('ride.pickup')}</p>
          {(r.stops || []).map((s, i) => (
            <p key={i}><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />{s.address || t('stop.n', { n: i + 1 })}</p>
          ))}
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />{r.drop?.address || t('ride.drop')}</p>
          {r.paymentMethod && <p className="text-slate-500">{t(`pay.${r.paymentMethod}`)}</p>}
          {r.status === 'FAILED' && r.failReason && <p className="text-xs text-red-700">{r.failReason}</p>}
          {r.status === 'DISPATCHED' && <p className="text-xs text-emerald-800">{t('upcoming.dispatched')}</p>}
          {r.status === 'SCHEDULED' && <button onClick={() => cancel(r.id)} className="mt-2 w-full rounded-xl border border-red-300 py-2 text-red-700">{t('common.cancel')}</button>}
        </section>
      ))}
    </div>
  );
}

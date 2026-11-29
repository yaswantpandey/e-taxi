import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { km, rupees } from '../../lib/geo';
import { dt } from '../../lib/format';
import { useT } from '../../i18n';
import StatusBadge from '../../components/StatusBadge';

const Card = ({ label, v, t }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm">
    <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-1 text-2xl font-bold">{rupees(v.earningsPaise)}</p>
    <p className="text-sm text-slate-500">{t(v.trips === 1 ? 'earn.trips.one' : 'earn.trips.other', { n: v.trips })}</p>
    {v.tipsPaise > 0 && <p className="text-xs text-emerald-700">{t('earn.inclTips', { amount: rupees(v.tipsPaise) })}</p>}
  </div>
);

export default function Earnings() {
  const t = useT();
  const [e, setE] = useState(null);
  const [ratings, setRatings] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api('captain', '/earnings?limit=30').then(setE).catch((x) => setErr(x.message));
    api('captain', '/ratings?limit=20').then(setRatings).catch(() => {});
  }, []);

  if (!e) return <p className="p-8 text-center text-slate-500">{err || t('earn.loading')}</p>;
  // Total tips: top-level tipsPaise if provided, else the all-time bucket's.
  const tipsPaise = e.tipsPaise ?? e.total?.tipsPaise ?? 0;
  const anyTripTips = e.trips.some((x) => x.tipPaise > 0);
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-8">
      <h1 className="text-xl font-semibold">{t('nav.earnings')}</h1>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card t={t} label={t('earn.today')} v={e.today} />
        <Card t={t} label={t('earn.week')} v={e.week} />
        <Card t={t} label={t('earn.month')} v={e.month} />
        <Card t={t} label={t('earn.all')} v={e.total} />
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        <span className="rounded-full bg-white px-3 py-1 shadow-sm">{t('earn.cash')}: <b>{rupees(e.cashCollectedPaise)}</b></span>
        <span className="rounded-full bg-emerald-50 px-3 py-1 text-emerald-800">♥ {t('earn.tips')}: <b>{rupees(tipsPaise)}</b></span>
        {e.unpaidPaise > 0 && <span className="rounded-full bg-amber-50 px-3 py-1 text-amber-800">{t('earn.awaiting')}: <b>{rupees(e.unpaidPaise)}</b></span>}
        <span className="text-xs text-slate-500">{t('earn.ist')}</span>
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold">{t('earn.perTrip')}</h2>
        {e.trips.length === 0 && <p className="text-sm text-slate-500">{t('earn.noTrips')}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr><th className="py-2">{t('earn.when')}</th><th>{t('earn.route')}</th><th>{t('earn.distance')}</th><th>{t('earn.payment')}</th>{anyTripTips && <th className="text-right">{t('earn.tip')}</th>}<th className="text-right">{t('earn.fare')}</th></tr>
            </thead>
            <tbody className="divide-y">
              {e.trips.map((tr) => (
                <tr key={tr.id}>
                  <td className="py-2 pr-2 whitespace-nowrap">{dt(tr.completedAt)}</td>
                  <td className="max-w-[220px] truncate pr-2">{tr.pickupAddress} → {tr.dropAddress}</td>
                  <td className="pr-2">{km(tr.distanceM)}</td>
                  <td className="pr-2">{t(`pay.${tr.paymentMethod}`)} <StatusBadge status={tr.paymentStatus} /></td>
                  {anyTripTips && <td className="pr-2 text-right text-emerald-700">{tr.tipPaise > 0 ? rupees(tr.tipPaise) : '—'}</td>}
                  <td className="text-right font-medium">{rupees(tr.farePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {ratings && (
        <section className="rounded-2xl bg-white p-4 shadow-sm">
          <h2 className="font-semibold">{t('earn.ratings')}</h2>
          <p className="text-sm text-slate-600">★ {ratings.average?.toFixed(2) ?? '—'} · {t(ratings.count === 1 ? 'earn.ratingCount.one' : 'earn.ratingCount.other', { n: ratings.count ?? 0 })}</p>
          <ul className="mt-2 divide-y">
            {ratings.items.map((r) => (
              <li key={r.id} className="py-2 text-sm">
                <span className="text-amber-500">{'★'.repeat(r.stars)}<span className="text-slate-300">{'★'.repeat(5 - r.stars)}</span></span>
                <span className="ml-2 text-slate-500">{r.raterName} · {dt(r.at)}</span>
                {r.comment && <p className="mt-1 whitespace-pre-line text-slate-700">{r.comment}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

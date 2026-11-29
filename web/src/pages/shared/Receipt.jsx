import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { km, mins, rupees } from '../../lib/geo';
import { dt } from '../../lib/format';
import { useT } from '../../i18n';
import StatusBadge from '../../components/StatusBadge';

// "basePaise" -> "Base"; used when a breakdown key has no translation.
const humanize = (k) => k.replace(/Paise$/, '').replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim();

// Printable trip receipt. "Download PDF" uses the browser's print-to-PDF; nav/header are print:hidden.
export default function Receipt({ role }) {
  const t = useT();
  const { id } = useParams();
  const [rc, setRc] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => { api(role, `/trips/${id}/receipt`).then(setRc).catch((e) => setErr(e.message)); }, [role, id]);

  if (!rc) return <p className="p-8 text-center text-slate-500">{err || t('common.loading')}</p>;

  const fb = rc.fareBreakdown || {};
  const label = (k) => { const key = `fare.${k}`; const v = t(key); return v === key ? humanize(k) : v; };
  const lines = Object.entries(fb).filter(([, v]) => typeof v === 'number' && v !== 0);
  const flags = Object.entries(fb).filter(([, v]) => v === true);
  const Row = ({ k, v, className = '' }) => <div className={`flex justify-between gap-4 ${className}`}><dt>{k}</dt><dd className="tabular-nums">{v}</dd></div>;

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-8 print:max-w-none print:p-0">
      <div className="mb-4 flex items-center justify-between gap-2 print:hidden">
        <Link to={`/${role}/trips`} className="text-sm text-brand-700 hover:underline">← {t('receipt.back')}</Link>
        <button onClick={() => window.print()} className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white">{t('receipt.download')}</button>
      </div>

      <article className="space-y-5 rounded-2xl bg-white p-6 shadow-sm print:rounded-none print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
          <div>
            <p className="text-lg font-bold">⚡ {rc.company?.name || 'E-Taxi'}</p>
            {rc.company?.gstin && <p className="text-xs text-slate-500">GSTIN: {rc.company.gstin}</p>}
          </div>
          <div className="text-right text-sm">
            <p className="font-semibold">{t('receipt.title')}</p>
            <p className="font-mono text-xs text-slate-600">{rc.receiptNo}</p>
            <p className="text-xs text-slate-500">{dt(rc.completedAt)}</p>
          </div>
        </header>

        <section className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">{t('receipt.passenger')}</p>
            <p className="font-medium">{rc.passenger?.name || '—'}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">{t('receipt.captain')}</p>
            <p className="font-medium">{rc.captain?.name || '—'}</p>
            {rc.captain?.vehicle && <p className="text-slate-600">{rc.captain.vehicle.model} · <span className="font-mono">{rc.captain.vehicle.plate}</span></p>}
          </div>
        </section>

        <section className="space-y-1 text-sm">
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />{rc.pickup?.address || t('ride.pickup')}</p>
          {(rc.stops || []).map((s, i) => (
            <p key={i}><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />{s.address || t('stop.n', { n: i + 1 })}</p>
          ))}
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />{rc.drop?.address || t('ride.drop')}</p>
          <p className="pt-1 text-slate-500">{km(rc.distanceM || 0)} · {mins(rc.durationS || 0)}</p>
        </section>

        <dl className="space-y-1 rounded-lg bg-slate-50 p-4 text-sm print:bg-transparent print:p-0">
          {lines.map(([k, v]) => <Row key={k} k={label(k)} v={rupees(v)} />)}
          {flags.map(([k]) => <p key={k} className="text-xs text-slate-500">✓ {label(k)}</p>)}
          {rc.discountPaise > 0 && <Row k={t('receipt.discount')} v={`−${rupees(rc.discountPaise)}`} className="text-emerald-700" />}
          {rc.tipPaise > 0 && <Row k={t('receipt.tip')} v={rupees(rc.tipPaise)} />}
          <Row k={t('receipt.total')} v={rupees(rc.totalPaise)} className="border-t pt-2 text-base font-semibold" />
          {rc.paidTotalPaise != null && rc.paidTotalPaise !== rc.totalPaise && <Row k={t('receipt.paid')} v={rupees(rc.paidTotalPaise)} />}
        </dl>

        <section className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>{t('receipt.paymentMethod')}: <b>{t(`pay.${rc.paymentMethod}`)}</b></p>
          <StatusBadge status={rc.paymentStatus} />
        </section>

        <p className="border-t pt-3 text-xs text-slate-500">{t('receipt.footer')}</p>
      </article>
    </div>
  );
}

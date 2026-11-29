import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useT } from '../../i18n';
import StatusBadge from '../../components/StatusBadge';

const DOCS = [
  { type: 'DRIVING_LICENSE', slug: 'driving-license', accept: 'image/jpeg,image/png,application/pdf' },
  { type: 'VEHICLE_RC', slug: 'vehicle-rc', accept: 'image/jpeg,image/png,application/pdf' },
  { type: 'VEHICLE_PHOTO', slug: 'vehicle-photo', accept: 'image/jpeg,image/png' },
];
const MAX_MB = 5;

export default function CaptainOnboarding() {
  const t = useT();
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ vehicleNumber: '', model: '', batteryKwh: '', color: '', seats: 4 });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const d = await api('captain', '/onboarding');
    setData(d);
    if (d.vehicle) setForm({ ...d.vehicle, batteryKwh: d.vehicle.batteryKwh ?? '', color: d.vehicle.color ?? '' });
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  const locked = data && ['APPROVED', 'SUSPENDED'].includes(data.approvalStatus);
  const docLabel = (doc) => t(`doc.${doc.type}`);

  async function saveVehicle(e) {
    e.preventDefault();
    setBusy('vehicle');
    setMsg(null);
    try {
      const body = { vehicleNumber: form.vehicleNumber, model: form.model, seats: Number(form.seats) };
      if (form.batteryKwh !== '') body.batteryKwh = Number(form.batteryKwh);
      if (form.color) body.color = form.color;
      await api('captain', '/vehicle', { method: 'PUT', body });
      setMsg({ ok: t('ob.vehicleSaved') });
      await load();
    } catch (err) {
      setMsg({ err: err.details?.[0]?.message || err.message });
    } finally {
      setBusy('');
    }
  }

  async function uploadDoc(doc, file) {
    if (!file) return;
    if (file.size > MAX_MB * 1048576) return setMsg({ err: t('ob.fileTooBig', { mb: MAX_MB }) });
    setBusy(doc.type);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api('captain', `/documents/${doc.slug}`, { method: 'POST', body: fd });
      setMsg({ ok: t('ob.uploaded', { doc: docLabel(doc) }) });
      await load();
    } catch (err) {
      setMsg({ err: err.message });
    } finally {
      setBusy('');
    }
  }

  async function toggleOnline() {
    setMsg(null);
    try {
      if (data.isOnline) {
        await api('captain', '/availability', { method: 'POST', body: { online: false } });
      } else {
        const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 10000 }));
        await api('captain', '/availability', { method: 'POST', body: { online: true, lat: pos.coords.latitude, lng: pos.coords.longitude } });
      }
      await load();
    } catch (err) {
      setMsg({ err: err.message || t('cap.locationRequired') });
    }
  }

  if (!data) return <p className="p-8 text-center text-slate-500">{t('common.loading')}</p>;
  const docByType = Object.fromEntries(data.documents.map((d) => [d.type, d]));
  const input = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100';

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4 sm:p-8">
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{t('ob.status')}</h2>
            <div className="mt-1"><StatusBadge status={data.approvalStatus} /></div>
          </div>
          <button
            onClick={toggleOnline}
            disabled={data.approvalStatus !== 'APPROVED'}
            className={`rounded-full px-5 py-2 font-medium text-white disabled:cursor-not-allowed disabled:opacity-40 ${data.isOnline ? 'bg-slate-700' : 'bg-brand-600'}`}
          >
            {data.isOnline ? t('cap.goOffline') : t('cap.goOnline')}
          </button>
        </div>
        {data.approvalStatus === 'PENDING' && (
          <p className="mt-3 text-sm text-slate-600">
            {data.checklist.readyForReview ? t('ob.underReview') : t('ob.addAll')}
          </p>
        )}
        {data.rejectionReason && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{t('ob.rejected', { reason: data.rejectionReason })}</p>}
      </section>

      <form onSubmit={saveVehicle} className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">{t('ob.vehicle')}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">{t('ob.regNo')}
            <input required disabled={locked} className={input} placeholder="MH12AB1234" value={form.vehicleNumber} onChange={(e) => setForm({ ...form, vehicleNumber: e.target.value })} />
          </label>
          <label className="text-sm font-medium">{t('ob.model')}
            <input required disabled={locked} className={input} placeholder="Tata Nexon EV" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
          </label>
          <label className="text-sm font-medium">{t('ob.battery')}
            <input type="number" step="0.1" min="1" max="200" disabled={locked} className={input} value={form.batteryKwh} onChange={(e) => setForm({ ...form, batteryKwh: e.target.value })} />
          </label>
          <label className="text-sm font-medium">{t('ob.colour')}
            <input disabled={locked} className={input} value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />
          </label>
        </div>
        <p className="text-xs text-slate-500">{t('ob.evOnly')}</p>
        {!locked && <button disabled={busy === 'vehicle'} className="rounded-lg bg-brand-600 px-4 py-2 font-medium text-white disabled:opacity-50">{t('ob.saveVehicle')}</button>}
      </form>

      <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">{t('ob.documents')}</h2>
        {DOCS.map((doc) => {
          const d = docByType[doc.type];
          return (
            <div key={doc.type} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <div>
                <p className="font-medium">{docLabel(doc)}</p>
                {d ? (
                  <p className="text-sm"><StatusBadge status={d.status} /> {d.reviewNote && <span className="ml-1 text-red-700">{d.reviewNote}</span>}
                    <a href={d.url} target="_blank" rel="noopener noreferrer" className="ml-2 text-brand-700 underline">{t('ob.view')}</a></p>
                ) : <p className="text-sm text-slate-500">{t('ob.notUploaded')}</p>}
              </div>
              {!locked && (
                <label className="cursor-pointer rounded-lg border border-brand-600 px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50">
                  {busy === doc.type ? t('ob.uploading') : d ? t('ob.replace') : t('ob.upload')}
                  <input type="file" accept={doc.accept} className="hidden" onChange={(e) => { uploadDoc(doc, e.target.files[0]); e.target.value = ''; }} />
                </label>
              )}
            </div>
          );
        })}
        <p className="text-xs text-slate-500">{t('ob.docHint', { mb: MAX_MB })}</p>
      </section>

      {msg && <p role="status" className={`rounded-lg p-3 text-sm ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>}
    </div>
  );
}

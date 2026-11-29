import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { getSocket } from '../lib/socket';
import { useT } from '../i18n';
import Modal from './Modal';

// Best-effort GPS fix; SOS still goes out without one.
const locate = () => new Promise((resolve) => {
  if (!navigator.geolocation) return resolve(null);
  navigator.geolocation.getCurrentPosition(
    (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
    () => resolve(null),
    { enableHighAccuracy: true, timeout: 5000 }
  );
});

export default function SosButton({ role, rideId }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState('');
  const [sosId, setSosId] = useState(null);
  const [resolved, setResolved] = useState(false);

  // Server pushes 'sos:update' when the safety team resolves the alert.
  useEffect(() => {
    if (!sosId) return undefined;
    const s = getSocket(role);
    const onUpdate = (p) => { if (p?.id === sosId && p.status === 'RESOLVED') setResolved(true); };
    s.on('sos:update', onUpdate);
    return () => s.off('sos:update', onUpdate);
  }, [role, sosId]);

  async function send() {
    setBusy(true);
    setErr('');
    try {
      const loc = await locate();
      const r = await api(role, `/rides/${rideId}/sos`, { method: 'POST', body: loc || {} });
      setSosId(r.id);
      setSent(true);
    } catch (e) {
      // 429 SOS_LIMIT: support was already alerted for this trip.
      if (e.code === 'SOS_LIMIT') setSent(true);
      else setErr(e.code === 'RIDE_NOT_ACTIVE' ? t('sos.notActive') : e.message);
    } finally {
      setBusy(false);
    }
  }

  const call112 = <a href="tel:112" className="font-bold text-red-700 underline">112</a>;
  return (
    <>
      <button onClick={() => setOpen(true)} className="w-full rounded-xl bg-red-600 py-2 font-semibold text-white">SOS</button>
      {open && (
        <Modal title={t('sos.title')} onClose={() => setOpen(false)}>
          {sent ? (
            <div className="space-y-3 text-sm">
              <p className="rounded-lg bg-emerald-50 p-3 font-medium text-emerald-800">{t('sos.sent')}</p>
              {resolved && <p className="rounded-lg bg-slate-50 p-3">{t('sos.resolved')}</p>}
              <p>{t('sos.danger')} {call112}.</p>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p>{t('sos.explain')}</p>
              {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
              <button disabled={busy} onClick={send} className="w-full rounded-xl bg-red-600 py-3 font-semibold text-white disabled:opacity-40">{busy ? t('sos.sending') : t('sos.send')}</button>
              <p className="text-xs text-slate-500">{t('sos.immediate')} {call112}.</p>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

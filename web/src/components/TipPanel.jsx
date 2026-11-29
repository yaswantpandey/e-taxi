import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { rupees } from '../lib/geo';
import { useT } from '../i18n';

const CHIPS = [1000, 2000, 5000]; // ₹10, ₹20, ₹50
const MIN = 1000;
const MAX = 50000;

// Post-trip tip to the captain, debited from the passenger wallet. onTipped(tipPaise).
export default function TipPanel({ rideId, tipPaise, onTipped, compact = false }) {
  const t = useT();
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null); // { code, message }

  if (tipPaise > 0) {
    return <p className="rounded-lg bg-emerald-50 p-2 text-sm font-medium text-emerald-800">♥ {t('tip.done', { amount: rupees(tipPaise) })}</p>;
  }

  async function send(amountPaise) {
    setBusy(true);
    setErr(null);
    try {
      const r = await api('passenger', `/rides/${rideId}/tip`, { method: 'POST', body: { amountPaise } });
      onTipped?.(r.tipPaise ?? amountPaise);
    } catch (e) {
      if (e.code === 'ALREADY_TIPPED') onTipped?.(e.details?.tipPaise ?? amountPaise);
      else setErr({ code: e.code, message: e.code === 'INSUFFICIENT_BALANCE' ? t('tip.lowBalance') : e.message });
    } finally {
      setBusy(false);
    }
  }

  const customPaise = Math.round(Number(custom) * 100);
  const customValid = Number.isFinite(customPaise) && customPaise >= MIN && customPaise <= MAX;

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2 rounded-2xl bg-white p-4 shadow-sm'}>
      <p className="text-sm font-medium">{t('tip.title')}</p>
      <p className="text-xs text-slate-500">{t('tip.subtitle')}</p>
      <div className="grid grid-cols-3 gap-2">
        {CHIPS.map((p) => (
          <button key={p} type="button" disabled={busy} onClick={() => send(p)} className="rounded-full border py-1.5 text-sm hover:bg-brand-50 disabled:opacity-40">{rupees(p)}</button>
        ))}
      </div>
      <div className="flex gap-2">
        <input type="number" min={MIN / 100} max={MAX / 100} step="1" inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value)}
          placeholder={t('tip.custom', { min: rupees(MIN), max: rupees(MAX) })} aria-label={t('tip.customLabel')} className="w-full rounded-lg border px-3 py-2 text-sm" />
        <button type="button" disabled={busy || !customValid} onClick={() => send(customPaise)} className="rounded-lg bg-brand-600 px-4 text-sm font-medium text-white disabled:opacity-40">{t('tip.send')}</button>
      </div>
      {err && (
        <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">
          {err.message}
          {err.code === 'INSUFFICIENT_BALANCE' && <Link to="/passenger/wallet" className="ml-1 font-medium underline">{t('tip.topUp')}</Link>}
        </p>
      )}
    </div>
  );
}

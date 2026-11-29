import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { useT } from '../../i18n';
import PlaceSearch from '../../components/PlaceSearch';

const RADII = [2000, 5000, 10000];

// Daily earnings goal + "go home" destination filter for the captain dashboard.
// refreshKey changes after a ride completes / is paid so today's progress is refetched.
export default function DriveTools({ refreshKey, near }) {
  const [prefs, setPrefs] = useState(null);
  const loadPrefs = useCallback(() => api('captain', '/preferences').then(setPrefs).catch(() => {}), []);
  useEffect(() => { loadPrefs(); }, [loadPrefs]);
  return (
    <>
      <GoalCard refreshKey={refreshKey} onSaved={loadPrefs} />
      {prefs && <DestinationCard prefs={prefs} setPrefs={setPrefs} reload={loadPrefs} near={near} />}
    </>
  );
}

function GoalCard({ refreshKey, onSaved }) {
  const t = useT();
  const [p, setP] = useState(null);
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(() => api('captain', '/goal-progress').then(setP).catch(() => {}), []);
  useEffect(() => { load(); }, [load, refreshKey]);

  async function save(e) {
    e.preventDefault();
    const paise = Math.round(Number(input) * 100);
    if (!Number.isFinite(paise) || paise < 0) return;
    setBusy(true);
    setErr('');
    try {
      await api('captain', '/preferences', { method: 'PUT', body: { dailyGoalPaise: paise } });
      setEditing(false);
      await Promise.all([load(), onSaved?.()]);
    } catch (e2) {
      setErr(e2.details?.[0]?.message || e2.message);
    } finally {
      setBusy(false);
    }
  }

  if (!p) return null;
  const goal = p.dailyGoalPaise || 0;
  const pct = Math.max(0, Math.min(100, Math.round(p.percent ?? (goal ? (p.earnedTodayPaise / goal) * 100 : 0))));
  const startEdit = () => { setInput(goal ? String(goal / 100) : ''); setEditing(true); };

  return (
    <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t('goal.title')}</h2>
        {!editing && <button onClick={startEdit} className="text-xs text-brand-700 hover:underline">{goal ? t('goal.edit') : t('goal.set')}</button>}
      </div>
      <p className="text-sm">
        <b className="text-lg">{rupees(p.earnedTodayPaise)}</b>
        {goal > 0 && <span className="text-slate-500"> / {rupees(goal)}</span>}
      </p>
      {goal > 0 && (
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('goal.title')}>
          <div className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="text-xs text-slate-500">
        {t(p.ridesToday === 1 ? 'earn.trips.one' : 'earn.trips.other', { n: p.ridesToday })}
        {p.tipsTodayPaise > 0 && ` · ${t('goal.tips', { amount: rupees(p.tipsTodayPaise) })}`}
        {goal > 0 && ` · ${pct >= 100 ? t('goal.reached') : t('goal.percent', { n: pct })}`}
      </p>
      {editing && (
        <form onSubmit={save} className="flex gap-2">
          <input type="number" min="0" step="50" inputMode="numeric" autoFocus value={input} onChange={(e) => setInput(e.target.value)}
            placeholder={t('goal.placeholder')} aria-label={t('goal.placeholder')} className="w-full rounded-lg border px-3 py-2 text-sm" />
          <button disabled={busy || input === ''} className="rounded-lg bg-brand-600 px-4 text-sm font-medium text-white disabled:opacity-40">{t('common.save')}</button>
          <button type="button" onClick={() => setEditing(false)} className="rounded-lg border px-3 text-sm">{t('common.cancel')}</button>
        </form>
      )}
      {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
    </section>
  );
}

function DestinationCard({ prefs, setPrefs, reload, near }) {
  const t = useT();
  const dest = prefs.destination;
  const [place, setPlace] = useState(null);
  const [radiusM, setRadiusM] = useState(5000);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const fail = (e) => setErr(e.code === 'DEST_LIMIT' ? t('dest.limit') : e.details?.[0]?.message || e.message);

  async function activate() {
    setBusy(true);
    setErr('');
    try {
      await api('captain', '/destination', { method: 'POST', body: { lat: place.lat, lng: place.lng, address: place.address?.slice(0, 300), radiusM } });
      setPlace(null);
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    setErr('');
    try {
      await api('captain', '/destination', { method: 'DELETE' });
      setPrefs({ ...prefs, destination: null });
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const usesLeft = prefs.destUsesLeft;
  return (
    <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">🏠 {t('dest.title')}</h2>
        {dest?.active && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">● {t('dest.active')}</span>}
      </div>
      <p className="text-xs text-slate-500">{t('dest.hint')}</p>
      {dest?.active ? (
        <div className="space-y-2 text-sm">
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />{dest.address}</p>
          <p className="text-xs text-slate-500">{t('dest.within', { km: (dest.radiusM / 1000).toFixed(0) })}</p>
          <button disabled={busy} onClick={clear} className="w-full rounded-xl border border-red-300 py-2 text-sm text-red-700 disabled:opacity-40">{t('dest.turnOff')}</button>
        </div>
      ) : (
        <div className="space-y-2">
          <PlaceSearch role="captain" label={t('dest.placeholder')} value={place} onSelect={setPlace} near={near} accent="bg-red-600" />
          <label className="flex items-center justify-between gap-2 text-sm">
            <span className="text-slate-600">{t('dest.radius')}</span>
            <select value={radiusM} onChange={(e) => setRadiusM(Number(e.target.value))} className="rounded-lg border px-2 py-1.5">
              {RADII.map((r) => <option key={r} value={r}>{r / 1000} km</option>)}
            </select>
          </label>
          <button disabled={busy || !place || usesLeft === 0} onClick={activate} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">{t('dest.activate')}</button>
        </div>
      )}
      {typeof usesLeft === 'number' && <p className="text-xs text-slate-500">{t('dest.usesLeft', { n: usesLeft })}</p>}
      {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
    </section>
  );
}

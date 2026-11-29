import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { decodePolyline, km, mins, rupees } from '../../lib/geo';
import { useT } from '../../i18n';
import RideMap from '../../components/RideMap';
import PlaceSearch from '../../components/PlaceSearch';
import Modal from '../../components/Modal';
import { stopMarkers } from '../../components/StopList';

const LABEL_ICON = { HOME: '🏠', WORK: '💼', CUSTOM: '★' };
const MIN_AHEAD_MS = 30 * 60 * 1000;
const MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_STOPS = 2;
// datetime-local wants local time without zone: YYYY-MM-DDTHH:mm
const toLocalInput = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
const placeBody = (p) => ({ lat: p.lat, lng: p.lng, address: p.address?.slice(0, 300) });

const DEFAULT_CENTER = { lat: 19.076, lng: 72.8777 }; // Mumbai; replaced by GPS when allowed
let stopSeq = 0;

export default function BookRide({ onBooked }) {
  const t = useT();
  const [center, setCenter] = useState(DEFAULT_CENTER);
  const [pickup, setPickup] = useState(null);
  const [drop, setDrop] = useState(null);
  const [stops, setStops] = useState([]); // [{ key, place|null }]
  const [pinTarget, setPinTarget] = useState('pickup');
  const [estimate, setEstimate] = useState(null);
  const [rates, setRates] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [payment, setPayment] = useState('CASH');
  const [booking, setBooking] = useState(false);
  const [nearby, setNearby] = useState([]);
  const [saved, setSaved] = useState([]);
  const [saving, setSaving] = useState(null); // place being saved
  const [manage, setManage] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState(null); // { code, discountPaise }
  const [promoErr, setPromoErr] = useState('');
  const [mode, setMode] = useState('now');
  const [pickupAt, setPickupAt] = useState('');
  const [scheduledOk, setScheduledOk] = useState('');

  // Only stops with a chosen place are sent; empty rows are ignored until filled.
  const filledStops = useMemo(() => stops.filter((s) => s.place).map((s) => s.place), [stops]);
  const stopsBody = filledStops.map(placeBody);
  const stopsKey = JSON.stringify(stopsBody);

  const loadSaved = useCallback(() => api('passenger', '/saved-places').then(setSaved).catch(() => {}), []);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  useEffect(() => { api('passenger', '/fare/rates').then(setRates).catch(() => {}); }, []);

  // Show nearby e-taxis (coarse positions only) around the pickup / map centre.
  useEffect(() => {
    const at = pickup || center;
    const load = () => api('passenger', `/nearby-captains?lat=${at.lat.toFixed(4)}&lng=${at.lng.toFixed(4)}`)
      .then((d) => setNearby(d.captains.map((c, i) => ({ id: `n${i}`, ...c, color: '#334155', label: t('book.taxiNearby') }))))
      .catch(() => {});
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [pickup, center, t]);

  const reverse = useCallback(async (pt) => {
    try {
      const d = await api('passenger', `/places/reverse?lat=${pt.lat.toFixed(6)}&lng=${pt.lng.toFixed(6)}`);
      return { ...pt, address: d.place?.label || `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}` };
    } catch {
      return { ...pt, address: `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}` };
    }
  }, []);

  async function useCurrentLocation() {
    setError('');
    if (!navigator.geolocation) return setError(t('book.noLocation'));
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const pt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setCenter(pt);
        setPickup(await reverse(pt));
        setPinTarget('drop');
      },
      () => setError(t('book.locationDenied')),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function onMapClick(pt) {
    const place = await reverse(pt);
    if (pinTarget === 'pickup') { setPickup(place); setPinTarget('drop'); } else setDrop(place);
  }

  const addStop = () => setStops((cur) => (cur.length >= MAX_STOPS ? cur : [...cur, { key: ++stopSeq, place: null }]));
  const setStop = (key, place) => setStops((cur) => cur.map((s) => (s.key === key ? { ...s, place } : s)));
  const removeStop = (key) => setStops((cur) => cur.filter((s) => s.key !== key));

  // Re-estimate whenever both points (or the stops) change. The server computes everything.
  useEffect(() => {
    setEstimate(null);
    if (!pickup || !drop) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        const body = { pickup: placeBody(pickup), drop: placeBody(drop), ...(stopsBody.length ? { stops: stopsBody } : {}) };
        const d = await api('passenger', '/fare/estimate', { method: 'POST', body });
        if (!cancelled) setEstimate({ ...d, path: decodePolyline(d.route.polyline) });
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickup, drop, stopsKey]);

  const f = estimate?.fare;

  async function validatePromo(code, farePaise) {
    setPromoErr('');
    try {
      setPromo(await api('passenger', '/promos/validate', { method: 'POST', body: { code, estimateFarePaise: farePaise } }));
    } catch (e) {
      setPromo(null);
      setPromoErr(e.message);
    }
  }
  // A new estimate changes the discount (percent caps, minimum fare), so re-check an applied code.
  useEffect(() => {
    if (f && promo) validatePromo(promo.code, f.totalPaise);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f?.totalPaise]);

  function pickSaved(sp) {
    const place = { lat: sp.lat, lng: sp.lng, address: sp.address || sp.name };
    if (pinTarget === 'pickup') { setPickup(place); setCenter(place); setPinTarget('drop'); } else setDrop(place);
  }

  async function removeSaved(id) {
    try {
      await api('passenger', `/saved-places/${id}`, { method: 'DELETE' });
      await loadSaved();
    } catch (e) {
      setError(e.message);
    }
  }

  async function schedule() {
    setBooking(true);
    setError('');
    setScheduledOk('');
    try {
      const at = new Date(pickupAt).getTime();
      if (!(at >= Date.now() + MIN_AHEAD_MS - 60000 && at <= Date.now() + MAX_AHEAD_MS)) throw new Error(t('book.scheduleRange'));
      await api('passenger', '/scheduled-rides', {
        method: 'POST',
        body: {
          pickup: placeBody(pickup), drop: placeBody(drop), paymentMethod: payment, pickupAt: new Date(at).toISOString(),
          ...(stopsBody.length ? { stops: stopsBody } : {}), ...(promo ? { promoCode: promo.code } : {}),
        },
      });
      setScheduledOk(t('book.scheduledOk', { at: new Date(at).toLocaleString('en-IN') }));
      setPickupAt('');
    } catch (e) {
      setError(e.message);
    } finally {
      setBooking(false);
    }
  }

  async function book() {
    setBooking(true);
    setError('');
    try {
      const ride = await api('passenger', '/rides', { method: 'POST', body: { quoteToken: estimate.quoteToken, paymentMethod: payment, ...(promo ? { promoCode: promo.code } : {}) } });
      onBooked?.(ride);
    } catch (e) {
      if (e.code === 'QUOTE_INVALID') setEstimate(null);
      setError(e.message);
    } finally {
      setBooking(false);
    }
  }

  const markers = [...nearby, ...stopMarkers(filledStops, t)];
  const payLabel = (m) => t(`pay.${m}`);

  return (
    <div className="flex h-[calc(100vh-57px)] flex-col lg:flex-row">
      <aside className="order-2 space-y-4 overflow-y-auto bg-slate-50 p-4 lg:order-1 lg:w-[400px]">
        <div className="space-y-2">
          <PlaceSearch label={t('book.pickupPlaceholder')} value={pickup} onSelect={(p) => { setPickup(p); setCenter(p); }} near={center} accent="bg-emerald-500" />
          {stops.map((s, i) => (
            <div key={s.key} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <PlaceSearch label={t('stop.placeholder', { n: i + 1 })} value={s.place} onSelect={(p) => setStop(s.key, p)} near={center} accent="bg-amber-500" />
              </div>
              <button type="button" onClick={() => removeStop(s.key)} aria-label={t('stop.remove', { n: i + 1 })} className="rounded-full px-2 text-xl text-slate-500 hover:bg-slate-200">×</button>
            </div>
          ))}
          <PlaceSearch label={t('book.dropPlaceholder')} value={drop} onSelect={setDrop} near={center} accent="bg-red-600" />
          {stops.length < MAX_STOPS && (
            <button type="button" onClick={addStop} className="text-sm font-medium text-brand-700 hover:underline">+ {t('stop.add')}</button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {saved.map((sp) => (
            <button key={sp.id} onClick={() => pickSaved(sp)} title={sp.address} className="rounded-full bg-white px-3 py-1 shadow-sm hover:bg-slate-100">
              {LABEL_ICON[sp.label] || '★'} {sp.name}
            </button>
          ))}
          {[['pickup', pickup], ['drop', drop]].filter(([, p]) => p).map(([k, p]) => (
            <button key={k} onClick={() => setSaving(p)} className="rounded-full border border-dashed px-3 py-1 text-slate-600 hover:bg-white">☆ {t(`book.save.${k}`)}</button>
          ))}
          {saved.length > 0 && <button onClick={() => setManage(true)} className="text-xs text-brand-700 underline">{t('book.manage')}</button>}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button onClick={useCurrentLocation} className="rounded-lg border bg-white px-3 py-1.5 hover:bg-slate-100">📍 {t('book.useLocation')}</button>
          <span className="text-slate-500">{t('book.tapMap')}</span>
          {['pickup', 'drop'].map((k) => (
            <button key={k} onClick={() => setPinTarget(k)} className={`rounded-full px-3 py-1 ${pinTarget === k ? 'bg-brand-600 text-white' : 'bg-white shadow-sm'}`}>{t(`ride.${k}`)}</button>
          ))}
        </div>

        {loading && <p className="text-sm text-slate-500">{t('book.calculating')}</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}

        {f && (
          <section className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex items-baseline justify-between">
              <h2 className="font-semibold">⚡ E-Taxi</h2>
              <p className="text-2xl font-bold">{rupees(f.totalPaise)}</p>
            </div>
            <p className="text-sm text-slate-500">{km(f.distanceM)} · {t('book.about', { time: mins(f.durationS) })}{filledStops.length > 0 ? ` · ${t('stop.count', { n: filledStops.length })}` : ''}</p>
            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between"><dt>{t('fare.basePaise')}</dt><dd>{rupees(f.breakdown.basePaise)}</dd></div>
              <div className="flex justify-between"><dt>{t('fare.distanceDetail', { km: km(f.distanceM), rate: rupees(f.rates.perKmPaise) })}</dt><dd>{rupees(f.breakdown.distancePaise)}</dd></div>
              <div className="flex justify-between"><dt>{t('fare.timeDetail', { min: mins(f.durationS), rate: rupees(f.rates.perMinPaise) })}</dt><dd>{rupees(f.breakdown.timePaise)}</dd></div>
              {f.breakdown.stopsPaise > 0 && <div className="flex justify-between"><dt>{t('fare.stopsPaise')}</dt><dd>{rupees(f.breakdown.stopsPaise)}</dd></div>}
              {f.breakdown.minimumApplied && <div className="flex justify-between text-amber-700"><dt>{t('fare.minimumApplied')}</dt><dd>{rupees(f.rates.minFarePaise)}</dd></div>}
              {f.breakdown.roundingPaise !== 0 && <div className="flex justify-between text-slate-500"><dt>{t('fare.roundingPaise')}</dt><dd>{rupees(f.breakdown.roundingPaise)}</dd></div>}
            </dl>
            <p className="mt-3 rounded-lg bg-brand-50 p-2 text-xs text-brand-700">{t('book.noSurge')}</p>
            {promo && (
              <div className="mt-2 flex justify-between text-sm text-emerald-700">
                <span>{t('book.promo', { code: promo.code })}</span><span>−{rupees(promo.discountPaise)}</span>
              </div>
            )}
            {promo && <div className="flex justify-between font-semibold"><span>{t('book.youPay')}</span><span>{rupees(Math.max(0, f.totalPaise - promo.discountPaise))}</span></div>}
            <form onSubmit={(e) => { e.preventDefault(); if (promoInput.trim()) validatePromo(promoInput.trim().toUpperCase(), f.totalPaise); }} className="mt-3 flex gap-2">
              <input value={promoInput} maxLength={20} onChange={(e) => setPromoInput(e.target.value)} placeholder={t('book.promoCode')} aria-label={t('book.promoCode')} className="w-full rounded-lg border px-3 py-2 text-sm uppercase" />
              {promo
                ? <button type="button" onClick={() => { setPromo(null); setPromoInput(''); }} className="rounded-lg border px-3 text-sm">{t('common.remove')}</button>
                : <button disabled={!promoInput.trim()} className="rounded-lg bg-brand-600 px-4 text-sm font-medium text-white disabled:opacity-40">{t('common.apply')}</button>}
            </form>
            {promoErr && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">{promoErr}</p>}
            <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label={t('book.paymentMethod')}>
              {['CASH', 'UPI', 'WALLET'].map((m) => (
                <button key={m} role="radio" aria-checked={payment === m} onClick={() => setPayment(m)}
                  className={`rounded-lg border py-2 text-sm capitalize ${payment === m ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'bg-white'}`}>
                  {payLabel(m)}
                </button>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('book.when')}>
              {[['now', t('book.rideNow')], ['later', t('book.schedule')]].map(([m, l]) => (
                <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                  className={`rounded-lg border py-2 text-sm ${mode === m ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'bg-white'}`}>{l}</button>
              ))}
            </div>
            {mode === 'now' ? (
              <button onClick={book} disabled={booking} className="mt-3 w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-50">
                {booking ? t('book.booking') : t('book.bookFor', { amount: rupees(Math.max(0, f.totalPaise - (promo?.discountPaise || 0))) })}
              </button>
            ) : (
              <>
                <label className="mt-3 block text-sm">
                  <span className="text-slate-600">{t('book.pickupTime')}</span>
                  <input type="datetime-local" value={pickupAt} onChange={(e) => setPickupAt(e.target.value)}
                    min={toLocalInput(Date.now() + MIN_AHEAD_MS)} max={toLocalInput(Date.now() + MAX_AHEAD_MS)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                </label>
                <p className="mt-1 text-xs text-slate-500">{t('book.scheduleHint')}</p>
                <button onClick={schedule} disabled={booking || !pickupAt} className="mt-3 w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">
                  {booking ? t('book.scheduling') : t('book.scheduleRide')}
                </button>
              </>
            )}
            {scheduledOk && <p role="status" className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{scheduledOk}</p>}
          </section>
        )}

        {rates && !f && (
          <p className="text-xs text-slate-500">
            {t('book.rates', { base: rupees(rates.baseFarePaise), km: rupees(rates.perKmPaise), min: rupees(rates.perMinPaise), minimum: rupees(rates.minFarePaise) })}
          </p>
        )}
      </aside>
      {saving && <SavePlaceModal place={saving} onClose={() => setSaving(null)} onSaved={() => { setSaving(null); loadSaved(); }} />}
      {manage && (
        <Modal title={t('book.savedPlaces')} onClose={() => setManage(false)}>
          <ul className="divide-y text-sm">
            {saved.length === 0 && <li className="py-2 text-slate-500">{t('book.noSaved')}</li>}
            {saved.map((sp) => (
              <li key={sp.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-medium">{LABEL_ICON[sp.label] || '★'} {sp.name}</p>
                  <p className="truncate text-xs text-slate-500">{sp.address}</p>
                </div>
                <button onClick={() => removeSaved(sp.id)} className="rounded-lg border border-red-300 px-3 py-1 text-red-700">{t('common.delete')}</button>
              </li>
            ))}
          </ul>
        </Modal>
      )}

      <div className="order-1 h-[45vh] lg:order-2 lg:h-auto lg:flex-1">
        <RideMap center={center} pickup={pickup} drop={drop} route={estimate?.path || []} onMapClick={onMapClick} extraMarkers={markers} />
      </div>
    </div>
  );
}

function SavePlaceModal({ place, onClose, onSaved }) {
  const t = useT();
  const [label, setLabel] = useState('HOME');
  const [name, setName] = useState(t('place.HOME'));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('passenger', '/saved-places', { method: 'POST', body: { label, name: name.trim(), ...placeBody(place) } });
      onSaved();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t('book.savePlace')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p className="text-slate-600">{place.address}</p>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t('book.label')}>
          {['HOME', 'WORK', 'CUSTOM'].map((l) => (
            <button key={l} type="button" role="radio" aria-checked={label === l} onClick={() => { setLabel(l); setName(l === 'CUSTOM' ? '' : t(`place.${l}`)); }}
              className={`rounded-lg border py-2 ${label === l ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'bg-white'}`}>{LABEL_ICON[l]} {t(`place.${l}`)}</button>
          ))}
        </div>
        <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('book.name')} aria-label={t('book.name')} className="w-full rounded-lg border px-3 py-2" />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button disabled={busy || !name.trim()} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">{t('common.save')}</button>
      </form>
    </Modal>
  );
}

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { getSocket, emitAck } from '../../lib/socket';
import { decodePolyline, km, mins, rupees } from '../../lib/geo';
import { payWithRazorpay, newIdempotencyKey } from '../../lib/razorpay';
import { useT } from '../../i18n';
import RideMap from '../../components/RideMap';
import ChatPanel from '../../components/ChatPanel';
import RatingModal from '../../components/RatingModal';
import SosButton from '../../components/SosButton';
import TipPanel from '../../components/TipPanel';
import StopList, { stopMarkers } from '../../components/StopList';

const ACTIVE = ['ACCEPTED', 'ARRIVED', 'STARTED'];

// Live ride view for the passenger: status, captain, OTP, ETA and moving captain marker.
export default function RideTracker({ rideId, onDone }) {
  const t = useT();
  const [ride, setRide] = useState(null);
  const [captainLoc, setCaptainLoc] = useState(null);
  const [etaS, setEtaS] = useState(null);
  const [err, setErr] = useState('');
  const [paying, setPaying] = useState(false);
  const [share, setShare] = useState(null); // { token, expiresAt }
  const [copied, setCopied] = useState(false);
  const [rated, setRated] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api('passenger', `/rides/${rideId}`).then((r) => {
      if (!alive) return;
      setRide(r);
      if (r.captainLocation) setCaptainLoc(r.captainLocation);
    }).catch((e) => setErr(e.message));
    load();

    const s = getSocket('passenger');
    const subscribe = () => emitAck(s, 'ride:subscribe', { rideId });
    subscribe();
    s.on('connect', subscribe);
    const onUpdate = (p) => {
      if (p.rideId !== rideId) return;
      if (p.etaS) setEtaS(p.etaS);
      load();
    };
    const onLoc = (p) => {
      if (p.rideId !== rideId) return;
      setCaptainLoc({ lat: p.lat, lng: p.lng });
      if (p.etaS) setEtaS(p.etaS);
    };
    s.on('ride:update', onUpdate);
    s.on('ride:searching', onUpdate);
    s.on('ride:location', onLoc);
    s.on('payment:update', onUpdate);
    s.on('payment:required', onUpdate);
    return () => {
      alive = false;
      s.off('connect', subscribe);
      s.off('ride:update', onUpdate);
      s.off('ride:searching', onUpdate);
      s.off('ride:location', onLoc);
      s.off('payment:update', onUpdate);
      s.off('payment:required', onUpdate);
      emitAck(s, 'ride:unsubscribe', { rideId });
    };
  }, [rideId]);

  async function cancel() {
    if (!window.confirm(t('ride.cancelConfirm'))) return;
    try {
      const r = await api('passenger', `/rides/${rideId}/cancel`, { method: 'POST', body: {} });
      setRide(r);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function pay(method) {
    setPaying(true);
    setErr('');
    try {
      const key = newIdempotencyKey();
      const r = await api('passenger', `/rides/${rideId}/pay`, { method: 'POST', body: { method }, headers: { 'Idempotency-Key': key } });
      if (method === 'UPI' && r.orderId) await payWithRazorpay(r, { description: 'E-Taxi ride' });
      setRide(await api('passenger', `/rides/${rideId}`));
    } catch (e) {
      setErr(e.message);
    } finally {
      setPaying(false);
    }
  }

  async function startShare() {
    setErr('');
    try {
      const d = await api('passenger', `/rides/${rideId}/share`, { method: 'POST' });
      setShare(d);
      copyLink(d.token);
    } catch (e) {
      setErr(e.message);
    }
  }
  async function copyLink(token) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/share/${token}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* link is still shown for manual copy */ }
  }
  async function revokeShare() {
    try {
      await api('passenger', `/rides/${rideId}/share`, { method: 'DELETE' });
      setShare(null);
    } catch (e) {
      setErr(e.message);
    }
  }

  if (!ride) return <p className="p-6 text-slate-500">{err || t('ride.loading')}</p>;
  const terminal = ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN'].includes(ride.status);
  const canCancel = ['SEARCHING', 'ACCEPTED', 'ARRIVED'].includes(ride.status);
  const route = decodePolyline(ride.routePolyline);
  const stops = ride.stops || [];
  const markers = [
    ...stopMarkers(stops, t),
    ...(captainLoc && !terminal ? [{ id: 'cap', ...captainLoc, color: '#0f172a', label: t('ride.yourTaxi') }] : []),
  ];
  const setTip = (tipPaise) => setRide((r) => ({ ...r, tipPaise }));

  return (
    <div className="flex h-[calc(100vh-57px)] flex-col lg:flex-row">
      <aside className="order-2 space-y-4 overflow-y-auto bg-slate-50 p-4 lg:order-1 lg:w-[400px]">
        <section className="rounded-2xl bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">{t('ride.statusLabel')}</p>
          <h2 className="text-lg font-semibold">{t(`ride.label.${ride.status}`)}</h2>
          {ride.status === 'SEARCHING' && <div className="mt-2 h-1 w-full overflow-hidden rounded bg-slate-200"><div className="h-full w-1/3 animate-pulse bg-brand-500" /></div>}
          {etaS && ['ACCEPTED', 'STARTED'].includes(ride.status) && (
            <p className="mt-1 text-sm text-slate-600">{t(ride.status === 'ACCEPTED' ? 'ride.arrivingIn' : 'ride.reachingIn', { time: mins(etaS) })}</p>
          )}
        </section>

        {ride.otp && (
          <section className="rounded-2xl bg-brand-600 p-4 text-white shadow-sm">
            <p className="text-sm">{t('ride.otpHint')}</p>
            <p className="mt-1 text-4xl font-bold tracking-[0.4em]">{ride.otp}</p>
          </section>
        )}

        {ride.captain && (
          <section className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="font-medium">{ride.captain.name} {ride.captain.rating ? `· ★ ${ride.captain.rating.toFixed(1)}` : ''}</p>
            {ride.captain.vehicle && <p className="text-sm text-slate-600">⚡ {ride.captain.vehicle.model} · <span className="font-mono">{ride.captain.vehicle.number}</span></p>}
          </section>
        )}

        <section className="space-y-1 rounded-2xl bg-white p-4 text-sm shadow-sm">
          <StopList pickup={ride.pickup} drop={ride.drop} stops={stops} currentStopIndex={ride.currentStopIndex} showProgress={ride.status === 'STARTED'} />
          <p className="pt-2 text-slate-500">{km(ride.estDistanceM)} · {t(`pay.${ride.paymentMethod}`)}</p>
          <p className="text-lg font-semibold">{rupees(ride.finalFarePaise ?? ride.estFarePaise)} {ride.finalFarePaise === null && <span className="text-xs font-normal text-slate-500">{t('ride.fixedFare')}</span>}</p>
          {ride.fareBreakdown?.routeChanged && <p className="text-xs text-amber-700">{t('ride.routeChanged')}</p>}
          {ride.discountPaise > 0 && <p className="text-sm text-emerald-700">{t('ride.promoDiscount')}: −{rupees(ride.discountPaise)}</p>}
          {ride.cancellationFeePaise > 0 && <p className="text-xs text-red-700">{t('ride.cancelFee')}: {rupees(ride.cancellationFeePaise)}</p>}
        </section>

        {ACTIVE.includes(ride.status) && (
          <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
            <SosButton role="passenger" rideId={rideId} />
            {share ? (
              <div className="space-y-2 text-sm">
                <p className="break-all rounded-lg bg-slate-50 p-2 font-mono text-xs">{`${window.location.origin}/share/${share.token}`}</p>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => copyLink(share.token)} className="rounded-xl border py-2">{copied ? t('common.copied') : t('ride.copyLink')}</button>
                  <button onClick={revokeShare} className="rounded-xl border border-red-300 py-2 text-red-700">{t('ride.stopSharing')}</button>
                </div>
                {share.expiresAt && <p className="text-xs text-slate-500">{t('ride.linkExpires', { at: new Date(share.expiresAt).toLocaleString('en-IN') })}</p>}
              </div>
            ) : (
              <button onClick={startShare} className="w-full rounded-xl border py-2 text-sm">{t('ride.share')}</button>
            )}
          </section>
        )}
        {ride.captain && ['ACCEPTED', 'ARRIVED', 'STARTED', 'COMPLETED', 'CANCELLED'].includes(ride.status) && <ChatPanel role="passenger" rideId={rideId} status={ride.status} />}

        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        {ride.status === 'COMPLETED' && (
          <section className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
            {ride.paymentStatus === 'PAID' ? (
              <p className="rounded-lg bg-emerald-50 p-2 text-sm font-medium text-emerald-800">✓ {t('ride.paid', { amount: rupees(ride.finalFarePaise) })}</p>
            ) : ride.paymentMethod === 'CASH' ? (
              <p className="text-sm">{t('ride.payCash', { amount: rupees(ride.finalFarePaise) })}</p>
            ) : (
              <>
                <p className="text-sm">{t('ride.amountDue')}: <b>{rupees(ride.finalFarePaise)}</b></p>
                <button disabled={paying} onClick={() => pay('UPI')} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-50">{t('pay.viaUpi')}</button>
                <button disabled={paying} onClick={() => pay('WALLET')} className="w-full rounded-xl border py-2 text-sm disabled:opacity-50">{t('pay.fromWallet')}</button>
              </>
            )}
            <Link to={`/passenger/receipt/${rideId}`} className="block w-full rounded-xl border py-2 text-center text-sm">{t('ride.viewReceipt')}</Link>
          </section>
        )}
        {ride.status === 'COMPLETED' && ride.captain && <TipPanel rideId={rideId} tipPaise={ride.tipPaise} onTipped={setTip} />}
        {canCancel && <button onClick={cancel} className="w-full rounded-xl border border-red-300 py-2 text-red-700">{t('ride.cancel')}</button>}
        {ride.status === 'COMPLETED' && ride.myRating && <p className="text-center text-sm text-slate-600">{t('ride.youRated')} {'★'.repeat(ride.myRating)}</p>}
        {ride.status === 'COMPLETED' && ride.myRating == null && ride.captain && !rated && (
          <RatingModal role="passenger" rideId={rideId} tipPaise={ride.tipPaise} onTipped={setTip}
            onDone={(stars) => { setRated(true); if (stars) setRide((r) => ({ ...r, myRating: stars })); }} />
        )}
        {terminal && <button onClick={onDone} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white">{t('ride.bookAnother')}</button>}
      </aside>
      <div className="order-1 h-[45vh] lg:order-2 lg:h-auto lg:flex-1">
        <RideMap center={ride.pickup} pickup={ride.pickup} drop={ride.drop} route={route} extraMarkers={markers} />
      </div>
    </div>
  );
}

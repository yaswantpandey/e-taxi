import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { getSocket, emitAck } from '../../lib/socket';
import { decodePolyline, km, rupees } from '../../lib/geo';
import { useT } from '../../i18n';
import RideMap from '../../components/RideMap';
import CaptainOnboarding from './Onboarding';
import ChatPanel from '../../components/ChatPanel';
import RatingModal from '../../components/RatingModal';
import SosButton from '../../components/SosButton';
import StopList, { nextStopIndex, stopMarkers } from '../../components/StopList';
import DriveTools from './DriveTools';

const SEND_EVERY_MS = 3000;

export default function CaptainHome() {
  const t = useT();
  const [ob, setOb] = useState(null);
  const [myRating, setMyRating] = useState(null);
  useEffect(() => { api('captain', '/onboarding').then(setOb).catch(() => setOb(false)); }, []);
  // Own rating lives on its own endpoint; ratingAvg is null until the first rating.
  useEffect(() => {
    if (ob?.approvalStatus === 'APPROVED') api('captain', '/profile-rating').then((r) => setMyRating(r.ratingAvg)).catch(() => {});
  }, [ob?.approvalStatus]);
  if (ob === null) return <p className="p-8 text-center text-slate-500">{t('common.loading')}</p>;
  if (!ob || ob.approvalStatus !== 'APPROVED') return <CaptainOnboarding />;
  return <CaptainDashboard initialOnline={ob.isOnline} myRating={myRating} />;
}

export function CaptainDashboard({ initialOnline, myRating }) {
  const t = useT();
  const [online, setOnline] = useState(initialOnline);
  const [me, setMe] = useState(null); // last GPS fix
  const [offer, setOffer] = useState(null);
  const [ride, setRide] = useState(null);
  const [nav, setNav] = useState([]);
  const [otp, setOtp] = useState('');
  const [msg, setMsg] = useState(null);
  const [now, setNow] = useState(Date.now());
  const lastSent = useRef(0);
  const [ratedRide, setRatedRide] = useState(null); // ride id rated or skipped this session

  const loadRide = useCallback(async () => {
    const d = await api('captain', '/rides/active');
    setRide(d.ride);
    return d.ride;
  }, []);

  useEffect(() => {
    loadRide().catch(() => {});
    api('captain', '/offers/current').then((d) => setOffer(d.offer)).catch(() => {});
  }, [loadRide]);

  // Socket: offers + ride updates.
  useEffect(() => {
    const s = getSocket('captain');
    const onOffer = (o) => setOffer(o);
    const onGone = (o) => setOffer((cur) => (cur && cur.offerId === o.offerId ? null : cur));
    // Refetch the specific ride: once COMPLETED it is no longer "active", but the captain still
    // needs it on screen to collect cash / see payment.
    const onUpdate = (p) => (p?.rideId
      ? api('captain', `/rides/${p.rideId}`).then(setRide).catch(() => {})
      : loadRide().catch(() => {}));
    // Online payment confirmed by the server (verified + webhook) — update the completed ride in place.
    const onPayment = (p) => setRide((cur) => (cur && cur.id === p.rideId ? { ...cur, paymentStatus: p.status === 'PAID' ? 'PAID' : cur.paymentStatus } : cur));
    s.on('offer:new', onOffer);
    s.on('offer:expired', onGone);
    s.on('offer:withdrawn', onGone);
    s.on('ride:update', onUpdate);
    s.on('payment:update', onPayment);
    return () => { s.off('offer:new', onOffer); s.off('offer:expired', onGone); s.off('offer:withdrawn', onGone); s.off('ride:update', onUpdate); s.off('payment:update', onPayment); };
  }, [loadRide]);

  // Share location ONLY while online. Watch stops (and nothing is sent) when offline.
  useEffect(() => {
    if (!online || !navigator.geolocation) return undefined;
    const s = getSocket('captain');
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, ts: Date.now() };
        setMe(fix);
        if (fix.ts - lastSent.current < SEND_EVERY_MS) return;
        lastSent.current = fix.ts;
        const payload = { ...fix };
        if (Number.isFinite(pos.coords.speed)) payload.speedKmh = Math.min(400, Math.max(0, pos.coords.speed * 3.6));
        if (Number.isFinite(pos.coords.heading)) payload.heading = Math.round(pos.coords.heading) % 360;
        emitAck(s, 'captain:location', payload);
      },
      () => setMsg({ err: t('cap.locationOnline') }),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
    return () => navigator.geolocation.clearWatch(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  // Offer countdown.
  useEffect(() => {
    if (!offer) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [offer]);
  const secsLeft = offer ? Math.max(0, Math.ceil((new Date(offer.expiresAt).getTime() - now) / 1000)) : 0;
  useEffect(() => { if (offer && secsLeft === 0) setOffer(null); }, [offer, secsLeft]);

  const stops = ride?.stops || [];
  const nextStop = ride ? nextStopIndex(stops, ride.currentStopIndex) : -1;

  // Navigation route: to pickup before the trip, then each pending stop in order, then the drop.
  useEffect(() => {
    if (!ride || !me) return setNav([]);
    const target = ride.status === 'STARTED' ? (nextStop >= 0 ? stops[nextStop] : ride.drop) : ride.pickup;
    const q = new URLSearchParams({ fromLat: me.lat.toFixed(6), fromLng: me.lng.toFixed(6), toLat: target.lat, toLng: target.lng });
    api('captain', `/navigation/route?${q}`).then((r) => setNav(decodePolyline(r.polyline))).catch(() => setNav([]));
    // Recompute on status / stop change only (not every GPS tick) to respect OSRM limits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride?.id, ride?.status, nextStop, Boolean(me)]);

  async function toggleOnline() {
    setMsg(null);
    try {
      if (online) {
        await api('captain', '/availability', { method: 'POST', body: { online: false } });
        setOnline(false);
      } else {
        const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 10000 }));
        await api('captain', '/availability', { method: 'POST', body: { online: true, lat: pos.coords.latitude, lng: pos.coords.longitude } });
        setOnline(true);
      }
    } catch (e) {
      setMsg({ err: e.message || t('cap.locationRequired') });
    }
  }

  async function act(fn) {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      const left = e.details?.attemptsLeft;
      setMsg({ err: left !== undefined ? `${e.message}. ${t('cap.attemptsLeft', { n: left })}` : e.message });
    }
  }
  const respond = (accept) => act(async () => {
    const id = offer.offerId;
    setOffer(null);
    const r = await api('captain', `/offers/${id}/${accept ? 'accept' : 'reject'}`, { method: 'POST' });
    if (accept) setRide(r);
  });
  const rideAction = (path, body) => act(async () => setRide(await api('captain', `/rides/${ride.id}/${path}`, { method: 'POST', body })));
  // Response shape may be the ride or a small ack; refetch when it isn't a ride.
  const reachStop = (index) => act(async () => {
    const r = await api('captain', `/rides/${ride.id}/stops/${index}/reached`, { method: 'POST' });
    setRide(r?.id ? r : await api('captain', `/rides/${ride.id}`));
  });

  const center = me || ride?.pickup || { lat: 19.076, lng: 72.8777 };
  const markers = [
    ...stopMarkers(ride ? stops : offer?.stops || [], t),
    ...(me ? [{ id: 'me', ...me, color: '#0f172a', label: t('cap.you') }] : []),
  ];
  const done = ride && ['COMPLETED', 'CANCELLED'].includes(ride.status);
  // Refetch goal progress whenever a ride completes or gets paid.
  const goalKey = ride?.status === 'COMPLETED' ? `${ride.id}:${ride.paymentStatus}` : 'idle';

  return (
    <div className="flex h-[calc(100vh-57px)] flex-col lg:flex-row">
      <aside className="order-2 space-y-4 overflow-y-auto bg-slate-50 p-4 lg:order-1 lg:w-[400px]">
        <section className="flex items-center justify-between rounded-2xl bg-white p-4 shadow-sm">
          <div>
            <p className="font-semibold">{online ? t('cap.online') : t('cap.offline')}</p>
            <p className="text-xs text-slate-500">{online ? t('cap.sharing') : t('cap.notSharing')}</p>
            {typeof myRating === 'number' && <p className="text-xs text-slate-600">{t('cap.yourRating')} ★ {myRating.toFixed(1)}</p>}
          </div>
          <button onClick={toggleOnline} disabled={ride && !done} className={`rounded-full px-5 py-2 font-medium text-white disabled:opacity-40 ${online ? 'bg-slate-700' : 'bg-brand-600'}`}>
            {online ? t('cap.goOffline') : t('cap.goOnline')}
          </button>
        </section>

        {offer && (
          <section className="rounded-2xl border-2 border-brand-500 bg-white p-4 shadow-lg" role="alertdialog" aria-label={t('cap.newRequest')}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{t('cap.newRequest')}</h2>
              <span className="rounded-full bg-brand-50 px-3 py-1 font-mono text-brand-700">{secsLeft}s</span>
            </div>
            <p className="mt-2 text-2xl font-bold">{rupees(offer.estFarePaise)}</p>
            <p className="text-sm text-slate-600">{t('cap.offerMeta', { trip: km(offer.estDistanceM), pickup: km(offer.distanceToPickupM), pay: t(`pay.${offer.paymentMethod}`) })}</p>
            <div className="mt-2 text-sm">
              <StopList pickup={offer.pickup} drop={offer.drop} stops={offer.stops || []} />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button onClick={() => respond(false)} className="rounded-xl border py-3">{t('cap.reject')}</button>
              <button onClick={() => respond(true)} className="rounded-xl bg-brand-600 py-3 font-semibold text-white">{t('cap.accept')}</button>
            </div>
          </section>
        )}

        {ride && (
          <section className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{t('cap.rideStatus', { status: t(`ride.status.${ride.status}`) })}</h2>
              <span className="font-semibold">{rupees(ride.finalFarePaise ?? ride.estFarePaise)}</span>
            </div>
            <p className="text-sm">{t('cap.passenger')}: {ride.passenger?.name}{typeof ride.passenger?.rating === 'number' ? ` · ★ ${ride.passenger.rating.toFixed(1)}` : ''}</p>
            <div className="text-sm">
              <StopList pickup={ride.pickup} drop={ride.drop} stops={stops} currentStopIndex={ride.currentStopIndex} showProgress={ride.status === 'STARTED'} />
            </div>

            {ride.status === 'ACCEPTED' && <button onClick={() => rideAction('arrived')} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white">{t('cap.arrived')}</button>}
            {ride.status === 'ARRIVED' && (
              <form onSubmit={(e) => { e.preventDefault(); rideAction('start', { otp }); setOtp(''); }} className="flex gap-2">
                <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" placeholder={t('cap.otp')} aria-label={t('cap.otp')} className="w-full rounded-xl border px-3 py-2 tracking-[0.4em]" />
                <button disabled={otp.length !== 4} className="rounded-xl bg-brand-600 px-4 font-semibold text-white disabled:opacity-40">{t('cap.start')}</button>
              </form>
            )}
            {ride.status === 'STARTED' && nextStop >= 0 && (
              <button onClick={() => reachStop(nextStop)} className="w-full rounded-xl bg-amber-500 py-3 font-semibold text-white">{t('stop.reachedN', { n: nextStop + 1 })}</button>
            )}
            {ride.status === 'STARTED' && (
              <button onClick={() => rideAction('complete')} className={nextStop >= 0 ? 'w-full rounded-xl border py-2 text-sm' : 'w-full rounded-xl bg-brand-600 py-3 font-semibold text-white'}>{t('cap.complete')}</button>
            )}
            {['ACCEPTED', 'ARRIVED'].includes(ride.status) && (
              <button onClick={() => window.confirm(t('ride.cancelConfirm')) && rideAction('cancel', {})} className="w-full rounded-xl border border-red-300 py-2 text-sm text-red-700">{t('ride.cancel')}</button>
            )}
            {ride.status === 'COMPLETED' && (ride.paymentStatus === 'PAID' ? (
              <p className="rounded-lg bg-emerald-50 p-2 text-sm font-medium text-emerald-800">✓ {t('cap.paid', { amount: rupees(ride.finalFarePaise), pay: t(`pay.${ride.paymentMethod}`) })}</p>
            ) : ride.paymentMethod === 'CASH' ? (
              <button onClick={() => window.confirm(t('cap.cashConfirm', { amount: rupees(ride.finalFarePaise) })) && act(async () => { await api('captain', `/rides/${ride.id}/cash-collected`, { method: 'POST' }); setRide({ ...ride, paymentStatus: 'PAID' }); })}
                className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white">
                {t('cap.cashCollected', { amount: rupees(ride.finalFarePaise) })}
              </button>
            ) : (
              <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">{t('cap.waitingPay', { amount: rupees(ride.finalFarePaise), pay: t(`pay.${ride.paymentMethod}`) })}</p>
            ))}
            {ride.status === 'COMPLETED' && ride.tipPaise > 0 && <p className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800">♥ {t('cap.tipped', { amount: rupees(ride.tipPaise) })}</p>}
            {ride.status === 'COMPLETED' && <Link to={`/captain/receipt/${ride.id}`} className="block w-full rounded-xl border py-2 text-center text-sm">{t('ride.viewReceipt')}</Link>}
            {['ACCEPTED', 'ARRIVED', 'STARTED'].includes(ride.status) && <SosButton role="captain" rideId={ride.id} />}
            {done && <button onClick={() => setRide(null)} className="w-full rounded-xl border py-2 text-sm">{t('cap.back')}</button>}
          </section>
        )}

        {ride && ride.status !== 'SEARCHING' && <ChatPanel role="captain" rideId={ride.id} status={ride.status} />}
        {ride?.status === 'COMPLETED' && ride.myRating == null && ratedRide !== ride.id && (
          <RatingModal role="captain" rideId={ride.id} onDone={(stars) => { setRatedRide(ride.id); if (stars) setRide((r) => (r ? { ...r, myRating: stars } : r)); }} />
        )}
        {!offer && !ride && online && <p className="text-center text-sm text-slate-500">{t('cap.waiting')}</p>}
        {msg && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{msg.err}</p>}
        {(!ride || done) && <DriveTools refreshKey={goalKey} near={me} />}
      </aside>
      <div className="order-1 h-[45vh] lg:order-2 lg:h-auto lg:flex-1">
        <RideMap center={center} pickup={ride?.pickup || offer?.pickup} drop={ride?.drop || offer?.drop} route={nav} extraMarkers={markers} />
      </div>
    </div>
  );
}

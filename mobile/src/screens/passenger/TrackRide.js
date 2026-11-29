import { useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { api, newIdempotencyKey } from '../../lib/api';
import { getSocket, emitAck } from '../../lib/socket';
import { decodePolyline, km, mins, rupees } from '../../lib/format';
import { payWithRazorpay, upiAvailable } from '../../lib/payments';
import OsmMap from '../../components/OsmMap';
import { Button, Card, Msg, Muted, Screen, colors, styles } from '../../components/ui';

const LABEL = {
  SEARCHING: 'Finding the nearest e-taxi…', ACCEPTED: 'Captain is on the way', ARRIVED: 'Captain has arrived',
  STARTED: 'On trip', COMPLETED: 'Trip completed', CANCELLED: 'Ride cancelled', NO_CAPTAIN: 'No e-taxi available right now',
};

export default function TrackRide({ rideId, onDone }) {
  const [ride, setRide] = useState(null);
  const [captainLoc, setCaptainLoc] = useState(null);
  const [etaS, setEtaS] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api(`/rides/${rideId}`).then((r) => { if (alive) { setRide(r); if (r.captainLocation) setCaptainLoc(r.captainLocation); } }).catch((e) => setMsg({ err: e.message }));
    load();
    const s = getSocket();
    const subscribe = () => emitAck(s, 'ride:subscribe', { rideId });
    subscribe();
    const onUpdate = (p) => { if (p.rideId === rideId) { if (p.etaS) setEtaS(p.etaS); load(); } };
    const onLoc = (p) => { if (p.rideId === rideId) { setCaptainLoc({ lat: p.lat, lng: p.lng }); if (p.etaS) setEtaS(p.etaS); } };
    s.on('connect', subscribe);
    ['ride:update', 'ride:searching', 'payment:update', 'payment:required'].forEach((e) => s.on(e, onUpdate));
    s.on('ride:location', onLoc);
    return () => {
      alive = false;
      s.off('connect', subscribe);
      ['ride:update', 'ride:searching', 'payment:update', 'payment:required'].forEach((e) => s.off(e, onUpdate));
      s.off('ride:location', onLoc);
      emitAck(s, 'ride:unsubscribe', { rideId });
    };
  }, [rideId]);

  function cancel() {
    Alert.alert('Cancel ride?', 'A fee may apply if the captain is already on the way for more than 2 minutes.', [
      { text: 'Keep ride', style: 'cancel' },
      { text: 'Cancel ride', style: 'destructive', onPress: () => api(`/rides/${rideId}/cancel`, { method: 'POST', body: {} }).then(setRide).catch((e) => setMsg({ err: e.message })) },
    ]);
  }

  async function pay(method) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(`/rides/${rideId}/pay`, { method: 'POST', body: { method }, headers: { 'Idempotency-Key': newIdempotencyKey() } });
      if (method === 'UPI' && r.orderId) await payWithRazorpay(r, { description: 'E-Taxi ride' });
      setRide(await api(`/rides/${rideId}`));
    } catch (e) {
      setMsg({ err: e.message });
    } finally {
      setBusy(false);
    }
  }

  if (!ride) return <Screen><Muted>{msg?.err || 'Loading ride…'}</Muted></Screen>;
  const terminal = ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN'].includes(ride.status);
  const markers = captainLoc && !terminal ? [{ id: 'cap', ...captainLoc, label: 'Your e-taxi', color: 'navy' }] : [];

  return (
    <Screen>
      <OsmMap center={ride.pickup} pickup={ride.pickup} drop={ride.drop} route={decodePolyline(ride.routePolyline)} markers={markers} />
      <Card>
        <Muted>STATUS</Muted>
        <Text style={{ fontSize: 18, fontWeight: '700' }} accessibilityLiveRegion="polite">{LABEL[ride.status]}</Text>
        {etaS && ['ACCEPTED', 'STARTED'].includes(ride.status) && <Muted>{ride.status === 'ACCEPTED' ? 'Arriving in' : 'Reaching drop in'} about {mins(etaS)}</Muted>}
      </Card>
      {ride.otp && (
        <Card style={{ backgroundColor: colors.brand }}>
          <Text style={{ color: '#fff' }}>Share this OTP with your captain to start the ride</Text>
          <Text style={{ color: '#fff', fontSize: 40, fontWeight: '800', letterSpacing: 12 }} accessibilityLabel={`OTP ${ride.otp.split('').join(' ')}`}>{ride.otp}</Text>
        </Card>
      )}
      {ride.captain && (
        <Card>
          <Text style={{ fontWeight: '600' }}>{ride.captain.name}{ride.captain.rating ? ` · ★ ${ride.captain.rating.toFixed(1)}` : ''}</Text>
          {ride.captain.vehicle && <Muted>⚡ {ride.captain.vehicle.model} · {ride.captain.vehicle.number}</Muted>}
        </Card>
      )}
      <Card>
        <Text numberOfLines={2}>🟢 {ride.pickup.address || 'Pickup'}</Text>
        <Text numberOfLines={2}>🔴 {ride.drop.address || 'Drop'}</Text>
        <View style={styles.between}>
          <Muted>{km(ride.estDistanceM)} · {ride.paymentMethod.toLowerCase()}</Muted>
          <Text style={{ fontSize: 18, fontWeight: '700' }}>{rupees(ride.finalFarePaise ?? ride.estFarePaise)}</Text>
        </View>
        {ride.fareBreakdown?.routeChanged && <Text style={{ color: colors.amber, fontSize: 12 }}>Route changed, so the fare was recalculated at the same rates.</Text>}
        {ride.cancellationFeePaise > 0 && <Text style={{ color: colors.red }}>Cancellation fee: {rupees(ride.cancellationFeePaise)}</Text>}
      </Card>
      <Msg msg={msg} />
      {ride.status === 'COMPLETED' && ride.paymentStatus !== 'PAID' && ride.paymentMethod !== 'CASH' && (
        <Card>
          <Text>Amount due: <Text style={{ fontWeight: '700' }}>{rupees(ride.finalFarePaise)}</Text></Text>
          {upiAvailable() && <Button title="Pay via UPI" loading={busy} onPress={() => pay('UPI')} />}
          <Button variant="outline" title="Pay from wallet" loading={busy} onPress={() => pay('WALLET')} />
        </Card>
      )}
      {ride.status === 'COMPLETED' && ride.paymentMethod === 'CASH' && ride.paymentStatus !== 'PAID' && <Muted>Please pay {rupees(ride.finalFarePaise)} in cash to your captain.</Muted>}
      {ride.status === 'COMPLETED' && ride.paymentStatus === 'PAID' && <Msg msg={{ ok: `✓ Paid ${rupees(ride.finalFarePaise)}` }} />}
      {['SEARCHING', 'ACCEPTED', 'ARRIVED'].includes(ride.status) && <Button variant="danger" title="Cancel ride" onPress={cancel} />}
      {terminal && <Button title="Book another ride" onPress={onDone} />}
    </Screen>
  );
}

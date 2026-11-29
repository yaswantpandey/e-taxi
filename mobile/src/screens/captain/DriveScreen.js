import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { api } from '../../lib/api';
import { getSocket, emitAck } from '../../lib/socket';
import { decodePolyline, km, rupees } from '../../lib/format';
import OsmMap from '../../components/OsmMap';
import { Badge, Button, Card, Msg, Muted, Screen, colors, statusTone, styles } from '../../components/ui';

const SEND_EVERY_MS = 3000;

export default function DriveScreen({ navigation }) {
  const [ob, setOb] = useState(null);
  const load = useCallback(() => api('/onboarding').then(setOb).catch(() => setOb(false)), []);
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);
  useEffect(() => { load(); }, [load]);
  if (ob === null) return <Screen><Muted>Loading…</Muted></Screen>;
  if (!ob || ob.approvalStatus !== 'APPROVED') {
    return (
      <Screen>
        <Card>
          <Text style={{ fontSize: 18, fontWeight: '700' }}>Account status</Text>
          <Badge label={ob?.approvalStatus || 'unknown'} tone={statusTone(ob?.approvalStatus)} />
          <Muted>{ob?.checklist?.readyForReview ? 'Your documents are under review. You can go online once approved.' : 'Add your electric vehicle and upload all documents to submit for review.'}</Muted>
          {ob?.rejectionReason && <Msg msg={{ err: `Reason: ${ob.rejectionReason}` }} />}
          <Button title="Vehicle & documents" onPress={() => navigation.navigate('Documents')} />
        </Card>
      </Screen>
    );
  }
  return <Dashboard initialOnline={ob.isOnline} />;
}

function Dashboard({ initialOnline }) {
  const [online, setOnline] = useState(initialOnline);
  const [me, setMe] = useState(null);
  const [offer, setOffer] = useState(null);
  const [ride, setRide] = useState(null);
  const [nav, setNav] = useState([]);
  const [otp, setOtp] = useState('');
  const [msg, setMsg] = useState(null);
  const [now, setNow] = useState(Date.now());
  const lastSent = useRef(0);

  const loadRide = useCallback(() => api('/rides/active').then((d) => setRide(d.ride)).catch(() => {}), []);
  useEffect(() => {
    loadRide();
    api('/offers/current').then((d) => setOffer(d.offer)).catch(() => {});
  }, [loadRide]);

  useEffect(() => {
    const s = getSocket();
    const onOffer = (o) => setOffer(o);
    const onGone = (o) => setOffer((cur) => (cur && cur.offerId === o.offerId ? null : cur));
    const onUpdate = (p) => (p?.rideId ? api(`/rides/${p.rideId}`).then(setRide).catch(() => {}) : loadRide());
    const onPay = (p) => setRide((cur) => (cur && cur.id === p.rideId && p.status === 'PAID' ? { ...cur, paymentStatus: 'PAID' } : cur));
    s.on('offer:new', onOffer); s.on('offer:expired', onGone); s.on('offer:withdrawn', onGone); s.on('ride:update', onUpdate); s.on('payment:update', onPay);
    return () => { s.off('offer:new', onOffer); s.off('offer:expired', onGone); s.off('offer:withdrawn', onGone); s.off('ride:update', onUpdate); s.off('payment:update', onPay); };
  }, [loadRide]);

  // Location is shared ONLY while online, ONLY in the foreground (no background permission requested).
  useEffect(() => {
    if (!online) return undefined;
    let sub;
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return setMsg({ err: 'Location permission is required while online' });
      const s = getSocket();
      sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: SEND_EVERY_MS, distanceInterval: 10 }, (pos) => {
        const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, ts: Date.now() };
        setMe(fix);
        if (fix.ts - lastSent.current < SEND_EVERY_MS) return;
        lastSent.current = fix.ts;
        const payload = { ...fix };
        if (Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0) payload.speedKmh = Math.min(400, pos.coords.speed * 3.6);
        if (Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0) payload.heading = Math.round(pos.coords.heading) % 360;
        if (Number.isFinite(pos.coords.accuracy)) payload.accuracyM = Math.min(5000, pos.coords.accuracy);
        emitAck(s, 'captain:location', payload);
      });
    })();
    return () => sub && sub.remove();
  }, [online]);

  useEffect(() => {
    if (!offer) return undefined;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [offer]);
  const secsLeft = offer ? Math.max(0, Math.ceil((new Date(offer.expiresAt).getTime() - now) / 1000)) : 0;
  useEffect(() => { if (offer && secsLeft === 0) setOffer(null); }, [offer, secsLeft]);

  useEffect(() => {
    if (!ride || !me) return setNav([]);
    const target = ride.status === 'STARTED' ? ride.drop : ride.pickup;
    const q = new URLSearchParams({ fromLat: me.lat.toFixed(6), fromLng: me.lng.toFixed(6), toLat: String(target.lat), toLng: String(target.lng) });
    api(`/navigation/route?${q}`).then((r) => setNav(decodePolyline(r.polyline))).catch(() => setNav([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride?.id, ride?.status, Boolean(me)]);

  async function act(fn) {
    setMsg(null);
    try { await fn(); } catch (e) { setMsg({ err: e.details?.attemptsLeft !== undefined ? `${e.message}. ${e.details.attemptsLeft} attempts left.` : e.message }); }
  }
  const toggleOnline = () => act(async () => {
    if (online) {
      await api('/availability', { method: 'POST', body: { online: false } });
      setOnline(false);
      return;
    }
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') throw new Error('Location permission is required to go online');
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    await api('/availability', { method: 'POST', body: { online: true, lat: pos.coords.latitude, lng: pos.coords.longitude } });
    setOnline(true);
  });
  const respond = (accept) => act(async () => {
    const id = offer.offerId;
    setOffer(null);
    const r = await api(`/offers/${id}/${accept ? 'accept' : 'reject'}`, { method: 'POST' });
    if (accept) setRide(r);
  });
  const rideAction = (path, body) => act(async () => setRide(await api(`/rides/${ride.id}/${path}`, { method: 'POST', body })));
  const confirm = (title, onOk) => Alert.alert(title, undefined, [{ text: 'No', style: 'cancel' }, { text: 'Yes', onPress: onOk }]);

  const done = ride && ['COMPLETED', 'CANCELLED'].includes(ride.status);
  const center = me || ride?.pickup || { lat: 19.076, lng: 72.8777 };
  return (
    <Screen>
      <Card style={styles.between}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '700', fontSize: 16 }}>{online ? 'You are online' : 'You are offline'}</Text>
          <Muted>{online ? 'Sharing location for ride requests' : 'Location is not shared'}</Muted>
        </View>
        <Button title={online ? 'Go offline' : 'Go online'} variant={online ? 'outline' : 'primary'} disabled={ride && !done} onPress={toggleOnline} />
      </Card>

      <OsmMap center={center} pickup={ride?.pickup || offer?.pickup} drop={ride?.drop || offer?.drop} route={nav} markers={me ? [{ id: 'me', ...me, label: 'You', color: 'navy' }] : []} />

      {offer && (
        <Card style={{ borderWidth: 2, borderColor: colors.brand }}>
          <View style={styles.between}><Text style={{ fontSize: 18, fontWeight: '700' }}>New ride request</Text><Badge label={`${secsLeft}s`} tone="green" /></View>
          <Text style={styles.big}>{rupees(offer.estFarePaise)}</Text>
          <Muted>{km(offer.estDistanceM)} trip · pickup {km(offer.distanceToPickupM)} away · {offer.paymentMethod.toLowerCase()}</Muted>
          <Text numberOfLines={2}>🟢 {offer.pickup.address || 'Pickup'}</Text>
          <Text numberOfLines={2}>🔴 {offer.drop.address || 'Drop'}</Text>
          <View style={styles.row}>
            <Button style={{ flex: 1 }} variant="outline" title="Reject" onPress={() => respond(false)} />
            <Button style={{ flex: 1 }} title="Accept" onPress={() => respond(true)} />
          </View>
        </Card>
      )}

      {ride && (
        <Card>
          <View style={styles.between}><Text style={{ fontWeight: '700' }}>Ride · {ride.status.toLowerCase()}</Text><Text style={{ fontWeight: '700' }}>{rupees(ride.finalFarePaise ?? ride.estFarePaise)}</Text></View>
          <Text>Passenger: {ride.passenger?.name}</Text>
          <Text numberOfLines={2}>🟢 {ride.pickup.address}</Text>
          <Text numberOfLines={2}>🔴 {ride.drop.address}</Text>
          {ride.status === 'ACCEPTED' && <Button title="I've arrived at pickup" onPress={() => rideAction('arrived')} />}
          {ride.status === 'ARRIVED' && (
            <View style={styles.row}>
              <TextInput style={[styles.input, { flex: 1, letterSpacing: 8, fontSize: 20 }]} value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 4))}
                keyboardType="number-pad" placeholder="OTP" accessibilityLabel="Passenger OTP" maxLength={4} />
              <Button title="Start" disabled={otp.length !== 4} onPress={() => { rideAction('start', { otp }); setOtp(''); }} />
            </View>
          )}
          {ride.status === 'STARTED' && <Button title="Complete ride" onPress={() => confirm('Complete this ride?', () => rideAction('complete'))} />}
          {['ACCEPTED', 'ARRIVED'].includes(ride.status) && <Button variant="danger" title="Cancel ride" onPress={() => confirm('Cancel this ride?', () => rideAction('cancel', {}))} />}
          {ride.status === 'COMPLETED' && (ride.paymentStatus === 'PAID'
            ? <Msg msg={{ ok: `✓ Paid ${rupees(ride.finalFarePaise)} (${ride.paymentMethod.toLowerCase()})` }} />
            : ride.paymentMethod === 'CASH'
              ? <Button title={`Cash collected · ${rupees(ride.finalFarePaise)}`} onPress={() => confirm(`Confirm you received ${rupees(ride.finalFarePaise)} in cash?`, () => act(async () => { await api(`/rides/${ride.id}/cash-collected`, { method: 'POST' }); setRide({ ...ride, paymentStatus: 'PAID' }); }))} />
              : <Muted>Waiting for the passenger to pay via {ride.paymentMethod.toLowerCase()}…</Muted>)}
          {done && <Button variant="outline" title="Back to requests" onPress={() => setRide(null)} />}
        </Card>
      )}
      {!offer && !ride && online && <Muted style={{ textAlign: 'center' }}>Waiting for ride requests…</Muted>}
      <Msg msg={msg} />
    </Screen>
  );
}

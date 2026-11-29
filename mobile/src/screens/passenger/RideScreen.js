import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { api } from '../../lib/api';
import { decodePolyline, km, mins, rupees } from '../../lib/format';
import OsmMap from '../../components/OsmMap';
import { Button, Card, Msg, Muted, Screen, colors, styles } from '../../components/ui';
import TrackRide from './TrackRide';

const DEFAULT_CENTER = { lat: 19.076, lng: 72.8777 };

// Shows the active ride if any (survives app restarts), otherwise the booking flow.
export default function RideScreen() {
  const [rideId, setRideId] = useState(undefined);
  const check = useCallback(() => api('/rides/active').then((d) => setRideId(d.ride?.id || null)).catch(() => setRideId(null)), []);
  useEffect(() => { check(); }, [check]);
  if (rideId === undefined) return <Screen><Muted>Loading…</Muted></Screen>;
  if (rideId) return <TrackRide rideId={rideId} onDone={() => setRideId(null)} />;
  return <BookRide onBooked={(r) => setRideId(r.id)} />;
}

function PlaceSearch({ placeholder, value, onSelect, near }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  useEffect(() => { setQ(value?.address || ''); }, [value]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 3 || term === value?.address) return setItems([]);
    const t = setTimeout(() => {
      const p = new URLSearchParams({ q: term, lat: near.lat.toFixed(3), lng: near.lng.toFixed(3) });
      api(`/places/search?${p}`).then((d) => setItems(d.items)).catch(() => setItems([]));
    }, 450);
    return () => clearTimeout(t);
  }, [q, near, value]);
  return (
    <View>
      <TextInput style={styles.input} placeholder={placeholder} value={q} onChangeText={setQ} maxLength={120} accessibilityLabel={placeholder} />
      {items.map((p) => (
        <Pressable key={`${p.lat},${p.lng}`} onPress={() => { onSelect({ lat: p.lat, lng: p.lng, address: p.label }); setItems([]); }}
          style={{ padding: 10, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: '#fff' }}>
          <Text numberOfLines={2}>{p.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function BookRide({ onBooked }) {
  const [center, setCenter] = useState(DEFAULT_CENTER);
  const [pickup, setPickup] = useState(null);
  const [drop, setDrop] = useState(null);
  const [target, setTarget] = useState('pickup');
  const [estimate, setEstimate] = useState(null);
  const [payment, setPayment] = useState('CASH');
  const [nearby, setNearby] = useState([]);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const reverse = async (pt) => {
    try {
      const d = await api(`/places/reverse?lat=${pt.lat.toFixed(6)}&lng=${pt.lng.toFixed(6)}`);
      return { ...pt, address: d.place?.label || `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}` };
    } catch {
      return { ...pt, address: `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}` };
    }
  };

  async function useMyLocation() {
    setMsg(null);
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return setMsg({ err: 'Location permission denied. Search or long-press the map instead.' });
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    const pt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    setCenter(pt);
    setPickup(await reverse(pt));
    setTarget('drop');
  }

  async function onLongPress(pt) {
    const place = await reverse(pt);
    if (target === 'pickup') { setPickup(place); setTarget('drop'); } else setDrop(place);
  }

  useEffect(() => {
    const at = pickup || center;
    api(`/nearby-captains?lat=${at.lat.toFixed(4)}&lng=${at.lng.toFixed(4)}`)
      .then((d) => setNearby(d.captains.map((c, i) => ({ id: `n${i}`, ...c, label: 'E-taxi nearby', color: 'navy' })))).catch(() => {});
  }, [pickup, center]);

  useEffect(() => {
    setEstimate(null);
    if (!pickup || !drop) return;
    let cancelled = false;
    api('/fare/estimate', { method: 'POST', body: { pickup: { lat: pickup.lat, lng: pickup.lng, address: pickup.address?.slice(0, 300) }, drop: { lat: drop.lat, lng: drop.lng, address: drop.address?.slice(0, 300) } } })
      .then((d) => !cancelled && setEstimate({ ...d, path: decodePolyline(d.route.polyline) }))
      .catch((e) => !cancelled && setMsg({ err: e.message }));
    return () => { cancelled = true; };
  }, [pickup, drop]);

  async function book() {
    setBusy(true);
    setMsg(null);
    try {
      onBooked(await api('/rides', { method: 'POST', body: { quoteToken: estimate.quoteToken, paymentMethod: payment } }));
    } catch (e) {
      if (e.code === 'QUOTE_INVALID') setEstimate(null);
      setMsg({ err: e.message });
    } finally {
      setBusy(false);
    }
  }

  const f = estimate?.fare;
  return (
    <Screen>
      <OsmMap center={center} pickup={pickup} drop={drop} route={estimate?.path || []} markers={nearby} onLongPress={onLongPress} />
      <View style={styles.row}>
        <Muted>Long-press map to set:</Muted>
        {['pickup', 'drop'].map((t) => (
          <Pressable key={t} onPress={() => setTarget(t)} accessibilityRole="radio" accessibilityState={{ selected: target === t }}
            style={{ paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999, backgroundColor: target === t ? colors.brand : '#fff' }}>
            <Text style={{ color: target === t ? '#fff' : colors.text, textTransform: 'capitalize' }}>{t}</Text>
          </Pressable>
        ))}
      </View>
      <PlaceSearch placeholder="Pickup location" value={pickup} near={center} onSelect={(p) => { setPickup(p); setCenter(p); }} />
      <PlaceSearch placeholder="Where to?" value={drop} near={center} onSelect={setDrop} />
      <Button variant="outline" title="📍 Use my current location" onPress={useMyLocation} />
      <Msg msg={msg} />
      {f && (
        <Card>
          <View style={styles.between}><Text style={{ fontWeight: '700', fontSize: 16 }}>⚡ E-Taxi</Text><Text style={styles.big}>{rupees(f.totalPaise)}</Text></View>
          <Muted>{km(f.distanceM)} · about {mins(f.durationS)}</Muted>
          <Muted>Base {rupees(f.breakdown.basePaise)} + distance {rupees(f.breakdown.distancePaise)} + time {rupees(f.breakdown.timePaise)}{f.breakdown.minimumApplied ? ' (minimum fare applied)' : ''}</Muted>
          <Text style={{ color: colors.brandDark, fontSize: 12 }}>No surge pricing, ever. You pay this fare unless the route changes.</Text>
          <View style={styles.row}>
            {['CASH', 'UPI', 'WALLET'].map((m) => (
              <Pressable key={m} onPress={() => setPayment(m)} accessibilityRole="radio" accessibilityState={{ selected: payment === m }}
                style={{ flex: 1, alignItems: 'center', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: payment === m ? colors.brand : colors.border, backgroundColor: payment === m ? colors.brandLight : '#fff' }}>
                <Text style={{ textTransform: 'capitalize' }}>{m.toLowerCase()}</Text>
              </Pressable>
            ))}
          </View>
          <Button title={`Book e-taxi · ${rupees(f.totalPaise)}`} loading={busy} onPress={book} />
        </Card>
      )}
    </Screen>
  );
}

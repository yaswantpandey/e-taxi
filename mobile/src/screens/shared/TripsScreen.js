import { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { api } from '../../lib/api';
import { dt, rupees, titleCase } from '../../lib/format';
import { Badge, Button, Card, H1, Msg, Muted, colors, statusTone, styles } from '../../components/ui';

// Shared by passenger and captain (the API namespace comes from the signed-in role).
export default function TripsScreen() {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [rating, setRating] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async (reset) => {
    const q = new URLSearchParams({ limit: '15' });
    if (!reset && cursor) q.set('before', cursor);
    const d = await api(`/history?${q}`);
    setItems((cur) => (reset ? d.items : [...cur, ...d.items]));
    setCursor(d.nextCursor);
  }, [cursor]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(true).catch((e) => setMsg({ err: e.message })); }, []);
  const refresh = async () => { setRefreshing(true); await load(true).catch(() => {}); setRefreshing(false); };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, gap: 12 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
      <H1>Your trips</H1>
      <Msg msg={msg} />
      {items.length === 0 && <Muted>No trips yet.</Muted>}
      {items.map((r) => (
        <Card key={r.id}>
          <View style={styles.between}>
            <Muted>{dt(r.completedAt || r.cancelledAt || r.requestedAt)}</Muted>
            <Badge label={r.status === 'COMPLETED' ? r.paymentStatus : r.status} tone={statusTone(r.status === 'COMPLETED' ? r.paymentStatus : r.status)} />
          </View>
          <Text numberOfLines={1}>🟢 {r.pickupAddress}</Text>
          <Text numberOfLines={1}>🔴 {r.dropAddress}</Text>
          <View style={styles.between}>
            <Muted>{titleCase(r.status)} · {r.paymentMethod.toLowerCase()}</Muted>
            <Text style={{ fontWeight: '700' }}>{rupees(r.status === 'COMPLETED' ? r.farePaise : r.cancellationFeePaise)}</Text>
          </View>
          {r.canRate && <Button variant="outline" title="★ Rate this trip" onPress={() => setRating(r)} />}
        </Card>
      ))}
      {cursor && <Button variant="outline" title="Load more" onPress={() => load(false)} />}
      {rating && <RateModal ride={rating} onClose={() => setRating(null)} onDone={() => { setRating(null); setMsg({ ok: 'Thanks for rating!' }); refresh(); }} />}
    </ScrollView>
  );
}

function RateModal({ ride, onClose, onDone }) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  const submit = () => api(`/rides/${ride.id}/rating`, { method: 'POST', body: { stars, ...(comment.trim() ? { comment: comment.trim() } : {}) } }).then(onDone).catch((e) => setErr(e.message));
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' }}>
        <View style={{ backgroundColor: '#fff', padding: 20, borderTopLeftRadius: 20, borderTopRightRadius: 20, gap: 12 }}>
          <Text style={{ fontSize: 18, fontWeight: '700' }}>Rate your trip</Text>
          <View style={[styles.row, { justifyContent: 'center' }]}>
            {[1, 2, 3, 4, 5].map((s) => (
              <Pressable key={s} onPress={() => setStars(s)} accessibilityRole="radio" accessibilityLabel={`${s} stars`} accessibilityState={{ selected: stars === s }}>
                <Text style={{ fontSize: 40, color: s <= stars ? '#f59e0b' : '#cbd5e1' }}>★</Text>
              </Pressable>
            ))}
          </View>
          <TextInput style={[styles.input, { minHeight: 80, textAlignVertical: 'top' }]} multiline maxLength={500} placeholder="Comment (optional)" value={comment} onChangeText={setComment} />
          {!!err && <Msg msg={{ err }} />}
          <Button title="Submit" disabled={!stars} onPress={submit} />
          <Button variant="outline" title="Close" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

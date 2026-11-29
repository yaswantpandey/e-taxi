import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { api } from '../../lib/api';
import { dt, km, rupees } from '../../lib/format';
import { Badge, Card, H1, Muted, colors, statusTone, styles } from '../../components/ui';

const Stat = ({ label, v }) => (
  <Card style={{ flex: 1, minWidth: '45%' }}>
    <Muted>{label}</Muted>
    <Text style={{ fontSize: 22, fontWeight: '800' }}>{rupees(v.earningsPaise)}</Text>
    <Muted>{v.trips} trip{v.trips === 1 ? '' : 's'}</Muted>
  </Card>
);

export default function EarningsScreen() {
  const [e, setE] = useState(null);
  const [ratings, setRatings] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api('/earnings?limit=30'), api('/ratings?limit=10').catch(() => null)]);
    setE(a);
    setRatings(b);
  }, []);
  useEffect(() => { load().catch(() => {}); }, [load]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, gap: 12 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load().catch(() => {}); setRefreshing(false); }} />}>
      <H1>Earnings</H1>
      {!e && <Muted>Loading…</Muted>}
      {e && (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Stat label="Today" v={e.today} /><Stat label="This week" v={e.week} />
            <Stat label="This month" v={e.month} /><Stat label="All time" v={e.total} />
          </View>
          <Muted>Cash collected {rupees(e.cashCollectedPaise)}{e.unpaidPaise > 0 ? ` · awaiting ${rupees(e.unpaidPaise)}` : ''} · IST</Muted>
          <Card>
            <Text style={{ fontWeight: '700' }}>Per-trip breakdown</Text>
            {e.trips.length === 0 && <Muted>No completed trips yet.</Muted>}
            {e.trips.map((t) => (
              <View key={t.id} style={[styles.between, { paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border }]}>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1}>{t.pickupAddress} → {t.dropAddress}</Text>
                  <Muted>{dt(t.completedAt)} · {km(t.distanceM)} · {t.paymentMethod.toLowerCase()}</Muted>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <Text style={{ fontWeight: '700' }}>{rupees(t.farePaise)}</Text>
                  <Badge label={t.paymentStatus} tone={statusTone(t.paymentStatus)} />
                </View>
              </View>
            ))}
          </Card>
        </>
      )}
      {ratings && (
        <Card>
          <Text style={{ fontWeight: '700' }}>Ratings · ★ {ratings.average?.toFixed(2) ?? '—'} ({ratings.count ?? 0})</Text>
          {ratings.items.map((r) => (
            <View key={r.id} style={{ paddingVertical: 6 }}>
              <Text style={{ color: '#f59e0b' }}>{'★'.repeat(r.stars)}<Text style={{ color: '#cbd5e1' }}>{'★'.repeat(5 - r.stars)}</Text></Text>
              {r.comment ? <Text>{r.comment}</Text> : null}
              <Muted>{r.raterName} · {dt(r.at)}</Muted>
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

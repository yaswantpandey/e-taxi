import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { api, newIdempotencyKey } from '../../lib/api';
import { dt, rupees } from '../../lib/format';
import { payWithRazorpay, upiAvailable } from '../../lib/payments';
import { Button, Card, Msg, Muted, Screen, colors, styles } from '../../components/ui';

const REASON = { TOPUP: 'Wallet top-up', RIDE_PAYMENT: 'Ride payment', REFUND: 'Refund', CANCELLATION_FEE: 'Cancellation fee', ADJUSTMENT: 'Adjustment' };

export default function WalletScreen() {
  const [w, setW] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/wallet').then(setW).catch((e) => setMsg({ err: e.message })), []);
  useEffect(() => { load(); }, [load]);

  async function run(fn) {
    setBusy(true);
    setMsg(null);
    try { await fn(); await load(); } catch (e) { setMsg({ err: e.message }); } finally { setBusy(false); }
  }
  const topup = (paise) => run(async () => {
    const order = await api('/wallet/topups', { method: 'POST', body: { amountPaise: paise }, headers: { 'Idempotency-Key': newIdempotencyKey() } });
    await payWithRazorpay(order, { description: 'Wallet top-up' });
    setMsg({ ok: `${rupees(paise)} added` });
  });
  const payDues = () => run(async () => { const r = await api('/wallet/dues/pay', { method: 'POST' }); setMsg({ ok: `Cleared ${rupees(r.paidPaise)} in dues` }); });

  if (!w) return <Screen><Muted>{msg?.err || 'Loading wallet…'}</Muted></Screen>;
  return (
    <Screen>
      <Card style={{ backgroundColor: colors.brand }}>
        <Text style={{ color: '#fff', opacity: 0.9 }}>Wallet balance</Text>
        <Text style={{ color: '#fff', fontSize: 36, fontWeight: '800' }}>{rupees(w.balancePaise)}</Text>
      </Card>
      {w.duesPaise > 0 && (
        <Card>
          <Text>Pending cancellation dues: <Text style={{ fontWeight: '700' }}>{rupees(w.duesPaise)}</Text></Text>
          <Muted>Booking is paused until dues are cleared.</Muted>
          <Button title="Pay dues from wallet" disabled={w.balancePaise < w.duesPaise} loading={busy} onPress={payDues} />
        </Card>
      )}
      <Card>
        <Text style={{ fontWeight: '700' }}>Add money (UPI)</Text>
        {upiAvailable() ? (
          <View style={styles.row}>
            {[10000, 20000, 50000].map((p) => <Button key={p} style={{ flex: 1 }} variant="outline" title={`+${rupees(p)}`} disabled={busy || w.balancePaise + p > w.maxBalancePaise} onPress={() => topup(p)} />)}
          </View>
        ) : (
          <Muted>Top-ups need the full E-Taxi app build (Razorpay native module). You can also top up on the website.</Muted>
        )}
      </Card>
      <Msg msg={msg} />
      <Card>
        <Text style={{ fontWeight: '700' }}>Transactions</Text>
        {w.transactions.length === 0 && <Muted>No transactions yet</Muted>}
        {w.transactions.map((t) => (
          <View key={t.id} style={[styles.between, { paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border }]}>
            <View><Text>{REASON[t.reason] || t.reason}</Text><Muted>{dt(t.createdAt)}</Muted></View>
            <Text style={{ fontWeight: '700', color: t.direction === 'CREDIT' ? colors.brandDark : colors.text }}>{t.direction === 'CREDIT' ? '+' : '−'}{rupees(t.amountPaise)}</Text>
          </View>
        ))}
      </Card>
    </Screen>
  );
}

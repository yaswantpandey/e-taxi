import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export const colors = { brand: '#059669', brandDark: '#047857', brandLight: '#ecfdf5', text: '#0f172a', muted: '#64748b', border: '#e2e8f0', bg: '#f8fafc', red: '#b91c1c', amber: '#92400e' };

export function Screen({ children, scroll = true, style }) {
  const Body = scroll ? ScrollView : View;
  return (
    <SafeAreaView style={styles.safe} edges={['bottom', 'left', 'right']}>
      <Body style={[styles.body, style]} contentContainerStyle={scroll ? styles.content : undefined} keyboardShouldPersistTaps="handled">
        {children}
      </Body>
    </SafeAreaView>
  );
}

export function Card({ children, style }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Button({ title, onPress, variant = 'primary', disabled, loading, style, accessibilityLabel }) {
  const s = variant === 'primary' ? styles.btnPrimary : variant === 'danger' ? styles.btnDanger : styles.btnOutline;
  const t = variant === 'primary' ? styles.btnTextPrimary : variant === 'danger' ? styles.btnTextDanger : styles.btnTextOutline;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel || title} disabled={disabled || loading} onPress={onPress}
      style={({ pressed }) => [styles.btn, s, (disabled || loading) && styles.disabled, pressed && styles.pressed, style]}>
      {loading ? <ActivityIndicator color={variant === 'primary' ? '#fff' : colors.brand} /> : <Text style={[styles.btnText, t]}>{title}</Text>}
    </Pressable>
  );
}

export function Badge({ label, tone = 'grey' }) {
  const bg = { green: '#d1fae5', amber: '#fef3c7', red: '#fee2e2', blue: '#e0f2fe', grey: '#e2e8f0' }[tone];
  return <View style={[styles.badge, { backgroundColor: bg }]}><Text style={styles.badgeText}>{String(label || '').toLowerCase().replace(/_/g, ' ')}</Text></View>;
}

export const statusTone = (s) => ({ COMPLETED: 'green', PAID: 'green', CAPTURED: 'green', APPROVED: 'green', PENDING: 'amber', OPEN: 'amber', REJECTED: 'red', FAILED: 'red', CANCELLED: 'grey', SUSPENDED: 'grey' }[s] || 'blue');

export function Msg({ msg }) {
  if (!msg) return null;
  return <Text accessibilityLiveRegion="polite" style={[styles.msg, msg.err ? styles.msgErr : styles.msgOk]}>{msg.err || msg.ok}</Text>;
}

export const H1 = ({ children }) => <Text style={styles.h1}>{children}</Text>;
export const Muted = ({ children, style }) => <Text style={[styles.muted, style]}>{children}</Text>;

export const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  body: { flex: 1 },
  content: { padding: 16, gap: 12 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, gap: 8, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  btn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  btnPrimary: { backgroundColor: colors.brand },
  btnOutline: { borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff' },
  btnDanger: { borderWidth: 1, borderColor: '#fca5a5', backgroundColor: '#fff' },
  btnText: { fontSize: 16, fontWeight: '600' },
  btnTextPrimary: { color: '#fff' },
  btnTextOutline: { color: colors.text },
  btnTextDanger: { color: colors.red },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.8 },
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2 },
  badgeText: { fontSize: 12, fontWeight: '600', color: colors.text },
  msg: { borderRadius: 10, padding: 12, fontSize: 14 },
  msgErr: { backgroundColor: '#fef2f2', color: colors.red },
  msgOk: { backgroundColor: colors.brandLight, color: colors.brandDark },
  h1: { fontSize: 22, fontWeight: '700', color: colors.text },
  muted: { color: colors.muted, fontSize: 14 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, minHeight: 48, fontSize: 16, backgroundColor: '#fff', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  big: { fontSize: 28, fontWeight: '800', color: colors.text },
});

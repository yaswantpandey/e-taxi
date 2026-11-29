import { useCallback, useEffect, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { api } from '../../lib/api';
import { Badge, Button, Card, H1, Msg, Muted, Screen, statusTone, styles } from '../../components/ui';

const DOCS = [
  { type: 'DRIVING_LICENSE', slug: 'driving-license', label: 'Driving licence', types: ['image/jpeg', 'image/png', 'application/pdf'] },
  { type: 'VEHICLE_RC', slug: 'vehicle-rc', label: 'Vehicle RC', types: ['image/jpeg', 'image/png', 'application/pdf'] },
  { type: 'VEHICLE_PHOTO', slug: 'vehicle-photo', label: 'E-taxi photo', types: ['image/jpeg', 'image/png'] },
];
const MAX_BYTES = 5 * 1024 * 1024;

export default function DocumentsScreen() {
  const [ob, setOb] = useState(null);
  const [form, setForm] = useState({ vehicleNumber: '', model: '', batteryKwh: '', color: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const d = await api('/onboarding');
    setOb(d);
    if (d.vehicle) setForm({ vehicleNumber: d.vehicle.vehicleNumber, model: d.vehicle.model, batteryKwh: d.vehicle.batteryKwh ? String(d.vehicle.batteryKwh) : '', color: d.vehicle.color || '' });
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  const locked = ob && ['APPROVED', 'SUSPENDED'].includes(ob.approvalStatus);

  async function saveVehicle() {
    setBusy('vehicle');
    setMsg(null);
    try {
      const body = { vehicleNumber: form.vehicleNumber, model: form.model, seats: 4 };
      if (form.batteryKwh) body.batteryKwh = Number(form.batteryKwh);
      if (form.color) body.color = form.color;
      await api('/vehicle', { method: 'PUT', body });
      setMsg({ ok: 'Vehicle saved' });
      await load();
    } catch (e) {
      setMsg({ err: e.details?.[0]?.message || e.message });
    } finally {
      setBusy('');
    }
  }

  async function upload(doc) {
    setMsg(null);
    const pick = await DocumentPicker.getDocumentAsync({ type: doc.types, copyToCacheDirectory: true, multiple: false });
    if (pick.canceled) return;
    const file = pick.assets[0];
    if (file.size && file.size > MAX_BYTES) return setMsg({ err: 'File must be under 5 MB' });
    setBusy(doc.type);
    try {
      const form = new FormData();
      // The server ignores this name and re-detects the type from the file bytes.
      form.append('file', { uri: file.uri, name: file.name || 'upload', type: file.mimeType || 'application/octet-stream' });
      await api(`/documents/${doc.slug}`, { method: 'POST', form });
      setMsg({ ok: `${doc.label} uploaded` });
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    } finally {
      setBusy('');
    }
  }

  if (!ob) return <Screen><Muted>{msg?.err || 'Loading…'}</Muted></Screen>;
  const byType = Object.fromEntries(ob.documents.map((d) => [d.type, d]));
  return (
    <Screen>
      <H1>Vehicle & documents</H1>
      <Badge label={ob.approvalStatus} tone={statusTone(ob.approvalStatus)} />
      {ob.rejectionReason && <Msg msg={{ err: `Reason: ${ob.rejectionReason}` }} />}
      <Card>
        <Text style={{ fontWeight: '700' }}>Electric vehicle</Text>
        <TextInput style={styles.input} editable={!locked} autoCapitalize="characters" placeholder="Registration number (MH12AB1234)" value={form.vehicleNumber} onChangeText={(v) => setForm({ ...form, vehicleNumber: v })} maxLength={20} />
        <TextInput style={styles.input} editable={!locked} placeholder="Model (e.g. Tata Nexon EV)" value={form.model} onChangeText={(v) => setForm({ ...form, model: v })} maxLength={80} />
        <View style={styles.row}>
          <TextInput style={[styles.input, { flex: 1 }]} editable={!locked} keyboardType="decimal-pad" placeholder="Battery kWh" value={form.batteryKwh} onChangeText={(v) => setForm({ ...form, batteryKwh: v })} />
          <TextInput style={[styles.input, { flex: 1 }]} editable={!locked} placeholder="Colour" value={form.color} onChangeText={(v) => setForm({ ...form, color: v })} maxLength={30} />
        </View>
        <Muted>Battery-electric vehicles only. Petrol, diesel, CNG and hybrids are not accepted.</Muted>
        {!locked && <Button title="Save vehicle" loading={busy === 'vehicle'} onPress={saveVehicle} />}
      </Card>
      <Card>
        <Text style={{ fontWeight: '700' }}>Documents</Text>
        {DOCS.map((doc) => {
          const d = byType[doc.type];
          return (
            <View key={doc.type} style={[styles.between, { paddingVertical: 6 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text>{doc.label}</Text>
                {d ? <Badge label={d.status} tone={statusTone(d.status)} /> : <Muted>Not uploaded</Muted>}
                {d?.reviewNote ? <Muted>{d.reviewNote}</Muted> : null}
              </View>
              {!locked && <Button variant="outline" title={d ? 'Replace' : 'Upload'} loading={busy === doc.type} onPress={() => upload(doc)} />}
            </View>
          );
        })}
        <Muted>JPEG, PNG or PDF up to 5 MB. Documents are private and only visible to you and E-Taxi reviewers.</Muted>
      </Card>
      <Msg msg={msg} />
    </Screen>
  );
}

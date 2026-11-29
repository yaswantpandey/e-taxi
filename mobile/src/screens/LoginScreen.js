import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { config } from '../lib/config';
import { useAuth } from '../context/AuthContext';
import { Button, Card, H1, Msg, Muted, Screen, colors } from '../components/ui';

WebBrowser.maybeCompleteAuthSession();

const COPY = {
  passenger: { title: 'Ride with E-Taxi', sub: '100% electric. Fair fixed fares, never any surge.' },
  captain: { title: 'Captain sign in', sub: 'Drive an e-taxi. Your account is reviewed before you can go online.' },
};

// Separate login per role: the Google ID token is posted only to that role's auth route,
// and the server verifies it. A Google account registered under the other role gets ROLE_CONFLICT.
export default function LoginScreen({ route, navigation }) {
  const { role } = route.params;
  const { signIn } = useAuth();
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [request, response, promptAsync] = Google.useIdTokenAuthRequest({
    androidClientId: config.GOOGLE.androidClientId,
    iosClientId: config.GOOGLE.iosClientId,
    webClientId: config.GOOGLE.webClientId,
  });

  useEffect(() => {
    if (response?.type !== 'success') return;
    const idToken = response.params?.id_token;
    if (!idToken) return setErr({ message: 'Google did not return an ID token' });
    setBusy(true);
    signIn(role, idToken).catch((e) => setErr(e)).finally(() => setBusy(false));
  }, [response, role, signIn]);

  const c = COPY[role];
  const other = role === 'passenger' ? 'captain' : 'passenger';
  return (
    <Screen>
      <View style={{ alignItems: 'center', marginTop: 24, gap: 8 }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 30, color: '#fff' }}>⚡</Text>
        </View>
        <H1>{c.title}</H1>
        <Muted style={{ textAlign: 'center' }}>{c.sub}</Muted>
      </View>
      <Card>
        <Button title="Continue with Google" disabled={!request} loading={busy} onPress={() => { setErr(null); promptAsync(); }} />
        {err && <Msg msg={{ err: err.message }} />}
        {err?.code === 'ROLE_CONFLICT' && err.details?.existingRole && (
          <Button variant="outline" title={`Go to ${err.details.existingRole} login`} onPress={() => navigation.replace('Login', { role: err.details.existingRole })} />
        )}
      </Card>
      <Button variant="outline" title={role === 'passenger' ? 'Drive with us? Captain login' : 'Need a ride? Passenger login'} onPress={() => navigation.replace('Login', { role: other })} />
      <Muted style={{ textAlign: 'center' }}>Admins use the web console.</Muted>
    </Screen>
  );
}

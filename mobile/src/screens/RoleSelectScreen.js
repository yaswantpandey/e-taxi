import { Text, View } from 'react-native';
import { Button, Card, H1, Muted, Screen, colors } from '../components/ui';

export default function RoleSelectScreen({ navigation }) {
  return (
    <Screen>
      <View style={{ alignItems: 'center', marginTop: 32, gap: 8 }}>
        <Text style={{ fontSize: 44 }}>⚡🚕</Text>
        <H1>E-Taxi</H1>
        <Muted style={{ textAlign: 'center' }}>Electric rides only. Fixed fares. No surge pricing, ever.</Muted>
      </View>
      <Card>
        <Button title="I need a ride" onPress={() => navigation.navigate('Login', { role: 'passenger' })} />
        <Button variant="outline" title="I drive an e-taxi" onPress={() => navigation.navigate('Login', { role: 'captain' })} />
      </Card>
      <Muted style={{ textAlign: 'center', color: colors.muted }}>Each account is either a passenger or a captain.</Muted>
    </Screen>
  );
}

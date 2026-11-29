import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import RoleSelectScreen from './src/screens/RoleSelectScreen';
import LoginScreen from './src/screens/LoginScreen';
import RideScreen from './src/screens/passenger/RideScreen';
import WalletScreen from './src/screens/passenger/WalletScreen';
import TripsScreen from './src/screens/shared/TripsScreen';
import DriveScreen from './src/screens/captain/DriveScreen';
import EarningsScreen from './src/screens/captain/EarningsScreen';
import DocumentsScreen from './src/screens/captain/DocumentsScreen';
import { colors } from './src/components/ui';

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

function SignOut() {
  const { signOut } = useAuth();
  return <Pressable onPress={signOut} accessibilityRole="button" style={{ paddingHorizontal: 12 }}><Text style={{ color: colors.brand, fontWeight: '600' }}>Sign out</Text></Pressable>;
}

const tabOpts = (icon) => ({ tabBarIcon: ({ color }) => <Text style={{ fontSize: 18, color }}>{icon}</Text>, headerRight: () => <SignOut /> });
const theme = { tabBarActiveTintColor: colors.brand, headerTitleStyle: { fontWeight: '700' } };

// Passenger and captain get entirely separate navigators (and API namespaces).
function PassengerTabs() {
  return (
    <Tabs.Navigator screenOptions={theme}>
      <Tabs.Screen name="Ride" component={RideScreen} options={{ title: 'E-Taxi', tabBarLabel: 'Ride', ...tabOpts('⚡') }} />
      <Tabs.Screen name="Trips" component={TripsScreen} options={tabOpts('🧾')} />
      <Tabs.Screen name="Wallet" component={WalletScreen} options={tabOpts('👛')} />
    </Tabs.Navigator>
  );
}

function CaptainTabs() {
  return (
    <Tabs.Navigator screenOptions={theme}>
      <Tabs.Screen name="Drive" component={DriveScreen} options={{ title: 'E-Taxi Captain', tabBarLabel: 'Drive', ...tabOpts('🚕') }} />
      <Tabs.Screen name="Earnings" component={EarningsScreen} options={tabOpts('₹')} />
      <Tabs.Screen name="Trips" component={TripsScreen} options={tabOpts('🧾')} />
      <Tabs.Screen name="Documents" component={DocumentsScreen} options={tabOpts('📄')} />
    </Tabs.Navigator>
  );
}

function Root() {
  const { loading, role } = useAuth();
  if (loading) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.brand} size="large" /></View>;
  return (
    <Stack.Navigator>
      {!role && (
        <>
          <Stack.Screen name="RoleSelect" component={RoleSelectScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Login" component={LoginScreen} options={({ route }) => ({ title: route.params.role === 'captain' ? 'Captain login' : 'Passenger login' })} />
        </>
      )}
      {role === 'passenger' && <Stack.Screen name="Passenger" component={PassengerTabs} options={{ headerShown: false }} />}
      {role === 'captain' && <Stack.Screen name="Captain" component={CaptainTabs} options={{ headerShown: false }} />}
    </Stack.Navigator>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <NavigationContainer>
          <StatusBar style="dark" />
          <Root />
        </NavigationContainer>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

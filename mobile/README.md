# E-Taxi mobile (Expo)

One app with **separate passenger and captain experiences**. It uses the same REST API and Socket.io server as the web app.

## Run
```bash
cp .env.example .env     # set EXPO_PUBLIC_API_URL (your LAN IP for a physical device) and Google client IDs
npm install
npx expo start           # Expo Go: everything except UPI checkout
npx expo run:android     # development build: includes react-native-razorpay for UPI
```

## Security model
- **Login**: Google via `expo-auth-session`. The ID token goes only to the chosen role's route (`/api/passenger/auth/google` or `/api/captain/auth/google`) with `client: "MOBILE"`, and the server verifies it. If the Google account belongs to the other role, the app shows "Go to … login" and never converts the account.
- **Tokens**: the access token is kept in memory; the refresh token is in `expo-secure-store` (Keychain / Android Keystore, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`) and rotates on every refresh. Sign-out revokes it server-side.
- **Transport**: release builds refuse a non-https `EXPO_PUBLIC_API_URL`. `allowBackup` is disabled on Android.
- **Location**: foreground-only permission. A captain's location is sent **only while online and while the app is open**; background location is explicitly blocked in `app.json`.
- **Payments**: UPI uses Razorpay Checkout through `react-native-razorpay` (needs a dev/prod build, not Expo Go). The server verifies the signature and re-fetches the payment, so the client result is never trusted alone. Wallet and cash work everywhere.
- **Uploads**: captains pick files with `expo-document-picker`. The server checks size, magic bytes and type; the app's filename and MIME type are not trusted.

## Screens
| Passenger | Captain |
|---|---|
| Ride: OSM map, search, long-press pin, current location, fare estimate, pay method, book | Drive: online/offline, 20 s offer card, navigation, arrive / OTP start / complete / cancel, cash collected |
| Live tracking: status, ETA, captain marker, OTP, cancel, pay | Earnings: today / week / month / total, per-trip list, ratings |
| Trips: history, rate captain | Trips: history, rate passenger |
| Wallet: balance, dues, top-up (UPI), transactions | Documents: EV details and document upload, review status |

Admins use the web console only.

## Maps
`react-native-maps` with `mapType="none"` and an OSM `UrlTile`. No Google or Apple map data is used. Attribution is shown on every map. Set `EXPO_PUBLIC_TILE_URL` to a self-hosted or commercial tile server for production.

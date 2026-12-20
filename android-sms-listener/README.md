# Android Incoming SMS Transaction Listener

Because web browsers cannot hold Android `RECEIVE_SMS` or `READ_SMS` permissions directly, this folder contains the companion Android listener that captures incoming bank/UPI credit alerts on your authorized phone and forwards them securely to the server webhook (`POST /api/sms/webhook`).

## 1. Permissions Required
Included in `AndroidManifest.xml`:
- `android.permission.RECEIVE_SMS`
- `android.permission.READ_SMS`
- `android.permission.INTERNET`

In your Android Activity (`onCreate`), request runtime permissions before listening:
```kotlin
ActivityCompat.requestPermissions(
    this,
    arrayOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS),
    1001
)
```

## 2. Server Environment Variables
Configure these in your server environment / Secrets panel (never commit literal secrets):
- `SMS_WEBHOOK_SECRET` — Strong random secret matching `BuildConfig.SMS_WEBHOOK_SECRET`
- `RECEIVING_ACCOUNT_NUMBER` — Target bank account to verify incoming credits against
- `SMS_FORWARDER_PHONE` — Authorized phone number forwarding SMS alerts

## 3. Webhook Contract
`POST /api/sms/webhook`
Headers:
- `Authorization: Bearer <SMS_WEBHOOK_SECRET>`
- `Content-Type: application/json`

Body:
```json
{
  "message": "Rs. 500.00 credited to A/c XX1860 on 19-12-2026 via UPI. UPI Ref No: 412345678901.",
  "senderPhone": "8328994428",
  "receivedAt": 1797676693894
}
```

The server validates the webhook secret, authorized phone number, receiving account number, credit direction, INR amount, and 12-digit UTR before matching against pending QR deposit requests and crediting the wallet balance idempotently.

## 4. Firebase & Private Admin Configuration
- **Firebase Project**: `alpine-arbor-w4cnq` (Firestore Database ID: `ai-studio-36bfe87a-0547-42c6-a14e-98e423933c12`).
- **Security Rules**: Deployed from `firestore.rules`. Enforces ₹100 minimum deposit (`data.amount >= 100`), blocks direct client-side wallet balance writes, blocks customer self-approval of deposits/withdrawals, and grants admin access strictly to verified allowlisted admins or `/admins/{uid}` docs.
- **Private Admin Portal**: Hosted separately at `/admin-vault` (never linked anywhere in the customer Aviator UI). Protected by Firebase Google Sign-In and server-side RS256 ID token verification against `ADMIN_EMAILS` / `ADMIN_UIDS` in your server environment (`.env.example`).
- **Optional Cloud Functions & FCM (when upgrading to Blaze plan)**: Deploy your `onDepositVerified` and `onWithdrawalUpdated` HTTPS/Firestore Cloud Functions using the Firebase CLI (`firebase deploy --only functions,firestore:rules`) and register each Android device's FCM token under `users/{uid}/private/fcm` for push alerts.

## 5. Connecting Your Android Companion / WebView App
1. Open your Android project in Android Studio and register the package name in Firebase Console under project `alpine-arbor-w4cnq`.
2. Download `google-services.json` and place it in `app/google-services.json` (never commit secrets).
3. Add `SMS_WEBHOOK_SECRET` and your deployed HTTPS server URL (`APP_URL`) to `local.properties` / `BuildConfig`.
4. Build the release APK/AAB via **Build → Generate Signed Bundle / APK** in Android Studio (or `./gradlew assembleRelease`).


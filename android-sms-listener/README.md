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

package com.aerovault.smslistener

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Companion Android BroadcastReceiver that listens for incoming bank/UPI credit SMS alerts
 * and securely forwards them over HTTPS to the backend `/api/sms/webhook` endpoint.
 *
 * Configure BuildConfig fields in `app/build.gradle.kts` (never commit literal secrets):
 *   - BuildConfig.SMS_WEBHOOK_URL (e.g. "https://<your-app-domain>/api/sms/webhook")
 *   - BuildConfig.SMS_WEBHOOK_SECRET (must match server SMS_WEBHOOK_SECRET env variable)
 *   - BuildConfig.SMS_FORWARDER_PHONE (authorized device SIM phone number)
 *   - BuildConfig.RECEIVING_ACCOUNT_SUFFIX (last 4 digits of receiving account)
 */
class SmsTransactionReceiver : BroadcastReceiver() {

    private val executor = Executors.newSingleThreadExecutor()
    private val creditRegex = Regex("\\b(credited|received|deposited)\\b", RegexOption.IGNORE_CASE)
    private val utrRegex = Regex("\\b\\d{12}\\b")

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isEmpty()) return

        val combinedBody = messages.joinToString(separator = "") { it.messageBody ?: "" }.trim()
        val originatingAddress = messages.firstOrNull()?.originatingAddress ?: ""

        // Only forward likely bank/UPI credit notifications containing a 12-digit UTR/Ref
        // and the configured receiving account suffix to minimize network traffic & PII exposure.
        val isLikelyCredit = creditRegex.containsMatchIn(combinedBody)
        val hasUtr = utrRegex.containsMatchIn(combinedBody)
        val matchesAccount = combinedBody.contains(BuildConfig.RECEIVING_ACCOUNT_SUFFIX)

        if (!isLikelyCredit || !hasUtr || !matchesAccount) return

        val pendingResult = goAsync()
        executor.execute {
            try {
                val payload = JSONObject().apply {
                    put("message", combinedBody)
                    put("senderPhone", BuildConfig.SMS_FORWARDER_PHONE)
                    put("bankSender", originatingAddress)
                    put("receivedAt", System.currentTimeMillis())
                }

                val url = URL(BuildConfig.SMS_WEBHOOK_URL)
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 8000
                    readTimeout = 8000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("Authorization", "Bearer ${BuildConfig.SMS_WEBHOOK_SECRET}")
                }

                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(payload.toString())
                    writer.flush()
                }

                conn.responseCode // Trigger request execution
                conn.disconnect()
            } catch (_: Exception) {
                // Retry queue can be added using WorkManager if offline reliability is required
            } finally {
                pendingResult.finish()
            }
        }
    }
}

package app.siutracker.android

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

internal data class NativeReminderSpec(
    val reqCode: Int,
    val taskId: String,
    val title: String,
    val fireAtMs: Long,
    val dueLabel: String,
)

/**
 * Pure-native AlarmManager reminder scheduler with persistence for boot/time rescheduling.
 * Never spawns a WebView in the background.
 */
internal object ReminderScheduler {
    const val CHANNEL_ID = "siutracker_reminders"
    const val EXTRA_TASK_ID = "siutracker_task_id"
    const val EXTRA_TITLE = "siutracker_title"
    const val EXTRA_DUE_LABEL = "siutracker_due_label"
    const val EXTRA_REQ_CODE = "siutracker_req_code"

    private const val PREFS_NAME = "siutracker_reminders"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_ITEMS = "items"
    private const val MAX_ALARMS = 64
    private const val STALE_GRACE_MS = 60_000L
    private const val REQ_CODE_BASE = 20_000

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "到期提醒",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "SiuTracker 待办到期本地提醒"
        }
        manager.createNotificationChannel(channel)
    }

    fun isNotificationGranted(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun canScheduleExactAlarms(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        return alarmManager.canScheduleExactAlarms()
    }

    @Synchronized
    fun sync(context: Context, enabled: Boolean, rawItems: List<NativeReminderSpec>): Int {
        val appCtx = context.applicationContext
        ensureChannel(appCtx)
        val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager

        // Cancel every previously tracked alarm cleanly.
        for (old in readStoredLocked(appCtx)) {
            alarmManager.cancel(buildPendingIntent(appCtx, old))
        }

        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!enabled) {
            prefs.edit().putBoolean(KEY_ENABLED, false).putString(KEY_ITEMS, "[]").apply()
            return 0
        }

        val nowMs = System.currentTimeMillis()
        val future = rawItems
            .asSequence()
            .filter { it.taskId.isNotEmpty() && it.title.isNotEmpty() && it.fireAtMs > nowMs - STALE_GRACE_MS }
            .sortedWith(compareBy<NativeReminderSpec> { it.fireAtMs }.thenBy { it.taskId })
            .take(MAX_ALARMS)
            .mapIndexed { idx, spec -> spec.copy(reqCode = REQ_CODE_BASE + idx) }
            .toList()

        val exact = canScheduleExactAlarms(appCtx)
        for (item in future) {
            scheduleSingle(alarmManager, appCtx, item, exact)
        }
        writeStoredLocked(appCtx, true, future)
        return future.size
    }

    @Synchronized
    fun rescheduleAll(context: Context) {
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        val existing = readStoredLocked(appCtx)
        sync(appCtx, true, existing)
    }

    @Synchronized
    fun markFired(context: Context, taskId: String, fireReqCode: Int) {
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = prefs.getBoolean(KEY_ENABLED, false)
        val remaining = readStoredLocked(appCtx).filterNot { it.taskId == taskId && it.reqCode == fireReqCode }
        writeStoredLocked(appCtx, enabled, remaining)
    }

    private fun scheduleSingle(
        alarmManager: AlarmManager,
        context: Context,
        spec: NativeReminderSpec,
        exact: Boolean,
    ) {
        val pi = buildPendingIntent(context, spec)
        val triggerAt = maxOf(System.currentTimeMillis() + 500L, spec.fireAtMs)
        if (exact) {
            try {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                return
            } catch (_: SecurityException) {
                // Fall back to inexact allow-while-idle if exact alarm permission was revoked concurrently.
            }
        }
        alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
    }

    private fun buildPendingIntent(context: Context, spec: NativeReminderSpec): PendingIntent {
        val intent = Intent(context, ReminderReceiver::class.java).apply {
            action = "app.siutracker.android.ACTION_REMINDER_${spec.reqCode}"
            putExtra(EXTRA_TASK_ID, spec.taskId)
            putExtra(EXTRA_TITLE, spec.title)
            putExtra(EXTRA_DUE_LABEL, spec.dueLabel)
            putExtra(EXTRA_REQ_CODE, spec.reqCode)
        }
        return PendingIntent.getBroadcast(
            context,
            spec.reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun readStoredLocked(context: Context): List<NativeReminderSpec> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_ITEMS, "[]") ?: "[]"
        return try {
            val arr = JSONArray(raw)
            val list = ArrayList<NativeReminderSpec>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                list.add(
                    NativeReminderSpec(
                        reqCode = obj.optInt("reqCode", REQ_CODE_BASE + i),
                        taskId = obj.optString("taskId", ""),
                        title = obj.optString("title", ""),
                        fireAtMs = obj.optLong("fireAtMs", 0L),
                        dueLabel = obj.optString("dueLabel", ""),
                    ),
                )
            }
            list
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeStoredLocked(context: Context, enabled: Boolean, items: List<NativeReminderSpec>) {
        val arr = JSONArray()
        for (item in items) {
            arr.put(
                JSONObject().apply {
                    put("reqCode", item.reqCode)
                    put("taskId", item.taskId)
                    put("title", item.title)
                    put("fireAtMs", item.fireAtMs)
                    put("dueLabel", item.dueLabel)
                },
            )
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, enabled)
            .putString(KEY_ITEMS, arr.toString())
            .apply()
    }
}

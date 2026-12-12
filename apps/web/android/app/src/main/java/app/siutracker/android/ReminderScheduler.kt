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
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

internal data class NativeReminderSpec(
    val reqCode: Int,
    val taskId: String,
    val title: String,
    val fireAtMs: Long,
    val dueLabel: String,
    val isSnooze: Boolean = false,
    val offsetMinutes: Int = 0,
    val localBase: String = Instant.ofEpochMilli(fireAtMs + offsetMinutes * 60_000L)
        .atZone(ZoneId.systemDefault()).toLocalDateTime().toString(),
)

/**
 * Pure-native AlarmManager reminder scheduler with persistence for boot/time rescheduling.
 * Never spawns a WebView in the background.
 */
internal object ReminderScheduler {
    const val CHANNEL_ID = "siutracker_reminders"
    const val EXTRA_TASK_ID = "siutracker_task_id"
    const val EXTRA_TITLE = "siutracker_title"
    const val EXTRA_REQ_CODE = "siutracker_req_code"
    const val EXTRA_FIRE_AT = "siutracker_fire_at"
    const val NOTIFICATION_ID = 2000
    const val ACTION_SNOOZE_15M = "app.siutracker.android.REMINDER_ACTION_SNOOZE_15M"
    const val ACTION_SNOOZE_TOMORROW = "app.siutracker.android.REMINDER_ACTION_SNOOZE_TOMORROW"
    const val ACTION_COMPLETE = "app.siutracker.android.REMINDER_ACTION_COMPLETE"

    private const val PREFS_NAME = "siutracker_reminders"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_ITEMS = "items"
    private const val MAX_ALARMS = 64
    private const val REQ_CODE_BASE = 40_000
    private const val KEY_NEXT_CODE = "next_code"
    private const val KEY_EXACT = "exact"
    private const val KEY_COUNT = "count"
    private var needsRebuild = true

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
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (!manager.areNotificationsEnabled() || manager.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) return false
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

    fun count(context: Context): Int = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getInt(KEY_COUNT, 0)

    @Synchronized
    fun sync(context: Context, enabled: Boolean, rawItems: List<NativeReminderSpec>) {
        val old = readStoredLocked(context)
        val desired = if (enabled) withPendingActions(context, rawItems) else emptyList()
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val active = manager.activeNotifications
        if (active.isNotEmpty()) {
            val valid = desired.mapTo(HashSet()) { it.taskId to it.fireAtMs }
            for (notification in active) {
                if (notification.notification.channelId != CHANNEL_ID) continue
                val tag = notification.tag
                val fire = notification.notification.extras.getLong(EXTRA_FIRE_AT)
                if (!enabled || (tag != null && (tag to fire) !in valid)) manager.cancel(tag, notification.id)
            }
        }
        // An inexact alarm can already be due when the activity resumes. Preserve it until
        // delivery if it still matches the task; never replay historical times on first sync.
        val pending = old.mapTo(HashSet()) { it.taskId to it.fireAtMs }
        val now = System.currentTimeMillis()
        val future = desired.filter { it.fireAtMs > now || (it.taskId to it.fireAtMs) in pending }
        reconcile(context, enabled, old, future)
    }

    // A foreground snapshot may race an action not yet committed and acknowledged in Dexie.
    // Replay its effect over both foreground sync and boot recovery, never the other way around.
    private fun withPendingActions(context: Context, items: List<NativeReminderSpec>): List<NativeReminderSpec> {
        val actions = CaptureQueueStore.peekReminderActions(context)
        if (actions.length() == 0) return items
        val pending = HashMap<String, String?>()
        for (i in 0 until actions.length()) {
            val item = actions.getJSONObject(i)
            val task = item.getString("taskId")
            if (item.getString("action") == "complete") pending[task] = null
            else if (!pending.containsKey(task) || pending[task] != null) pending[task] = item.getString("snoozedUntilIso")
        }
        val result = ArrayList<NativeReminderSpec>(items.size)
        val snoozes = HashMap<String, NativeReminderSpec>()
        for (item in items) {
            val id = item.taskId
            if (!pending.containsKey(id)) {
                result.add(item)
                continue
            }
            val until = pending[id] ?: continue
            val snooze = snoozes.getOrPut(id) {
                val fireAt = LocalDateTime.parse(until).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                NativeReminderSpec(0, id, item.title, fireAt, "稍后提醒", isSnooze = true, localBase = until).also { result.add(it) }
            }
            if (!item.isSnooze && item.fireAtMs > snooze.fireAtMs) result.add(item)
        }
        return result
    }

    @Synchronized
    fun rescheduleAll(context: Context) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        val old = readStoredLocked(context)
        val zone = ZoneId.systemDefault()
        val adjusted = old.map { item ->
            val base = LocalDateTime.parse(item.localBase).atZone(zone).toInstant().toEpochMilli()
            item.copy(fireAtMs = base - item.offsetMinutes * 60_000L)
        }
        needsRebuild = true
        val now = System.currentTimeMillis()
        val pending = adjusted.mapTo(HashSet()) { it.taskId to it.fireAtMs }
        val remaining = withPendingActions(context, adjusted).filter { item ->
            !item.isSnooze || item.fireAtMs > now || (item.taskId to item.fireAtMs) in pending
        }
        reconcile(context, true, old, remaining)
    }

    @Synchronized
    fun takeFired(context: Context, reqCode: Int, taskId: String, fireAtMs: Long): NativeReminderSpec? {
        val old = readStoredLocked(context)
        val fired = old.firstOrNull {
            it.reqCode != 0 && it.reqCode == reqCode && it.taskId == taskId && (fireAtMs == 0L || it.fireAtMs == fireAtMs)
        } ?: return null
        reconcile(context, true, old, old.filterNot { it === fired })
        return fired
    }

    @Synchronized
    fun applyAction(context: Context, taskId: String, title: String, action: String, until: String?) {
        // Persist before withdrawing a notification, cancelling offsets or scheduling its replacement.
        CaptureQueueStore.enqueueReminderAction(context, taskId, action, until)
        try {
            if (!context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false)) return
            val old = readStoredLocked(context)
            val fire = until?.let { LocalDateTime.parse(it).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }
            val desired = old.filterTo(ArrayList()) {
                it.taskId != taskId || (fire != null && !it.isSnooze && it.fireAtMs > fire)
            }
            if (fire != null && until != null) {
                desired.add(NativeReminderSpec(0, taskId, title, fire, "稍后提醒", isSnooze = true, localBase = until))
            }
            reconcile(context, true, old, desired)
        } catch (_: Exception) {
            android.widget.Toast.makeText(context, "操作已保存，请打开应用重排提醒。", android.widget.Toast.LENGTH_LONG).show()
        } finally {
            CaptureQueueStore.onChanged?.invoke()
        }
    }

    // Keep the backlog on disk. Only the nearest window consumes AlarmManager slots;
    // delivery, completion or snooze promotes the next item without a background WebView.
    private fun reconcile(context: Context, enabled: Boolean, old: List<NativeReminderSpec>, desired: List<NativeReminderSpec>) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val exact = canScheduleExactAlarms(context)
        val rebuild = needsRebuild || prefs.getBoolean(KEY_EXACT, !exact) != exact
        val scheduled = old.filter { it.reqCode != 0 }.associateBy { it.taskId to it.fireAtMs }
        var code = prefs.getInt(KEY_NEXT_CODE, REQ_CODE_BASE)
        val sorted = desired.sortedWith(compareBy<NativeReminderSpec> { it.fireAtMs }.thenBy { it.taskId })
        val next = sorted.mapIndexed { i, item ->
            val id = if (i >= MAX_ALARMS) 0 else scheduled[item.taskId to item.fireAtMs]?.reqCode ?: code++
            if (code < REQ_CODE_BASE) code = REQ_CODE_BASE
            if (id == item.reqCode) item else item.copy(reqCode = id)
        }
        if (!rebuild && old == next && prefs.getBoolean(KEY_ENABLED, false) == enabled) return
        if (enabled) ensureChannel(context)
        needsRebuild = true
        val window = next.take(MAX_ALARMS)
        val keptCodes = window.mapTo(HashSet()) { it.reqCode }
        for (item in window) {
            if (rebuild || scheduled[item.taskId to item.fireAtMs] == null) scheduleSingle(manager, context, item, exact)
        }
        for (item in scheduled.values) {
            if (item.reqCode in keptCodes) continue
            val intent = Intent(context, ReminderReceiver::class.java).apply {
                action = "app.siutracker.android.ACTION_REMINDER_${item.reqCode}"
            }
            PendingIntent.getBroadcast(context, item.reqCode, intent, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
                ?.let { manager.cancel(it) }
        }
        val arr = JSONArray()
        for (item in next) {
            arr.put(JSONObject().apply {
                put("reqCode", item.reqCode)
                put("taskId", item.taskId)
                put("title", item.title)
                put("fireAtMs", item.fireAtMs)
                put("dueLabel", item.dueLabel)
                put("isSnooze", item.isSnooze)
                put("offsetMinutes", item.offsetMinutes)
                put("localBase", item.localBase)
            })
        }
        prefs.edit().putBoolean(KEY_ENABLED, enabled).putBoolean(KEY_EXACT, exact).putInt(KEY_NEXT_CODE, code)
            .putInt(KEY_COUNT, window.size).putString(KEY_ITEMS, arr.toString()).apply()
        needsRebuild = false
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
            putExtra(EXTRA_FIRE_AT, spec.fireAtMs)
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
        val arr = JSONArray(raw)
        return List(arr.length()) { index ->
            val obj = arr.getJSONObject(index)
            val fireAt = obj.getLong("fireAtMs")
            val label = obj.getString("dueLabel")
            NativeReminderSpec(
                reqCode = obj.getInt("reqCode"), taskId = obj.getString("taskId"), title = obj.getString("title"),
                fireAtMs = fireAt, dueLabel = label, isSnooze = obj.optBoolean("isSnooze", label == "稍后提醒"),
                offsetMinutes = obj.optInt("offsetMinutes"),
                localBase = if (obj.has("localBase")) obj.getString("localBase") else
                    Instant.ofEpochMilli(fireAt).atZone(ZoneId.systemDefault()).toLocalDateTime().toString(),
            )
        }
    }
}

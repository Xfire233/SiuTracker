package app.siutracker.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@CapacitorPlugin(
    name = "SiuTrackerNative",
    permissions = [
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS],
        ),
        Permission(
            alias = "calendar",
            strings = [
                Manifest.permission.READ_CALENDAR,
                Manifest.permission.WRITE_CALENDAR,
            ],
        ),
    ],
)
class SiuTrackerNativePlugin : Plugin() {
    private val ioExecutor: ExecutorService = Executors.newCachedThreadPool()

    override fun handleOnDestroy() {
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    internal fun emitLifecycle(eventName: String, payload: JSObject = JSObject()) {
        notifyListeners(eventName, payload, false)
    }

    internal fun hasBackListeners(): Boolean = hasListeners("hardwareBack")

    // --- Native HTTP (WebDAV, bypasses CORS) ---

    @PluginMethod
    fun httpRequest(call: PluginCall) {
        val method = call.getString("method")
        val url = call.getString("url")
        if (method.isNullOrBlank() || url.isNullOrBlank()) {
            call.reject("Missing method or url")
            return
        }
        val rawHeaders = call.getObject("headers")
        val headers = LinkedHashMap<String, String>()
        if (rawHeaders != null) {
            val keys = rawHeaders.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = rawHeaders.optString(k, "")
                headers[k] = v
            }
        }
        val body = if (call.data.isNull("body")) null else call.getString("body")

        ioExecutor.execute {
            try {
                val res = WebDavHttpClient.execute(method, url, headers, body)
                val outHeaders = JSObject()
                for ((k, v) in res.headers) {
                    outHeaders.put(k, v)
                }
                val payload = JSObject().apply {
                    put("status", res.status)
                    put("headers", outHeaders)
                    put("body", res.body)
                }
                call.resolve(payload)
            } catch (err: Exception) {
                call.reject(err.message ?: "Network request failed")
            }
        }
    }

    // --- Android Keystore credential storage ---

    @PluginMethod
    fun loadSecrets(call: PluginCall) {
        val mode = call.getString("mode", "local") ?: "local"
        val slot = call.getString("slot", "sync") ?: "sync"
        val loaded = KeystoreCredentialStore.load(context, mode, slot)
        val out = JSObject()
        if (loaded == null) {
            out.put("found", false)
        } else {
            out.put("found", true)
            out.put("password", loaded.password)
            if (loaded.rawKeyB64 != null) out.put("rawKeyB64", loaded.rawKeyB64)
            else out.put("rawKeyB64", JSObject.NULL)
        }
        call.resolve(out)
    }

    @PluginMethod
    fun saveSecrets(call: PluginCall) {
        val mode = call.getString("mode", "local") ?: "local"
        val slot = call.getString("slot", "sync") ?: "sync"
        val password = call.getString("password") ?: ""
        val rawKey = if (call.data.isNull("rawKeyB64")) null else call.getString("rawKeyB64")
        try {
            KeystoreCredentialStore.save(context, mode, StoredSecretsPayload(password, rawKey), slot)
            call.resolve()
        } catch (err: Exception) {
            call.reject(err.message ?: "Failed to save encrypted credentials")
        }
    }

    @PluginMethod
    fun clearSecrets(call: PluginCall) {
        val slot = call.getString("slot", "sync") ?: "sync"
        KeystoreCredentialStore.clear(context, slot)
        call.resolve()
    }

    @PluginMethod
    fun isWifiConnected(call: PluginCall) {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val active = cm.activeNetwork
        val caps = if (active != null) cm.getNetworkCapabilities(active) else null
        val isWifi = caps != null && (
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            )
        call.resolve(JSObject().put("isWifi", isWifi))
    }

    // --- Native AlarmManager reminders ---

    @PluginMethod
    fun getReminderStatus(call: PluginCall) {
        call.resolve(buildReminderStatus())
    }

    @PluginMethod
    fun requestReminderPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || ReminderScheduler.isNotificationGranted(context)) {
            call.resolve(buildReminderStatus())
            return
        }
        requestPermissionForAlias("notifications", call, "onNotificationPermissionResult")
    }

    @PermissionCallback
    private fun onNotificationPermissionResult(call: PluginCall) {
        call.resolve(buildReminderStatus())
    }

    @PluginMethod
    fun openExactAlarmSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                data = Uri.parse("package:${context.packageName}")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            try {
                context.startActivity(intent)
            } catch (_: Exception) {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:${context.packageName}")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                context.startActivity(fallback)
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun syncReminders(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        val arr = call.getArray("items") ?: JSArray()
        val specs = ArrayList<NativeReminderSpec>(arr.length())
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            specs.add(
                NativeReminderSpec(
                    reqCode = 0,
                    taskId = obj.optString("taskId", ""),
                    title = obj.optString("title", ""),
                    fireAtMs = obj.optLong("fireAtMs", 0L),
                    dueLabel = obj.optString("dueLabel", ""),
                ),
            )
        }
        val scheduledCount = ReminderScheduler.sync(context, enabled, specs)
        call.resolve(
            buildReminderStatus().put("scheduledCount", scheduledCount),
        )
    }

    private fun buildReminderStatus(): JSObject = JSObject().apply {
        put("notificationsGranted", ReminderScheduler.isNotificationGranted(context))
        put("canScheduleExactAlarms", ReminderScheduler.canScheduleExactAlarms(context))
        put("sdkInt", Build.VERSION.SDK_INT)
    }

    // --- Android CalendarContract read-many / push-one (ADR-0005) ---

    @PluginMethod
    fun getCalendarPermissions(call: PluginCall) {
        call.resolve(buildCalendarPermissionPayload())
    }

    @PluginMethod
    fun requestCalendarPermissions(call: PluginCall) {
        if (DeviceCalendarManager.hasReadPermission(context) && DeviceCalendarManager.hasWritePermission(context)) {
            call.resolve(buildCalendarPermissionPayload())
            return
        }
        requestPermissionForAlias("calendar", call, "onCalendarPermissionResult")
    }

    @PermissionCallback
    private fun onCalendarPermissionResult(call: PluginCall) {
        call.resolve(buildCalendarPermissionPayload())
    }

    private fun buildCalendarPermissionPayload(): JSObject = JSObject().apply {
        put("read", DeviceCalendarManager.hasReadPermission(context))
        put("write", DeviceCalendarManager.hasWritePermission(context))
    }

    @PluginMethod
    fun listCalendars(call: PluginCall) {
        ioExecutor.execute {
            val calendars = DeviceCalendarManager.listCalendars(context)
            call.resolve(JSObject().put("calendars", calendars))
        }
    }

    @PluginMethod
    fun ensureManagedCalendar(call: PluginCall) {
        ioExecutor.execute {
            try {
                val id = DeviceCalendarManager.ensureManagedCalendar(context)
                if (id == null) {
                    call.reject("无法创建本地 SiuTracker 日历，请检查日历读写权限。")
                } else {
                    call.resolve(JSObject().put("calendarId", id))
                }
            } catch (err: Exception) {
                call.reject(err.message ?: "Failed to create managed calendar")
            }
        }
    }

    @PluginMethod
    fun readCalendarEvents(call: PluginCall) {
        val rawIds = call.getArray("calendarIds") ?: JSArray()
        val ids = LinkedHashSet<String>()
        for (i in 0 until rawIds.length()) {
            val s = rawIds.optString(i, "")
            if (s.isNotBlank()) ids.add(s)
        }
        val startYmd = call.getString("startYmd")
        val endYmd = call.getString("endYmd")
        val excludeId = if (call.data.isNull("excludeCalendarId")) null else call.getString("excludeCalendarId")
        if (startYmd.isNullOrBlank() || endYmd.isNullOrBlank()) {
            call.reject("Missing startYmd or endYmd")
            return
        }
        ioExecutor.execute {
            try {
                val events = DeviceCalendarManager.readEvents(context, ids, startYmd, endYmd, excludeId)
                call.resolve(JSObject().put("events", events))
            } catch (err: Exception) {
                call.reject(err.message ?: "Failed to read device calendar events")
            }
        }
    }

    @PluginMethod
    fun pushCalendarTasks(call: PluginCall) {
        val targetCalendarId = call.getString("targetCalendarId")
        if (targetCalendarId.isNullOrBlank()) {
            call.reject("Missing targetCalendarId")
            return
        }
        val arr = call.getArray("items") ?: JSArray()
        val items = ArrayList<CalendarPushSpec>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            items.add(
                CalendarPushSpec(
                    taskId = o.optString("taskId", ""),
                    title = o.optString("title", ""),
                    note = o.optString("note", ""),
                    allDay = o.optBoolean("allDay", true),
                    startYmd = o.optString("startYmd", ""),
                    startTimeHm = if (o.isNull("startTimeHm")) null else o.optString("startTimeHm"),
                    endExclusiveYmd = o.optString("endExclusiveYmd", ""),
                    endYmd = o.optString("endYmd", ""),
                    endTimeHm = if (o.isNull("endTimeHm")) null else o.optString("endTimeHm"),
                    durationIso = o.optString("durationIso", "P1D"),
                    rrule = if (o.isNull("rrule")) null else o.optString("rrule"),
                    fingerprint = o.optString("fingerprint", ""),
                ),
            )
        }
        ioExecutor.execute {
            try {
                val stats = DeviceCalendarManager.pushManagedTasks(context, targetCalendarId, items)
                call.resolve(
                    JSObject().apply {
                        put("created", stats.created)
                        put("updated", stats.updated)
                        put("deleted", stats.deleted)
                        put("skipped", stats.skipped)
                    },
                )
            } catch (err: Exception) {
                call.reject(err.message ?: "Failed to push calendar tasks")
            }
        }
    }

    @PluginMethod
    fun clearPushedCalendarEvents(call: PluginCall) {
        ioExecutor.execute {
            val deleted = DeviceCalendarManager.clearPushedEvents(context)
            call.resolve(JSObject().put("deleted", deleted))
        }
    }

    // --- Zero-WebView capture queue & widget summary ---

    @PluginMethod
    fun peekCaptureQueue(call: PluginCall) {
        val items = CaptureQueueStore.peekAll(context)
        val arr = JSArray()
        for (item in items) {
            arr.put(
                JSObject().apply {
                    put("id", item.id)
                    put("title", item.title)
                    put("note", item.note)
                    put("source", item.source)
                    put("createdAtIso", item.createdAtIso)
                },
            )
        }
        call.resolve(JSObject().put("items", arr))
    }

    @PluginMethod
    fun ackCaptureQueue(call: PluginCall) {
        val raw = call.getArray("ids") ?: JSArray()
        val ids = LinkedHashSet<String>()
        for (i in 0 until raw.length()) {
            val id = raw.optString(i, "")
            if (id.isNotBlank()) ids.add(id)
        }
        CaptureQueueStore.ack(context, ids)
        SiuTrackerWidgetProvider.refreshAll(context)
        call.resolve()
    }

    @PluginMethod
    fun peekReminderActions(call: PluginCall) {
        val items = CaptureQueueStore.peekReminderActions(context)
        val arr = JSArray()
        for (item in items) {
            arr.put(
                JSObject().apply {
                    put("id", item.id)
                    put("taskId", item.taskId)
                    put("action", item.action)
                    if (item.snoozedUntilIso != null) put("snoozedUntilIso", item.snoozedUntilIso)
                    else put("snoozedUntilIso", JSObject.NULL)
                    put("createdAtIso", item.createdAtIso)
                },
            )
        }
        call.resolve(JSObject().put("items", arr))
    }

    @PluginMethod
    fun ackReminderActions(call: PluginCall) {
        val raw = call.getArray("ids") ?: JSArray()
        val ids = LinkedHashSet<String>()
        for (i in 0 until raw.length()) {
            val id = raw.optString(i, "")
            if (id.isNotBlank()) ids.add(id)
        }
        CaptureQueueStore.ackReminderActions(context, ids)
        call.resolve()
    }

    @PluginMethod
    fun updateWidgetSummary(call: PluginCall) {
        val focusCount = call.getInt("focusCount") ?: 0
        val inboxCount = call.getInt("inboxCount") ?: 0
        val raw = call.getArray("items") ?: JSArray()
        val rows = ArrayList<WidgetRowSnapshot>(raw.length())
        for (i in 0 until minOf(raw.length(), 5)) {
            val o = raw.optJSONObject(i) ?: continue
            rows.add(
                WidgetRowSnapshot(
                    id = o.optString("id", ""),
                    title = o.optString("title", ""),
                    meta = o.optString("meta", ""),
                    isFocused = o.optBoolean("isFocused", false),
                ),
            )
        }
        CaptureQueueStore.saveWidgetSummary(
            context,
            WidgetSummarySnapshot(focusCount = focusCount, inboxCount = inboxCount, items = rows),
        )
        SiuTrackerWidgetProvider.refreshAll(context)
        call.resolve()
    }

    // --- Launch task deep-link & back exit ---

    @PluginMethod
    fun consumeLaunchTaskId(call: PluginCall) {
        val main = activity as? MainActivity
        val taskId = main?.consumePendingLaunchTaskId()
        val out = JSObject()
        if (taskId != null) out.put("taskId", taskId) else out.put("taskId", JSObject.NULL)
        call.resolve(out)
    }

    @PluginMethod
    fun exitApp(call: PluginCall) {
        activity?.runOnUiThread {
            activity?.moveTaskToBack(true)
        }
        call.resolve()
    }
}

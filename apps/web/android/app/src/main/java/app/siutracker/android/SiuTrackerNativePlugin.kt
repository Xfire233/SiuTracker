package app.siutracker.android

import android.Manifest
import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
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
    // Submit calendar mutations in bridge order, including shutdown/target changes during a push.
    private val calendarWrites = Executors.newSingleThreadExecutor()

    // Keep the call in memory on the UI thread through picker and write. Capacitor's
    // startActivityForResult would put the entire export in saved instance state.
    private lateinit var createDocument: ActivityResultLauncher<Intent>
    private var pendingExport: PluginCall? = null

    override fun load() {
        super.load()
        createDocument = bridge.registerForActivityResult(
            ActivityResultContracts.StartActivityForResult(), ::onExportDocument,
        )
    }

    override fun handleOnDestroy() {
        pendingExport?.let { finishExport(it, null) }
        ioExecutor.shutdownNow()
        calendarWrites.shutdown()
        super.handleOnDestroy()
    }

    internal fun emitLifecycle(eventName: String, payload: JSObject = JSObject()) {
        notifyListeners(eventName, payload, false)
    }

    internal fun hasBackListeners(): Boolean = hasListeners("hardwareBack")
    internal fun hasTaskListeners(): Boolean = hasListeners("openTask")

    private inline fun safely(call: PluginCall, message: String, operation: () -> Unit) {
        try {
            operation()
        } catch (_: Exception) {
            call.reject(message)
        }
    }

    // --- System document picker for text exports ---

    @PluginMethod
    fun saveExportFile(call: PluginCall) {
        val filename = call.getString("filename")
        val mime = call.getString("mime")
        if (filename.isNullOrBlank() || mime.isNullOrBlank() || call.getString("content") == null) {
            call.reject("导出文件参数不完整。")
            return
        }
        val host = activity
        host.runOnUiThread {
            if (pendingExport != null) {
                call.reject("请先完成当前文件的保存。")
                return@runOnUiThread
            }
            if (host.isFinishing || host.lifecycle.currentState != Lifecycle.State.RESUMED) {
                call.reject("请在应用前台保存文件。")
                return@runOnUiThread
            }
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime
                putExtra(Intent.EXTRA_TITLE, filename)
            }
            pendingExport = call
            try {
                createDocument.launch(intent)
            } catch (_: Exception) {
                finishExport(call, null)
            }
        }
    }

    private fun onExportDocument(result: ActivityResult) {
        val call = pendingExport ?: return // A recreated activity has no export to resume.
        if (result.resultCode == Activity.RESULT_CANCELED) {
            finishExport(call, false)
            return
        }
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null ||
            uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority.isNullOrBlank()) {
            finishExport(call, null)
            return
        }
        val host = activity
        ioExecutor.execute {
            val saved = try {
                val content = requireNotNull(call.getString("content"))
                val output = requireNotNull(host.contentResolver.openOutputStream(uri, "wt"))
                output.bufferedWriter(Charsets.UTF_8).use { it.write(content) }
                true
            } catch (_: Exception) {
                null // Provider errors may contain the document URI.
            }
            host.runOnUiThread { finishExport(call, saved) }
        }
    }

    private fun finishExport(call: PluginCall, saved: Boolean?) {
        if (pendingExport !== call) return
        pendingExport = null
        if (saved == null) call.reject("无法保存导出文件。")
        else call.resolve(JSObject().put("saved", saved))
    }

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
        // Unlimited cellular service is still mobile data, not Wi-Fi.
        val isWifi = caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        call.resolve(JSObject().put("isWifi", isWifi))
    }

    // --- Native AlarmManager reminders ---

    @PluginMethod
    fun getReminderStatus(call: PluginCall) = safely(call, "无法读取系统提醒状态。") {
        call.resolve(buildReminderStatus())
    }

    @PluginMethod
    fun requestReminderPermission(call: PluginCall) {
        if (ReminderScheduler.isNotificationGranted(context)) {
            call.resolve(buildReminderStatus())
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            androidx.core.content.ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED) {
            val settings = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            safely(call, "无法打开系统通知设置。") {
                context.startActivity(settings)
                call.resolve(buildReminderStatus())
            }
            return
        }
        requestPermissionForAlias("notifications", call, "onNotificationPermissionResult")
    }

    @PermissionCallback
    private fun onNotificationPermissionResult(call: PluginCall) {
        call.resolve(buildReminderStatus())
    }

    @PluginMethod
    fun openExactAlarmSettings(call: PluginCall) = safely(call, "无法打开精确闹钟设置。") {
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
    fun syncReminders(call: PluginCall) = safely(call, "系统提醒排程失败，请重新打开应用重试。") {
        val enabled = requireNotNull(call.getBoolean("enabled"))
        val arr = requireNotNull(call.getArray("items"))
        val specs = List(arr.length()) { i ->
            val obj = arr.getJSONObject(i)
            NativeReminderSpec(
                reqCode = 0,
                taskId = obj.getString("taskId").also { require(it.isNotBlank()) },
                title = obj.getString("title"),
                fireAtMs = obj.getLong("fireAtMs"),
                dueLabel = obj.getString("dueLabel"),
                isSnooze = obj.optBoolean("isSnooze"),
                offsetMinutes = obj.optInt("offsetMinutes"),
            )
        }
        ReminderScheduler.sync(context, enabled, specs)
        call.resolve(buildReminderStatus())
    }

    private fun buildReminderStatus(): JSObject = JSObject().apply {
        put("notificationsGranted", ReminderScheduler.isNotificationGranted(context))
        put("canScheduleExactAlarms", ReminderScheduler.canScheduleExactAlarms(context))
        put("sdkInt", Build.VERSION.SDK_INT)
        put("scheduledCount", ReminderScheduler.count(context))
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
            safely(call, "读取系统日历列表失败，请刷新重试。") {
                call.resolve(JSObject().put("calendars", DeviceCalendarManager.listCalendars(context)))
            }
        }
    }

    @PluginMethod
    fun ensureManagedCalendar(call: PluginCall) {
        calendarWrites.execute {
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
        if (startYmd.isNullOrBlank() || endYmd.isNullOrBlank()) {
            call.reject("Missing startYmd or endYmd")
            return
        }
        ioExecutor.execute {
            try {
                val events = DeviceCalendarManager.readEvents(context, ids, startYmd, endYmd)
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
        calendarWrites.execute {
            safely(call, "系统日历写入未完成，请检查读写权限和目标日历后重试。") {
                val arr = requireNotNull(call.getArray("items"))
                val items = List(arr.length()) { i ->
                    val o = arr.getJSONObject(i)
                    CalendarPushSpec(
                        taskId = o.get("taskId") as String,
                        title = o.get("title") as String,
                        note = o.get("note") as String,
                        allDay = o.getBoolean("allDay"),
                        startYmd = o.getString("startYmd"),
                        startTimeHm = if (o.isNull("startTimeHm")) null else o.getString("startTimeHm"),
                        endExclusiveYmd = o.getString("endExclusiveYmd"),
                        endYmd = o.getString("endYmd"),
                        endTimeHm = if (o.isNull("endTimeHm")) null else o.getString("endTimeHm"),
                        durationIso = o.getString("durationIso"),
                        rrule = if (o.isNull("rrule")) null else o.getString("rrule"),
                    )
                }
                val stats = DeviceCalendarManager.pushManagedTasks(context, targetCalendarId, items)
                call.resolve(JSObject().apply {
                    put("created", stats.created)
                    put("updated", stats.updated)
                    put("deleted", stats.deleted)
                    put("skipped", stats.skipped)
                })
            }
        }
    }

    @PluginMethod
    fun clearPushedCalendarEvents(call: PluginCall) {
        calendarWrites.execute {
            safely(call, "日历清理未完成，请检查读写权限后重试。") {
                val deleted = DeviceCalendarManager.clearPushedEvents(context)
                call.resolve(JSObject().put("deleted", deleted))
            }
        }
    }

    // --- Zero-WebView capture queue & widget summary ---

    @PluginMethod
    fun peekCaptureQueue(call: PluginCall) = safely(call, "无法读取本地快录队列。") {
        call.resolve(JSObject().put("items", CaptureQueueStore.peekAll(context)))
    }

    @PluginMethod
    fun ackCaptureQueue(call: PluginCall) = safely(call, "无法确认本地快录队列。") {
        CaptureQueueStore.ack(context, queueIds(call))
        SiuTrackerWidgetProvider.refreshAll(context)
        call.resolve()
    }

    @PluginMethod
    fun peekReminderActions(call: PluginCall) = safely(call, "无法读取本地提醒操作。") {
        call.resolve(JSObject().put("items", CaptureQueueStore.peekReminderActions(context)))
    }

    @PluginMethod
    fun ackReminderActions(call: PluginCall) = safely(call, "无法确认本地提醒操作。") {
        CaptureQueueStore.ackReminderActions(context, queueIds(call))
        call.resolve()
    }
    private fun queueIds(call: PluginCall): Set<String> {
        val ids = requireNotNull(call.getArray("ids"))
        return buildSet { for (i in 0 until ids.length()) add(ids.get(i) as String) }
    }

    @PluginMethod
    fun updateWidgetSummary(call: PluginCall) = safely(call, "桌面小组件未能刷新。") {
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

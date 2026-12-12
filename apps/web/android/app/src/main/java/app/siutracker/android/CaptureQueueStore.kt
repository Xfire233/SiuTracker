package app.siutracker.android

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.LocalDateTime
import java.util.UUID

internal data class WidgetRowSnapshot(
    val id: String,
    val title: String,
    val meta: String,
    val isFocused: Boolean,
)

internal data class WidgetSummarySnapshot(
    val focusCount: Int,
    val inboxCount: Int,
    val items: List<WidgetRowSnapshot>,
)

/**
 * Atomic file-backed queue for zero-WebView quick capture (ACTION_SEND share sheet and widget + button),
 * paired with a compact widget summary snapshot pushed from the foreground app.
 */
internal object CaptureQueueStore {
    private const val QUEUE_FILE = "siutracker_capture_queue.json"
    private const val WIDGET_FILE = "siutracker_widget_summary.json"
    private const val REMINDER_ACTIONS_FILE = "siutracker_reminder_actions.json"
    private val SUPPORTED_REMINDER_ACTIONS = setOf("snooze_15m", "snooze_tomorrow", "complete")
    private val lock = Any()

    // Only installed while MainActivity is resumed. Never start a WebView just to drain a queue.
    var onChanged: (() -> Unit)? = null

    fun enqueue(context: Context, title: String, note: String, source: String) {
        require(title.isNotBlank())
        append(context, QUEUE_FILE, JSONObject().apply {
            put("id", "cap-${UUID.randomUUID()}")
            put("title", title.trim())
            put("note", note)
            put("source", if (source == "widget") "widget" else "share")
        })
    }

    fun peekAll(context: Context): JSONArray = synchronized(lock) { readQueue(context, QUEUE_FILE) }

    fun count(context: Context): Int = peekAll(context).length()

    fun ack(context: Context, ids: Set<String>) = remove(context, QUEUE_FILE, ids)

    fun enqueueReminderAction(context: Context, taskId: String, action: String, snoozedUntilIso: String?) {
        require(taskId.isNotBlank() && action in SUPPORTED_REMINDER_ACTIONS)
        append(context, REMINDER_ACTIONS_FILE, JSONObject().apply {
            put("id", "ract-${UUID.randomUUID()}")
            put("taskId", taskId)
            put("action", action)
            put("snoozedUntilIso", snoozedUntilIso ?: JSONObject.NULL)
        })
    }

    fun peekReminderActions(context: Context): JSONArray = synchronized(lock) {
        readQueue(context, REMINDER_ACTIONS_FILE)
    }

    fun ackReminderActions(context: Context, ids: Set<String>) = remove(context, REMINDER_ACTIONS_FILE, ids)

    private fun append(context: Context, name: String, item: JSONObject) = synchronized(lock) {
        val items = readQueue(context, name)
        if (name == REMINDER_ACTIONS_FILE && item.getString("action") == "complete") {
            for (i in 0 until items.length()) {
                val pending = items.getJSONObject(i)
                if (pending.getString("taskId") == item.getString("taskId") && pending.getString("action") == "complete") {
                    return@synchronized
                }
            }
        }
        item.put("createdAtIso", Instant.ofEpochMilli(System.currentTimeMillis()).toString())
        writeTextAtomic(File(context.filesDir, name), items.put(item).toString())
    }

    private fun remove(context: Context, name: String, ids: Set<String>) = synchronized(lock) {
        if (ids.isEmpty()) return@synchronized
        val items = readQueue(context, name)
        val kept = JSONArray()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            if (item.getString("id") !in ids) kept.put(item)
        }
        if (kept.length() != items.length()) writeTextAtomic(File(context.filesDir, name), kept.toString())
    }

    // Only a missing file means empty. Never rewrite unreadable or partially decoded queues.
    private fun readQueue(context: Context, name: String): JSONArray {
        val file = File(context.filesDir, name)
        if (!file.exists()) return JSONArray()
        val items = JSONArray(file.readText(StandardCharsets.UTF_8))
        val ids = HashSet<String>()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            val id = item.get("id") as String
            require(id.isNotBlank() && ids.add(id))
            Instant.parse(item.get("createdAtIso") as String)
            if (name == QUEUE_FILE) {
                require((item.get("title") as String).isNotBlank() && item.get("note") is String)
            } else {
                val action = item.get("action") as String
                require(action in SUPPORTED_REMINDER_ACTIONS && (item.get("taskId") as String).isNotBlank())
                if (action != "complete") {
                    val until = item.get("snoozedUntilIso") as String
                    require(until.length == 16)
                    LocalDateTime.parse(until)
                }
            }
        }
        return items
    }

    fun saveWidgetSummary(context: Context, summary: WidgetSummarySnapshot) {
        val root = JSONObject().apply {
            put("focusCount", summary.focusCount)
            put("inboxCount", summary.inboxCount)
            val arr = JSONArray()
            for (row in summary.items.take(5)) {
                arr.put(
                    JSONObject().apply {
                        put("id", row.id)
                        put("title", row.title)
                        put("meta", row.meta)
                        put("isFocused", row.isFocused)
                    },
                )
            }
            put("items", arr)
        }
        synchronized(lock) {
            writeTextAtomic(File(context.applicationContext.filesDir, WIDGET_FILE), root.toString())
        }
    }

    fun loadWidgetSummary(context: Context): WidgetSummarySnapshot = synchronized(lock) {
        val file = File(context.applicationContext.filesDir, WIDGET_FILE)
        if (!file.exists()) {
            return WidgetSummarySnapshot(focusCount = 0, inboxCount = 0, items = emptyList())
        }
        try {
            val root = JSONObject(file.readText(StandardCharsets.UTF_8))
            val arr = root.optJSONArray("items") ?: JSONArray()
            val rows = ArrayList<WidgetRowSnapshot>(arr.length())
            for (i in 0 until minOf(arr.length(), 5)) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                val title = obj.optString("title", "")
                if (id.isEmpty() || title.isEmpty()) continue
                rows.add(
                    WidgetRowSnapshot(
                        id = id,
                        title = title,
                        meta = obj.optString("meta", ""),
                        isFocused = obj.optBoolean("isFocused", false),
                    ),
                )
            }
            WidgetSummarySnapshot(
                focusCount = root.optInt("focusCount", 0),
                inboxCount = root.optInt("inboxCount", 0),
                items = rows,
            )
        } catch (_: Exception) {
            WidgetSummarySnapshot(focusCount = 0, inboxCount = 0, items = emptyList())
        }
    }

    private fun writeTextAtomic(target: File, text: String) {
        val tmp = File(target.parentFile, "${target.name}.tmp")
        try {
            tmp.outputStream().use { stream ->
                stream.write(text.toByteArray(StandardCharsets.UTF_8))
                stream.fd.sync()
            }
            check(tmp.renameTo(target)) { "无法原子保存本地记录。" }
        } finally {
            if (tmp.exists()) tmp.delete()
        }
    }
}

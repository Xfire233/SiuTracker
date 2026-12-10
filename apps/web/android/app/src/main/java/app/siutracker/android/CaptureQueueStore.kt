package app.siutracker.android

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.UUID

internal data class PendingCaptureItem(
    val id: String,
    val title: String,
    val note: String,
    val source: String,
    val createdAtIso: String,
)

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

internal data class PendingReminderAction(
    val id: String,
    val taskId: String,
    val action: String, // "snooze_15m" | "snooze_tomorrow" | "complete"
    val snoozedUntilIso: String?, // local "YYYY-MM-DDTHH:mm" or null for complete
    val createdAtIso: String,
)

/**
 * Atomic file-backed queue for zero-WebView quick capture (ACTION_SEND share sheet and widget + button),
 * paired with a compact widget summary snapshot pushed from the foreground app.
 */
internal object CaptureQueueStore {
    private const val QUEUE_FILE = "siutracker_capture_queue.json"
    private const val WIDGET_FILE = "siutracker_widget_summary.json"
    private const val REMINDER_ACTIONS_FILE = "siutracker_reminder_actions.json"
    private const val MAX_REMINDER_ACTIONS = 200
    private val SUPPORTED_REMINDER_ACTIONS = setOf("snooze_15m", "snooze_tomorrow", "complete")
    private val lock = Any()

    fun enqueue(context: Context, rawTitle: String, rawNote: String, source: String): PendingCaptureItem? {
        val title = rawTitle.trim()
        if (title.isEmpty()) return null
        val item = PendingCaptureItem(
            id = "cap-${UUID.randomUUID()}",
            title = title,
            note = rawNote.trimEnd(),
            source = if (source == "widget") "widget" else "share",
            createdAtIso = Instant.now().toString(),
        )
        synchronized(lock) {
            val current = readQueueLocked(context).toMutableList()
            current.add(item)
            writeQueueLocked(context, current)
        }
        return item
    }

    fun peekAll(context: Context): List<PendingCaptureItem> = synchronized(lock) {
        readQueueLocked(context)
    }

    fun count(context: Context): Int = synchronized(lock) {
        readQueueLocked(context).size
    }

    fun ack(context: Context, ids: Set<String>) {
        if (ids.isEmpty()) return
        synchronized(lock) {
            val remaining = readQueueLocked(context).filterNot { it.id in ids }
            writeQueueLocked(context, remaining)
        }
    }

    fun enqueueReminderAction(
        context: Context,
        taskId: String,
        action: String,
        snoozedUntilIso: String?,
    ): PendingReminderAction? {
        val cleanTaskId = taskId.trim()
        if (cleanTaskId.isEmpty() || action !in SUPPORTED_REMINDER_ACTIONS) return null
        val cleanSnooze = if (action == "complete") {
            null
        } else {
            snoozedUntilIso?.trim()?.takeIf { it.isNotEmpty() }
        }
        val item = PendingReminderAction(
            id = "ract-${UUID.randomUUID()}",
            taskId = cleanTaskId,
            action = action,
            snoozedUntilIso = cleanSnooze,
            createdAtIso = Instant.now().toString(),
        )
        synchronized(lock) {
            val current = readReminderActionsLocked(context).toMutableList()
            current.add(item)
            val capped = if (current.size > MAX_REMINDER_ACTIONS) {
                current.subList(current.size - MAX_REMINDER_ACTIONS, current.size).toList()
            } else {
                current
            }
            writeReminderActionsLocked(context, capped)
        }
        return item
    }

    fun peekReminderActions(context: Context): List<PendingReminderAction> = synchronized(lock) {
        readReminderActionsLocked(context)
    }

    fun ackReminderActions(context: Context, ids: Set<String>) {
        if (ids.isEmpty()) return
        synchronized(lock) {
            val remaining = readReminderActionsLocked(context).filterNot { it.id in ids }
            writeReminderActionsLocked(context, remaining)
        }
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

    private fun readQueueLocked(context: Context): List<PendingCaptureItem> {
        val file = File(context.applicationContext.filesDir, QUEUE_FILE)
        if (!file.exists()) return emptyList()
        return try {
            val arr = JSONArray(file.readText(StandardCharsets.UTF_8))
            val out = ArrayList<PendingCaptureItem>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                val title = obj.optString("title", "")
                if (id.isEmpty() || title.isEmpty()) continue
                out.add(
                    PendingCaptureItem(
                        id = id,
                        title = title,
                        note = obj.optString("note", ""),
                        source = obj.optString("source", "share"),
                        createdAtIso = obj.optString("createdAtIso", Instant.now().toString()),
                    ),
                )
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeQueueLocked(context: Context, items: List<PendingCaptureItem>) {
        val arr = JSONArray()
        for (item in items) {
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("title", item.title)
                    put("note", item.note)
                    put("source", item.source)
                    put("createdAtIso", item.createdAtIso)
                },
            )
        }
        writeTextAtomic(File(context.applicationContext.filesDir, QUEUE_FILE), arr.toString())
    }

    private fun readReminderActionsLocked(context: Context): List<PendingReminderAction> {
        val file = File(context.applicationContext.filesDir, REMINDER_ACTIONS_FILE)
        if (!file.exists()) return emptyList()
        return try {
            val arr = JSONArray(file.readText(StandardCharsets.UTF_8))
            val out = ArrayList<PendingReminderAction>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                val taskId = obj.optString("taskId", "")
                val action = obj.optString("action", "")
                if (id.isEmpty() || taskId.isEmpty() || action !in SUPPORTED_REMINDER_ACTIONS) continue
                val snoozedUntilIso = if (obj.isNull("snoozedUntilIso")) {
                    null
                } else {
                    obj.optString("snoozedUntilIso", "").takeIf { it.isNotEmpty() }
                }
                out.add(
                    PendingReminderAction(
                        id = id,
                        taskId = taskId,
                        action = action,
                        snoozedUntilIso = snoozedUntilIso,
                        createdAtIso = obj.optString("createdAtIso", "").ifEmpty { Instant.now().toString() },
                    ),
                )
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeReminderActionsLocked(context: Context, items: List<PendingReminderAction>) {
        val arr = JSONArray()
        for (item in items) {
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("taskId", item.taskId)
                    put("action", item.action)
                    if (item.snoozedUntilIso != null) {
                        put("snoozedUntilIso", item.snoozedUntilIso)
                    } else {
                        put("snoozedUntilIso", JSONObject.NULL)
                    }
                    put("createdAtIso", item.createdAtIso)
                },
            )
        }
        writeTextAtomic(File(context.applicationContext.filesDir, REMINDER_ACTIONS_FILE), arr.toString())
    }

    private fun writeTextAtomic(target: File, text: String) {
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeText(text, StandardCharsets.UTF_8)
        if (!tmp.renameTo(target)) {
            target.writeText(text, StandardCharsets.UTF_8)
            tmp.delete()
        }
    }
}

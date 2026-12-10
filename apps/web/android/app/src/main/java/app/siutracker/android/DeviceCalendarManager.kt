package app.siutracker.android

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

internal data class CalendarPushSpec(
    val taskId: String,
    val title: String,
    val note: String,
    val allDay: Boolean,
    val startYmd: String,
    val startTimeHm: String?,
    val endExclusiveYmd: String,
    val endYmd: String,
    val endTimeHm: String?,
    val durationIso: String,
    val rrule: String?,
    val fingerprint: String,
)

internal data class CalendarPushStats(
    val created: Int,
    val updated: Int,
    val deleted: Int,
    val skipped: Int,
)

/**
 * Android CalendarContract read-many / push-one adapter (ADR-0005).
 * Local taskId <-> nativeEventId mapping lives exclusively in `siutracker_calendar_map`
 * (never synced, exported, or included in Android Auto Backup).
 */
internal object DeviceCalendarManager {
    private const val PREFS_NAME = "siutracker_calendar_map"
    private const val KEY_TARGET_ID = "target_calendar_id"
    private const val KEY_MAP = "entries"
    private const val MANAGED_ACCOUNT_NAME = "SiuTracker"
    private const val MANAGED_CALENDAR_NAME = "siutracker_local"
    private const val MANAGED_DISPLAY_NAME = "SiuTracker"
    private const val MANAGED_COLOR = 0xFF2A6558.toInt()
    private const val ONE_DAY_MS = 86_400_000L
    private val HM_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.US)

    fun hasReadPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED

    fun hasWritePermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED

    fun listCalendars(context: Context): JSONArray {
        val result = JSONArray()
        if (!hasReadPermission(context)) return result
        val projection = arrayOf(
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
            CalendarContract.Calendars.ACCOUNT_NAME,
            CalendarContract.Calendars.ACCOUNT_TYPE,
            CalendarContract.Calendars.NAME,
            CalendarContract.Calendars.CALENDAR_COLOR,
            CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
        )
        context.contentResolver.query(
            CalendarContract.Calendars.CONTENT_URI,
            projection,
            "${CalendarContract.Calendars.DELETED} = 0",
            null,
            "${CalendarContract.Calendars.CALENDAR_DISPLAY_NAME} ASC",
        )?.use { cursor ->
            while (cursor.moveToNext()) {
                val id = cursor.getLong(0).toString()
                val displayName = cursor.getString(1).orEmpty().ifBlank { "未命名日历" }
                val accountName = cursor.getString(2).orEmpty()
                val accountType = cursor.getString(3).orEmpty()
                val name = cursor.getString(4).orEmpty()
                val colorInt = cursor.getInt(5)
                val access = cursor.getInt(6)
                val isLocal = accountType == CalendarContract.ACCOUNT_TYPE_LOCAL || accountType.isBlank()
                val isManaged = isLocal && accountName == MANAGED_ACCOUNT_NAME && name == MANAGED_CALENDAR_NAME
                result.put(
                    JSONObject().apply {
                        put("id", id)
                        put("displayName", displayName)
                        put("accountName", accountName)
                        put("accountType", accountType)
                        put("colorHex", String.format(Locale.US, "#%06X", 0xFFFFFF and colorInt))
                        put("writable", access >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR)
                        put("isLocal", isLocal)
                        put("isManaged", isManaged)
                    },
                )
            }
        }
        return result
    }

    fun ensureManagedCalendar(context: Context): String? {
        if (!hasReadPermission(context) || !hasWritePermission(context)) return null
        val projection = arrayOf(CalendarContract.Calendars._ID)
        val selection =
            "${CalendarContract.Calendars.ACCOUNT_TYPE} = ? AND ${CalendarContract.Calendars.ACCOUNT_NAME} = ? AND ${CalendarContract.Calendars.NAME} = ? AND ${CalendarContract.Calendars.DELETED} = 0"
        val args = arrayOf(CalendarContract.ACCOUNT_TYPE_LOCAL, MANAGED_ACCOUNT_NAME, MANAGED_CALENDAR_NAME)
        context.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, projection, selection, args, null)?.use { c ->
            if (c.moveToFirst()) return c.getLong(0).toString()
        }

        val syncUri = asLocalSyncAdapterUri(CalendarContract.Calendars.CONTENT_URI)
        val values = ContentValues().apply {
            put(CalendarContract.Calendars.ACCOUNT_NAME, MANAGED_ACCOUNT_NAME)
            put(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            put(CalendarContract.Calendars.NAME, MANAGED_CALENDAR_NAME)
            put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, MANAGED_DISPLAY_NAME)
            put(CalendarContract.Calendars.OWNER_ACCOUNT, MANAGED_ACCOUNT_NAME)
            put(CalendarContract.Calendars.CALENDAR_COLOR, MANAGED_COLOR)
            put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_OWNER)
            put(CalendarContract.Calendars.VISIBLE, 1)
            put(CalendarContract.Calendars.SYNC_EVENTS, 1)
            put(CalendarContract.Calendars.CALENDAR_TIME_ZONE, ZoneId.systemDefault().id)
        }
        val inserted = context.contentResolver.insert(syncUri, values) ?: return null
        return inserted.lastPathSegment
    }

    fun readEvents(
        context: Context,
        calendarIds: Set<String>,
        startYmd: String,
        endYmd: String,
        excludeCalendarId: String?,
    ): JSONArray {
        val out = JSONArray()
        if (!hasReadPermission(context) || calendarIds.isEmpty()) return out
        val allowed = calendarIds.filter { it.isNotBlank() && it != excludeCalendarId }.mapNotNull { it.toLongOrNull() }
        if (allowed.isEmpty()) return out

        val zone = ZoneId.systemDefault()
        val rangeStartDate = LocalDate.parse(startYmd)
        val rangeEndDate = LocalDate.parse(endYmd)
        val queryStartMs = rangeStartDate.atStartOfDay(zone).toInstant().toEpochMilli() - ONE_DAY_MS
        val queryEndMs = rangeEndDate.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli() + ONE_DAY_MS

        val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
        ContentUris.appendId(builder, queryStartMs)
        ContentUris.appendId(builder, queryEndMs)

        val projection = arrayOf(
            CalendarContract.Instances._ID,
            CalendarContract.Instances.EVENT_ID,
            CalendarContract.Instances.CALENDAR_ID,
            CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
            CalendarContract.Instances.DISPLAY_COLOR,
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.DESCRIPTION,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.STATUS,
        )
        val placeholders = allowed.joinToString(",") { "?" }
        val selection = "${CalendarContract.Instances.CALENDAR_ID} IN ($placeholders)"
        val selectionArgs = allowed.map { it.toString() }.toTypedArray()

        context.contentResolver.query(
            builder.build(),
            projection,
            selection,
            selectionArgs,
            "${CalendarContract.Instances.BEGIN} ASC",
        )?.use { cursor ->
            while (cursor.moveToNext()) {
                val status = cursor.getInt(10)
                if (status == CalendarContract.Events.STATUS_CANCELED) continue
                val instanceId = cursor.getLong(0).toString()
                val eventId = cursor.getLong(1).toString()
                val calId = cursor.getLong(2).toString()
                val calName = cursor.getString(3).orEmpty()
                val colorInt = cursor.getInt(4)
                val title = cursor.getString(5).orEmpty().ifBlank { "（无标题日程）" }
                val description = cursor.getString(6).orEmpty()
                val beginMs = cursor.getLong(7)
                val endMs = cursor.getLong(8)
                val allDay = cursor.getInt(9) != 0

                val evStartYmd: String
                val evEndYmd: String
                val evStartHm: String?
                val evEndHm: String?

                if (allDay) {
                    val sDate = Instant.ofEpochMilli(beginMs).atZone(ZoneOffset.UTC).toLocalDate()
                    val eExcl = Instant.ofEpochMilli(maxOf(endMs, beginMs + ONE_DAY_MS)).atZone(ZoneOffset.UTC).toLocalDate()
                    val eIncl = if (eExcl.isAfter(sDate)) eExcl.minusDays(1) else sDate
                    evStartYmd = sDate.toString()
                    evEndYmd = eIncl.toString()
                    evStartHm = null
                    evEndHm = null
                } else {
                    val sZdt = Instant.ofEpochMilli(beginMs).atZone(zone)
                    val eZdt = Instant.ofEpochMilli(maxOf(endMs, beginMs)).atZone(zone)
                    evStartYmd = sZdt.toLocalDate().toString()
                    evEndYmd = eZdt.toLocalDate().toString()
                    evStartHm = sZdt.toLocalTime().format(HM_FMT)
                    evEndHm = if (endMs > beginMs) eZdt.toLocalTime().format(HM_FMT) else null
                }

                if (evEndYmd < startYmd || evStartYmd > endYmd) continue

                out.put(
                    JSONObject().apply {
                        put("instanceId", "$calId:$eventId:$beginMs:$instanceId")
                        put("eventId", eventId)
                        put("calendarId", calId)
                        put("calendarName", calName)
                        put("colorHex", String.format(Locale.US, "#%06X", 0xFFFFFF and colorInt))
                        put("title", title)
                        put("description", description)
                        put("allDay", allDay)
                        put("startYmd", evStartYmd)
                        put("endYmd", evEndYmd)
                        put("startTimeHm", evStartHm ?: JSONObject.NULL)
                        put("endTimeHm", evEndHm ?: JSONObject.NULL)
                    },
                )
            }
        }
        return out
    }

    @Synchronized
    fun pushManagedTasks(
        context: Context,
        targetCalendarId: String,
        items: List<CalendarPushSpec>,
    ): CalendarPushStats {
        if (!hasWritePermission(context)) {
            throw SecurityException("Missing WRITE_CALENDAR permission")
        }
        val calIdLong = targetCalendarId.toLongOrNull()
            ?: throw IllegalArgumentException("Invalid targetCalendarId")

        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val prevTarget = prefs.getString(KEY_TARGET_ID, null)
        val map = readMapLocked(prefs.getString(KEY_MAP, "{}"))

        var created = 0
        var updated = 0
        var deleted = 0
        var skipped = 0

        if (prevTarget != null && prevTarget != targetCalendarId) {
            for (entry in map.values) {
                deleteEventRow(appCtx, entry.first)
                deleted += 1
            }
            map.clear()
        }

        val desiredIds = HashSet<String>(items.size)
        for (item in items) {
            desiredIds.add(item.taskId)
            val existing = map[item.taskId]
            if (existing != null && existing.second == item.fingerprint) {
                skipped += 1
                continue
            }
            val values = buildEventValues(appCtx, calIdLong, item)
            if (existing != null) {
                val uri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, existing.first)
                val rows = try {
                    appCtx.contentResolver.update(uri, values, null, null)
                } catch (_: Exception) {
                    0
                }
                if (rows > 0) {
                    map[item.taskId] = existing.first to item.fingerprint
                    updated += 1
                    continue
                }
            }
            val inserted = appCtx.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
            val newId = inserted?.lastPathSegment?.toLongOrNull()
            if (newId != null) {
                map[item.taskId] = newId to item.fingerprint
                created += 1
            }
        }

        val staleTaskIds = map.keys.filterNot { it in desiredIds }
        for (taskId in staleTaskIds) {
            val existing = map.remove(taskId) ?: continue
            deleteEventRow(appCtx, existing.first)
            deleted += 1
        }

        saveMapLocked(prefs, targetCalendarId, map)
        return CalendarPushStats(created = created, updated = updated, deleted = deleted, skipped = skipped)
    }

    @Synchronized
    fun clearPushedEvents(context: Context): Int {
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val map = readMapLocked(prefs.getString(KEY_MAP, "{}"))
        var deleted = 0
        if (hasWritePermission(appCtx)) {
            for (entry in map.values) {
                deleteEventRow(appCtx, entry.first)
                deleted += 1
            }
        }
        prefs.edit().clear().apply()
        return deleted
    }

    private fun buildEventValues(context: Context, calendarId: Long, item: CalendarPushSpec): ContentValues {
        val values = ContentValues().apply {
            put(CalendarContract.Events.CALENDAR_ID, calendarId)
            put(CalendarContract.Events.TITLE, item.title)
            put(CalendarContract.Events.DESCRIPTION, item.note)
            put(CalendarContract.Events.CUSTOM_APP_PACKAGE, context.packageName)
            put(CalendarContract.Events.CUSTOM_APP_URI, "siutracker://task/${item.taskId}")
        }
        val startMs: Long
        val endMs: Long
        if (item.allDay) {
            val sDate = LocalDate.parse(item.startYmd)
            val eExcl = LocalDate.parse(item.endExclusiveYmd)
            startMs = sDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            endMs = maxOf(startMs + ONE_DAY_MS, eExcl.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
            values.put(CalendarContract.Events.ALL_DAY, 1)
            values.put(CalendarContract.Events.EVENT_TIMEZONE, "UTC")
        } else {
            val zone = ZoneId.systemDefault()
            val sTime = LocalTime.parse(item.startTimeHm ?: "09:00")
            val eTime = LocalTime.parse(item.endTimeHm ?: "10:00")
            startMs = LocalDate.parse(item.startYmd).atTime(sTime).atZone(zone).toInstant().toEpochMilli()
            val rawEnd = LocalDate.parse(item.endYmd).atTime(eTime).atZone(zone).toInstant().toEpochMilli()
            endMs = maxOf(startMs + 300_000L, rawEnd)
            values.put(CalendarContract.Events.ALL_DAY, 0)
            values.put(CalendarContract.Events.EVENT_TIMEZONE, zone.id)
        }
        values.put(CalendarContract.Events.DTSTART, startMs)
        if (!item.rrule.isNullOrBlank()) {
            values.put(CalendarContract.Events.RRULE, item.rrule)
            values.put(CalendarContract.Events.DURATION, item.durationIso)
            values.putNull(CalendarContract.Events.DTEND)
        } else {
            values.putNull(CalendarContract.Events.RRULE)
            values.putNull(CalendarContract.Events.DURATION)
            values.put(CalendarContract.Events.DTEND, endMs)
        }
        return values
    }

    private fun deleteEventRow(context: Context, eventId: Long) {
        try {
            val uri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId)
            context.contentResolver.delete(uri, null, null)
        } catch (_: Exception) {
            // Best-effort cleanup when user already deleted the row or calendar.
        }
    }

    private fun asLocalSyncAdapterUri(uri: Uri): Uri = uri.buildUpon()
        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, MANAGED_ACCOUNT_NAME)
        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
        .build()

    private fun readMapLocked(raw: String?): MutableMap<String, Pair<Long, String>> {
        val out = LinkedHashMap<String, Pair<Long, String>>()
        if (raw.isNullOrBlank()) return out
        try {
            val obj = JSONObject(raw)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val rec = obj.optJSONObject(k) ?: continue
                val eventId = rec.optLong("eventId", -1L)
                if (eventId > 0L) {
                    out[k] = eventId to rec.optString("fingerprint", "")
                }
            }
        } catch (_: Exception) {
            return LinkedHashMap()
        }
        return out
    }

    private fun saveMapLocked(
        prefs: android.content.SharedPreferences,
        targetCalendarId: String,
        map: Map<String, Pair<Long, String>>,
    ) {
        val obj = JSONObject()
        for ((taskId, pair) in map) {
            obj.put(
                taskId,
                JSONObject().apply {
                    put("eventId", pair.first)
                    put("fingerprint", pair.second)
                },
            )
        }
        prefs.edit()
            .putString(KEY_TARGET_ID, targetCalendarId)
            .putString(KEY_MAP, obj.toString())
            .apply()
    }
}

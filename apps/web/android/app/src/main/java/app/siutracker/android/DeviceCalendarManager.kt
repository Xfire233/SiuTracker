package app.siutracker.android

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CalendarContract
import android.provider.CalendarContract.Events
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
import java.util.UUID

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
    private const val KEY_LINKS = "links_v2"
    private data class Key(val calendarId: Long, val taskId: String)
    // A zero eventId is a journaled insert. The unique marker recovers the provider row
    // if the process dies between insert() and saving its allocated id.
    private data class Link(val marker: String, val eventId: Long)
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
        check(hasReadPermission(context))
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
        ).let { checkNotNull(it) }.use { cursor ->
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

    @Synchronized
    fun ensureManagedCalendar(context: Context): String? {
        if (!hasReadPermission(context) || !hasWritePermission(context)) return null
        val projection = arrayOf(CalendarContract.Calendars._ID)
        val selection =
            "${CalendarContract.Calendars.ACCOUNT_TYPE} = ? AND ${CalendarContract.Calendars.ACCOUNT_NAME} = ? AND ${CalendarContract.Calendars.NAME} = ? AND ${CalendarContract.Calendars.DELETED} = 0"
        val args = arrayOf(CalendarContract.ACCOUNT_TYPE_LOCAL, MANAGED_ACCOUNT_NAME, MANAGED_CALENDAR_NAME)
        checkNotNull(context.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, projection, selection, args, null)).use { c ->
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
    ): JSONArray {
        val out = JSONArray()
        check(hasReadPermission(context))
        val allowed = calendarIds.map { it.toLong() }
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
            CalendarContract.Instances.CUSTOM_APP_PACKAGE,
            CalendarContract.Instances.CUSTOM_APP_URI,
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
        ).let { checkNotNull(it) }.use { cursor ->
            while (cursor.moveToNext()) {
                val status = cursor.getInt(10)
                if (status == CalendarContract.Events.STATUS_CANCELED) continue
                // Never hide unrelated events in a shared push target.
                if (cursor.getString(11) == context.packageName && cursor.getString(12)?.startsWith("siutracker://task/") == true) continue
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
        check(hasReadPermission(context) && hasWritePermission(context))
        val calendarId = targetCalendarId.toLong()
        val target = ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, calendarId)
        val columns = arrayOf(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.DELETED)
        checkNotNull(context.contentResolver.query(target, columns, null, null, null)).use { cursor ->
            check(cursor.moveToFirst() && cursor.getInt(1) == 0 &&
                cursor.getInt(0) >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR)
        }
        val desired = LinkedHashMap<Key, ContentValues>(items.size)
        for (item in items) {
            require(item.taskId.isNotBlank() && item.title.isNotBlank())
            val key = Key(calendarId, item.taskId)
            require(desired.put(key, buildEventValues(context, calendarId, item)) == null)
        }
        return reconcile(context, desired)
    }

    @Synchronized
    fun clearPushedEvents(context: Context): Int {
        check(hasReadPermission(context) && hasWritePermission(context))
        return reconcile(context, emptyMap()).deleted
    }

    private val eventColumns = arrayOf(
        Events._ID, Events.CALENDAR_ID, Events.CUSTOM_APP_PACKAGE, Events.CUSTOM_APP_URI,
        Events.TITLE, Events.DESCRIPTION, Events.ALL_DAY, Events.EVENT_TIMEZONE,
        Events.DTSTART, Events.DTEND, Events.DURATION, Events.RRULE, Events.STATUS,
    )

    private fun reconcile(context: Context, desired: Map<Key, ContentValues>): CalendarPushStats {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val links = readLinks(prefs)
        val resolver = context.contentResolver
        val existing = HashMap<Key, Link>()
        val unchanged = HashSet<Key>()
        // Compare actual provider fields, not a cached fingerprint: users can edit or delete
        // a row externally. Ignore untracked copies, even if they carry our package name.
        if (links.isNotEmpty()) {
            val byMarker = links.keys.associateBy { it.calendarId to links.getValue(it).marker }
            val selection = "${Events.CUSTOM_APP_PACKAGE} = ? AND ${Events.DELETED} = 0"
            val cursor = resolver.query(Events.CONTENT_URI, eventColumns, selection, arrayOf(context.packageName), null)
            checkNotNull(cursor).use { rows ->
                while (rows.moveToNext()) {
                    val marker = rows.getString(3) ?: continue
                    val key = byMarker[rows.getLong(1) to marker] ?: continue
                    val saved = links.getValue(key)
                    val id = rows.getLong(0)
                    if (saved.eventId != 0L && saved.eventId != id) continue
                    check(existing.put(key, Link(marker, id)) == null)
                    val values = desired[key] ?: continue
                    if (rows.getInt(12) == Events.STATUS_CANCELED) {
                        existing.remove(key)
                        continue
                    }
                    if ((4..11).all { column ->
                        rows.getString(column).orEmpty() == values.getAsString(eventColumns[column]).orEmpty()
                    }) unchanged.add(key)
                }
            }
            // A provider may strip app metadata, move an event or reuse its numeric ID.
            // Do not blindly insert a duplicate or discard the only link on cleanup.
            val missing = links.filterKeys { it !in existing }.values.filter { it.eventId > 0 }
            for (batch in missing.chunked(400)) {
                val ids = batch.map { it.eventId.toString() }.toTypedArray()
                val where = "${Events._ID} IN (${ids.joinToString(",") { "?" }}) AND ${Events.DELETED}=0"
                val checkRows = resolver.query(Events.CONTENT_URI, arrayOf(Events.STATUS), where, ids, null)
                checkNotNull(checkRows).use { rows ->
                    while (rows.moveToNext()) check(rows.getInt(0) == Events.STATUS_CANCELED)
                }
            }
        }

        val pending = LinkedHashMap(existing)
        for (key in desired.keys) {
            if (key !in existing) pending[key] = Link("siutracker://task/${Uri.encode(key.taskId)}?link=${UUID.randomUUID()}", 0L)
        }
        if (pending != links) saveLinks(prefs, pending)

        val guard = "${Events._ID}=? AND ${Events.CALENDAR_ID}=? AND ${Events.CUSTOM_APP_PACKAGE}=? AND ${Events.CUSTOM_APP_URI}=? AND ${Events.DELETED}=0"
        fun arguments(key: Key, link: Link) = arrayOf(link.eventId.toString(), key.calendarId.toString(), context.packageName, link.marker)
        var created = 0
        var updated = 0
        var deleted = 0
        for ((key, values) in desired) {
            if (key in unchanged) continue
            val link = pending.getValue(key)
            values.put(Events.CUSTOM_APP_URI, link.marker)
            if (link.eventId == 0L) {
                val uri = checkNotNull(resolver.insert(Events.CONTENT_URI, values))
                val id = ContentUris.parseId(uri)
                check(id > 0)
                pending[key] = link.copy(eventId = id)
                created++
            } else {
                values.remove(Events.CALENDAR_ID)
                check(resolver.update(Events.CONTENT_URI, values, guard, arguments(key, link)) == 1)
                updated++
            }
        }
        // Only retire old rows after the new target is populated. On failure the persisted
        // journal still covers both targets, including inserts from a partial prior push.
        for ((key, link) in existing) {
            if (key in desired) continue
            check(resolver.delete(Events.CONTENT_URI, guard, arguments(key, link)) == 1)
            pending.remove(key)
            deleted++
        }
        if (created > 0 || deleted > 0) saveLinks(prefs, pending)
        return CalendarPushStats(created, updated, deleted, unchanged.size)
    }

    private fun buildEventValues(context: Context, calendarId: Long, item: CalendarPushSpec): ContentValues {
        val values = ContentValues().apply {
            put(Events.CALENDAR_ID, calendarId)
            put(Events.TITLE, item.title)
            put(Events.DESCRIPTION, item.note)
            put(Events.CUSTOM_APP_PACKAGE, context.packageName)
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
            val sTime = LocalTime.parse(requireNotNull(item.startTimeHm))
            val eTime = LocalTime.parse(requireNotNull(item.endTimeHm))
            startMs = LocalDate.parse(item.startYmd).atTime(sTime).atZone(zone).toInstant().toEpochMilli()
            val rawEnd = LocalDate.parse(item.endYmd).atTime(eTime).atZone(zone).toInstant().toEpochMilli()
            endMs = maxOf(startMs + 300_000L, rawEnd)
            values.put(CalendarContract.Events.ALL_DAY, 0)
            values.put(CalendarContract.Events.EVENT_TIMEZONE, zone.id)
        }
        values.put(CalendarContract.Events.DTSTART, startMs)
        if (!item.rrule.isNullOrBlank()) {
            val rule = if (item.allDay) item.rrule else item.rrule.replace(Regex("UNTIL=(\\d{8})(?=;|$)")) { match ->
                val lastDay = LocalDate.parse(match.groupValues[1], DateTimeFormatter.BASIC_ISO_DATE)
                val until = lastDay.plusDays(1).atStartOfDay(ZoneId.systemDefault()).minusSeconds(1).toInstant()
                "UNTIL=" + DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'", Locale.US).withZone(ZoneOffset.UTC).format(until)
            }
            values.put(Events.RRULE, rule)
            values.put(Events.DURATION, if (item.allDay) item.durationIso else "PT${(endMs - startMs) / 1000}S")
            values.putNull(CalendarContract.Events.DTEND)
        } else {
            values.putNull(CalendarContract.Events.RRULE)
            values.putNull(CalendarContract.Events.DURATION)
            values.put(CalendarContract.Events.DTEND, endMs)
        }
        return values
    }

    private fun asLocalSyncAdapterUri(uri: Uri): Uri = uri.buildUpon()
        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, MANAGED_ACCOUNT_NAME)
        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
        .build()

    private fun readLinks(prefs: SharedPreferences): Map<Key, Link> {
        val result = LinkedHashMap<Key, Link>()
        val raw = prefs.getString(KEY_LINKS, null)
        if (raw == null) {
            // Original device-only mapping. Never treat an unreadable map as permission to
            // overwrite it or to create duplicate events.
            val legacy = JSONObject(prefs.getString(KEY_MAP, null) ?: return result)
            val target = requireNotNull(prefs.getString(KEY_TARGET_ID, null)).toLong()
            for (taskId in legacy.keys()) {
                val id = legacy.getJSONObject(taskId).getLong("eventId")
                require(id > 0L && taskId.isNotBlank())
                result[Key(target, taskId)] = Link("siutracker://task/$taskId", id)
            }
            return result
        }
        val array = JSONArray(raw)
        for (i in 0 until array.length()) {
            val item = array.getJSONObject(i)
            val key = Key(item.getLong("calendarId"), item.getString("taskId"))
            val link = Link(item.getString("marker"), item.getLong("eventId"))
            require(key.taskId.isNotBlank() && link.eventId >= 0 && link.marker.startsWith("siutracker://task/"))
            require(result.put(key, link) == null)
        }
        return result
    }

    private fun saveLinks(prefs: SharedPreferences, links: Map<Key, Link>) {
        val array = JSONArray()
        for ((key, link) in links) {
            array.put(JSONObject().apply {
                put("taskId", key.taskId)
                put("calendarId", key.calendarId)
                put("eventId", link.eventId)
                put("marker", link.marker)
            })
        }
        check(prefs.edit().remove(KEY_MAP).remove(KEY_TARGET_ID).putString(KEY_LINKS, array.toString()).commit())
    }
}

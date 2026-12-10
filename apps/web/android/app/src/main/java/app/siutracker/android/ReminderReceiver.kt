package app.siutracker.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Calendar
import java.util.Locale

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ReminderScheduler.ACTION_SNOOZE_15M,
            ReminderScheduler.ACTION_SNOOZE_TOMORROW,
            ReminderScheduler.ACTION_COMPLETE -> {
                handleNotificationAction(context, intent)
                return
            }
        }

        val taskId = intent.getStringExtra(ReminderScheduler.EXTRA_TASK_ID) ?: return
        val title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE) ?: return
        val dueLabel = intent.getStringExtra(ReminderScheduler.EXTRA_DUE_LABEL).orEmpty().replace('T', ' ').trim()
        val bodyText = dueLabel.ifEmpty { "待办提醒" }
        val reqCode = intent.getIntExtra(ReminderScheduler.EXTRA_REQ_CODE, taskId.hashCode())

        ReminderScheduler.markFired(context, taskId, reqCode)
        if (!ReminderScheduler.isNotificationGranted(context)) return

        ReminderScheduler.ensureChannel(context)
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra(ReminderScheduler.EXTRA_TASK_ID, taskId)
        }
        val contentPending = PendingIntent.getActivity(
            context,
            reqCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val snooze15Pi = buildActionPendingIntent(
            context,
            ReminderScheduler.ACTION_SNOOZE_15M,
            reqCode * 4 + 1,
            taskId,
            title,
            reqCode,
        )
        val snoozeTomorrowPi = buildActionPendingIntent(
            context,
            ReminderScheduler.ACTION_SNOOZE_TOMORROW,
            reqCode * 4 + 2,
            taskId,
            title,
            reqCode,
        )
        val completePi = buildActionPendingIntent(
            context,
            ReminderScheduler.ACTION_COMPLETE,
            reqCode * 4 + 3,
            taskId,
            title,
            reqCode,
        )

        val notification = NotificationCompat.Builder(context, ReminderScheduler.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_siutracker)
            .setContentTitle(title)
            .setContentText(bodyText)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(contentPending)
            .addAction(0, "推迟15分", snooze15Pi)
            .addAction(0, "明天", snoozeTomorrowPi)
            .addAction(0, "完成", completePi)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(reqCode, notification)
        } catch (_: SecurityException) {
            // Permission revoked right before delivery.
        }
    }

    private fun handleNotificationAction(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra(ReminderScheduler.EXTRA_TASK_ID)
        if (taskId.isNullOrBlank()) return
        val title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "待办提醒"
        val reqCode = intent.getIntExtra(ReminderScheduler.EXTRA_REQ_CODE, 0)
        if (reqCode != 0) {
            NotificationManagerCompat.from(context).cancel(reqCode)
        }

        when (intent.action) {
            ReminderScheduler.ACTION_SNOOZE_15M -> {
                val cal = Calendar.getInstance().apply {
                    timeInMillis = System.currentTimeMillis() + 15L * 60_000L
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                val localIso = formatLocalMinute(cal)
                ReminderScheduler.scheduleSnooze(context, taskId, title, cal.timeInMillis, "稍后提醒")
                CaptureQueueStore.enqueueReminderAction(context, taskId, "snooze_15m", localIso)
            }
            ReminderScheduler.ACTION_SNOOZE_TOMORROW -> {
                val cal = Calendar.getInstance().apply {
                    add(Calendar.DAY_OF_YEAR, 1)
                    set(Calendar.HOUR_OF_DAY, 9)
                    set(Calendar.MINUTE, 0)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                val localIso = formatLocalMinute(cal)
                ReminderScheduler.scheduleSnooze(context, taskId, title, cal.timeInMillis, "稍后提醒")
                CaptureQueueStore.enqueueReminderAction(context, taskId, "snooze_tomorrow", localIso)
            }
            ReminderScheduler.ACTION_COMPLETE -> {
                ReminderScheduler.cancelForTask(context, taskId)
                CaptureQueueStore.enqueueReminderAction(context, taskId, "complete", null)
            }
        }
    }

    private fun buildActionPendingIntent(
        context: Context,
        action: String,
        actionReqCode: Int,
        taskId: String,
        title: String,
        notifReqCode: Int,
    ): PendingIntent {
        val actionIntent = Intent(context, ReminderReceiver::class.java).apply {
            this.action = action
            putExtra(ReminderScheduler.EXTRA_TASK_ID, taskId)
            putExtra(ReminderScheduler.EXTRA_TITLE, title)
            putExtra(ReminderScheduler.EXTRA_REQ_CODE, notifReqCode)
        }
        return PendingIntent.getBroadcast(
            context,
            actionReqCode,
            actionIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun formatLocalMinute(cal: Calendar): String = String.format(
        Locale.US,
        "%04d-%02d-%02dT%02d:%02d",
        cal.get(Calendar.YEAR),
        cal.get(Calendar.MONTH) + 1,
        cal.get(Calendar.DAY_OF_MONTH),
        cal.get(Calendar.HOUR_OF_DAY),
        cal.get(Calendar.MINUTE),
    )
}

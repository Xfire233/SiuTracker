package app.siutracker.android

import android.app.PendingIntent
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Calendar
import java.util.Locale

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        try {
            synchronized(ReminderScheduler) { handle(context, intent) }
        } catch (_: Exception) {
            Toast.makeText(context, "提醒处理失败，请打开应用检查本地存储和提醒设置。", Toast.LENGTH_LONG).show()
        }
    }

    private fun handle(context: Context, intent: Intent) {
        when (intent.action) {
            ReminderScheduler.ACTION_SNOOZE_15M,
            ReminderScheduler.ACTION_SNOOZE_TOMORROW,
            ReminderScheduler.ACTION_COMPLETE -> {
                handleNotificationAction(context, intent)
                return
            }
        }

        val taskId = intent.getStringExtra(ReminderScheduler.EXTRA_TASK_ID) ?: return
        val reqCode = intent.getIntExtra(ReminderScheduler.EXTRA_REQ_CODE, 0)
        val item = ReminderScheduler.takeFired(context, reqCode, taskId, intent.getLongExtra(ReminderScheduler.EXTRA_FIRE_AT, 0L)) ?: return
        val title = item.title
        val bodyText = item.dueLabel.ifBlank { "待办提醒" }
        if (!ReminderScheduler.isNotificationGranted(context)) return

        ReminderScheduler.ensureChannel(context)
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = "app.siutracker.android.OPEN_REMINDER_$taskId"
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
            .setExtras(Bundle().apply {
                putLong(ReminderScheduler.EXTRA_FIRE_AT, item.fireAtMs)
                putInt(ReminderScheduler.EXTRA_REQ_CODE, reqCode)
            })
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
            NotificationManagerCompat.from(context).notify(taskId, ReminderScheduler.NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // Permission revoked right before delivery.
        }
    }

    private fun handleNotificationAction(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra(ReminderScheduler.EXTRA_TASK_ID)
        if (taskId.isNullOrBlank()) return
        val title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "待办提醒"
        val reqCode = intent.getIntExtra(ReminderScheduler.EXTRA_REQ_CODE, 0)
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        // A newer offset replaces the same task's notification; ignore late taps on older actions.
        val current = manager.activeNotifications.firstOrNull {
            (it.tag == taskId && it.id == ReminderScheduler.NOTIFICATION_ID &&
                it.notification.extras.getInt(ReminderScheduler.EXTRA_REQ_CODE) == reqCode) ||
                (it.tag == null && it.id == reqCode && it.notification.channelId == ReminderScheduler.CHANNEL_ID)
        } ?: return
        val (action, until) = when (intent.action) {
            ReminderScheduler.ACTION_SNOOZE_15M -> {
                val cal = Calendar.getInstance().apply {
                    timeInMillis = System.currentTimeMillis() + 15L * 60_000L
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                "snooze_15m" to formatLocalMinute(cal)
            }
            ReminderScheduler.ACTION_SNOOZE_TOMORROW -> {
                val cal = Calendar.getInstance().apply {
                    add(Calendar.DAY_OF_YEAR, 1)
                    set(Calendar.HOUR_OF_DAY, 9)
                    set(Calendar.MINUTE, 0)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                "snooze_tomorrow" to formatLocalMinute(cal)
            }
            ReminderScheduler.ACTION_COMPLETE -> "complete" to null
            else -> return
        }
        ReminderScheduler.applyAction(context, taskId, title, action, until)
        manager.cancel(current.tag, current.id)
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
            addCategory("app.siutracker.android.TASK_$taskId")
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

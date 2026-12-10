package app.siutracker.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra(ReminderScheduler.EXTRA_TASK_ID) ?: return
        val title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE) ?: return
        val dueLabel = intent.getStringExtra(ReminderScheduler.EXTRA_DUE_LABEL).orEmpty().replace('T', ' ')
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

        val notification = NotificationCompat.Builder(context, ReminderScheduler.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_siutracker)
            .setContentTitle(title)
            .setContentText(if (dueLabel.isNotEmpty()) "到期提醒 · $dueLabel" else "到期提醒")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(contentPending)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(reqCode, notification)
        } catch (_: SecurityException) {
            // Permission revoked right before delivery.
        }
    }
}

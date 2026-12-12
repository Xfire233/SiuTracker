package app.siutracker.android

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restores persisted native AlarmManager reminders after boot, clock/timezone shifts, update, or exact-alarm grant. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED,
            -> try {
                ReminderScheduler.rescheduleAll(context)
            } catch (_: Exception) {
                android.widget.Toast.makeText(context, "提醒恢复失败，请重新打开应用。", android.widget.Toast.LENGTH_LONG).show()
            }
        }
    }
}

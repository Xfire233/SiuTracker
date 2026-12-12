package app.siutracker.android

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import android.widget.Toast

/** Event-driven home-screen widget updated only on foreground commits and native quick-capture enqueue. */
class SiuTrackerWidgetProvider : AppWidgetProvider() {
    companion object {
        private val ROW_IDS = intArrayOf(
            R.id.widget_row_0,
            R.id.widget_row_1,
            R.id.widget_row_2,
            R.id.widget_row_3,
            R.id.widget_row_4,
        )
        private val TITLE_IDS = intArrayOf(
            R.id.widget_row_0_title,
            R.id.widget_row_1_title,
            R.id.widget_row_2_title,
            R.id.widget_row_3_title,
            R.id.widget_row_4_title,
        )
        private val META_IDS = intArrayOf(
            R.id.widget_row_0_meta,
            R.id.widget_row_1_meta,
            R.id.widget_row_2_meta,
            R.id.widget_row_3_meta,
            R.id.widget_row_4_meta,
        )

        fun refreshAll(context: Context) {
            val appCtx = context.applicationContext
            try {
                val manager = AppWidgetManager.getInstance(appCtx)
                val ids = manager.getAppWidgetIds(ComponentName(appCtx, SiuTrackerWidgetProvider::class.java))
                if (ids.isEmpty()) return
                manager.updateAppWidget(ids, buildViews(appCtx))
            } catch (_: Exception) {
                // A failed launcher refresh must not turn a committed enqueue or ACK into a retry.
                android.os.Handler(appCtx.mainLooper).post {
                    Toast.makeText(appCtx, "桌面小组件未刷新，请重新打开应用。", Toast.LENGTH_SHORT).show()
                }
            }
        }

        private fun buildViews(context: Context): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_siutracker)
            val summary = CaptureQueueStore.loadWidgetSummary(context)
            val queued = try {
                CaptureQueueStore.count(context)
            } catch (_: Exception) {
                null
            }
            val countsText = buildString {
                append("焦点 ")
                append(summary.focusCount)
                append(" · 收集箱 ")
                append(summary.inboxCount + (queued ?: 0))
                if (queued == null) {
                    append("（快录队列读取失败）")
                } else if (queued > 0) {
                    append("（待合入 ")
                    append(queued)
                    append("）")
                }
            }
            views.setTextViewText(R.id.widget_counts, countsText)

            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            }
            val openAppPi = PendingIntent.getActivity(
                context,
                1001,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_header, openAppPi)
            views.setOnClickPendingIntent(R.id.widget_empty, openAppPi)

            val quickAddIntent = Intent(context, ShareCaptureActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                putExtra(ShareCaptureActivity.EXTRA_SOURCE, "widget")
            }
            val quickAddPi = PendingIntent.getActivity(
                context,
                1002,
                quickAddIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_add_btn, quickAddPi)

            if (summary.items.isEmpty()) {
                views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
                for (rowId in ROW_IDS) {
                    views.setViewVisibility(rowId, View.GONE)
                }
            } else {
                views.setViewVisibility(R.id.widget_empty, View.GONE)
                for (i in ROW_IDS.indices) {
                    val item = summary.items.getOrNull(i)
                    if (item == null) {
                        views.setViewVisibility(ROW_IDS[i], View.GONE)
                        continue
                    }
                    views.setViewVisibility(ROW_IDS[i], View.VISIBLE)
                    val prefix = if (item.isFocused) "☀ " else "• "
                    views.setTextViewText(TITLE_IDS[i], "$prefix${item.title}")
                    views.setTextViewText(META_IDS[i], item.meta)
                    views.setViewVisibility(META_IDS[i], if (item.meta.isEmpty()) View.GONE else View.VISIBLE)

                    val rowIntent = Intent(context, MainActivity::class.java).apply {
                        action = "app.siutracker.android.WIDGET_OPEN_${item.id}"
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
                        putExtra(ReminderScheduler.EXTRA_TASK_ID, item.id)
                    }
                    val rowPi = PendingIntent.getActivity(
                        context,
                        1100 + i,
                        rowIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                    views.setOnClickPendingIntent(ROW_IDS[i], rowPi)
                }
            }
            return views
        }
    }

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        if (appWidgetIds.isNotEmpty()) appWidgetManager.updateAppWidget(appWidgetIds, buildViews(context.applicationContext))
    }
}

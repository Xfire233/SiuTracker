package app.siutracker.android

import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity

/**
 * Zero-WebView translucent overlay Activity serving both Android `ACTION_SEND` text shares
 * and the home-screen widget quick-add button. Enqueues directly into `CaptureQueueStore`
 * and finishes immediately without initializing the SPA WebView.
 */
class ShareCaptureActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_SOURCE = "siutracker_capture_source"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val source = intent?.getStringExtra(EXTRA_SOURCE) ?: "share"
        val (initialTitle, initialNote) = extractSharedText(intent)

        val dp = resources.displayMetrics.density
        val padH = (20 * dp).toInt()
        val padTop = (12 * dp).toInt()
        val gap = (10 * dp).toInt()

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padH, padTop, padH, (4 * dp).toInt())
        }

        val titleInput = EditText(this).apply {
            hint = "标题（存入收集箱）"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            maxLines = 2
            setText(initialTitle)
            setSelection(text.length)
        }
        val noteInput = EditText(this).apply {
            hint = "备注（可选，原样保留链接）"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            minLines = 2
            maxLines = 6
            gravity = Gravity.TOP or Gravity.START
            setText(initialNote)
        }
        val noteParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = gap }

        container.addView(
            titleInput,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ),
        )
        container.addView(noteInput, noteParams)

        val dialog = AlertDialog.Builder(this)
            .setTitle(if (source == "widget") "快录到收集箱" else "保存到收集箱")
            .setView(container)
            .setNegativeButton("取消") { d, _ -> d.dismiss() }
            .setPositiveButton("存入") { _, _ ->
                val title = titleInput.text.toString().trim()
                val note = noteInput.text.toString()
                if (title.isEmpty()) {
                    Toast.makeText(this, "标题不能为空", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                CaptureQueueStore.enqueue(this, title, note, source)
                SiuTrackerWidgetProvider.refreshAll(this)
                Toast.makeText(this, "已加入 SiuTracker 收集箱", Toast.LENGTH_SHORT).show()
            }
            .setOnDismissListener {
                if (!isFinishing) finish()
            }
            .create()

        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dialog.show()
        titleInput.requestFocus()
    }

    private fun extractSharedText(intent: Intent?): Pair<String, String> {
        if (intent?.action != Intent.ACTION_SEND) return "" to ""
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        if (subject.isNotEmpty()) {
            return subject to text
        }
        if (text.isEmpty()) return "" to ""
        val lines = text.lines()
        val firstIdx = lines.indexOfFirst { it.trim().isNotEmpty() }
        if (firstIdx == -1) return "" to ""
        val title = lines[firstIdx].trim()
        val rest = lines.drop(firstIdx + 1).joinToString("\n").trim()
        return title to rest
    }
}

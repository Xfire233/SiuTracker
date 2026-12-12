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
    private lateinit var titleInput: EditText
    private lateinit var noteInput: EditText

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("title", titleInput.text.toString())
        outState.putString("note", noteInput.text.toString())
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

        titleInput = EditText(this).apply {
            hint = "标题（存入收集箱）"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            maxLines = 2
            setText(savedInstanceState?.getString("title") ?: initialTitle)
            setSelection(text.length)
        }
        noteInput = EditText(this).apply {
            hint = "备注（可选，原样保留链接）"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            minLines = 2
            maxLines = 6
            gravity = Gravity.TOP or Gravity.START
            setText(savedInstanceState?.getString("note") ?: initialNote)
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
            .setPositiveButton("存入", null)
            .setOnDismissListener {
                if (!isFinishing) finish()
            }
            .create()

        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dialog.show()
        // AlertDialog's default positive handler dismisses even on validation or I/O failure.
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val title = titleInput.text.toString().trim()
            if (title.isEmpty()) {
                titleInput.error = "标题不能为空"
                titleInput.requestFocus()
                return@setOnClickListener
            }
            try {
                CaptureQueueStore.enqueue(this, title, noteInput.text.toString(), source)
            } catch (_: Exception) {
                Toast.makeText(this, "未能保存，请检查存储空间后重试。", Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            dialog.dismiss()
            Toast.makeText(this, "已保存，打开 SiuTracker 后合入收集箱", Toast.LENGTH_SHORT).show()
            CaptureQueueStore.onChanged?.invoke()
            SiuTrackerWidgetProvider.refreshAll(this)
        }
        titleInput.requestFocus()
    }

    private fun extractSharedText(intent: Intent?): Pair<String, String> {
        if (intent?.action != Intent.ACTION_SEND) return "" to ""
        val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()?.trim().orEmpty()
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
        if (subject.isNotEmpty()) {
            return subject to text
        }
        val content = text.trimStart()
        val lineEnd = content.indexOfAny(charArrayOf('\n', '\r'))
        if (lineEnd < 0) return content.trimEnd() to ""
        val separator = if (content.startsWith("\r\n", lineEnd)) 2 else 1
        return content.substring(0, lineEnd).trimEnd() to content.substring(lineEnd + separator)
    }
}

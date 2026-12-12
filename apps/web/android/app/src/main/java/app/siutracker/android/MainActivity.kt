package app.siutracker.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import com.getcapacitor.BridgeActivity
import com.getcapacitor.JSObject
import java.util.concurrent.atomic.AtomicReference

class MainActivity : BridgeActivity() {
    private val pendingLaunchTaskId = AtomicReference<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(SiuTrackerNativePlugin::class.java)
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        captureTaskExtra(intent, notifyLive = false)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val plugin = nativePlugin()
                    if (plugin != null && plugin.hasBackListeners()) {
                        plugin.emitLifecycle("hardwareBack")
                    } else {
                        moveTaskToBack(true)
                    }
                }
            },
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureTaskExtra(intent, notifyLive = true)
    }

    override fun onResume() {
        super.onResume()
        CaptureQueueStore.onChanged = { nativePlugin()?.emitLifecycle("queueChanged") }
        nativePlugin()?.emitLifecycle("appResumed")
    }

    override fun onPause() {
        CaptureQueueStore.onChanged = null
        nativePlugin()?.emitLifecycle("appPaused")
        super.onPause()
    }

    internal fun consumePendingLaunchTaskId(): String? = pendingLaunchTaskId.getAndSet(null)

    private fun captureTaskExtra(intent: Intent?, notifyLive: Boolean) {
        val taskId = intent?.getStringExtra(ReminderScheduler.EXTRA_TASK_ID)?.takeIf { it.isNotBlank() } ?: return
        intent.removeExtra(ReminderScheduler.EXTRA_TASK_ID)
        if (notifyLive) {
            val plugin = nativePlugin()
            if (plugin != null && plugin.hasTaskListeners()) {
                pendingLaunchTaskId.set(null)
                plugin.emitLifecycle("openTask", JSObject().put("taskId", taskId))
                return
            }
        }
        pendingLaunchTaskId.set(taskId)
    }

    private fun nativePlugin(): SiuTrackerNativePlugin? =
        bridge?.getPlugin("SiuTrackerNative")?.instance as? SiuTrackerNativePlugin
}

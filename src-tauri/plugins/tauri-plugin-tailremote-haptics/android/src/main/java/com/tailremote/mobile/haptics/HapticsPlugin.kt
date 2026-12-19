package com.tailremote.mobile.haptics

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class TriggerHapticArgs {
    var kind: String = "key_tap"
}

@InvokeArg
class SetImmersiveArgs {
    var enabled: Boolean = false
}

@TauriPlugin
class HapticsPlugin(private val activity: Activity) : Plugin(activity) {
    private var webViewRef: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun load(webView: WebView) {
        super.load(webView)
        webViewRef = webView

        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        webView.settings.apply {
            mediaPlaybackRequiresUserGesture = false
            javaScriptEnabled = true
            domStorageEnabled = true
        }
    }

    @Command
    fun triggerHaptic(invoke: Invoke) {
        val args = invoke.parseArgs(TriggerHapticArgs::class.java)
        val vibrator = resolveVibrator()
        if (vibrator != null && vibrator.hasVibrator()) {
            dispatchVibration(vibrator, args.kind.lowercase())
        }
        invoke.resolve()
    }

    @Command
    fun setImmersive(invoke: Invoke) {
        val args = invoke.parseArgs(SetImmersiveArgs::class.java)
        activity.runOnUiThread {
            val window = activity.window ?: return@runOnUiThread
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            if (args.enabled) {
                WindowCompat.setDecorFitsSystemWindows(window, false)
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        invoke.resolve()
    }

    @Command
    fun scanQr(invoke: Invoke) {
        val result = JSObject()
        result.put("supported", false)
        result.put("cancelled", false)
        invoke.resolve(result)
    }

    private fun resolveVibrator(): Vibrator? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = activity.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            manager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            activity.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    private fun dispatchVibration(vibrator: Vibrator, kind: String) {
        val (durationMs, amplitude, predefinedEffect) = when (kind) {
            "right_click", "rightclick" -> Triple(18L, 200, VibrationEffect.EFFECT_HEAVY_CLICK)
            "loupe_activate", "loupeactivate" -> Triple(12L, 150, VibrationEffect.EFFECT_CLICK)
            else -> Triple(10L, 120, VibrationEffect.EFFECT_TICK)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            vibrator.vibrate(VibrationEffect.createPredefined(predefinedEffect))
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(durationMs, amplitude))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(durationMs)
        }
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
package dev.livelink.tv

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.IOException

// LiveLink TV: a full-screen WebView running the three.js ride world from the APK's
// assets. Assets are served from https://appassets.androidplatform.net/ so ES modules
// load (file:// URLs can't import modules).
class MainActivity : Activity() {
    private lateinit var webView: WebView
    private var link: PhoneLink? = null
    private var pageReady = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Inspectable from chrome://inspect on a computer, for profiling on the device.
        WebView.setWebContentsDebuggingEnabled(
            (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0 || BuildConfig.INSPECTABLE
        )
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            setBackgroundColor(0xFF000000.toInt())
            isFocusable = true
            isFocusableInTouchMode = true
            webViewClient = AssetClient()
        }
        setContentView(webView)
        // Default: the real trail, following the workout relayed by the phone.
        val query = intent.getStringExtra("query") ?: DEFAULT_QUERY
        webView.loadUrl("$ORIGIN/world/index.html?$query")
        webView.requestFocus()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }

    // The WebView keeps the remote's OK button to itself (it never reaches the page
    // as Enter), so hand it over directly.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val ok = event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_ENTER ||
            event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
        if (!ok) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            webView.evaluateJavascript("window.LLKEY && window.LLKEY('Enter')", null)
        }
        return true
    }

    override fun onPause() { super.onPause(); webView.onPause() }
    override fun onResume() { super.onResume(); webView.onResume() }
    override fun onDestroy() { link?.stop(); webView.destroy(); super.onDestroy() }

    private fun startLink() {
        if (link != null) return
        link = PhoneLink(this) { line ->
            // Passed as a JSON string literal and parsed by the page: never run as code.
            val quoted = org.json.JSONObject.quote(line)
            runOnUiThread { if (pageReady) webView.evaluateJavascript("window.LLTV && LLTV.onMessage($quoted)", null) }
        }.also { it.start() }
    }

    private inner class AssetClient : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) {
            pageReady = true
            if (url.contains("link=1")) { startLink(); link?.replay() }
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (url.host != HOST) return null
            val path = url.path?.trimStart('/') ?: return null
            if (path.contains("..")) return null
            return try {
                WebResourceResponse(mimeOf(path), if (mimeOf(path).startsWith("text") || path.endsWith(".js")) "utf-8" else null, assets.open(path))
            } catch (e: IOException) {
                WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)
            }
        }
    }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val ORIGIN = "https://$HOST"
        private const val DEFAULT_QUERY = "trail=endless&link=1&scale=1&fps=30"
        private fun mimeOf(path: String) = when (path.substringAfterLast('.').lowercase()) {
            "html" -> "text/html"
            "js", "mjs" -> "text/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "svg" -> "image/svg+xml"
            "webp" -> "image/webp"
            "bin" -> "application/octet-stream"
            else -> "application/octet-stream"
        }
    }
}

package app.textora

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

/** Shows the library of a computer that runs Textora. Everything about videos happens there. */
class MainActivity : ComponentActivity() {
    private val saved by lazy { getSharedPreferences("computer", MODE_PRIVATE) }
    private var computer: ComputerLink? = null

    private lateinit var root: FrameLayout
    private lateinit var panel: View
    private var web: WebView? = null
    private var fullScreen: View? = null

    /** The page did not load, so the panel must stay in front of the browser's own error. */
    private var failed = false
    private var loaded = false
    private var videoToAdd: String? = null
    private var textToSave: String? = null
    private var chosenFile: ValueCallback<Array<Uri>>? = null

    private val scan = registerForActivityResult(ScanContract()) { result -> result.contents?.let(::connect) }

    private val pickVideo = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        chosenFile?.onReceiveValue(uri?.let { arrayOf(it) })
        chosenFile = null
    }

    private val saveText = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uri = result.data?.data
        val text = textToSave
        textToSave = null
        if (uri != null && text != null) {
            val done = runCatching { contentResolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray()) } }.isSuccess
            say(if (done) R.string.saved else R.string.not_saved)
        }
    }

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            when {
                fullScreen != null -> leaveFullScreen()
                panel.visibility == View.VISIBLE && loaded -> showLibrary()
                web?.canGoBack() == true -> web?.goBack()
            }
        }
    }

    override fun onCreate(state: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(state)
        setContentView(R.layout.main)
        root = findViewById(R.id.root)
        panel = findViewById(R.id.panel)
        // Nothing may lie under the status bar, the camera or the keyboard
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val space = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(space.left, space.top, space.right, space.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            if (android.os.Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED else @Suppress("DEPRECATION") insets.consumeSystemWindowInsets()
        }
        onBackPressedDispatcher.addCallback(this, back)
        findViewById<Button>(R.id.scan).setOnClickListener { startScan() }
        findViewById<Button>(R.id.open).setOnClickListener { connect(findViewById<EditText>(R.id.link).text.toString()) }
        findViewById<Button>(R.id.retry).setOnClickListener { openLibrary() }

        computer = saved.getString("link", null)?.let(ComputerLink::parse)
        if (computer == null) showPanel(R.string.connect_title, R.string.connect_text) else openLibrary()
        // After a rotation the same shared link would be filled in again
        if (state == null) takeShared(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeShared(intent)
    }

    override fun onPause() {
        super.onPause()
        web?.onPause()
    }

    override fun onResume() {
        super.onResume()
        web?.onResume()
    }

    override fun onDestroy() {
        web?.destroy()
        web = null
        super.onDestroy()
    }

    private fun takeShared(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND) return
        val video = intent.getStringExtra(Intent.EXTRA_TEXT)?.let(ComputerLink::videoIn) ?: return say(R.string.only_youtube)
        videoToAdd = video
        if (loaded) addSharedVideo() else if (computer == null) say(R.string.connect_first)
    }

    private fun addSharedVideo() {
        val video = videoToAdd ?: return
        videoToAdd = null
        showLibrary()
        computer?.let { web?.loadUrl(it.pageToAdd(video)) }
    }

    private fun startScan() = scan.launch(
        ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt(getString(R.string.scan_prompt)).setBeepEnabled(false).setOrientationLocked(false),
    )

    private fun connect(text: String) {
        val link = ComputerLink.parse(text)
        val error = findViewById<TextView>(R.id.error)
        error.visibility = if (link == null) View.VISIBLE else View.GONE
        if (link == null) return error.setText(R.string.wrong_link)
        // Another computer must not see what the last one kept in the page
        web?.let { root.removeView(it); it.destroy() }
        web = null
        loaded = false
        computer = link
        saved.edit().putString("link", link.page).apply()
        findViewById<EditText>(R.id.link).text.clear()
        openLibrary()
    }

    private fun showPanel(title: Int, text: Int) {
        findViewById<TextView>(R.id.title).setText(title)
        findViewById<TextView>(R.id.text).setText(text)
        findViewById<View>(R.id.retry).visibility = if (failed) View.VISIBLE else View.GONE
        // Only one button stands out: trying again, when there is something to try again
        findViewById<Button>(R.id.scan).run {
            setBackgroundResource(if (failed) R.drawable.button_plain else R.drawable.button_main)
            setTextColor(getColor(if (failed) R.color.text else R.color.ink))
        }
        panel.visibility = View.VISIBLE
        web?.visibility = View.INVISIBLE
        updateBack()
    }

    private fun showLibrary() {
        panel.visibility = View.GONE
        web?.visibility = View.VISIBLE
        updateBack()
    }

    private fun updateBack() {
        back.isEnabled = fullScreen != null || (panel.visibility == View.VISIBLE && loaded) || (panel.visibility != View.VISIBLE && web?.canGoBack() == true)
    }

    private fun openLibrary() {
        val link = computer ?: return
        failed = false
        val view = web ?: createWebView().also { web = it; root.addView(it, 0) }
        showLibrary()
        view.loadUrl(link.page)
        // The page only reads its address again when it is loaded anew
        if (loaded) view.reload()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() = WebView(this).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setBackgroundColor(getColor(R.color.base))
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportMultipleWindows(true)
        addJavascriptInterface(Page(), "TextoraAndroid")
        webViewClient = Library()
        webChromeClient = Windows()
    }

    private fun openElsewhere(uri: Uri) {
        if (uri.scheme !in listOf("http", "https", "mailto")) return
        try {
            startActivity(Intent(if (uri.scheme == "mailto") Intent.ACTION_SENDTO else Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
            say(R.string.no_app)
        }
    }

    private fun leaveFullScreen() {
        fullScreen?.let(root::removeView)
        fullScreen = null
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        web?.visibility = View.VISIBLE
        updateBack()
    }

    private fun say(text: Int) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    /** What the page may ask the phone for. See web/src/device.ts. */
    private inner class Page {
        @JavascriptInterface
        fun save(name: String, type: String, text: String) = runOnUiThread {
            textToSave = text
            // Some file apps add their own ending to types they know, so only plain text keeps its type
            val kept = if (name.endsWith(".txt")) "text/plain" else "application/octet-stream"
            try {
                saveText.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(kept).putExtra(Intent.EXTRA_TITLE, name))
            } catch (_: ActivityNotFoundException) {
                say(R.string.no_app)
            }
        }

        @JavascriptInterface
        fun connect() = runOnUiThread { showPanel(R.string.connect_title, R.string.connect_text) }
    }

    private inner class Library : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (computer?.owns(request.url.toString()) == true) return false
            openElsewhere(request.url)
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            failed = true
            loaded = false
            showPanel(R.string.unreachable_title, R.string.unreachable_text)
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (failed || computer?.owns(url) != true) return
            loaded = true
            addSharedVideo()
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) = updateBack()

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // Android ended the page to free memory. Without this it would end the app too
            root.removeView(view)
            view.destroy()
            web = null
            loaded = false
            openLibrary()
            return true
        }
    }

    private inner class Windows : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            chosenFile?.onReceiveValue(null)
            chosenFile = callback
            try {
                pickVideo.launch(arrayOf("video/*"))
            } catch (_: ActivityNotFoundException) {
                chosenFile = null
                return false
            }
            return true
        }

        /** Links that open a new tab in a browser. Pages of this library stay here, others open in their own app. */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (!isUserGesture) return false
            val catcher = WebView(this@MainActivity)
            catcher.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(tab: WebView, request: WebResourceRequest): Boolean {
                    if (computer?.owns(request.url.toString()) == true) web?.loadUrl(request.url.toString()) else openElsewhere(request.url)
                    tab.post { tab.destroy() }
                    return true
                }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = catcher
            resultMsg.sendToTarget()
            return true
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            fullScreen = view
            view.setBackgroundColor(Color.BLACK)
            root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
            web?.visibility = View.INVISIBLE
            updateBack()
        }

        override fun onHideCustomView() = leaveFullScreen()
    }
}

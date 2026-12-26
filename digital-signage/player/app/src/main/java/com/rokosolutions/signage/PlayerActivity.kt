package com.rokosolutions.signage

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.rokosolutions.signage.core.Times
import com.rokosolutions.signage.ui.*
import kotlinx.coroutines.*
import java.text.DateFormat
import java.util.Date
import java.util.TimeZone

/** The only screen of the app: pairing, waiting, the videos, and a small menu on the Back button. */
class PlayerActivity : Activity() {
    private val scope = MainScope()
    private lateinit var turn: TurnFrame
    private lateinit var video: VideoFrame
    private lateinit var cover: FrameLayout // over the video: pairing, waiting or the menu
    private lateinit var playback: Playback
    private var pairing: PairingView? = null
    private var waiting: TextView? = null
    private var menu: View? = null
    private var showing = false
    private var visible = false
    private val closeMenu = Runnable { showCover() }
    private val stillHere = object : Runnable {
        override fun run() {
            (application as SignageApp).reopenIn(60_000)
            turn.postDelayed(this, 20_000)
        }
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        window.setBackgroundDrawable(null)
        turn = TurnFrame(this).apply { setBackgroundColor(Color.BLACK) }
        val stage = FrameLayout(this)
        video = VideoFrame(this)
        cover = FrameLayout(this)
        stage.addView(video, MATCH_PARENT, MATCH_PARENT)
        stage.addView(cover, MATCH_PARENT, MATCH_PARENT)
        turn.addView(stage)
        setContentView(turn)
        playback = Playback(this, engine, video) { now -> if (showing != now) { showing = now; if (menu == null) showCover() } }
        scope.launch { engine.state.collect { onState() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (BuildConfig.TEST && intent.hasExtra("crash")) error("a test crash")
    }

    override fun onStart() {
        super.onStart()
        visible = true
        (application as SignageApp).onScreen = true
        engine.settings.closedByPerson = false
        turn.removeCallbacks(stillHere)
        stillHere.run()
        engine.start()
        showCover()
        applyTurn()
        if (engine.state.value.screen != null) playback.start()
    }

    override fun onStop() {
        visible = false
        turn.removeCallbacks(stillHere)
        (application as SignageApp).run { onScreen = false; cancelReopen() }
        playback.stop()
        engine.stop()
        super.onStop()
    }

    override fun onDestroy() {
        turn.removeCallbacks(closeMenu)
        scope.cancel()
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun onState() {
        if (!visible) return
        val paired = engine.state.value.screen != null
        if (paired == (pairing != null)) { // just paired, or just unpaired
            if (paired) playback.start() else playback.stop()
            showCover()
        }
        applyTurn()
        waiting?.text = waitingText()
        if (paired) playback.update()
    }

    private fun applyTurn() {
        val portrait = engine.state.value.screen?.portrait == true
        val degrees = (if (portrait) 90 else 0) + (if (engine.settings.upsideDown) 180 else 0)
        if (degrees == turn.degrees) return
        val playing = showing
        if (playing) playback.stop()
        turn.degrees = degrees
        video.turned = degrees != 0
        if (playing) playback.start()
    }

    /** Shows what belongs over the video now, and closes the menu. */
    private fun showCover() {
        turn.removeCallbacks(closeMenu)
        cover.removeAllViews()
        pairing = null; waiting = null; menu = null
        when {
            engine.state.value.screen == null -> {
                val view = PairingView(this) { code ->
                    scope.launch {
                        val result = engine.pair(code)
                        pairing?.answer(result)
                        if (result == PairResult.OK) {
                            engine.start()
                            if (!mayStartAlone() && !engine.settings.askedToStartAlone) askToStartAlone()
                        }
                    }
                }
                pairing = view
                cover.addView(view, MATCH_PARENT, MATCH_PARENT)
                view.focusFirst()
            }
            !showing -> {
                val box = column().apply { gravity = Gravity.CENTER; setBackgroundColor(Look.INK) }
                box.addView(label(R.string.waiting, 30f, bold = true).apply { gravity = Gravity.CENTER })
                box.addView(label(engine.state.value.screen!!.name, 22f, Look.AMBER, bold = true).apply { gravity = Gravity.CENTER; setPadding(0, dp(10), 0, dp(10)) })
                waiting = label(waitingText(), 18f, Look.SOFT).apply { gravity = Gravity.CENTER }.also { box.addView(it) }
                cover.addView(box, MATCH_PARENT, MATCH_PARENT)
            }
        }
    }

    private fun waitingText(): String {
        val s = engine.state.value
        return when {
            s.progress != null -> getString(R.string.downloading, s.progress.number, s.progress.of, s.progress.percent)
            s.problem != null -> getString(R.string.problem, s.problem)
            s.lastSync == null -> getString(R.string.checking)
            else -> getString(R.string.add_videos)
        }
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(44), dp(26), dp(44), dp(26))
    }

    /** A box in the middle with a title, some lines and buttons. The videos go on behind it, and it closes by itself. */
    private fun openMenu(title: String, text: String, buttons: List<Pair<Int, () -> Unit>>) {
        showCover()
        val box = column().apply { background = box(Look.INK, Look.LINE); setPadding(dp(28), dp(20), dp(28), dp(20)) }
        box.addView(label(title, 24f, bold = true))
        box.addView(label(text, 16f, Look.SOFT).apply { setPadding(0, dp(6), 0, dp(10)) })
        val keys = buttons.map { (name, press) -> key(getString(name)) { press() } }
        keys.forEach { box.addView(it, LinearLayout.LayoutParams(MATCH_PARENT, dp(46)).apply { topMargin = dp(8) }) }
        val scroll = ScrollView(this).apply { addView(box); isFocusable = false }
        val shade = FrameLayout(this).apply { setBackgroundColor(0x99000000.toInt()); isClickable = true; setPadding(dp(20), dp(20), dp(20), dp(20)) }
        shade.addView(scroll, FrameLayout.LayoutParams(dp(480).coerceAtMost(cover.width.coerceAtLeast(dp(320)) - dp(40)), WRAP_CONTENT, Gravity.CENTER))
        cover.addView(shade, MATCH_PARENT, MATCH_PARENT)
        menu = shade
        keys.first().requestFocus()
        turn.postDelayed(closeMenu, MENU_MS)
    }

    private fun openMainMenu() {
        val s = engine.state.value
        val screen = s.screen ?: return
        val time = s.lastSync?.let {
            DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).apply { timeZone = TimeZone.getTimeZone(screen.timeZone) }.format(Date(it))
        }
        val today = Times.day(engine.clock.now(), screen.timeZone)
        val lines = listOfNotNull(
            getString(if (s.online == false) R.string.offline else R.string.online).takeIf { s.online != null },
            resources.getQuantityString(R.plurals.videos_today, s.playlist?.videos?.count { it.runsOn(today) } ?: 0, s.playlist?.videos?.count { it.runsOn(today) } ?: 0),
            time?.let { getString(R.string.last_check, it) },
            s.problem?.let { getString(R.string.problem, it) },
            getString(R.string.version, BuildConfig.VERSION_NAME),
        )
        openMenu(screen.name, lines.joinToString("\n"), listOfNotNull(
            R.string.keep_playing to { showCover() },
            R.string.check_now to { engine.checkNow(); showCover() },
            R.string.turn_over to { engine.settings.upsideDown = !engine.settings.upsideDown; showCover(); applyTurn() },
            if (mayStartAlone()) null else R.string.start_alone to { askToStartAlone() },
            R.string.close to { engine.settings.closedByPerson = true; finish() },
        ))
    }

    private fun askToStartAlone() {
        engine.settings.askedToStartAlone = true
        openMenu(getString(R.string.start_alone_title), getString(R.string.start_alone_text), listOf(
            R.string.open_settings to {
                val page = Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
                if (runCatching { startActivity(page) }.isFailure) openMenu(getString(R.string.start_alone_title), getString(R.string.start_alone_no_page), listOf(R.string.ok to { showCover() }))
            },
            R.string.later to { showCover() },
        ))
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            menu != null -> showCover()
            pairing != null -> { engine.settings.closedByPerson = true; finish() }
            else -> openMainMenu()
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (menu != null) { turn.removeCallbacks(closeMenu); turn.postDelayed(closeMenu, MENU_MS) }
        if (event.action == KeyEvent.ACTION_DOWN) {
            pairing?.let {
                val typed = event.unicodeChar.toChar().uppercaseChar()
                if (typed in PairingView.LETTERS) { it.type(typed); return true }
                if (event.keyCode == KeyEvent.KEYCODE_DEL) { it.delete(); return true }
            }
            // OK on the remote opens the menu too: some remotes have no clear Back button.
            if (pairing == null && menu == null && event.repeatCount == 0 &&
                event.keyCode in listOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MENU)) { openMainMenu(); return true }
        }
        return super.dispatchKeyEvent(event)
    }

    private companion object { const val MENU_MS = 60_000L }
}

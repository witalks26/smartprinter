package com.rokosolutions.signage

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.rokosolutions.signage.core.Loop
import com.rokosolutions.signage.core.Playlist
import com.rokosolutions.signage.core.Times
import com.rokosolutions.signage.core.Video
import com.rokosolutions.signage.ui.VideoFrame

/**
 * Plays the saved playlist round and round. The player always holds the video on screen and the one after it,
 * already opened, so there is no black gap in between. A change in the playlist or the date only replaces the
 * second one: the video on screen always plays to its end.
 */
@OptIn(UnstableApi::class)
class Playback(private val context: Context, private val engine: Engine, private val frame: VideoFrame, private val onShowing: (Boolean) -> Unit) : Player.Listener {
    private class Turn(val video: Video, val place: Int) { var started: Long? = null }

    private val handler = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var current: Turn? = null
    private var next: Turn? = null

    /** Videos that would not play: how often, and until when they are left out. */
    private val failures = HashMap<String, Int>()
    private val restUntil = HashMap<String, Long>()

    /** Off after a box refused to open its decoder that way. */
    private var roomy = true

    private var lastPosition = -1L
    private var lastMoved = 0L

    private val tick = object : Runnable {
        override fun run() {
            update()
            handler.postDelayed(this, 1000)
        }
    }

    fun start() {
        handler.removeCallbacks(tick)
        handler.post(tick)
    }

    /** Ends everything. What was on screen until now counts as a play. */
    fun stop() {
        handler.removeCallbacks(tick)
        finish()
        release()
        onShowing(false)
    }

    /** The next video now follows the newest playlist, dates and sound setting. */
    fun update() {
        val screen = engine.state.value.screen
        val playlist = engine.state.value.playlist
        val now = SystemClock.elapsedRealtime()
        if (screen == null) return
        player?.volume = if (screen.muted) 0f else 1f

        val turn = current
        if (turn == null) {
            begin(choose(playlist, null) ?: return)
            return
        }
        val wanted = choose(playlist, turn)
        if (wanted?.video?.sha256 != next?.video?.sha256 || wanted?.video?.id != next?.video?.id) setNext(wanted)
        else if (wanted != null) next = wanted

        val position = player?.currentPosition ?: 0
        if (position != lastPosition) { lastPosition = position; lastMoved = now }
        else if (now - lastMoved > STUCK_MS) failed("stopped moving")
    }

    private fun choose(playlist: Playlist?, after: Turn?): Turn? {
        val screen = engine.state.value.screen ?: return null
        val videos = playlist?.videos ?: return null
        val today = Times.day(engine.clock.now(), screen.timeZone)
        val now = SystemClock.elapsedRealtime()
        val place = Loop.next(videos, after?.video ?: resumeAfter?.video, after?.place ?: resumeAfter?.place ?: 0) {
            it.runsOn(today) && (restUntil[it.sha256] ?: 0) <= now && engine.library.has(it)
        } ?: return null
        return Turn(videos[place], place)
    }

    /** Where the loop was when playing had to start again. */
    private var resumeAfter: Turn? = null

    private fun begin(turn: Turn) {
        val p = player ?: (if (roomy) ExoPlayer.Builder(context, RoomyRenderers(context)) else ExoPlayer.Builder(context)).build().also {
            it.addListener(this)
            frame.attach(it)
            player = it
        }
        p.volume = if (engine.state.value.screen?.muted == true) 0f else 1f
        current = turn
        lastPosition = -1; lastMoved = SystemClock.elapsedRealtime()
        markFiles()
        p.setMediaItem(item(turn))
        p.prepare()
        p.playWhenReady = true
        setNext(choose(engine.state.value.playlist, turn))
        onShowing(true)
    }

    private fun setNext(turn: Turn?) {
        val p = player ?: return
        if (p.mediaItemCount > 1) p.removeMediaItems(1, p.mediaItemCount)
        next = turn
        markFiles()
        if (turn != null) p.addMediaItem(item(turn))
    }

    private fun item(turn: Turn) = MediaItem.Builder().setMediaId(turn.video.id).setUri(Uri.fromFile(engine.library.file(turn.video))).build()

    private fun markFiles() {
        val now = listOfNotNull(current?.video?.sha256, next?.video?.sha256).toSet()
        engine.filesInUse.addAll(now)
        engine.filesInUse.retainAll(now)
        engine.nowPlaying = current?.video?.id
    }

    /** Saves the proof of play of the video on screen. */
    private fun finish() {
        val turn = current ?: return
        val started = turn.started ?: return
        val seconds = (SystemClock.elapsedRealtime() - started) / 1000.0
        turn.started = null
        if (seconds >= 1) engine.played(turn.video, started, if (turn.video.seconds > 0) minOf(seconds, turn.video.seconds) else seconds)
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (isPlaying) current?.let { if (it.started == null) it.started = SystemClock.elapsedRealtime() }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) return
        val p = player ?: return
        finish()
        current?.let { failures.remove(it.video.sha256) }
        current = next
        next = null
        current?.started = SystemClock.elapsedRealtime()
        lastPosition = -1; lastMoved = SystemClock.elapsedRealtime()
        if (p.currentMediaItemIndex > 0) p.removeMediaItems(0, p.currentMediaItemIndex)
        setNext(choose(engine.state.value.playlist, current))
    }

    override fun onPlaybackStateChanged(state: Int) {
        if (state != Player.STATE_ENDED || current == null) return
        // Only happens when nothing could follow: the last ad ended, or the playlist is empty.
        finish()
        resumeAfter = current
        release()
        onShowing(false)
        update()
    }

    override fun onVideoSizeChanged(size: VideoSize) {
        frame.setVideoSize(size.width * size.pixelWidthHeightRatio, size.height.toFloat())
    }

    override fun onPlayerError(error: PlaybackException) {
        if (error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED) roomy = false
        failed(error.errorCodeName.removePrefix("ERROR_CODE_").lowercase().replace('_', ' '))
    }

    /** Leaves this video out for a while and goes on with the others. */
    private fun failed(reason: String) {
        val turn = current ?: return
        val times = (failures[turn.video.sha256] ?: 0) + 1
        failures[turn.video.sha256] = times
        restUntil[turn.video.sha256] = SystemClock.elapsedRealtime() + when (times) { 1 -> 5_000L; 2 -> 60_000L; else -> 600_000L }
        turn.started = null // not a proof of play
        engine.couldNotPlay(turn.video, reason)
        resumeAfter = turn
        release()
        update()
        if (current == null) onShowing(false)
    }

    private fun release() {
        current = null
        next = null
        markFiles()
        player?.let { frame.detach(it); it.removeListener(this); it.release() }
        player = null
    }

    private companion object { const val STUCK_MS = 20_000L }
}

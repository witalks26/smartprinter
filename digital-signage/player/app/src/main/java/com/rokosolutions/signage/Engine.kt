package com.rokosolutions.signage

import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.provider.Settings.Global
import android.util.Log
import com.rokosolutions.signage.core.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.cert.CertificateNotYetValidException
import java.util.concurrent.CopyOnWriteArraySet

/** What the screens of the app show. [screen] is null until the box is paired. */
data class State(
    val screen: Screen? = null,
    val playlist: Playlist? = null,
    val progress: Progress? = null,
    /** Real time of the last check that worked, since the app started. */
    val lastSync: Long? = null,
    val online: Boolean? = null,
    val problem: String? = null,
)

enum class PairResult { OK, BAD_CODE, TOO_MANY, NO_INTERNET, WRONG_DATE, SERVER_PROBLEM }

/** Everything that happens behind the picture: pairing, sync, heartbeat and proof of play. */
class Engine(private val context: Context) {
    val settings = Settings(context)
    private val bootId = Global.getInt(context.contentResolver, Global.BOOT_COUNT, 0)
    val clock = BoxClock(File(context.filesDir, "clock.json"), bootId, SystemClock::elapsedRealtime, System::currentTimeMillis)
    val library = Library(context.filesDir)
    private val plays = PlayLog(File(context.filesDir, "plays"), clock, bootId)

    @Volatile private var token: String? = settings.readToken()
    private val api = Api(BuildConfig.SERVER) { token }
    private val _state = MutableStateFlow(State(screen = settings.screen.takeIf { token != null }, playlist = library.playlist))
    val state: StateFlow<State> = _state

    /** Set by the playback: files it has open, and the video on screen. */
    val filesInUse = CopyOnWriteArraySet<String>()
    @Volatile var nowPlaying: String? = null
    @Volatile private var playProblem: String? = null

    private val sync = Sync(
        api, library, clock,
        freeBytes = { context.filesDir.usableSpace },
        playing = { filesInUse },
        onScreen = { screen -> settings.screen = screen; _state.update { it.copy(screen = screen) } },
        onPlaylist = { _state.update { it.copy(playlist = library.playlist) } },
        onProgress = { progress -> _state.update { it.copy(progress = progress) } },
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val syncLock = Mutex()
    private val checkNow = Channel<Unit>(Channel.CONFLATED)
    private var loops: Job? = null

    /** Runs while the player is on screen. */
    @Synchronized fun start() {
        if (token == null || loops?.isActive == true) return
        loops = scope.launch {
            launch { syncLoop() }
            launch { heartbeatLoop() }
        }
    }

    @Synchronized fun stop() {
        loops?.cancel()
        loops = null
    }

    fun checkNow() { checkNow.trySend(Unit) }

    suspend fun pair(code: String): PairResult = withContext(Dispatchers.IO) {
        val size = context.resources.displayMetrics
        val device = JSONObject().put("manufacturer", Build.MANUFACTURER.take(200)).put("model", Build.MODEL.take(200))
            .put("android", Build.VERSION.RELEASE).put("app_version", BuildConfig.VERSION_NAME)
            .put("screen_width", size.widthPixels).put("screen_height", size.heightPixels)
        try {
            val paired = api.pair(code, device)
            library.clear(); plays.clear()
            settings.saveToken(paired.token)
            settings.screen = paired.screen
            token = paired.token
            _state.value = State(screen = paired.screen)
            PairResult.OK
        } catch (e: ServerSaid) {
            when { e.error == "bad_code" -> PairResult.BAD_CODE; e.status == 429 -> PairResult.TOO_MANY; else -> PairResult.SERVER_PROBLEM }
        } catch (e: IOException) {
            Log.w(TAG, "pairing: $e")
            if (wrongDate(e)) PairResult.WRONG_DATE else PairResult.NO_INTERNET
        }
    }

    /** One check for changes. Used by the loop, and by the watchdog while the player is closed. True when it worked. */
    suspend fun syncOnce(): Boolean = syncLock.withLock {
        if (token == null) return false
        try {
            runInterruptible { sync.run() }
            _state.update { it.copy(lastSync = clock.now(), online = true, problem = null) }
            true
        } catch (e: Unpaired) {
            unpaired(); false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) { // also an answer nobody expected: the saved videos must keep playing
            currentCoroutineContext().ensureActive() // interrupted because the player is closing
            Log.w(TAG, "sync: $e")
            _state.update { it.copy(problem = explain(e)) }
            false
        }
    }

    private suspend fun syncLoop() {
        while (true) {
            val worked = syncOnce()
            val seconds = _state.value.screen?.syncSeconds ?: 60
            withTimeoutOrNull((if (worked) seconds else minOf(seconds, RETRY_SECONDS)) * 1000L) { checkNow.receive() }
        }
    }

    private suspend fun heartbeatLoop() {
        while (true) {
            try {
                val crash = settings.crash
                val now = _state.value
                val problem = listOfNotNull(now.problem, playProblem, crash).joinToString(". ").take(500).ifEmpty { null }
                val beat = runInterruptible {
                    api.heartbeat(JSONObject()
                        .put("now_playing_video_id", nowPlaying ?: JSONObject.NULL)
                        .put("app_version", BuildConfig.VERSION_NAME)
                        .put("free_storage_bytes", context.filesDir.usableSpace)
                        .put("last_sync_at", now.lastSync?.let(Times::iso) ?: JSONObject.NULL)
                        .put("last_error", problem ?: JSONObject.NULL))
                }
                clock.setFromServer(beat.serverTime)
                sync.newest = beat.playlistVersion
                if (crash != null) settings.crash = null
                _state.update { it.copy(online = true) }
                runInterruptible { sendPlays() }
            } catch (e: Unpaired) {
                unpaired()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                Log.w(TAG, "heartbeat: $e")
                _state.update { it.copy(online = false) }
                clock.remember()
            }
            delay(HEARTBEAT_MS)
        }
    }

    private fun sendPlays() {
        while (true) {
            val (file, batch) = plays.batch() ?: return
            sendBatch(batch)
            plays.done(file)
        }
    }

    /** The server refuses a whole batch for one bad line, so a refused batch is split until only that line is left out. */
    private fun sendBatch(batch: List<JSONObject>) {
        try {
            api.plays(batch)
        } catch (e: ServerSaid) {
            if (e.status != 400) throw e
            if (batch.size > 1) batch.chunked((batch.size + 1) / 2).forEach(::sendBatch)
            else Log.w(TAG, "the server refused one play")
        }
    }

    fun played(video: Video, startedUptime: Long, seconds: Double) {
        playProblem = null
        val rounded = Math.round(seconds * 10) / 10.0
        scope.launch {
            if (token != null) runCatching { plays.add(video.id, startedUptime, rounded) }.onFailure { Log.w(TAG, "play not saved", it) }
        }
    }

    /** A video would not play. If its file has gone bad on the disk it is deleted and downloaded again. */
    fun couldNotPlay(video: Video, reason: String) {
        Log.w(TAG, "could not play ${video.id}: $reason")
        playProblem = "A video could not be played ($reason)"
        scope.launch {
            if (runCatching { library.deleteIfDamaged(video) }.getOrDefault(false)) {
                playProblem = "A video file was damaged on the box and is being downloaded again"
                checkNow()
            }
        }
    }

    private fun unpaired() {
        // Not inside the loops, because this ends them.
        scope.launch {
            val old = synchronized(this@Engine) { loops.also { loops = null } }
            old?.cancelAndJoin()
            syncLock.withLock {
                token = null
                settings.forgetScreen()
                _state.value = State()
                library.clear()
                plays.clear()
            }
        }
    }

    private fun wrongDate(e: Throwable) = generateSequence(e) { it.cause }.any { it is CertificateNotYetValidException }

    private fun explain(e: Exception): String = when {
        wrongDate(e) -> "The date on this box is wrong. Turn on automatic date and time in its settings"
        generateSequence<Throwable>(e) { it.cause }.any { it.message?.contains("ENOSPC") == true } -> "The box's storage is full"
        e is DownloadFailed || e is ServerSaid || e.javaClass == IOException::class.java -> e.message ?: "Unknown problem"
        e is IOException -> "No connection to the server"
        else -> "The app did not understand the server (${e.javaClass.simpleName})"
    }

    companion object {
        const val TAG = "Signage"
        private const val HEARTBEAT_MS = 60_000L
        private const val RETRY_SECONDS = 20
    }
}

package com.rokosolutions.signage.core

import java.io.IOException

/** How far the downloads for a new playlist are. */
data class Progress(val number: Int, val of: Int, val percent: Int)

/** Brings the saved playlist and videos up to date. The old playlist keeps playing until every new video is here and checked. */
class Sync(
    private val api: Api,
    private val library: Library,
    private val clock: BoxClock,
    private val freeBytes: () -> Long,
    private val playing: () -> Set<String>,
    private val onScreen: (Screen) -> Unit,
    private val onPlaylist: () -> Unit,
    private val onProgress: (Progress?) -> Unit,
) {
    /** The newest version the heartbeat has heard of. */
    @Volatile var newest: Int? = null

    /** One round. Throws [Unpaired], or an [IOException] with the reason when it could not finish. */
    fun run() {
        try {
            // A list that changes during a long download is fetched again. The limit is only there so this always ends.
            repeat(20) { if (round()) return }
        } finally {
            onProgress(null)
        }
    }

    /** False when the playlist changed while its videos were downloading. */
    private fun round(): Boolean {
        val known = library.playlist?.version?.takeIf { library.isComplete() } // with a file missing, ask for the links again
        val fetched = api.playlist(known)
        if (fetched == null) {
            library.deleteUnused(listOf(library.playlist), playing()) // the video that was on screen at the last change
            return true
        }
        clock.setFromServer(fetched.serverTime)
        onScreen(fetched.screen)
        val next = fetched.playlist
        newest = next.version

        library.deleteUnused(listOf(library.playlist, next), playing())
        val missing = next.videos.distinctBy { it.sha256 }.filterNot(library::has)
        val need = missing.sumOf { it.bytes - library.partFile(it).length().coerceAtMost(it.bytes) }
        val short = need + SPARE_BYTES - freeBytes()
        if (missing.isNotEmpty() && short > 0) {
            throw IOException("Not enough storage on the box: ${short / 1_000_000 + 1} MB more is needed for the new videos")
        }
        missing.forEachIndexed { i, video ->
            if (newest != next.version) return false
            fetch(video) { have -> onProgress(Progress(i + 1, missing.size, (have * 100 / video.bytes).toInt())) }
        }
        library.save(next)
        onPlaylist()
        library.deleteUnused(listOf(next), playing())
        return true
    }

    private fun fetch(video: Video, progress: (Long) -> Unit) {
        repeat(2) {
            progress(library.partFile(video).length().coerceAtMost(video.bytes))
            api.download(video, library.partFile(video), progress)
            // Less than the whole file means the connection ended early. Keep it, the next round goes on from there.
            if (library.partFile(video).length() < video.bytes) throw DownloadFailed("The connection dropped during a video download")
            if (library.accept(video)) return
        }
        throw DownloadFailed("A video arrived damaged twice. The box will try again")
    }

    companion object {
        /** Left free, so the box itself keeps working. */
        const val SPARE_BYTES = 100_000_000L
    }
}

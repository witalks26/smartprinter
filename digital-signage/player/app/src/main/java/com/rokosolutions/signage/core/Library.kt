package com.rokosolutions.signage.core

import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/** The videos and the playlist saved on this box. A video file only gets its final name after its checksum is right. */
class Library(private val dir: File) {
    private val videos = File(dir, "videos").apply { mkdirs() }
    private val playlistFile = File(dir, "playlist.json")

    @Volatile var playlist: Playlist? = runCatching { Playlist.fromJson(JSONObject(playlistFile.readText())) }.getOrNull()
        private set

    fun file(video: Video) = File(videos, "${video.sha256}.mp4")
    fun partFile(video: Video) = File(videos, "${video.sha256}.part")

    fun has(video: Video) = file(video).length() == video.bytes && video.bytes > 0

    /** True when every video of the saved playlist is really here. */
    fun isComplete() = playlist?.videos?.all(::has) ?: false

    fun save(next: Playlist) {
        playlistFile.writeSafely(next.toJson().toString())
        playlist = next
    }

    /** Checks the finished download and gives it its final name. A wrong file is deleted. */
    fun accept(video: Video): Boolean {
        val part = partFile(video)
        if (part.length() == video.bytes && sha256(part) == video.sha256 && part.renameTo(file(video))) return true
        part.delete()
        return false
    }

    /** For a file that would not play: deletes it if it has gone bad on the disk, so it is downloaded again. */
    fun deleteIfDamaged(video: Video): Boolean {
        val file = file(video)
        if (!file.exists() || sha256(file) == video.sha256) return false
        return file.delete()
    }

    /** Deletes every file that is not needed by [lists] and not playing right now. */
    fun deleteUnused(lists: List<Playlist?>, playing: Set<String>) {
        val keep = playing + lists.filterNotNull().flatMap { it.videos }.map { it.sha256 }
        videos.listFiles()?.filter { it.nameWithoutExtension !in keep }?.forEach { it.delete() }
    }

    fun clear() {
        playlist = null
        playlistFile.delete()
        videos.listFiles()?.forEach { it.delete() }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(256 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
                if (Thread.interrupted()) throw java.io.InterruptedIOException()
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}

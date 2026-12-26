package com.rokosolutions.signage.core

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * Proof of play, saved on the box until the server has it. One file is one batch to send, one line is one play.
 * A play recorded while the real time was unknown keeps the box's uptime, and gets its real time before it is sent.
 */
class PlayLog(private val dir: File, private val clock: BoxClock, private val bootId: Int, private val perFile: Int = 500, private val maxFiles: Int = 4000) {
    private val open = File(dir, "open.jsonl")
    private var lines: Int

    init {
        dir.mkdirs()
        lines = read(open).size
        // A power cut can leave half a line at the end. Start a new file, so the next play is not joined to it.
        if (open.length() > 0) close()
    }

    @Synchronized fun add(videoId: String, startedUptime: Long, seconds: Double) {
        val time = clock.timeAt(startedUptime, bootId)
        val line = JSONObject().put("video_id", videoId).put("duration_sec", seconds)
        if (time != null) line.put("started_at", Times.iso(time))
        else line.put("guess", clock.now() - (clock.uptime() - startedUptime)).put("uptime", startedUptime).put("boot", bootId)
        FileOutputStream(open, true).use {
            it.write("$line\n".toByteArray())
            it.fd.sync()
        }
        if (++lines >= perFile) close()
    }

    /** The oldest plays to send, or null. Call [done] with the same file only after the server has stored them. */
    @Synchronized fun batch(): Pair<File, List<JSONObject>>? {
        if (closed().isEmpty() && lines > 0) close()
        while (true) {
            val file = closed().firstOrNull() ?: return null
            val plays = read(file)
            if (plays.isEmpty()) { file.delete(); continue }
            if (plays.any { it.has("uptime") }) {
                // Saved before sending: a batch that is sent twice must have the same times, or it would count twice.
                plays.filter { it.has("uptime") }.forEach {
                    it.put("started_at", Times.iso(clock.timeAt(it.getLong("uptime"), it.getInt("boot")) ?: it.getLong("guess")))
                    it.remove("uptime"); it.remove("boot"); it.remove("guess")
                }
                file.writeSafely(plays.joinToString("") { "$it\n" })
            }
            return file to plays
        }
    }

    @Synchronized fun done(file: File) { file.delete() }

    @Synchronized fun clear() {
        dir.listFiles()?.forEach { it.delete() }
        lines = 0
    }

    private fun closed() = dir.listFiles { f -> f.name.startsWith("plays-") && f.name.endsWith(".jsonl") }?.sortedBy { it.name } ?: emptyList()

    private fun close() {
        val files = closed()
        val number = (files.lastOrNull()?.name?.removeSurrounding("plays-", ".jsonl")?.toLongOrNull() ?: 0) + 1
        open.renameTo(File(dir, "plays-%010d.jsonl".format(number)))
        lines = 0
        files.dropLast(maxFiles).forEach { it.delete() } // months without internet: the oldest go first
    }

    private fun read(file: File): List<JSONObject> =
        if (!file.exists()) emptyList() else file.readLines().mapNotNull { line -> runCatching { JSONObject(line) }.getOrNull() }
}

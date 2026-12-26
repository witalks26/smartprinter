package com.rokosolutions.signage.core

import org.json.JSONObject
import java.io.File

/**
 * The real time. Cheap boxes start with a wrong date after a power cut, so the server's time is used once it
 * is known, and carried on with the box's uptime. Before that, the time is never earlier than the last real
 * time this box knew.
 */
class BoxClock(
    private val file: File,
    private val bootId: Int,
    /** Milliseconds since the box started; keeps counting whatever happens to the date. */
    val uptime: () -> Long,
    private val systemTime: () -> Long,
) {
    /** Real time = uptime + offset, for this start of the box only. */
    private var offset: Long? = null
    private var lastKnown = 0L
    private val createdAt = uptime()

    init {
        runCatching {
            val saved = JSONObject(file.readText())
            lastKnown = saved.getLong("lastKnown")
            if (saved.getInt("bootId") == bootId && !saved.isNull("offset")) offset = saved.getLong("offset")
        }
    }

    val isSure: Boolean @Synchronized get() = offset != null

    @Synchronized fun now(): Long =
        offset?.let { uptime() + it } ?: maxOf(systemTime(), lastKnown + uptime() - createdAt)

    /** What the time was at an earlier uptime of this same start, or null if that is still not known. */
    @Synchronized fun timeAt(uptimeMs: Long, boot: Int): Long? =
        if (boot == bootId) offset?.let { uptimeMs + it } else null

    @Synchronized fun setFromServer(serverMs: Long) {
        offset = serverMs - uptime()
        remember()
    }

    /** Called now and then, so the next start knows roughly what time it is even without internet. */
    @Synchronized fun remember() {
        // A date that only the box itself claims may be far in the future, and must not be kept.
        val known = if (offset != null) now() else lastKnown + uptime() - createdAt
        runCatching {
            file.writeSafely(JSONObject().put("lastKnown", known).put("bootId", bootId).put("offset", offset ?: JSONObject.NULL).toString())
        }
    }
}

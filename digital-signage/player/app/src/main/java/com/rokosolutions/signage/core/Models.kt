package com.rokosolutions.signage.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** What the panel says about this screen. */
data class Screen(
    val id: String,
    val name: String,
    val portrait: Boolean = false,
    val syncSeconds: Int = 60,
    val muted: Boolean = false,
    val timeZone: String = "Asia/Kolkata",
) {
    fun toJson() = JSONObject().put("id", id).put("name", name).put("portrait", portrait)
        .put("syncSeconds", syncSeconds).put("muted", muted).put("timeZone", timeZone)

    companion object {
        fun fromJson(o: JSONObject) = Screen(
            o.getString("id"), o.getString("name"), o.getBoolean("portrait"),
            o.getInt("syncSeconds"), o.getBoolean("muted"), o.getString("timeZone"),
        )
    }
}

data class Video(
    val id: String,
    val sha256: String,
    val bytes: Long,
    val seconds: Double,
    val runFrom: String?,
    val runUntil: String?,
    /** Works for some hours only, so it is never saved. */
    val url: String = "",
) {
    /** Dates are "2026-01-31", so comparing them as text is comparing them as days. Both days are included. */
    fun runsOn(day: String) = (runFrom == null || runFrom <= day) && (runUntil == null || runUntil >= day)

    fun toJson() = JSONObject().put("video_id", id).put("sha256", sha256).put("size_bytes", bytes)
        .put("duration_sec", seconds).put("run_from", runFrom ?: JSONObject.NULL).put("run_until", runUntil ?: JSONObject.NULL)

    companion object {
        private val SHA256 = Regex("[0-9a-f]{64}")
        fun fromJson(o: JSONObject): Video {
            val sha = o.getString("sha256")
            if (!SHA256.matches(sha)) throw IOException("The server sent a video without a checksum") // it becomes a file name
            return Video(
                o.getString("video_id"), sha, o.getLong("size_bytes"), o.optDouble("duration_sec", 0.0),
                o.textOrNull("run_from"), o.textOrNull("run_until"), o.optString("url"),
            )
        }
    }
}

data class Playlist(val version: Int, val videos: List<Video>) {
    fun toJson() = JSONObject().put("version", version).put("videos", JSONArray(videos.map { it.toJson() }))

    companion object {
        fun fromJson(o: JSONObject) = Playlist(o.getInt("version"), o.getJSONArray("videos").map(Video::fromJson))
    }
}

fun JSONObject.textOrNull(key: String): String? = if (isNull(key)) null else getString(key)

fun <T> JSONArray.map(make: (JSONObject) -> T): List<T> = (0 until length()).map { make(getJSONObject(it)) }

/** Android 7 has no java.time, so these use the older classes. */
object Times {
    private fun format(pattern: String, zone: String) =
        SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone(zone); isLenient = false }

    fun iso(ms: Long): String = format("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "UTC").format(Date(ms))
    fun fromIso(text: String): Long =
        try { format("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "UTC").parse(text)!!.time } catch (e: java.text.ParseException) { throw IOException("The server sent a wrong time", e) }
    fun day(ms: Long, zone: String): String = format("yyyy-MM-dd", zone).format(Date(ms))
}

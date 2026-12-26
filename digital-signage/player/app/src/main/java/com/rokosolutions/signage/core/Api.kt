package com.rokosolutions.signage.core

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

/** The screen was unpaired in the panel. */
class Unpaired : IOException("Unpaired")

/** The server answered, but not with what was asked. */
class ServerSaid(val status: Int, val error: String) : IOException("The server answered $status $error".trim())

/** A video could not be downloaded; the message is for the panel. */
class DownloadFailed(message: String) : IOException(message)

class Api(private val server: String, private val token: () -> String?) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS).build()
    private val calls = http.newBuilder().callTimeout(60, TimeUnit.SECONDS).build()

    class Paired(val screen: Screen, val token: String)
    class Fetched(val screen: Screen, val playlist: Playlist, val serverTime: Long)
    class Beat(val playlistVersion: Int, val serverTime: Long)

    fun pair(code: String, device: JSONObject): Paired {
        val o = send("pair", JSONObject().put("code", code).put("device_info", device), paired = false)!!
        return understand {
            Paired(Screen(o.getString("screen_id"), o.getString("screen_name"), o.getString("orientation") == "portrait", o.getInt("sync_interval_sec")), o.getString("device_token"))
        }
    }

    /** Null when [version] is still the newest. Without a version the answer always has fresh links. */
    fun playlist(version: Int?): Fetched? {
        val o = send("playlist" + (version?.let { "?version=$it" } ?: ""), null) ?: return null
        return understand {
            Fetched(
                Screen(o.getString("screen_id"), o.getString("screen_name"), o.getString("orientation") == "portrait",
                    o.getInt("sync_interval_sec"), o.getBoolean("muted"), o.getString("time_zone")),
                Playlist(o.getInt("playlist_version"), o.getJSONArray("items").map(Video::fromJson)),
                Times.fromIso(o.getString("server_time")),
            )
        }
    }

    fun heartbeat(body: JSONObject): Beat {
        val o = send("heartbeat", body)!!
        return understand { Beat(o.getInt("playlist_version"), Times.fromIso(o.getString("server_time"))) }
    }

    fun plays(plays: List<JSONObject>) {
        send("plays", JSONObject().put("plays", JSONArray(plays)))
    }

    /** Adds what is missing to [part]. If the connection drops, what has arrived stays, and the next call goes on from there. */
    fun download(video: Video, part: File, progress: (Long) -> Unit) {
        if (part.length() > video.bytes) part.delete()
        var have = part.length()
        if (have == video.bytes) return
        val request = Request.Builder().url(video.url).header("Accept-Encoding", "identity")
        if (have > 0) request.header("Range", "bytes=$have-")
        http.newCall(request.build()).execute().use { res ->
            if (res.code == 416) part.delete()
            if (!res.isSuccessful) throw DownloadFailed("Video download refused (${res.code})")
            // Storage that ignores the range sends the whole file again.
            val goesOn = res.code == 206 && res.header("Content-Range")?.startsWith("bytes $have-") == true
            if (res.code == 206 && !goesOn) { part.delete(); throw DownloadFailed("Video download came in the wrong order") }
            if (!goesOn) have = 0
            FileOutputStream(part, goesOn).use { out ->
                try {
                    val input = res.body!!.byteStream()
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        have += n
                        if (have > video.bytes) break
                        progress(have)
                    }
                } finally {
                    out.fd.sync()
                }
            }
        }
    }

    /** Null for "304 nothing new". */
    private fun send(path: String, body: JSONObject?, paired: Boolean = true): JSONObject? {
        val request = Request.Builder().url("$server/api/player/$path")
        if (paired) request.header("Authorization", "Bearer ${token() ?: throw Unpaired()}")
        if (body != null) request.post(body.toString().toRequestBody("application/json".toMediaType()))
        calls.newCall(request.build()).execute().use { res ->
            if (res.code == 304) return null
            val text = res.body!!.string()
            val json = runCatching { JSONObject(text) }.getOrNull()
            if (res.isSuccessful) return json ?: throw ServerSaid(res.code, "something this app does not understand")
            val error = json?.optString("error") ?: ""
            // Only the server's own word deletes the videos. A hotel Wi-Fi login page can also answer 401.
            if (paired && res.code == 401 && error == "unpaired") throw Unpaired()
            throw ServerSaid(res.code, error)
        }
    }

    private fun <T> understand(read: () -> T): T =
        try { read() } catch (e: JSONException) { throw IOException("The server sent something this app does not understand", e) }
}

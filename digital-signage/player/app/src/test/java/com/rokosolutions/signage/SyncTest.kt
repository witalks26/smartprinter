package com.rokosolutions.signage

import com.rokosolutions.signage.core.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/** Sync against a real HTTP server that can break connections, damage files and say 401. */
class SyncTest {
    @get:Rule val temp = TemporaryFolder()
    private val web = MockWebServer()
    private val contents = HashMap<String, ByteArray>()
    private var version = 1
    private var list = listOf<String>()
    private var api401: String? = null
    /** Answers this instead of the video, once each. */
    private val tricks = HashMap<String, ArrayDeque<(ByteArray, RecordedRequest) -> MockResponse>>()
    private val requests = mutableListOf<RecordedRequest>()
    private var free = 10_000_000_000L
    private var playing = setOf<String>()
    private var switched = 0
    private var onDownload: (String) -> Unit = {}

    private lateinit var library: Library
    private lateinit var sync: Sync

    @Before fun start() {
        web.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                synchronized(requests) { requests += request }
                val path = request.requestUrl!!.encodedPath
                if (path.startsWith("/api/")) {
                    api401?.let { return MockResponse().setResponseCode(401).setBody(it) }
                    if (request.requestUrl!!.queryParameter("version") == "$version") return MockResponse().setResponseCode(304)
                    return MockResponse().setBody(playlistJson())
                }
                val name = path.removePrefix("/")
                onDownload(name)
                val bytes = contents.getValue(name)
                tricks[name]?.removeFirstOrNull()?.let { return it(bytes, request) }
                return serve(bytes, request)
            }
        }
        web.start()
        open()
    }
    @After fun stop() = web.shutdown()

    private fun open() {
        library = Library(temp.root)
        val clock = BoxClock(File(temp.root, "clock.json"), 1, { 0 }, { 0 })
        sync = Sync(Api(web.url("/").toString().trimEnd('/')) { "token" }, library, clock, { free }, { playing }, {}, { switched++ }, {})
    }

    private fun serve(bytes: ByteArray, request: RecordedRequest): MockResponse {
        val from = request.getHeader("Range")?.removeSurrounding("bytes=", "-")?.toInt() ?: return MockResponse().setBody(Buffer().write(bytes))
        return MockResponse().setResponseCode(206).setHeader("Content-Range", "bytes $from-${bytes.size - 1}/${bytes.size}")
            .setBody(Buffer().write(bytes, from, bytes.size - from))
    }
    private fun cut(at: Int) = { bytes: ByteArray, _: RecordedRequest ->
        // Says how long it will be, then the line goes dead half way.
        MockResponse().setHeader("Content-Length", bytes.size).removeHeader("Transfer-Encoding")
            .setBody(Buffer().write(bytes, 0, at)).setHeader("Content-Length", bytes.size).setSocketPolicy(SocketPolicy.DISCONNECT_AT_END)
    }
    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    private fun make(vararg names: String) = names.forEach { n -> contents[n] = ByteArray(200_000) { (it * 31 + n.hashCode()).toByte() } }
    private fun playlistJson() = JSONObject().put("screen_id", "s").put("screen_name", "Shop").put("playlist_version", version)
        .put("sync_interval_sec", 60).put("muted", true).put("orientation", "landscape").put("time_zone", "Asia/Kolkata")
        .put("server_time", "2026-12-26T10:00:00.000Z")
        .put("items", JSONArray(list.map { n ->
            JSONObject().put("video_id", n).put("sha256", sha(contents.getValue(n))).put("size_bytes", contents.getValue(n).size)
                .put("duration_sec", 10).put("run_from", JSONObject.NULL).put("run_until", JSONObject.NULL).put("url", web.url("/$n").toString())
        })).toString()
    private fun set(v: Int, vararg names: String) { version = v; list = names.toList() }
    private fun downloads() = requests.map { it.requestUrl!!.encodedPath.drop(1) }.filter { it in contents }
    private fun ids() = library.playlist?.videos?.map { it.id }
    private fun files() = File(temp.root, "videos").list()!!.size
    private fun fails(what: Class<out Throwable> = IOException::class.java): Throwable =
        runCatching { sync.run() }.exceptionOrNull().also { assertTrue("$it", what.isInstance(it)) }!!

    @Test fun `downloads in order, then only what is new`() {
        make("a", "b", "c", "d"); set(1, "a", "b", "c")
        sync.run()
        assertEquals(listOf("a", "b", "c"), ids())
        assertTrue(library.isComplete())
        sync.run() // 304
        assertEquals(listOf("a", "b", "c"), downloads())
        set(2, "a", "b", "c", "d")
        sync.run()
        assertEquals(listOf("a", "b", "c", "d"), downloads())
        assertEquals("Bearer token", requests[0].getHeader("Authorization"))
        assertNull("the storage must not get the token", requests.first { it.path == "/a" }.getHeader("Authorization"))
    }
    @Test fun `goes on where a cut download stopped, also after a restart`() {
        make("a"); set(1, "a")
        tricks["a"] = ArrayDeque(listOf(cut(120_000)))
        fails()
        assertNull(library.playlist)
        assertEquals(0, switched)
        open()
        sync.run()
        val again = requests.last { it.path == "/a" }.getHeader("Range")
        assertTrue("$again", Regex("bytes=[1-9]\\d+-").matches(again!!))
        assertArrayEquals(contents["a"], library.file(library.playlist!!.videos[0]).readBytes())
    }
    @Test fun `starts again when the storage ignores the range`() {
        make("a"); set(1, "a")
        tricks["a"] = ArrayDeque(listOf(cut(120_000), { bytes, _ -> MockResponse().setBody(Buffer().write(bytes)) }))
        fails(); sync.run()
        assertTrue(library.isComplete())
    }
    @Test fun `a damaged video is downloaded again, and never played`() {
        make("a"); set(1, "a")
        val damaged = { bytes: ByteArray, _: RecordedRequest -> MockResponse().setBody(Buffer().write(bytes.clone().also { it[5]++ })) }
        tricks["a"] = ArrayDeque(listOf(damaged))
        sync.run()
        assertTrue(library.isComplete())
        make("b"); set(2, "b")
        tricks["b"] = ArrayDeque(listOf(damaged, damaged))
        assertTrue(fails().message!!.contains("damaged"))
        assertEquals(listOf("a"), ids())
        assertTrue(library.isComplete())
    }
    @Test fun `the old playlist stays until every new video is here`() {
        make("a", "b", "c"); set(1, "a"); sync.run()
        set(2, "b", "c")
        tricks["c"] = ArrayDeque(listOf(cut(1000)))
        fails()
        assertEquals(listOf("a"), ids()); assertTrue(library.isComplete())
        sync.run()
        assertEquals(listOf("b", "c"), ids())
        assertEquals(listOf("a", "b", "c", "c"), downloads())
        assertEquals(2, files())
    }
    @Test fun `a file that is playing is deleted only later`() {
        make("a", "b", "c"); set(1, "a"); sync.run()
        playing = setOf(sha(contents["a"]!!))
        set(2, "b"); sync.run()
        assertEquals(2, files())
        playing = emptySet()
        set(3, "b", "c"); sync.run()
        assertEquals(2, files())
        assertFalse(File(temp.root, "videos/${sha(contents["a"]!!)}.mp4").exists())
    }
    @Test fun `short storage keeps the old playlist and says so`() {
        make("a", "b"); set(1, "a"); sync.run()
        set(2, "a", "b"); free = 100_000_000
        assertTrue(fails().message!!.startsWith("Not enough storage"))
        assertEquals(listOf("a"), ids())
        assertEquals(listOf("a"), downloads())
    }
    @Test fun `a list that changes during a download is fetched again`() {
        make("a", "b", "c"); set(1, "a", "b")
        onDownload = { if (it == "a") { set(2, "a", "c"); sync.newest = 2 } }
        sync.run()
        assertEquals(listOf("a", "c"), ids())
        assertEquals(listOf("a", "c"), downloads())
        assertEquals(1, switched)
    }
    @Test fun `a video that went bad on the disk comes back by itself`() {
        make("a", "b"); set(1, "a", "b"); sync.run()
        val a = library.playlist!!.videos[0]
        library.file(a).writeBytes(ByteArray(a.bytes.toInt()))
        assertTrue(library.deleteIfDamaged(a))
        assertFalse(library.deleteIfDamaged(library.playlist!!.videos[1]))
        sync.run() // the version is the same, the file is not there
        assertTrue(library.isComplete())
        assertEquals(listOf("a", "b", "a"), downloads())
    }
    @Test fun `only the server's own word unpairs`() {
        make("a"); set(1, "a"); sync.run()
        api401 = "<html>Hotel Wi-Fi: please log in</html>"
        assertFalse(fails() is Unpaired)
        api401 = "{\"error\":\"unpaired\"}"
        fails(Unpaired::class.java)
    }
    @Test fun `an empty playlist deletes the videos`() {
        make("a"); set(1, "a"); sync.run()
        set(2); sync.run()
        assertEquals(emptyList<String>(), ids())
        assertEquals(0, files())
    }
}

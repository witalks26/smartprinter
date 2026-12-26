package com.rokosolutions.signage

import com.rokosolutions.signage.core.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

fun video(name: String, bytes: Long = 5, sha: String = name.repeat(64).take(64), from: String? = null, until: String? = null, url: String = "") =
    Video(name, sha, bytes, 10.0, from, until, url)

class LoopTest {
    private val a = video("a"); private val b = video("b"); private val c = video("c"); private val d = video("d")
    private fun next(list: List<Video>, last: Video?, place: Int = 0, ok: (Video) -> Boolean = { true }) = Loop.next(list, last, place, ok)?.let { list[it].id }

    @Test fun `goes round in order`() {
        val list = listOf(a, b, c)
        assertEquals(listOf("a", "b", "c", "a"), listOf(next(list, null), next(list, a, 0), next(list, b, 1), next(list, c, 2)))
        assertEquals("a", next(listOf(a), a, 0))
    }
    @Test fun `a video added at the end plays after the last one`() = assertEquals("d", next(listOf(a, b, c, d), c, 2))
    @Test fun `follows a video that moved`() = assertEquals("a", next(listOf(c, b, a), b, 0))
    @Test fun `goes on from the same place when the video on screen was removed`() {
        assertEquals("c", next(listOf(a, c), b, 1))
        assertEquals("a", next(listOf(a, b), c, 2))
        assertEquals("a", next(listOf(a), d, 9))
    }
    @Test fun `leaves out what may not play, and is empty when nothing may`() {
        assertEquals("c", next(listOf(a, b, c), a, 0) { it != b })
        assertNull(next(listOf(a, b), a, 0) { false })
        assertNull(next(emptyList(), a))
    }
}

class DatesTest {
    @Test fun `both run days are included`() {
        val ad = video("a", from = "2026-03-01", until = "2026-03-31")
        assertEquals(listOf(false, true, true, false), listOf("2026-02-28", "2026-03-01", "2026-03-31", "2026-04-01").map(ad::runsOn))
        assertTrue(video("a").runsOn("2026-01-01"))
    }
    @Test fun `the day is the one in the panel's time zone`() {
        val ms = Times.fromIso("2026-03-31T18:29:59.000Z")
        assertEquals("2026-03-31", Times.day(ms, "Asia/Kolkata"))
        assertEquals("2026-04-01", Times.day(ms + 1000, "Asia/Kolkata"))
    }
    @Test fun `times survive a round trip`() = assertEquals("2026-12-26T13:20:01.007Z", Times.iso(Times.fromIso("2026-12-26T13:20:01.007Z")))
}

class ClockTest {
    @get:Rule val temp = TemporaryFolder()
    private var up = 1000L
    private var system = 0L
    private val file by lazy { File(temp.root, "clock.json") }
    private fun clock(boot: Int) = BoxClock(file, boot, { up }, { system })
    private val real = Times.fromIso("2026-12-26T10:00:00.000Z")

    @Test fun `follows the server, whatever the box's own date says`() {
        val clock = clock(1)
        assertFalse(clock.isSure)
        clock.setFromServer(real)
        up += 60_000; system = real * 2
        assertEquals(real + 60_000, clock.now())
    }
    @Test fun `an app restart keeps the time, a power cut keeps at least the last one`() {
        clock(1).setFromServer(real)
        up += 5_000
        assertEquals(real + 5_000, clock(1).now())
        up = 200; system = 0 // the box starts in 1970
        val after = clock(2)
        assertFalse(after.isSure)
        up += 3_000
        assertEquals(real + 3_000, after.now())
        system = real + 86_400_000 // the box got the date from the internet
        assertEquals(system, after.now())
    }
    @Test fun `a date that only the box claims is not kept`() {
        clock(1).setFromServer(real)
        up = 100; system = real * 2
        clock(2).remember()
        up = 100; system = 0
        assertEquals(real, clock(3).now())
    }
}

class PlayLogTest {
    @get:Rule val temp = TemporaryFolder()
    private var up = 10_000L
    private val real = Times.fromIso("2026-12-26T10:00:00.000Z")
    private val clock by lazy { BoxClock(File(temp.root, "clock.json"), 1, { up }, { 0 }) }
    private val dir by lazy { File(temp.root, "plays") }
    private fun log(max: Int = 4000) = PlayLog(dir, clock, 1, perFile = 3, maxFiles = max)

    @Test fun `keeps plays until they are sent, oldest first, in batches`() {
        clock.setFromServer(real)
        val log = log()
        repeat(7) { log.add("v$it", up + it * 1000, 10.0) }
        val again = log() // the app restarted
        val seen = mutableListOf<String>()
        while (true) {
            val (file, plays) = again.batch() ?: break
            assertTrue(plays.size <= 3)
            assertEquals(plays.map { it.toString() }, again.batch()!!.second.map { it.toString() }) // the same until it is done
            seen += plays.map { it.getString("video_id") }
            again.done(file)
        }
        assertEquals((0..6).map { "v$it" }, seen)
    }
    @Test fun `a play from before the time was known gets its real time, once`() {
        val log = log()
        log.add("v", 4_000, 10.0)
        up = 60_000
        clock.setFromServer(real)
        val first = log.batch()!!.second.single()
        assertEquals(Times.iso(real - 56_000), first.getString("started_at"))
        assertEquals(setOf("video_id", "duration_sec", "started_at"), first.keys().asSequence().toSet())
        clock.setFromServer(real + 5)
        assertEquals(first.getString("started_at"), log.batch()!!.second.single().getString("started_at"))
    }
    @Test fun `half a line after a power cut is dropped, the others stay`() {
        clock.setFromServer(real)
        log().add("v1", up, 10.0)
        File(dir, "open.jsonl").appendText("{\"video_id\":\"v2\",\"dura")
        val after = log()
        after.add("v3", up, 10.0)
        val (file, plays) = after.batch()!!
        assertEquals(listOf("v1"), plays.map { it.getString("video_id") })
        after.done(file)
        assertEquals("v3", after.batch()!!.second.single().getString("video_id"))
    }
    @Test fun `the oldest go when there are too many`() {
        clock.setFromServer(real)
        val log = log(max = 2)
        repeat(12) { log.add("v$it", up, 10.0) }
        assertEquals("v3", log.batch()!!.second.first().getString("video_id"))
    }
}

package com.rokosolutions.signage.core

/** Which video plays next. */
object Loop {
    /**
     * The place in [videos] to play after [last], which was at [lastPlace], going round the list.
     * [last] may be gone from the list, or have moved: then the loop goes on from where it was.
     * Returns null when nothing in the list can play.
     */
    fun next(videos: List<Video>, last: Video?, lastPlace: Int, canPlay: (Video) -> Boolean): Int? {
        if (videos.isEmpty()) return null
        val found = if (last == null) -1 else if (videos.getOrNull(lastPlace)?.id == last.id) lastPlace else videos.indexOfFirst { it.id == last.id }
        val start = if (last == null) 0 else if (found >= 0) found + 1 else lastPlace
        return videos.indices.map { (start + it) % videos.size }.firstOrNull { canPlay(videos[it]) }
    }
}

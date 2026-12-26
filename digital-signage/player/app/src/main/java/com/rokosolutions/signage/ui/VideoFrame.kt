package com.rokosolutions.signage.ui

import android.content.Context
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import androidx.media3.common.Player

/** Shows the video as large as fits, without cutting or stretching it. */
class VideoFrame(context: Context) : ViewGroup(context) {
    private var picture: View? = null
    private var ratio = 0f

    /** A turned picture needs a TextureView; otherwise a SurfaceView, which is lighter for cheap boxes. */
    var turned = false

    fun attach(player: Player) {
        removeAllViews()
        picture = if (turned) TextureView(context).also { addView(it); player.setVideoTextureView(it) }
        else SurfaceView(context).also { addView(it); player.setVideoSurfaceView(it) }
    }

    fun detach(player: Player) {
        player.clearVideoSurface()
        removeAllViews()
        picture = null
    }

    fun setVideoSize(width: Float, height: Float) {
        if (width <= 0 || height <= 0) return
        ratio = width / height
        requestLayout()
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val w = MeasureSpec.getSize(widthSpec)
        val h = MeasureSpec.getSize(heightSpec)
        setMeasuredDimension(w, h)
        val (pw, ph) = fit(w, h)
        picture?.measure(MeasureSpec.makeMeasureSpec(pw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(ph, MeasureSpec.EXACTLY))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val (pw, ph) = fit(r - l, b - t)
        val x = (r - l - pw) / 2
        val y = (b - t - ph) / 2
        picture?.layout(x, y, x + pw, y + ph)
    }

    private fun fit(w: Int, h: Int): Pair<Int, Int> = when {
        ratio <= 0f || h == 0 -> w to h
        w / h.toFloat() > ratio -> (h * ratio).toInt() to h
        else -> w to (w / ratio).toInt()
    }
}

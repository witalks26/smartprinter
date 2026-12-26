package com.rokosolutions.signage.ui

import android.content.Context
import android.widget.FrameLayout

/**
 * Turns everything inside it for a TV that hangs upright. Most TV boxes cannot turn their own picture,
 * so the app does it. [degrees] is 0, 90, 180 or 270.
 */
class TurnFrame(context: Context) : FrameLayout(context) {
    var degrees = 0
        set(value) { field = value; requestLayout() }

    private val sideways get() = degrees % 180 != 0

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val w = MeasureSpec.getSize(widthSpec)
        val h = MeasureSpec.getSize(heightSpec)
        setMeasuredDimension(w, h)
        val cw = MeasureSpec.makeMeasureSpec(if (sideways) h else w, MeasureSpec.EXACTLY)
        val ch = MeasureSpec.makeMeasureSpec(if (sideways) w else h, MeasureSpec.EXACTLY)
        for (i in 0 until childCount) getChildAt(i).measure(cw, ch)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            val x = (r - l - child.measuredWidth) / 2
            val y = (b - t - child.measuredHeight) / 2
            child.layout(x, y, x + child.measuredWidth, y + child.measuredHeight)
            child.pivotX = child.measuredWidth / 2f
            child.pivotY = child.measuredHeight / 2f
            child.rotation = degrees.toFloat()
        }
    }
}

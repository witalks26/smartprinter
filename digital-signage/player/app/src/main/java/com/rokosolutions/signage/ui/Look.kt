package com.rokosolutions.signage.ui

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.util.TypedValue
import android.view.Gravity
import android.widget.TextView
import androidx.annotation.StringRes

/** The same look as the panel: ink-blue night, amber for codes and what is live, violet for the chosen button. */
object Look {
    const val INK = 0xFF14152B.toInt()
    const val RAISED = 0xFF262849.toInt()
    const val LINE = 0xFF4A4D74.toInt()
    const val WHITE = 0xFFFFFFFF.toInt()
    const val SOFT = 0xFFB9BCD6.toInt()
    const val AMBER = 0xFFFFB81C.toInt()
    const val VIOLET = 0xFF5B4AE6.toInt()
    const val RED = 0xFFFF9C93.toInt()
}

fun Context.dp(value: Int) = (value * resources.displayMetrics.density).toInt()

fun Context.box(color: Int, line: Int = 0, lineWidth: Int = 2, radius: Int = 10) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
    if (line != 0) setStroke(dp(lineWidth), line)
}

fun Context.label(text: CharSequence, size: Float, color: Int = Look.WHITE, bold: Boolean = false) = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(color)
    if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
}

fun Context.label(@StringRes text: Int, size: Float, color: Int = Look.WHITE, bold: Boolean = false) = label(getString(text), size, color, bold)

/** A button that is easy to see from the sofa when the remote is on it. */
fun Context.key(text: CharSequence, size: Float = 18f, press: () -> Unit) = label(text, size, bold = true).apply {
    gravity = Gravity.CENTER
    isFocusable = true
    isClickable = true
    background = StateListDrawable().apply {
        addState(intArrayOf(android.R.attr.state_pressed), box(Look.AMBER, Look.WHITE, 3) as Drawable)
        addState(intArrayOf(android.R.attr.state_focused), box(Look.VIOLET, Look.WHITE, 3))
        addState(intArrayOf(), box(Look.RAISED))
    }
    setOnClickListener { press() }
}

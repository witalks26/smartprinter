package com.rokosolutions.signage.ui

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import com.rokosolutions.signage.BuildConfig
import com.rokosolutions.signage.PairResult
import com.rokosolutions.signage.R

/** The first screen: six boxes for the code, and a keypad for a TV remote. The code is sent by itself when it is full. */
@SuppressLint("ViewConstructor")
class PairingView(context: Context, private val send: (String) -> Unit) : LinearLayout(context) {
    private var code = ""
    private var busy = false
    private val boxes = List(CODE_LENGTH) {
        context.label("", 30f, Look.AMBER, bold = true).apply { gravity = Gravity.CENTER }
    }
    private val message: TextView = context.label("", 17f, Look.SOFT).apply { minLines = 2 }
    private val firstKey: View

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(Look.INK)
        setPadding(context.dp(44), context.dp(26), context.dp(44), context.dp(26)) // old TVs hide the edges

        val left = LinearLayout(context).apply { orientation = VERTICAL; gravity = Gravity.CENTER_VERTICAL }
        left.addView(context.label(R.string.pair_title, 28f, bold = true))
        left.addView(context.label(R.string.pair_text, 17f, Look.SOFT).apply { setPadding(0, context.dp(6), 0, context.dp(18)) })
        val row = LinearLayout(context)
        boxes.forEachIndexed { i, box ->
            row.addView(box, LayoutParams(0, context.dp(58), 1f).apply { marginEnd = if (i < CODE_LENGTH - 1) context.dp(7) else 0 })
        }
        left.addView(row, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        left.addView(message, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = context.dp(14) })
        val device = context.getString(R.string.device, "${Build.MANUFACTURER} ${Build.MODEL}", BuildConfig.VERSION_NAME)
        left.addView(context.label("$device\n${BuildConfig.SERVER.substringAfter("://")}", 14f, Look.SOFT).apply { setPadding(0, context.dp(8), 0, 0) })
        addView(left, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f).apply { marginEnd = context.dp(36) })

        val keys = LETTERS.map { c -> context.key(c.toString(), 20f) { type(c) } }
        firstKey = keys.first()
        val pad = LinearLayout(context).apply { orientation = VERTICAL }
        fun line(views: List<Pair<View, Float>>) = LinearLayout(context).also { l ->
            views.forEach { (v, weight) -> l.addView(v, LayoutParams(0, LayoutParams.MATCH_PARENT, weight).apply { setMargins(context.dp(3), context.dp(3), context.dp(3), context.dp(3)) }) }
            pad.addView(l, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        }
        keys.chunked(7).forEach { part ->
            line(part.map { it to 1f } + if (part.size < 7) listOf(context.key(context.getString(R.string.delete), 16f) { delete() } to (7f - part.size)) else emptyList())
        }
        addView(pad, LayoutParams(0, LayoutParams.MATCH_PARENT, 1.05f))
        show()
        say(R.string.pair_hint)
    }

    fun focusFirst() { firstKey.requestFocus() }

    fun type(c: Char) {
        if (busy || code.length == CODE_LENGTH || c !in LETTERS) return
        code += c
        show()
        if (code.length == CODE_LENGTH) {
            busy = true
            say(R.string.pair_checking)
            send(code)
        } else say(R.string.pair_hint)
    }

    fun delete() {
        if (busy) return
        code = code.dropLast(1)
        show()
        say(R.string.pair_hint)
    }

    fun answer(result: PairResult) {
        busy = false
        if (result == PairResult.OK) return
        // A wrong code is typed again. After a lost connection the code is still good: delete and type its last letter.
        code = if (result == PairResult.BAD_CODE) "" else code.dropLast(1)
        show()
        say(when (result) {
            PairResult.BAD_CODE -> R.string.pair_bad_code
            PairResult.TOO_MANY -> R.string.pair_too_many
            PairResult.WRONG_DATE -> R.string.pair_wrong_date
            PairResult.SERVER_PROBLEM -> R.string.pair_server_problem
            else -> R.string.pair_no_internet
        }, Look.RED)
    }

    private fun say(text: Int, color: Int = Look.SOFT) {
        message.setText(text)
        message.setTextColor(color)
    }

    private fun show() = boxes.forEachIndexed { i, box ->
        box.text = code.getOrNull(i)?.toString() ?: ""
        box.background = context.box(Look.RAISED, if (i == code.length) Look.AMBER else Look.LINE)
    }

    companion object {
        const val CODE_LENGTH = 6
        /** The same letters as the server uses: no 0, O, 1 or I. */
        const val LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    }
}

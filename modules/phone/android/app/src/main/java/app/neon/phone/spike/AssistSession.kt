package app.neon.phone.spike

import android.app.assist.AssistContent
import android.app.assist.AssistStructure
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.service.voice.VoiceInteractionSession
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * A0 spike session: when the system invokes us (long-press / gesture), show a sheet that reports what the
 * assist API delivered: show flags, structure node/text counts, screenshot size.
 */
class AssistSession(private val ctx: Context) : VoiceInteractionSession(ctx) {
    private lateinit var info: TextView
    private var flags = 0
    private var structureSummary = "structure: not received yet"
    private var shotSummary = "screenshot: not received yet"

    override fun onCreate() {
        super.onCreate()
        SpikeLog.add(ctx, "session: onCreate")
    }

    override fun onCreateContentView(): View {
        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(48, 48, 48, 48)
            gravity = Gravity.TOP
        }
        root.addView(TextView(ctx).apply { text = "Phone Assistant (A0 spike)"; textSize = 20f })
        info = TextView(ctx).apply { textSize = 14f; setPadding(0, 24, 0, 24) }
        root.addView(info)
        root.addView(Button(ctx).apply { text = "Close"; setOnClickListener { hide() } })
        render()
        return root
    }

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        flags = showFlags
        structureSummary = "structure: not received yet"
        shotSummary = "screenshot: not received yet"
        SpikeLog.add(ctx, "session: onShow flags=0x${showFlags.toString(16)} " +
            "(withAssist=${showFlags and SHOW_WITH_ASSIST != 0}, withScreenshot=${showFlags and SHOW_WITH_SCREENSHOT != 0}) " +
            "args=${args?.keySet()?.joinToString()}")
        render()
    }

    override fun onHide() {
        SpikeLog.add(ctx, "session: onHide")
        super.onHide()
    }

    override fun onHandleAssist(state: AssistState) {
        val s: AssistStructure? = state.assistStructure
        val content: AssistContent? = state.assistContent
        var nodes = 0
        var texts = 0
        var pkg = "?"
        fun walk(n: AssistStructure.ViewNode) {
            nodes++
            if (!n.text.isNullOrEmpty()) texts++
            for (i in 0 until n.childCount) walk(n.getChildAt(i))
        }
        if (s != null) {
            pkg = s.activityComponent?.packageName ?: "?"
            for (i in 0 until s.windowNodeCount) walk(s.getWindowNodeAt(i).rootViewNode)
        }
        structureSummary = "structure: pkg=$pkg windows=${s?.windowNodeCount} nodes=$nodes withText=$texts " +
            "uri=${content?.webUri ?: content?.intent?.dataString}"
        SpikeLog.add(ctx, "session: onHandleAssist $structureSummary")
        render()
    }

    override fun onHandleScreenshot(screenshot: Bitmap?) {
        shotSummary = "screenshot: " + (screenshot?.let { "${it.width}x${it.height}" } ?: "null (not delivered)")
        SpikeLog.add(ctx, "session: onHandleScreenshot $shotSummary")
        render()
    }

    private fun render() {
        if (this::info.isInitialized) {
            info.text = "showFlags=0x${flags.toString(16)}\n$structureSummary\n$shotSummary"
        }
    }
}

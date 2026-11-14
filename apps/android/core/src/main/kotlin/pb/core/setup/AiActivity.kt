package pb.core.setup

/**
 * The home screen's "What the AI is doing now" card, from GET /app/activity (design/system.md "Home", item 3).
 * Plain words only; the clock line ("Step 04 · 1:12") is mono on screen.
 */
data class AiActivity(
    val kind: Kind,
    /** The task in the person's words (null when idle). */
    val task: String?,
    /** One plain line: the latest step, or how it ended. */
    val line: String,
    /** "Step 04 · 1:12", or null when idle. */
    val clock: String?,
) {
    enum class Kind { IDLE, WORKING, NEEDS_YOU, DONE, FAILED, STOPPED }

    val running: Boolean get() = kind == Kind.WORKING || kind == Kind.NEEDS_YOU

    companion object {
        val IDLE = AiActivity(Kind.IDLE, null, "Nothing right now", null)

        fun of(a: AppActivity?, now: Long): AiActivity {
            val r = a?.run ?: return IDLE
            val task = r.prompt?.replace(Regex("\\s+"), " ")?.trim()?.takeIf { it.isNotEmpty() } ?: "A routine"
            val last = r.last?.replace(Regex("\\s+"), " ")?.trim()?.takeIf { it.isNotEmpty() }
            val clock = "Step ${step(r.step)} · ${elapsed((r.endedAt ?: now) - r.startedAt)}"
            return when (r.status) {
                "queued" -> AiActivity(Kind.WORKING, task, "Starting…", null)
                "running" -> AiActivity(Kind.WORKING, task, last ?: "Working…", clock)
                "waiting_approval" -> AiActivity(Kind.NEEDS_YOU, task, "Waiting for you to approve on the computer", clock)
                "succeeded" -> AiActivity(Kind.DONE, task, "Done: ${last ?: "finished"}", clock)
                "failed" -> AiActivity(Kind.FAILED, task, "Stopped: ${last ?: "the task didn't finish"}", clock)
                "cancelled" -> AiActivity(Kind.STOPPED, task, "Stopped", clock)
                else -> AiActivity(Kind.WORKING, task, last ?: "Working…", clock)
            }
        }

        /** Two digits at least: "04", "12", "123". */
        fun step(n: Int): String = n.coerceAtLeast(0).toString().padStart(2, '0')

        /** "0:05", "1:12", "1:02:09". Negative (clock skew) shows as 0:00. */
        fun elapsed(ms: Long): String {
            val s = (ms.coerceAtLeast(0) / 1000)
            val h = s / 3600
            val m = (s % 3600) / 60
            val sec = s % 60
            return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
        }
    }
}

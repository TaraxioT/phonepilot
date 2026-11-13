package pb.core

/** One launcher entry: its label as the launcher shows it, and its package. */
data class LaunchApp(val label: String, val pkg: String)

sealed interface AppMatchResult {
    data class Found(val app: LaunchApp) : AppMatchResult
    /** Several apps match equally well; at most [AppMatch.MAX_CANDIDATES], shortest label first. */
    data class Ambiguous(val candidates: List<LaunchApp>) : AppMatchResult
    data object NotFound : AppMatchResult
}

/**
 * Resolves a launch_req name against the launcher's apps.
 *
 * 1. `name` equals a launchable app's package name → that app.
 * 2. Otherwise by label, case-insensitive with whitespace collapsed, best tier wins: exact → prefix → contains at a
 *    word start → contains anywhere. One app in the best tier → it; several → ambiguous; none → not found.
 *
 * An app with several launcher entries (one package, several labels) counts once, by its best-matching label.
 */
object AppMatch {
    const val MAX_CANDIDATES = 8

    private val spaces = Regex("[\\s\\u00A0\\u2007\\u202F]+")
    private val invisible = Regex("[\\u200B-\\u200D\\u2060\\uFEFF]")

    fun clean(s: String): String = s.replace(invisible, "").replace(spaces, " ").trim()

    fun match(name: String, apps: List<LaunchApp>): AppMatchResult {
        val q = clean(name)
        if (q.isEmpty()) return AppMatchResult.NotFound
        apps.firstOrNull { it.pkg == q }?.let { return AppMatchResult.Found(it) }

        // Best (lowest) tier per package.
        val best = HashMap<String, Pair<Int, LaunchApp>>()
        for (app in apps) {
            val tier = tier(clean(app.label), q) ?: continue
            val cur = best[app.pkg]
            if (cur == null || tier < cur.first) best[app.pkg] = tier to app
        }
        val top = best.values.minOfOrNull { it.first } ?: return AppMatchResult.NotFound
        val hits = best.values.filter { it.first == top }.map { it.second }
            .sortedWith(compareBy({ it.label.length }, { it.label.lowercase() }, { it.pkg }))
        return if (hits.size == 1) AppMatchResult.Found(hits[0]) else AppMatchResult.Ambiguous(hits.take(MAX_CANDIDATES))
    }

    /** 0 exact · 1 prefix · 2 word-start contains · 3 contains · null no match. */
    private fun tier(label: String, q: String): Int? {
        if (label.isEmpty()) return null
        if (label.equals(q, ignoreCase = true)) return 0
        if (label.startsWith(q, ignoreCase = true)) return 1
        var i = label.indexOf(q, ignoreCase = true)
        if (i < 0) return null
        while (i >= 0) {
            if (!label[i - 1].isLetterOrDigit()) return 2
            i = label.indexOf(q, i + 1, ignoreCase = true)
        }
        return 3
    }
}

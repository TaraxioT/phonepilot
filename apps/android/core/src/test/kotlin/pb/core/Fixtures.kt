package pb.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

object Fixtures {
    fun text(name: String): String =
        requireNotNull(javaClass.getResource("/fixtures/$name")) { "missing fixture $name (copyFixtures)" }.readText()

    fun json(name: String): JsonElement = Json.parseToJsonElement(text(name))

    /** zod treats an absent optional and an explicit null alike for `.nullable().optional()`; compare without nulls. */
    fun dropNulls(e: JsonElement): JsonElement = when (e) {
        is JsonObject -> JsonObject(e.filterValues { it !is JsonNull }.mapValues { dropNulls(it.value) })
        is JsonArray -> JsonArray(e.map(::dropNulls))
        else -> e
    }
}

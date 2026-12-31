package com.jarvis.homeserver.data

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * Cache local des réponses déjà vérifiées par le serveur.
 *
 * But : quand le téléphone est hors ligne et qu'aucune IA embarquée ne peut
 * répondre, restituer une réponse réellement produite plutôt qu'une invention.
 * Aucune réponse n'est inventée ici : seules les réponses reçues du serveur
 * sont stockées. Les secrets et les ordres de mot de passe sont exclus.
 */
object ResponseCache {

    private const val PREFS = "jarvis_response_cache"
    private const val KEY = "entries"
    private const val MAX_ENTRIES = 50
    private const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000
    private const val MAX_REPLY_CHARS = 2000

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Exclut les secrets et les données non réutilisables du cache. */
    private fun isCacheable(command: String): Boolean {
        val c = command.trim().lowercase()
        if (c.isBlank()) return false
        if (c.startsWith("mot de passe") || c.contains("mot de passe email")) return false
        if (c.contains("génère un mot de passe") || c.contains("genere un mot de passe")) return false
        if (c.contains("hash ") || c.contains("encode ")) return false
        if (c.length > 200) return false
        return true
    }

    private fun normalize(command: String): String =
        command.trim().lowercase().replace(Regex("\\s+"), " ")

    fun remember(context: Context, command: String, reply: String, action: String, modelUsed: String) {
        if (!isCacheable(command) || reply.isBlank()) return
        val key = normalize(command)
        val now = System.currentTimeMillis()
        try {
            val all = loadRaw(context)
            val filtered = JSONArray()
            // On garde les entrées récentes et on remplace la même commande.
            for (i in 0 until all.length()) {
                val item = all.optJSONObject(i) ?: continue
                if (item.optString("key") == key) continue
                if (now - item.optLong("at", 0L) > MAX_AGE_MS) continue
                if (filtered.length() < MAX_ENTRIES - 1) filtered.put(item)
            }
            filtered.put(JSONObject().apply {
                put("key", key)
                put("command", command.take(200))
                put("reply", reply.take(MAX_REPLY_CHARS))
                put("action", action.take(80))
                put("model", modelUsed.take(80))
                put("at", now)
            })
            prefs(context).edit().putString(KEY, filtered.toString()).apply()
        } catch (_: Exception) {
            // Cache best-effort : une panne du cache ne doit jamais casser la réponse.
        }
    }

    fun find(context: Context, command: String): CachedReply? {
        if (!isCacheable(command)) return null
        val key = normalize(command)
        val now = System.currentTimeMillis()
        return try {
            val all = loadRaw(context)
            for (i in 0 until all.length()) {
                val item = all.optJSONObject(i) ?: continue
                if (item.optString("key") != key) continue
                val at = item.optLong("at", 0L)
                if (now - at > MAX_AGE_MS) return null
                return CachedReply(
                    reply = item.optString("reply"),
                    action = item.optString("action"),
                    modelUsed = item.optString("model"),
                    at = at,
                )
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun loadRaw(context: Context): JSONArray =
        try {
            val text = prefs(context).getString(KEY, null)
            if (text.isNullOrBlank()) JSONArray() else JSONArray(text)
        } catch (_: Exception) {
            JSONArray()
        }

    data class CachedReply(
        val reply: String,
        val action: String,
        val modelUsed: String,
        val at: Long,
    )
}

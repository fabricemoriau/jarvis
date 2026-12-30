package com.jarvis.homeserver.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Ordre saisi hors-ligne, conservé sur disque jusqu'à son rejeu réel. */
data class QueuedOrder(
    val id: String,
    val text: String,
    val createdAt: Long,
    val claimedAt: Long = 0L,
)

/**
 * File d'attente persistante des ordres JARVIS.
 *
 * Règles :
 * - un ordre n'est jamais rejoué deux fois : `claim` le réserve avant l'envoi ;
 * - un échec de transport le libère (`unclaim`) pour une nouvelle tentative ;
 * - un refus HTTP définitif le retire (`release`) ;
 * - la file et les résultats sont bornés pour ne pas grossir sans fin.
 */
object OfflineQueue {

    private const val PREFS = "jarvis_offline_queue"
    private const val KEY_ORDERS = "orders"
    private const val KEY_RESULTS = "results"

    private const val MAX_ORDERS = 50
    private const val MAX_RESULTS = 20
    private const val MAX_CLAIM_BATCH = 5
    private const val CLAIM_TIMEOUT_MS = 2 * 60 * 1000L

    private val lock = Any()

    fun load(context: Context): List<QueuedOrder> = synchronized(lock) {
        readOrders(context)
    }

    /** Ajoute un ordre, sans doublon exact avec un ordre encore en attente. */
    fun add(context: Context, text: String): List<QueuedOrder> = synchronized(lock) {
        val clean = text.trim()
        if (clean.isEmpty()) return@synchronized readOrders(context)

        val orders = readOrders(context).toMutableList()
        if (orders.any { it.text == clean }) return@synchronized orders

        orders += QueuedOrder(
            id = UUID.randomUUID().toString(),
            text = clean.take(2_000),
            createdAt = System.currentTimeMillis(),
        )
        val bounded = orders.takeLast(MAX_ORDERS)
        writeOrders(context, bounded)
        bounded
    }

    /** Ordres libres, du plus ancien au plus récent. Une réservation trop vieille
     *  (application tuée pendant l'envoi) redevient disponible. */
    fun claimPending(context: Context): List<QueuedOrder> = synchronized(lock) {
        val staleBefore = System.currentTimeMillis() - CLAIM_TIMEOUT_MS
        readOrders(context)
            .filter { it.claimedAt == 0L || it.claimedAt < staleBefore }
            .sortedBy { it.createdAt }
            .take(MAX_CLAIM_BATCH)
    }

    /** Réserve atomiquement un ordre. `false` s'il est déjà réservé ou absent. */
    fun claim(context: Context, id: String): Boolean = synchronized(lock) {
        val orders = readOrders(context).toMutableList()
        val index = orders.indexOfFirst { it.id == id }
        if (index < 0) return@synchronized false
        val current = orders[index].claimedAt
        if (current != 0L && current >= System.currentTimeMillis() - CLAIM_TIMEOUT_MS) {
            return@synchronized false
        }
        orders[index] = orders[index].copy(claimedAt = System.currentTimeMillis())
        writeOrders(context, orders)
        true
    }

    /** Retire définitivement un ordre traité ou refusé. */
    fun release(context: Context, id: String): Unit = synchronized(lock) {
        val orders = readOrders(context).filterNot { it.id == id }
        writeOrders(context, orders)
    }

    /** Libère une réservation après une panne de transport. */
    fun unclaim(context: Context, id: String): Unit = synchronized(lock) {
        val orders = readOrders(context).map { order ->
            if (order.id == id) order.copy(claimedAt = 0L) else order
        }
        writeOrders(context, orders)
    }

    /** Conserve la réponse d'un rejeu pour l'afficher à la prochaine ouverture. */
    fun appendResult(context: Context, text: String): Unit = synchronized(lock) {
        val clean = text.trim()
        if (clean.isEmpty()) return@synchronized
        val results = readResults(context).toMutableList()
        results += clean.take(4_000)
        writeResults(context, results.takeLast(MAX_RESULTS))
    }

    fun loadResults(context: Context): List<String> = synchronized(lock) {
        readResults(context)
    }

    fun clearResults(context: Context): Unit = synchronized(lock) {
        prefs(context).edit().remove(KEY_RESULTS).apply()
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun readOrders(context: Context): List<QueuedOrder> {
        val raw = prefs(context).getString(KEY_ORDERS, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            buildList {
                for (index in 0 until array.length()) {
                    val item = array.optJSONObject(index) ?: continue
                    val id = item.optString("id")
                    val text = item.optString("text")
                    if (id.isBlank() || text.isBlank()) continue
                    add(
                        QueuedOrder(
                            id = id,
                            text = text,
                            createdAt = item.optLong("createdAt", 0L),
                            claimedAt = item.optLong("claimedAt", 0L),
                        )
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeOrders(context: Context, orders: List<QueuedOrder>) {
        val array = JSONArray()
        orders.forEach { order ->
            array.put(
                JSONObject()
                    .put("id", order.id)
                    .put("text", order.text)
                    .put("createdAt", order.createdAt)
                    .put("claimedAt", order.claimedAt)
            )
        }
        prefs(context).edit().putString(KEY_ORDERS, array.toString()).apply()
    }

    private fun readResults(context: Context): List<String> {
        val raw = prefs(context).getString(KEY_RESULTS, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            buildList {
                for (index in 0 until array.length()) {
                    val value = array.optString(index).trim()
                    if (value.isNotEmpty()) add(value)
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeResults(context: Context, results: List<String>) {
        val array = JSONArray()
        results.forEach { array.put(it) }
        prefs(context).edit().putString(KEY_RESULTS, array.toString()).apply()
    }
}

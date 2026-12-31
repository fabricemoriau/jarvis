package com.jarvis.homeserver

import android.content.Context
import android.os.BatteryManager
import android.provider.Settings
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Exécution locale quand le serveur est injoignable.
 * Ne prétend jamais qu'une action serveur a été faite : met en file quand nécessaire.
 */
object OfflineOrderEngine {

    data class Result(val reply: String, val queued: Boolean = false, val handled: Boolean = true)

    private fun evalSimpleMath(expr: String): Double? {
        if (!Regex("^[0-9+\\-*/().]+$").matches(expr)) return null
        return try {
            object {
                var i = 0
                fun peek() = expr.getOrNull(i)
                fun eat(c: Char) = if (peek() == c) { i++; true } else false
                fun parse(): Double {
                    val v = parseExpr()
                    if (i < expr.length) throw RuntimeException("x")
                    return v
                }
                fun parseExpr(): Double {
                    var v = parseTerm()
                    while (true) v = when { eat('+') -> v + parseTerm(); eat('-') -> v - parseTerm(); else -> return v }
                }
                fun parseTerm(): Double {
                    var v = parseFactor()
                    while (true) v = when { eat('*') -> v * parseFactor(); eat('/') -> v / parseFactor(); else -> return v }
                }
                fun parseFactor(): Double {
                    if (eat('+')) return parseFactor()
                    if (eat('-')) return -parseFactor()
                    if (eat('(')) { val v = parseExpr(); if (!eat(')')) throw RuntimeException(")"); return v }
                    val start = i
                    while (peek()?.isDigit() == true || peek() == '.') i++
                    if (start == i) throw RuntimeException("n")
                    return expr.substring(start, i).toDouble()
                }
            }.parse().takeIf { it.isFinite() }
        } catch (_: Exception) { null }
    }

    fun handle(context: Context, raw: String): Result {
        val t = raw.trim()
        val n = t.lowercase(Locale.FRENCH)

        // D'abord cerveau local (mémoire / fonctions / notes / compréhension)
        LocalBrain.handle(context, t)?.let { br ->
            return Result(br.reply, queued = false, handled = true)
        }

        // Questions simples locales
        if (Regex("\\b(quelle heure|il est quelle heure|heure est il|donne l'heure|donne moi l'heure)\\b").containsMatchIn(n)) {
            val h = SimpleDateFormat("HH:mm", Locale.FRANCE).format(Date())
            return Result("Il est $h, Monsieur.")
        }
        if (Regex("\\b(quel jour|quelle date|on est quel jour|date d'aujourd'hui|on est le combien)\\b").containsMatchIn(n)) {
            val d = SimpleDateFormat("EEEE d MMMM yyyy", Locale.FRENCH).format(Date())
            return Result("Nous sommes le $d, Monsieur.")
        }
        if (Regex("\\b(batterie|niveau de batterie|il reste combien de batterie)\\b").containsMatchIn(n)) {
            val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
            return Result(if (level >= 0) "Batterie : $level %." else "Niveau de batterie indisponible.")
        }

        // Calcul simple local (ex: "calcule 12*45", "combien fait 10+5")
        Regex("(?i)(?:calcule?|combien fait|calcule moi|calcule-moi)\\s+([0-9+\\-*/().,%\\s]+)").find(t)?.let {
            val expr = it.groupValues[1].replace(',', '.').replace(" ", "")
            val value = evalSimpleMath(expr)
            if (value != null) {
                val clean = if (value % 1.0 == 0.0) value.toLong().toString() else String.format(Locale.US, "%.6f", value).trimEnd('0').trimEnd('.')
                return Result("R?sultat : $clean.")
            }
        }
        if (Regex("\\b(statut hors ligne|etat hors ligne|mode local)\\b").containsMatchIn(n)) {
            return LocalBrain.handle(context, "statut hors ligne")?.let { Result(it.reply) }
                ?: Result("Mode local actif.")
        }

                // Intentions Android d?j? g?r?es ailleurs mais utile en fallback texte
        if (n.startsWith("ouvre ") || n.startsWith("lance ") || n.startsWith("allume ") || n.startsWith("eteins ") || n.startsWith("?teins ") || n.startsWith("minuteur") || n.startsWith("chronometre") || n.startsWith("chronom?tre")) {
            return Result("Ordre local reconnu mais non ex?cut? ici. R?essayez ; je peux l'ex?cuter directement sur le t?l?phone.", queued = false)
        }
        // Rappel/alarme : si ?a ressemble ? un rappel ? planifier, laisser le moteur Android/serveur.
        if (n.startsWith("rappelle") || n.startsWith("rappel") || n.startsWith("reveil") || n.startsWith("r?veil") || n.startsWith("alarme")) {
            return Result("Ordre de rappel/alarme reconnu. Sans serveur, je ne peux pas le planifier c?t? cloud ; dites l'heure pr?cise pour un rappel/r?veil local Android.", queued = false)
        }

        // Ordres dépendants du serveur : file d'attente honnête
        val serverKeywords = listOf("serveur", "photo", "photos", "video", "videos", "album", "fichier", "document", "coffre", "mail", "email", "agenda", "rappel", "routine", "bot", "imprime", "imprimante", "sauvegarde", "sync", "docker", "pc", "windows", "recherche web", "cherche sur", "actualite")
        if (serverKeywords.any { n.contains(it) }) {
            val size = com.jarvis.homeserver.data.OfflineQueue.load(context).size
            return Result("Serveur injoignable : ordre conservé en file ($size en attente) pour exécution réelle à la reconnexion. Rien n'a été inventé ni exécuté côté serveur.", queued = true)
        }

        // Par défaut : mémorisation proposée / file
        val size = com.jarvis.homeserver.data.OfflineQueue.load(context).size
        return Result("Je suis hors ligne. Je n'ai pas de réponse vérifiée. L'ordre est conservé en file ($size en attente). Dites « souviens-toi que ... » pour mémoriser localement, ou « quand je dis ... fais ... » pour programmer une fonction.", queued = true)
    }
}

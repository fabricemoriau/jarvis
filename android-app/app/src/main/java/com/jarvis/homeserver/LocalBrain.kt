package com.jarvis.homeserver

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.StatFs
import android.os.SystemClock
import com.jarvis.homeserver.data.OfflineQueue
import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlin.random.Random

/**
 * Cerveau local : mémoire, notes et fonctions programmables, utilisables sans serveur.
 * Aucun secret n'est stocké (mots de passe/codes/PIN/tokens refusés).
 */
object LocalBrain {

    private const val PREFS = "jarvis_local_brain"
    private const val KEY_MEMORY = "memory"
    private const val KEY_MACROS = "macros"
    private const val KEY_NOTES = "notes"
    private const val KEY_QA = "qa"
    private const val KEY_AUDIT = "audit"
    private const val KEY_LAST = "last_reply"
    private const val KEY_PENDING = "pending_confirm"
    private const val MAX_ITEMS = 120
    private const val MAX_AUDIT = 60

    private const val AIDE_HORS_LIGNE = "Hors ligne, je peux : mémoriser/corriger/rappeler/oublier (même « oublie la couleur de … »), apprendre des réponses (« quand je demande X, réponds Y »), programmer des fonctions (« quand je dis X fais A puis dis B »), gérer et rechercher des notes locales, briefing local, heure/date/batterie/espace libre/réseau/uptime, calcul en chiffres ou en mots, pourcentages et maths naturelles, conversions d'unités, IMC, dé/pile ou face/nombre aléatoire/choix, jour d'une date, mémoire par attribut, dernières actions, ouvrir une app, lampe/volume/réveil/minuteur, préparer SMS/itinéraire/appel, et mettre en file les ordres serveur pour exécution réelle à la reconnexion."
    private const val AIDE_PROGRAMMER = "Exemples : « quand je dis briefing fais donne l'heure puis dis Bonjour Monsieur » ; « quand je dis salue * fais dis Bonjour * » (fonction avec paramètre) ; « quand je demande quelle est notre adresse, réponds 12 rue des Lilas ». Ensuite dites juste le nom ou la question."

    data class Macro(val id: String, val trigger: String, val actions: List<String>, val createdAt: Long)

    data class BrainResult(
        val reply: String,
        val handled: Boolean = true,
        val actions: List<String> = emptyList(), // commandes à exécuter par le moteur existant
        val speak: String = reply,
    )

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Normalise : lowercase + suppression diacritiques + suppression caractères spéciaux. */
    private fun norm(input: String): String {
        val lower = input.lowercase(Locale.FRENCH).replace('’', '\'').replace('œ', 'o').replace('æ', 'a')
        val decomp = Normalizer.normalize(lower, Normalizer.Form.NFD)
        return decomp.replace(Regex("\\p{Mn}+"), "")
            .replace(Regex("[^a-z0-9' ]+"), " ")
            .replace(Regex("\\s+"), " ").trim()
    }

    /** Normalisation douce pour conversions, IMC, pourcentages (garde points, % et tirets). */
    private fun softNorm(input: String): String {
        val lower = input.lowercase(Locale.FRENCH)
            .replace('’', '\'')
            .replace("œ", "oe")
            .replace("æ", "ae")
        val decomp = Normalizer.normalize(lower, Normalizer.Form.NFD)
        return decomp.replace(Regex("\\p{Mn}+"), "")
            .replace(',', '.')
            .replace(Regex("[^a-z0-9 .%'-]+"), " ")
            .replace(Regex("\\s+"), " ").trim()
    }

    private fun clean(input: String): String = input.trim().trim('.', '!', '?', ' ', '"', '\'')

    /** Charge un JSONArray depuis les préférences ; renvoie vide en cas d'erreur. */
    private fun loadArray(context: Context, key: String): JSONArray =
        try { JSONArray(prefs(context).getString(key, "[]") ?: "[]") } catch (_: Exception) { JSONArray() }

    /** Sauvegarde un JSONArray borné dans les préférences. */
    private fun saveArray(context: Context, key: String, arr: JSONArray) {
        val bounded = JSONArray()
        val start = (arr.length() - MAX_ITEMS).coerceAtLeast(0)
        for (i in start until arr.length()) bounded.put(arr.opt(i))
        prefs(context).edit().putString(key, bounded.toString()).apply()
    }

    /** Renvoie true si le texte contient un mot de passe/code/secret. */
    private fun isSecretLike(text: String): Boolean {
        val t = norm(text)
        return listOf(
            "mot de passe", "mdp", "password", "passphrase", "code pin", " pin ", "code secret",
            "code wifi", "code portail", "code bancaire", "iban", "cvv", "carte bancaire", "token",
            "cle api", "api key", "cle privee", "secret"
        ).any { t.contains(norm(it)) }
    }

    /** Rédaction des secrets dans tout texte renvoyé ou journalisé (en plus du refus v629). */
    private fun redactSecrets(text: String): String {
        var out = Regex("(?i)\\b(password|passwd|pwd|token|secret|api[_-]?key|apikey)\\s*[:=]\\s*\\S+")
            .replace(text) { m -> m.groupValues[1] + "=[masqué]" }
        out = Regex("\\bsk-[A-Za-z0-9_-]{8,}\\b").replace(out, "[masqué]")
        out = Regex("\\bAIza[0-9A-Za-z_-]{10,}\\b").replace(out, "[masqué]")
        out = Regex("(?<!\\d)\\d{9,}(?!\\d)").replace(out, "[masqué]")
        return out
    }

    /** Score de correspondance 0..100 entre une demande et un souvenir. */
    private fun matchScore(query: String, target: String): Int {
        val q = norm(query)
        val c = norm(target)
        if (q.isBlank()) return 100
        if (c == q || c.contains(q)) return 100
        val kw = keywords(query)
        if (kw.isEmpty()) return 0
        return (100 * kw.count { c.contains(it) }) / kw.size
    }

    private fun keywords(text: String): List<String> =
        norm(text).split(" ").filter { it.length > 2 && it !in STOPWORDS }

    private val STOPWORDS = setOf(
        "le", "la", "les", "de", "des", "du", "un", "une", "et", "ou", "est", "sont", "ete",
        "mon", "ma", "mes", "ton", "ta", "tes", "son", "sa", "ses", "que", "qui", "quoi",
        "pour", "sur", "dans", "avec", "ce", "cette", "ces", "il", "elle", "on", "je", "tu",
        "nous", "vous", "au", "aux", "en", "par", "plus", "moins"
    )

    /** Journal local borné : trace des modifications, sans jamais conserver de secret. */
    private fun appendAudit(context: Context, op: String, detail: String) {
        val safe = if (isSecretLike(detail)) "[masqué]" else redactSecrets(detail).take(120)
        val arr = loadArray(context, KEY_AUDIT)
        arr.put(JSONObject().apply {
            put("at", System.currentTimeMillis())
            put("op", op)
            put("detail", safe)
        })
        val bounded = JSONArray()
        val start = (arr.length() - MAX_AUDIT).coerceAtLeast(0)
        for (i in start until arr.length()) bounded.put(arr.opt(i))
        prefs(context).edit().putString(KEY_AUDIT, bounded.toString()).apply()
    }

    /** Mémorise la dernière réponse locale pour « répète » / « dernière interaction ». */
    private fun setLastReply(context: Context, speak: String) {
        val value = if (isSecretLike(speak)) "Réponse masquée." else redactSecrets(speak).take(400)
        prefs(context).edit().putString(KEY_LAST, value).apply()
    }

    private fun lastReply(context: Context): String =
        prefs(context).getString(KEY_LAST, "").orEmpty()

    /** Porte de confirmation pour les effacements massifs (rien d'irréversible sans accord). */
    private fun confirmationGate(context: Context, scope: String, label: String): BrainResult? {
        val now = System.currentTimeMillis()
        val p = prefs(context).getString(KEY_PENDING, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        if (p != null && p.optString("scope") == scope && p.optLong("expiresAt") > now) {
            prefs(context).edit().remove(KEY_PENDING).apply()
            return null
        }
        prefs(context).edit().putString(KEY_PENDING, JSONObject().apply {
            put("scope", scope)
            put("expiresAt", now + 60_000L)
        }.toString()).apply()
        return BrainResult("Confirmation requise, Monsieur : « $label ». Dites « confirme » pour exécuter ou « annule » pour abandonner.")
    }

    /** Détecte un changement d'avis sur un même sujet et un même attribut (couleur, état, nombre, taille). */
    private fun factSignature(fact: String): Pair<String, String>? {
        val n = norm(fact)
        val m = Regex("^(.+?)\\s+(?:est|sont|c'est|se trouve|se trouvent)\\s+(.+)\$").find(n) ?: return null
        val subject = m.groupValues[1].trim()
        val value = m.groupValues[2].trim()
        if (subject.length < 3 || value.length < 2) return null
        val category = when {
            Regex("\\b(bleu|bleue|rouge|vert|verte|jaune|noir|noire|blanc|blanche|gris|grise|orange|violet|violette|marron|brun|brune|rose|dore|doree|argente|argentee)").containsMatchIn(value) -> "couleur"
            Regex("\\b(oui|non|vrai|faux|ouvert|ouverte|ferme|fermee|allume|allumee|eteint|eteinte|actif|active|inactif|inactive)\\b").containsMatchIn(value) -> "etat"
            Regex("[0-9]").containsMatchIn(value) -> "nombre"
            Regex("\\b(grand|grande|petit|petite|moyen|moyenne|gros|grosse|long|longue|court|courte)\\b").containsMatchIn(value) -> "taille"
            else -> return null
        }
        return "$subject|$category" to value
    }

    /** Refuse les actions destructives ou à effet externe dans une fonction programmable. */
    private fun isRiskyMacroAction(action: String): Boolean {
        val t = norm(action)
        return Regex("\\b(supprime|efface|oublie|envoie|envoyer|paye|payer|vire|virer|transfert|achete|acheter|publie|publier|detruis|detuis|formate|redemarre|eteins le serveur)\\b").containsMatchIn(t)
    }

    /** Nombres écrits en français (« quatre vingt dix », « soixante un », …). */
    private fun parseFrenchNumber(tokens: List<String>, start: Int): Pair<Int, Int>? {
        val three = mapOf(
            "quatre vingt dix" to 90, "quatre vingt neuf" to 89, "quatre vingt huit" to 88,
            "quatre vingt sept" to 87, "quatre vingt six" to 86, "quatre vingt cinq" to 85,
            "quatre vingt quatre" to 84, "quatre vingt trois" to 83, "quatre vingt deux" to 82,
            "quatre vingt un" to 81, "soixante dix" to 70, "soixante neuf" to 69,
            "soixante huit" to 68, "soixante sept" to 67, "soixante six" to 66,
            "soixante cinq" to 65, "soixante quatre" to 64, "soixante trois" to 63,
            "soixante deux" to 62, "soixante un" to 61, "dix sept" to 17,
            "dix huit" to 18, "dix neuf" to 19
        )
        val two = mapOf(
            "quatre vingt" to 80, "dix" to 10, "onze" to 11, "douze" to 12,
            "treize" to 13, "quatorze" to 14, "quinze" to 15, "seize" to 16,
            "vingt" to 20, "trente" to 30, "quarante" to 40, "cinquante" to 50, "soixante" to 60
        )
        val one = mapOf(
            "zero" to 0, "un" to 1, "une" to 1, "deux" to 2, "trois" to 3,
            "quatre" to 4, "cinq" to 5, "six" to 6, "sept" to 7, "huit" to 8, "neuf" to 9
        )
        var total = 0
        var current = 0
        var idx = start
        while (idx < tokens.size) {
            val w = tokens[idx]
            if (w == "mille") {
                total = (if (total == 0) 1 else total) * 1000
                current = 0
                idx++
                continue
            }
            if (w == "cent" || w == "cents") {
                current = (if (current == 0) 1 else current) * 100
                idx++
                continue
            }
            val slice3 = tokens.subList(idx, minOf(idx + 3, tokens.size)).joinToString(" ")
            val slice2 = tokens.subList(idx, minOf(idx + 2, tokens.size)).joinToString(" ")
            val found = three[slice3]?.let { it to 3 }
                ?: two[slice2]?.let { it to 2 }
                ?: one[w]?.let { it to 1 }
                ?: two[w]?.let { it to 1 }
                ?: break
            current += found.first
            idx += found.second
        }
        if (idx == start) return null
        return (total + current) to idx
    }

    /** Convertit une phrase française (ou mixte chiffres/mots) en expression mathématique. */
    private fun wordsToExpression(input: String): String? {
        var s = norm(input.replace('-', ' '))
        s = s.replace(Regex("\\b(?:multiplie par|multiplies par|fois)\\b"), " * ")
            .replace(Regex("\\b(?:divise par|divises par|division par)\\b"), " / ")
            .replace(Regex("\\bplus\\b"), " + ")
            .replace(Regex("\\bmoins\\b"), " - ")
        val tokens = s.split(" ").filter { it.isNotBlank() && it != "et" }
        val out = StringBuilder()
        var i = 0
        while (i < tokens.size) {
            val parsed = parseFrenchNumber(tokens, i)
            if (parsed != null) {
                if (out.isNotEmpty()) out.append(' ')
                out.append(parsed.first)
                i = parsed.second
            } else {
                val tok = tokens[i]
                val isNumber = Regex("^[0-9]+(?:\\.[0-9]+)?\$").matches(tok)
                if (!isNumber && !Regex("^[+*/-]\$").matches(tok)) return null
                if (out.isNotEmpty()) out.append(' ')
                out.append(tok)
                i++
            }
        }
        return out.toString().takeIf { Regex("[0-9]").containsMatchIn(it) }
    }

    /** Détecte le statut réseau. */
    private fun networkStatus(context: Context): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        return when {
            caps == null -> "aucune connexion active"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi actif"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "réseau mobile actif"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "réseau filaire actif"
            else -> "connexion active"
        }
    }

    /** Évalue une expression mathématique simple (sans eval de code). */
    private class ExpressionParser(private val source: String) {
        private var index = 0
        fun parse(): Double {
            val value = expression()
            skipSpaces()
            if (index != source.length) error("reste")
            return value
        }
        private fun expression(): Double {
            var value = term()
            while (true) {
                skipSpaces()
                when (peek()) {
                    '+' -> { index++; value += term() }
                    '-' -> { index++; value -= term() }
                    else -> return value
                }
            }
        }
        private fun term(): Double {
            var value = factor()
            while (true) {
                skipSpaces()
                when (peek()) {
                    '*' -> { index++; value *= factor() }
                    '/' -> { index++; value /= factor() }
                    else -> return value
                }
            }
        }
        private fun factor(): Double {
            return when (peek()) {
                '(' -> { index++; val v = expression(); if (!eat(')')) throw RuntimeException(")"); v }
                '+' -> { index++; parseFactor() }
                '-' -> { index++; -parseFactor() }
                else -> parseFactor()
            }
        }
        private fun parseFactor(): Double {
            var v = 0.0
            if (peek().isDigit()) {
                val start = index
                while (index < source.length && source[index].isDigit()) index++
                v = source.substring(start, index).toDouble()
            }
            if (peek() == '.') {
                index++
                val start = index
                while (index < source.length && source[index].isDigit()) index++
                val frac = if (start < index) source.substring(start, index).toDouble() else 0.0
                v += frac / Math.pow(10.0, (index - start).toDouble())
            }
            return v
        }
        private fun peek(): Char = source.getOrElse(index) { '\u0000' }
        private fun skipSpaces() {
            while (index < source.length && source[index].isWhitespace()) index++
        }
        private fun eat(c: Char): Boolean {
            if (index < source.length && source[index] == c) { index++; return true }
            return false
        }
    }

    private fun evalSimpleMath(expr: String): Double? {
        if (!Regex("^[0-9+\\-*/().]+\$").matches(expr)) return null
        return try {
            ExpressionParser(expr).parse().takeIf { it.isFinite() && !it.isNaN() }
        } catch (_: Exception) { null }
    }

    /** Entrée publique : traite la demande et mémorise la dernière réponse locale (sauf confirmation en attente). */
    fun handle(context: Context, raw: String): BrainResult? {
        val result = handleInner(context, raw) ?: return null
        if (!result.speak.startsWith("Confirmation requise")) setLastReply(context, result.speak)
        return result
    }

    /** Compatibilité : même comportement que [handle]. */
    fun handlePublic(context: Context, raw: String): BrainResult? = handle(context, raw)

    private fun handleInner(context: Context, raw: String): BrainResult? {
        val t = raw.trim()
        val n = norm(t)

        handleConfirmation(context, n)?.let { return it }

        // Espace libre
        if (n == "espace libre" || n == "espace disque" || n == "place restante" || n == "combien de place" || n == "stockage libre") {
            val mo = StatFs(context.filesDir.absolutePath).availableBytes / 1048576L
            return BrainResult(
                if (mo > 1024L) String.format(Locale.FRENCH, "Espace libre sur le téléphone : %.1f Go.", mo / 1024.0)
                else "Espace libre sur le téléphone : $mo Mo."
            )
        }

        // Temps de fonctionnement
        if (n == "temps de fonctionnement" || n == "depuis combien de temps" || n == "uptime") {
            val s = SystemClock.elapsedRealtime() / 1000L
            val h = s / 3600L
            val m = (s % 3600L) / 60L
            return BrainResult("Téléphone allumé depuis $h h $m min.")
        }

        // Réseau
        if (n == "as tu du reseau" || n == "etat reseau" || n == "en ligne" || n == "etat du reseau" || n == "connexion" || n == "hors ligne") {
            return BrainResult("Réseau local : ${networkStatus(context)}.")
        }

        // Briefing local
        if (n == "etat complet local" || n == "brief local" || n == "briefing local") {
            return briefingLocal(context)
        }

        // Dernière réponse
        if (n == "redis la derniere reponse" || n == "repetitions" || n == "dis la derniere reponse" || n == "repete") {
            val last = lastReply(context)
            return BrainResult(if (last.isBlank()) "Aucune réponse locale précédente." else last)
        }

        // Audit local
        if (n == "historique local" || n == "audit local" || n == "journal local") {
            return auditText(context)
        }

        // Confidentialité
        if (n == "confidentialite locale" || n == "ou sont mes donnees" || n == "ou vont mes donnees") {
            return BrainResult("Mémoire, notes, fonctions et réponses restent sur ce téléphone. Aucun secret n'est stocké ni envoyé ; le serveur n'est contacté que sur ordre explicite.")
        }

        // Heure
        if (n == "donne l heure" || n == "quelle heure" || n == "il est quelle heure" || n == "heure est il" || n == "donne moi l heure") {
            return BrainResult("Il est ${SimpleDateFormat("HH:mm", Locale.FRANCE).format(Date())}, Monsieur.")
        }

        // Date
        if (n == "date d aujourd hui" || n == "on est quel jour" || n == "quelle date" || n == "quel jour") {
            return BrainResult("Nous sommes le ${SimpleDateFormat("EEEE d MMMM yyyy", Locale.FRENCH).format(Date())}, Monsieur.")
        }

        // Batterie
        if (n == "batterie" || n == "niveau de batterie") {
            val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
            return BrainResult(if (level >= 0) "Batterie : $level %." else "Niveau de batterie indisponible.")
        }

        // Mémoire : apprentissage / correction
        Regex("^(?:souviens toi|souviens-toi|rappelle toi|rappelle-toi|memorise|m?morise|m?moris?|retiens|note en memoire|note en m?moire|apprends|corrige|rectifie)\\s*:?\\s*(?:que\\s+)?(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return remember(context, it.groupValues[1])
        }

        // Mémoire : liste
        if (n == "ma memoire" || n == "qu est ce que tu sais" || n == "affiche ta memoire" || n == "que sais tu" || n == "liste ta memoire" || n == "montre ta memoire" || n == "resume ta memoire" || n == "memoire locale") {
            return listMemory(context)
        }

        // Mémoire : recherche
        Regex("^(?:que sais[- ]tu sur|qu['’]est[- ]ce que tu sais sur|qu est ce que tu sais sur|tu sais quoi sur|cherche dans ta memoire|recherche dans ta memoire|tu te souviens de|tu te rappelles de)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return recall(context, it.groupValues[1])
        }

        // « rappelle-moi X » : rappel mémoire sauf demande de rappel/alarme
        Regex("^(?:rappelle moi|rappelle-moi)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val rest = it.groupValues[1].trim()
            val rn = norm(rest)
            val reminderWords = listOf("dans", "a", "demain", "ce soir", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche", "de", "d appeler", "d'envoyer")
            val reminderLike = reminderWords.any { p -> rn == p || rn.startsWith("$p ") } || rn.contains(norm(" de faire"))
            if (!reminderLike) return recall(context, rest)
        }

        // Oubli par attribut : « oublie la couleur de X »
        Regex("^(?:oublie|efface|supprime)\\s+(?:la\\s+|le\\s+|l['’])?(couleur|etat|taille|nombre)\\s+(?:de\\s+|du\\s+|des\\s+)(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val attr = norm(it.groupValues[1])
            val subject = norm(it.groupValues[2])
            val memory = loadArray(context, KEY_MEMORY)
            val out = JSONArray()
            val removed = mutableListOf<String>()
            for (i in 0 until memory.length()) {
                val o = memory.optJSONObject(i) ?: continue
                val fact = o.optString("fact")
                val sig = factSignature(fact)
                val match = sig != null && sig.first.substringBefore("|").endsWith(subject) && sig.first.substringAfter("|") == attr
                if (match) removed.add(fact) else out.put(o)
            }
            if (removed.isEmpty()) return BrainResult("Aucun souvenir local pour « $attr de $subject ».")
            saveArray(context, KEY_MEMORY, out)
            appendAudit(context, "memoire-", "${removed.size} : ${removed.joinToString(" ; ")}")
            return BrainResult("Souvenir local retiré : ${removed.joinToString(" ; ")}.")
        }

        // Oubli ciblé
        Regex("^(?:oublie|efface|supprime)\\s+(?:de ta memoire|de la memoire locale|dans ta memoire|dans la memoire locale)\\s+(?:que\\s+)?(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return forget(context, it.groupValues[1])
        }

        // Oubli total (confirmation requise)
        if (n == "oublie toute ta memoire" || n == "oublie tout" || n == "efface ta memoire" || n == "efface la memoire locale" || n == "vide ta memoire") {
            return confirmationGate(context, "memory_all", "effacer toute la mémoire locale") ?: forget(context, "tout")
        }

        // « oublie que … » : oubli mémoire sauf rappel/alarme/réveil/minuterie
        Regex("^(?:oublie|oublie que|oublie-moi que|oublie moi que)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val target = it.groupValues[1].trim()
            val tn = norm(target)
            val notMemory = listOf("le rappel", "l alarme", "le reveil", "la minuterie").any { tn.contains(norm(it)) }
            if (!notMemory) return forget(context, target)
        }

        // Recherche dans les notes locales
        Regex("^(?:qu est ce que j ai note sur|qu est ce que tu as note sur|qu as tu note sur|cherche dans mes notes|recherche dans mes notes|que disent mes notes sur)\\s+(.+)\$").find(n)?.let {
            return searchNotes(context, it.groupValues[1])
        }

        // Notes locales
        Regex("^(?:note locale|ajoute une note locale|ajoute note locale|nouvelle note locale|prends une note|prends note|note)\\s*[:\\-]?\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return addNote(context, it.groupValues[1])
        }
        if (n == "mes notes locales" || n == "affiche mes notes locales" || n == "mes notes" || n == "liste mes notes locales" || n == "liste mes notes") {
            return listNotes(context)
        }
        if (n == "supprime toutes mes notes locales" || n == "supprime toutes les notes locales" || n == "efface toutes mes notes locales") {
            return confirmationGate(context, "notes_all", "supprimer toutes les notes locales") ?: deleteNote(context, "tout")
        }
        Regex("^(?:supprime|efface)\\s+(?:la\\s+)?note locale\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return deleteNote(context, it.groupValues[1])
        }

        // Réponses programmées (Q/R)
        Regex("^(?:quand (?:je|on|tu) (?:me )?demande|si (?:je|on|tu) (?:me )?demande|quand (?:je|on) (?:me )?dit|si (?:je|on) (?:me )?dit)\\s+(.+?)\\s*,?\\s*(?:(?:reponds|r[ée]ponds|repons|r[ée]pons|dis|reponse|r[ée]ponse|tu reponds|tu r[ée]ponds|tu dis)|réponds|dis|reponse|réponse|tu reponds|tu réponds|tu dis)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return saveQa(context, it.groupValues[1], it.groupValues[2])
        }
        if (n == "liste mes reponses" || n == "liste mes reponses locales" || n == "mes reponses programmees") {
            return listQa(context)
        }
        Regex("^(?:supprime|efface)\\s+(?:la\\s+)?reponse\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val target = it.groupValues[1].trim()
            if (norm(target) == "tout" || norm(target) == "toutes") {
                return confirmationGate(context, "qa_all", "supprimer toutes les réponses programmées") ?: deleteQa(context, "tout")
            }
            return deleteQa(context, target)
        }

        // Fonctions programmables
        Regex("^(?:quand je dis|si je dis|lorsque je dis)\\s+(.+?)\\s+(?:fais|alors fais|execute|alors execute|ex?cute|alors ex?cute|execute|alors execute|lance|alors lance)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val trigger = it.groupValues[1]
            val actions = it.groupValues[2].split(Regex("\\s*(?:\\+|;| puis | ensuite )\\s*", RegexOption.IGNORE_CASE)).filter { s -> s.isNotBlank() }
            return saveMacro(context, trigger, actions)
        }
        Regex("^(?:programme|programmer|cree|crée|ajoute)\\s+(?:une\\s+)?(?:fonction|commande|macro)\\s+(?:nommee|nommée|appelee|appelée)?\\s*(.+?)\\s+(?:qui fait|pour faire|qui execute|qui exécute)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val trigger = it.groupValues[1]
            val actions = it.groupValues[2].split(Regex("\\s*(?:\\+|;| puis | ensuite )\\s*", RegexOption.IGNORE_CASE)).filter { s -> s.isNotBlank() }
            return saveMacro(context, trigger, actions)
        }
        if (n == "liste mes fonctions" || n == "liste mes commandes locales" || n == "mes fonctions" || n == "mes macros") {
            return listMacros(context)
        }
        Regex("^(?:supprime|efface)\\s+(?:la\\s+)?(?:fonction|commande|macro)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val target = it.groupValues[1].trim()
            if (norm(target) == "tout" || norm(target) == "toutes") {
                return confirmationGate(context, "macros_all", "supprimer toutes les fonctions locales") ?: deleteMacro(context, "tout")
            }
            return deleteMacro(context, target)
        }

        // Exécution automatique d'une fonction programmée (prioritaire sur le calcul)
        resolveMacro(context, t)?.let { (macro, args) ->
            val resolved = macro.actions.map { substitute(it, args) }
            if (resolved.isEmpty()) return BrainResult("La fonction « ${macro.trigger} » ne contient aucune action.")
            return BrainResult("Fonction « ${macro.trigger} » : ${resolved.size} action(s).", actions = resolved)
        }

        // Calcul en chiffres ou en mots (v629)
        val calc = Regex("(?i)^(?:calcule|calculer|combien fait|calcule moi|calcule-moi)\\s+(.+)\$").find(t.trim())
        if (calc != null) {
            val arg = calc.groupValues[1].trim()
            val expr = if (Regex("^[0-9+\\-*/().,%\\s]+\$").matches(arg)) {
                arg.replace(',', '.').replace(" ", "")
            } else {
                wordsToExpression(arg)?.replace(" ", "")
            }
            if (expr != null) {
                val d = evalSimpleMath(expr)
                if (d != null) {
                    val valStr = if (d % 1.0 == 0.0) d.toLong().toString()
                    else String.format(Locale.US, "%.6f", d).trimEnd('0').trimEnd('.')
                    return BrainResult("Résultat : $valStr.")
                }
            }
        }

        // Nouvelles fonctions hors ligne (conversions, IMC, aléatoire, maths naturelles, mémoire groupée, audit, interaction)
        handleNouvellesFonctions(context, t, n)?.let { return it }

        // Aide et commandes complémentaires
        if (n == "aide hors ligne" || n == "que peux tu faire hors ligne" || n == "mode hors ligne" || n == "que peux tu faire sans serveur") {
            return BrainResult(AIDE_HORS_LIGNE)
        }
        if (n.startsWith("comment programmer une fonction") || n.startsWith("comment creer une fonction") ||
            n.startsWith("comment programmer") || n.startsWith("comment creer une commande") ||
            n.startsWith("comment apprendre une reponse")) {
            return BrainResult(AIDE_PROGRAMMER)
        }
        if (n == "statut hors ligne" || n == "etat hors ligne") {
            val mem = loadArray(context, KEY_MEMORY).length()
            val macros = loadArray(context, KEY_MACROS).length()
            val qa = loadArray(context, KEY_QA).length()
            val notes = loadArray(context, KEY_NOTES).length()
            return BrainResult("Mode local prêt. Mémoire : $mem élément(s), fonctions : $macros, réponses : $qa, notes locales : $notes.")
        }

        // Exécution explicite : « exécute la fonction X »
        Regex("^(?:execute|ex?cute|execute|lance|demarre|d?marre)\\s+(?:la\\s+)?(?:fonction|commande|macro)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            val target = it.groupValues[1].trim()
            val found = resolveMacro(context, target)
            if (found == null) return BrainResult("Fonction locale introuvable : « $target ».")
            val (macro, args) = found
            val resolved = macro.actions.map { substitute(it, args) }
            if (resolved.isEmpty()) return BrainResult("La fonction « ${macro.trigger} » est vide.")
            return BrainResult("Fonction « ${macro.trigger} » : ${macro.actions.size} action(s).", actions = macro.actions)
        }

        // Questions naturelles sur la mémoire : « quel est mon X »
        val prefixes = listOf("quel est mon ", "quelle est ma ", "quel est ma ", "qui est mon ", "qui est ma ", "c est quoi mon ", "c est quoi ma ")
        for (p in prefixes) {
            if (n.startsWith(p)) {
                val rest = n.substring(p.length).trim()
                if (rest.length >= 2) {
                    val r = recall(context, rest)
                    if (!r.reply.startsWith("Je n'ai rien")) return r
                }
            }
        }

        // Réponse programmée (Q/R)
        findQa(context, n)?.let { return BrainResult(it) }

        // Fallback : « dis … », « réponds … », « affiche … », « écris … »
        Regex("^(?:dis|dit|reponds|réponds|affiche|ecris|écris)\\s+(.+)\$", RegexOption.IGNORE_CASE).find(t)?.let {
            return BrainResult(it.groupValues[1].trim('"', '\''))
        }

        return null
    }

    /** Briefing local complet (heure, réseau, batterie, espace, mémoire, file d'attente). */
    private fun briefingLocal(context: Context): BrainResult {
        val heure = SimpleDateFormat("HH:mm", Locale.FRANCE).format(Date())
        val net = networkStatus(context)
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val bat = if (level >= 0) "$level %" else "inconnue"
        val mo = StatFs(context.filesDir.absolutePath).availableBytes / 1048576L
        val espace = if (mo > 1024L) String.format(Locale.FRENCH, "%.1f Go", mo / 1024.0) else "$mo Mo"
        val mem = loadArray(context, KEY_MEMORY).length()
        val queue = OfflineQueue.load(context).size
        return BrainResult("Briefing local, Monsieur : $heure. $net. Batterie $bat. Espace libre : $espace. Mémoire locale : $mem élément(s). Ordres en attente : $queue.")
    }

    /** Confirmation ou annulation d'une action en attente. */
    private fun handleConfirmation(context: Context, n: String): BrainResult? {
        if (n != "confirme" && n != "je confirme" && n != "confirmation" && n != "annule" && n != "annuler") return null
        val pending = prefs(context).getString(KEY_PENDING, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        if (n.startsWith("annul")) {
            prefs(context).edit().remove(KEY_PENDING).apply()
            return BrainResult("Annulé, Monsieur. Rien n'a été effacé.")
        }
        if (pending == null || pending.optLong("expiresAt") <= System.currentTimeMillis()) {
            prefs(context).edit().remove(KEY_PENDING).apply()
            return BrainResult("Aucune action en attente de confirmation.")
        }
        val scope = pending.optString("scope")
        prefs(context).edit().remove(KEY_PENDING).apply()
        return when (scope) {
            "memory_all" -> forget(context, "tout")
            "notes_all" -> deleteNote(context, "tout")
            "qa_all" -> deleteQa(context, "tout")
            "macros_all" -> deleteMacro(context, "tout")
            else -> BrainResult("Action en attente inconnue.")
        }
    }

    /** Journal local lisible (8 dernières entrées, plus récent en premier). */
    private fun auditText(context: Context): BrainResult {
        val arr = loadArray(context, KEY_AUDIT)
        if (arr.length() == 0) return BrainResult("Journal local vide.")
        val fmt = SimpleDateFormat("dd/MM HH:mm", Locale.FRANCE)
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 8) break
            val o = arr.optJSONObject(i) ?: continue
            val date = fmt.format(Date(o.optLong("at")))
            val op = o.optString("op")
            val detail = o.optString("detail")
            lines.add("$date $op : $detail")
        }
        return BrainResult("Journal local (${arr.length()}) :\n- " + lines.joinToString("\n- "))
    }

    // ---------------------------------------------------------------------
    // Mémoire
    // ---------------------------------------------------------------------

    fun remember(context: Context, fact: String): BrainResult {
        val f = clean(fact)
        if (f.length < 3) return BrainResult("Je n'ai rien à mémoriser, Monsieur.")
        if (isSecretLike(f)) return BrainResult("Refus : je ne mémorise pas de mot de passe, code, PIN ou secret.")
        val memory = loadArray(context, KEY_MEMORY)
        val out = JSONArray()
        val replaced = mutableListOf<String>()
        var dupe = false
        val fn = norm(f)
        val fsig = factSignature(f)
        for (i in 0 until memory.length()) {
            val o = memory.optJSONObject(i) ?: continue
            val existing = o.optString("fact")
            val same = norm(existing) == fn
            val esig = factSignature(existing)
            val contradiction = fsig != null && esig != null && fsig.first == esig.first && fsig.second != esig.second
            when {
                same -> dupe = true
                contradiction -> if (existing.isNotBlank()) replaced.add(existing)
                else -> out.put(o)
            }
        }
        if (dupe && replaced.isEmpty()) return BrainResult("Déjà mémorisé : $f")
        out.put(JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("fact", f)
            put("at", System.currentTimeMillis())
            if (replaced.isNotEmpty()) put("replaces", replaced.joinToString(" | "))
        })
        saveArray(context, KEY_MEMORY, out)
        if (replaced.isEmpty()) {
            appendAudit(context, "memoire+", f)
            return BrainResult("Mémorisé : $f")
        }
        appendAudit(context, "memoire~", f)
        return BrainResult("Mis à jour : « ${replaced.joinToString(" ; ")} » → $f")
    }

    fun recall(context: Context, query: String): BrainResult {
        if (norm(query).isBlank()) return listMemory(context)
        val memory = loadArray(context, KEY_MEMORY)
        val scored = mutableListOf<Pair<Int, String>>()
        for (i in memory.length() - 1 downTo 0) {
            val o = memory.optJSONObject(i) ?: continue
            val fact = o.optString("fact")
            if (fact.isBlank()) continue
            val score = matchScore(query, fact)
            if (score >= 60) scored.add(score to fact)
        }
        val top = scored.sortedWith(compareByDescending<Pair<Int, String>> { it.first }.thenByDescending { it.second }).take(5)
        if (top.isEmpty()) return BrainResult("Je n'ai rien en mémoire locale pour cette demande.")
        return BrainResult("Mémoire locale :\n- " + top.joinToString("\n- ") { it.second })
    }

    fun forget(context: Context, query: String): BrainResult {
        val q = norm(query)
        val memory = loadArray(context, KEY_MEMORY)
        val out = JSONArray()
        var removed = 0
        for (i in 0 until memory.length()) {
            val o = memory.optJSONObject(i) ?: continue
            val fact = o.optString("fact")
            val drop = q == "tout" || q == "toute la memoire" || q.isBlank() || matchScore(query, fact) >= 70
            if (drop) removed++ else out.put(o)
        }
        if (removed == 0) return BrainResult("Aucun souvenir local correspondant.")
        saveArray(context, KEY_MEMORY, out)
        appendAudit(context, "memoire-", "$removed élément(s)")
        return BrainResult("Mémoire locale effacée : $removed élément(s).")
    }

    fun listMemory(context: Context): BrainResult {
        val arr = loadArray(context, KEY_MEMORY)
        if (arr.length() == 0) return BrainResult("Mémoire locale vide.")
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 10) break
            val o = arr.optJSONObject(i) ?: continue
            val fact = o.optString("fact")
            if (fact.isNotBlank()) lines.add(fact)
        }
        return BrainResult("Mémoire locale (${arr.length()}) :\n- " + lines.joinToString("\n- "))
    }

    // ---------------------------------------------------------------------
    // Notes locales
    // ---------------------------------------------------------------------

    fun addNote(context: Context, text: String): BrainResult {
        val t = clean(text)
        if (t.length < 2) return BrainResult("Note vide, Monsieur.")
        if (isSecretLike(t)) return BrainResult("Refus : je ne stocke pas de secret dans une note locale.")
        val notes = loadArray(context, KEY_NOTES)
        notes.put(JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("text", t)
            put("at", System.currentTimeMillis())
        })
        saveArray(context, KEY_NOTES, notes)
        appendAudit(context, "note+", t)
        return BrainResult("Note locale enregistrée : $t")
    }

    fun deleteNote(context: Context, query: String): BrainResult {
        val q = norm(query)
        val notes = loadArray(context, KEY_NOTES)
        val out = JSONArray()
        var removed = 0
        for (i in 0 until notes.length()) {
            val o = notes.optJSONObject(i) ?: continue
            val text = o.optString("text")
            val nt = norm(text)
            val drop = q == "tout" || q == "toutes" || nt.contains(q) ||
                q.split(" ").filter { it.length > 2 }.any { nt.contains(it) }
            if (drop) removed++ else out.put(o)
        }
        if (removed == 0) return BrainResult("Aucune note locale correspondante.")
        saveArray(context, KEY_NOTES, out)
        appendAudit(context, "note-", "$removed élément(s)")
        return BrainResult("Note locale supprimée : $removed élément(s).")
    }

    fun listNotes(context: Context): BrainResult {
        val arr = loadArray(context, KEY_NOTES)
        if (arr.length() == 0) return BrainResult("Aucune note locale.")
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 10) break
            val text = arr.optJSONObject(i)?.optString("text") ?: ""
            if (text.isNotBlank()) lines.add(text)
        }
        return BrainResult("Notes locales (${arr.length()}) :\n- " + lines.joinToString("\n- "))
    }

    /** Recherche lexicale dans les notes locales, sans IA ni serveur. */
    private fun searchNotes(context: Context, query: String): BrainResult {
        val q = norm(query)
        val kws = keywords(query)
        if (q.isBlank()) return listNotes(context)
        val arr = loadArray(context, KEY_NOTES)
        val scored = mutableListOf<Pair<Int, String>>()
        for (i in 0 until arr.length()) {
            val text = arr.optJSONObject(i)?.optString("text") ?: continue
            if (text.isBlank()) continue
            val nt = norm(text)
            val score = when {
                nt.contains(q) -> 100
                kws.isEmpty() -> 0
                else -> (100 * kws.count { nt.contains(it) }) / kws.size
            }
            if (score > 0) scored.add(score to text)
        }
        if (scored.isEmpty()) return BrainResult("Aucune note locale ne correspond à « $q ».")
        val top = scored.sortedByDescending { it.first }.take(3).map { it.second }
        return BrainResult("Notes locales sur « $q » :\n- " + top.joinToString("\n- "))
    }

    // ---------------------------------------------------------------------
    // Réponses programmées (Q/R)
    // ---------------------------------------------------------------------

    fun saveQa(context: Context, question: String, answer: String): BrainResult {
        val q = clean(question)
        val a = clean(answer)
        if (q.length < 2) return BrainResult("Question manquante.")
        if (a.length < 1) return BrainResult("Réponse manquante.")
        if (isSecretLike(q) || isSecretLike(a)) return BrainResult("Refus : je ne programme pas de réponse contenant un secret.")
        val qa = loadArray(context, KEY_QA)
        val out = JSONArray()
        val qn = norm(q)
        for (i in 0 until qa.length()) {
            val o = qa.optJSONObject(i) ?: continue
            if (norm(o.optString("question")) == qn) continue
            out.put(o)
        }
        out.put(JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("question", q)
            put("answer", a)
            put("at", System.currentTimeMillis())
        })
        saveArray(context, KEY_QA, out)
        appendAudit(context, "reponse+", q)
        return BrainResult("Réponse programmée : « $q » → $a")
    }

    fun deleteQa(context: Context, query: String): BrainResult {
        val q = norm(query)
        val qa = loadArray(context, KEY_QA)
        val out = JSONArray()
        var removed = 0
        for (i in 0 until qa.length()) {
            val o = qa.optJSONObject(i) ?: continue
            val qn = norm(o.optString("question"))
            val drop = q == "tout" || q == "toutes" || qn == q || qn.contains(q)
            if (drop) removed++ else out.put(o)
        }
        if (removed == 0) return BrainResult("Aucune réponse programmée correspondante.")
        saveArray(context, KEY_QA, out)
        appendAudit(context, "reponse-", "$removed élément(s)")
        return BrainResult("Réponse locale supprimée : $removed.")
    }

    private fun findQa(context: Context, query: String): String? {
        val q = norm(query)
        if (q.isBlank()) return null
        val qa = loadArray(context, KEY_QA)
        var best = 0
        var bestAnswer: String? = null
        for (i in 0 until qa.length()) {
            val o = qa.optJSONObject(i) ?: continue
            val question = norm(o.optString("question"))
            val answer = o.optString("answer")
            if (question.isBlank() || answer.isBlank()) continue
            val score = matchScore(q, question)
            if (score >= 70 && score > best) {
                best = score
                bestAnswer = answer
            }
        }
        return bestAnswer
    }

    fun listQa(context: Context): BrainResult {
        val arr = loadArray(context, KEY_QA)
        if (arr.length() == 0) return BrainResult("Aucune réponse programmée.")
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 10) break
            val o = arr.optJSONObject(i) ?: continue
            val question = o.optString("question")
            if (question.isBlank()) continue
            val answer = o.optString("answer")
            lines.add("« $question » → $answer")
        }
        return BrainResult("Réponses locales (${arr.length()}) :\n- " + lines.joinToString("\n- "))
    }

    // ---------------------------------------------------------------------
    // Fonctions programmables (macros)
    // ---------------------------------------------------------------------

    fun saveMacro(context: Context, trigger: String, actions: List<String>): BrainResult {
        val trig = clean(trigger)
        val cleaned = actions.map { clean(it) }.filter { it.length > 1 }.take(6)
        if (trig.length < 2) return BrainResult("Nom de fonction manquant.")
        if (isSecretLike(trig) || cleaned.any { isSecretLike(it) }) {
            return BrainResult("Refus : je ne programme pas de fonction contenant un mot de passe, code ou secret.")
        }
        if (cleaned.any { isRiskyMacroAction(it) }) {
            return BrainResult("Refus : je ne programme pas d'action destructive ou d'envoi externe sans validation explicite.")
        }
        if (cleaned.isEmpty()) return BrainResult("Aucune action à programmer.")
        val macros = loadArray(context, KEY_MACROS)
        val out = JSONArray()
        val tn = norm(trig)
        for (i in 0 until macros.length()) {
            val o = macros.optJSONObject(i) ?: continue
            if (norm(o.optString("trigger")) == tn) continue
            out.put(o)
        }
        out.put(JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("trigger", trig)
            put("actions", JSONArray().apply { cleaned.forEach { put(it) } })
            put("createdAt", System.currentTimeMillis())
        })
        saveArray(context, KEY_MACROS, out)
        appendAudit(context, "fonction+", "$trig → ${cleaned.size} action(s)")
        return BrainResult("Fonction programmée : « $trig » → ${cleaned.size} action(s). Dites « $trig » pour l'exécuter.")
    }

    fun deleteMacro(context: Context, query: String): BrainResult {
        val q = norm(query)
        val macros = loadArray(context, KEY_MACROS)
        val out = JSONArray()
        var removed = 0
        for (i in 0 until macros.length()) {
            val o = macros.optJSONObject(i) ?: continue
            val trigger = o.optString("trigger")
            val tn = norm(trigger)
            val drop = q == "tout" || q == "toutes" || tn == q || tn.contains(q)
            if (drop) removed++ else out.put(o)
        }
        if (removed == 0) return BrainResult("Aucune fonction locale correspondante.")
        saveArray(context, KEY_MACROS, out)
        appendAudit(context, "fonction-", "$removed élément(s)")
        return BrainResult("Fonction supprimée : $removed élément(s).")
    }

    fun listMacros(context: Context): BrainResult {
        val arr = loadArray(context, KEY_MACROS)
        if (arr.length() == 0) return BrainResult("Aucune fonction programmée.")
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 10) break
            val o = arr.optJSONObject(i) ?: continue
            val trigger = o.optString("trigger")
            if (trigger.isBlank()) continue
            val actionsArr = o.optJSONArray("actions") ?: JSONArray()
            val actions = (0 until actionsArr.length()).map { actionsArr.optString(it) }.filter { it.isNotBlank() }
            lines.add("« $trigger » → ${actions.joinToString(" ; ")}")
        }
        return BrainResult("Fonctions locales (${arr.length()}) :\n- " + lines.joinToString("\n- "))
    }

    fun resolveMacro(context: Context, input: String): Pair<Macro, List<String>>? {
        val inputNorm = norm(input)
        val macros = loadArray(context, KEY_MACROS)
        var best: Pair<Macro, List<String>>? = null
        var bestLen = -1
        for (i in 0 until macros.length()) {
            val o = macros.optJSONObject(i) ?: continue
            val trigger = o.optString("trigger")
            val triggerNorm = norm(trigger.replace("*", " star "))
                .replace(Regex("(^| )star( |\\z)"), " * ")
                .replace(Regex("\\s+"), " ")
                .trim()
            val actionsArr = o.optJSONArray("actions") ?: JSONArray()
            val actions = (0 until actionsArr.length()).map { actionsArr.optString(it) }.filter { it.isNotBlank() }
            val macro = Macro(o.optString("id"), trigger, actions, o.optLong("createdAt"))
            if (triggerNorm == inputNorm) {
                if (best == null || triggerNorm.length > bestLen) {
                    best = macro to emptyList()
                    bestLen = triggerNorm.length
                }
                continue
            }
            if (!triggerNorm.contains("*")) continue
            val parts = triggerNorm.split("*")
            val pattern = "^" + parts.joinToString("(.+?)") { Regex.escape(it) } + "\$"
            val m = Regex(pattern).matchEntire(inputNorm) ?: continue
            val leadingWords = parts.first().trim().split(" ").filter { it.isNotEmpty() }.size
            val trailingWords = parts.last().trim().split(" ").filter { it.isNotEmpty() }.size
            val words = input.trim().split(Regex("\\s+"))
            val args = m.groupValues.drop(1).mapIndexed { index, g ->
                if (index == 0 && parts.size == 2 && words.size - trailingWords > leadingWords) {
                    words.subList(leadingWords, words.size - trailingWords).joinToString(" ").trim(' ', ',', '.', '!', '?')
                } else {
                    g.trim()
                }
            }.filter { it.isNotBlank() }
            if (best == null || triggerNorm.length > bestLen) {
                best = macro to args
                bestLen = triggerNorm.length
            }
        }
        return best
    }

    fun findMacro(context: Context, input: String): Macro? = resolveMacro(context, input)?.first

    private fun substitute(text: String, args: List<String>): String {
        var out = text
        for (arg in args) out = out.replace("*", arg)
        return out
    }

    // ---------------------------------------------------------------------
    // Nouvelles fonctions inspirées des projets open source
    // ---------------------------------------------------------------------

    /** Dernière réponse locale enregistrée (contexte conversationnel simple). */
    fun derniereInteraction(context: Context): String {
        val last = lastReply(context)
        return if (last.isBlank()) "Aucune interaction enregistrée." else "Dernier échange : « $last »"
    }

    /** Mémoire regroupée par attribut (couleur, état, nombre, taille, autre). */
    fun memoryGroupeParAttribut(context: Context): String {
        val arr = loadArray(context, KEY_MEMORY)
        val groups = linkedMapOf(
            "couleur" to mutableListOf<String>(),
            "etat" to mutableListOf<String>(),
            "nombre" to mutableListOf<String>(),
            "taille" to mutableListOf<String>(),
            "autre" to mutableListOf<String>()
        )
        var total = 0
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val fact = o.optString("fact")
            if (fact.isBlank()) continue
            total++
            val cat = factSignature(fact)?.first?.substringAfter("|") ?: "autre"
            groups.getOrPut(cat) { mutableListOf() }.add(fact)
        }
        if (total == 0) return "Mémoire locale vide."
        val lines = groups.filterValues { it.isNotEmpty() }.map { (cat, facts) -> "$cat : ${facts.joinToString(" ; ")}" }
        return "Mémoire par attribut ($total) :\n- " + lines.joinToString("\n- ")
    }

    /** Cinq dernières actions du journal local, plus récentes en premier. */
    fun audit5Dernieres(context: Context): String {
        val arr = loadArray(context, KEY_AUDIT)
        if (arr.length() == 0) return "Aucune action dans le journal local."
        val fmt = SimpleDateFormat("dd/MM HH:mm", Locale.FRANCE)
        val lines = mutableListOf<String>()
        for (i in arr.length() - 1 downTo 0) {
            if (lines.size >= 5) break
            val o = arr.optJSONObject(i) ?: continue
            val date = fmt.format(Date(o.optLong("at")))
            lines.add("$date ${o.optString("op")} : ${o.optString("detail")}")
        }
        if (lines.isEmpty()) return "Aucune action dans le journal local."
        return "5 dernières actions :\n- " + lines.joinToString("\n- ")
    }

    /** Aiguillage des nouvelles fonctions, appelé après le calcul v629 et avant l'aide. */
    private fun handleNouvellesFonctions(context: Context, t: String, n: String): BrainResult? {
        if (n == "derniere interaction" || n == "derniere interaction locale" || n == "dernier echange") {
            return BrainResult(derniereInteraction(context))
        }
        if (n == "memoire par attribut" || n == "groupe ma memoire par attribut" || n == "regroupe ma memoire par attribut" ||
            n == "ma memoire par attribut" || n == "memoire groupee") {
            return BrainResult(memoryGroupeParAttribut(context))
        }
        if (n == "dernieres actions" || n == "5 dernieres actions" || n == "cinq dernieres actions" || n == "mini audit") {
            return BrainResult(audit5Dernieres(context))
        }
        conversion(t)?.let { return BrainResult(it) }
        imc(t, n)?.let { return BrainResult(it) }
        aleatoire(n)?.let { return BrainResult(it) }
        dateQuestion(n)?.let { return BrainResult(it) }
        mathFrancais(context, t)?.let { return BrainResult(it) }
        return null
    }

    private fun formatDecimal(value: Double, decimals: Int): String {
        if (!value.isFinite()) return "?"
        val rounded = String.format(Locale.US, "%.${decimals}f", value).trimEnd('0').trimEnd('.')
        return if (rounded == "-0") "0" else rounded
    }

    private data class UnitDef(val dim: String, val factor: Double, val label: String)

    /** Unités reconnues par la conversion vocale (facteur vers l'unité de base de chaque grandeur). */
    private fun unitDef(unit: String): UnitDef? = when (unit) {
        "c", "celsius", "degre", "degres", "degree", "degrees" -> UnitDef("temp", 1.0, "°C")
        "f", "fahrenheit" -> UnitDef("temp", 1.0, "°F")
        "mm", "millimetre", "millimetres" -> UnitDef("longueur", 0.001, "mm")
        "cm", "centimetre", "centimetres" -> UnitDef("longueur", 0.01, "cm")
        "m", "metre", "metres" -> UnitDef("longueur", 1.0, "m")
        "km", "kilometre", "kilometres" -> UnitDef("longueur", 1000.0, "km")
        "mi", "mile", "miles" -> UnitDef("longueur", 1609.34, "miles")
        "mg", "milligramme", "milligrammes" -> UnitDef("masse", 0.000001, "mg")
        "g", "gramme", "grammes" -> UnitDef("masse", 0.001, "g")
        "kg", "kilo", "kilos", "kilogramme", "kilogrammes" -> UnitDef("masse", 1.0, "kg")
        "tonne", "tonnes" -> UnitDef("masse", 1000.0, "tonnes")
        "lb", "lbs", "livre", "livres" -> UnitDef("masse", 0.45359237, "livres")
        "ml", "millilitre", "millilitres" -> UnitDef("volume", 0.001, "ml")
        "cl", "centilitre", "centilitres" -> UnitDef("volume", 0.01, "cl")
        "l", "litre", "litres" -> UnitDef("volume", 1.0, "l")
        "s", "seconde", "secondes" -> UnitDef("temps", 1.0, "s")
        "min", "minute", "minutes" -> UnitDef("temps", 60.0, "min")
        "h", "heure", "heures" -> UnitDef("temps", 3600.0, "h")
        "j", "jour", "jours" -> UnitDef("temps", 86400.0, "jours")
        "o", "octet", "octets" -> UnitDef("donnees", 1.0, "o")
        "ko", "kio" -> UnitDef("donnees", 1024.0, "ko")
        "mo", "mio" -> UnitDef("donnees", 1048576.0, "Mo")
        "go", "gio" -> UnitDef("donnees", 1073741824.0, "Go")
        "to", "tio" -> UnitDef("donnees", 1099511627776.0, "To")
        "kmh", "kph" -> UnitDef("vitesse", 0.277778, "km/h")
        "mph" -> UnitDef("vitesse", 0.44704, "mph")
        else -> null
    }

    /** Conversions d'unités : « convertis 100 km en miles », « convertis 20 °C en °F », etc. */
    private fun conversion(raw: String): String? {
        val s = softNorm(raw)
        val m = Regex("^convertis\\s+(-?[0-9]+(?:\\.[0-9]+)?)\\s*(.*?)\\s+en\\s+(.+)\$").find(s) ?: return null
        val value = m.groupValues[1].toDoubleOrNull() ?: return null
        val fromRaw = m.groupValues[2].trim()
        val toRaw = m.groupValues[3].trim()
        val from = fromRaw.replace(Regex("[^a-z]"), "")
        val to = toRaw.replace(Regex("[^a-z]"), "")
        if (from.isEmpty() || to.isEmpty()) return null
        val uf = unitDef(from) ?: return "Conversion non prise en charge : unité inconnue « $fromRaw »."
        val ut = unitDef(to) ?: return "Conversion non prise en charge : unité inconnue « $toRaw »."
        if (uf.dim != ut.dim) {
            return "Conversion impossible : « $fromRaw » et « $toRaw » ne mesurent pas la même grandeur."
        }
        val result = when {
            uf.dim == "temp" && uf.label == "°C" && ut.label == "°F" -> value * 9.0 / 5.0 + 32.0
            uf.dim == "temp" && uf.label == "°F" && ut.label == "°C" -> (value - 32.0) * 5.0 / 9.0
            uf.dim == "temp" -> value
            else -> value * uf.factor / ut.factor
        }
        return "${m.groupValues[1]} ${uf.label} = ${formatDecimal(result, 2)} ${ut.label}."
    }

    /** IMC : « imc 70 kg 175 cm », « calcule mon imc 1m75 70kg ». */
    private fun imc(raw: String, n: String): String? {
        val demande = n == "imc" || n.startsWith("imc ") || n.startsWith("calcule mon imc") ||
            n.startsWith("calculer mon imc") || n == "mon imc" || n.startsWith("mon imc ")
        if (!demande) return null
        val s = softNorm(raw)
        val poids = Regex("(-?[0-9]+(?:\\.[0-9]+)?)\\s*(?:kg|kilos|kilo|kilogrammes|kilogramme)\\b")
            .find(s)?.groupValues?.get(1)?.toDoubleOrNull()
        val tailleCm: Double? = run {
            Regex("\\b([0-9])\\s*m\\s*([0-9]{2})\\b").find(s)?.let {
                return@run it.groupValues[1].toDouble() * 100.0 + it.groupValues[2].toDouble()
            }
            Regex("([0-9]+(?:\\.[0-9]+)?)\\s*(?:cm|centimetres|centimetre)\\b").find(s)?.let {
                return@run it.groupValues[1].toDoubleOrNull()
            }
            Regex("([0-9]+(?:\\.[0-9]+)?)\\s*(?:m|metres|metre)\\b").find(s)?.let {
                val v = it.groupValues[1].toDoubleOrNull() ?: return@let null
                return@run if (v in 0.5..2.5) v * 100.0 else null
            }
            null
        }
        if (poids == null || tailleCm == null || poids <= 0 || tailleCm <= 0) {
            return "Donnez le poids en kg et la taille en cm, par exemple : « imc 70 kg 175 cm »."
        }
        val tailleM = tailleCm / 100.0
        val valeur = poids / (tailleM * tailleM)
        val arrondi = Math.round(valeur * 10.0) / 10.0
        val categorie = when {
            arrondi < 18.5 -> "insuffisance pondérale"
            arrondi < 25.0 -> "corpulence normale"
            arrondi < 30.0 -> "surpoids"
            arrondi < 35.0 -> "obésité modérée"
            arrondi < 40.0 -> "obésité sévère"
            else -> "obésité morbide"
        }
        return String.format(Locale.FRENCH, "IMC : %.1f (%s).", arrondi, categorie)
    }

    /** Dé, pile ou face, nombre aléatoire, choix entre deux options. */
    private fun aleatoire(n: String): String? {
        if (n == "lance un de" || n == "jette un de" || n == "lance le de" || n == "jette le de") {
            return "Dé : ${Random.nextInt(1, 7)}."
        }
        if (n == "pile ou face") {
            return if (Random.nextInt(2) == 0) "Pile." else "Face."
        }
        val m = Regex("^(?:nombre aleatoire|nombre au hasard) entre (-?[0-9]+) et (-?[0-9]+)\$").find(n)
        if (m != null) {
            val a = m.groupValues[1].toLongOrNull() ?: return null
            val b = m.groupValues[2].toLongOrNull() ?: return null
            val lo = minOf(a, b)
            val hi = maxOf(a, b)
            val value = if (lo == hi) lo else Random.nextLong(lo, hi + 1)
            return "Nombre aléatoire entre $a et $b : $value."
        }
        val choix = Regex("^(?:choisis|choisissez|selectionne|tire au hasard)\\s+entre\\s+(.+?)\\s+et\\s+(.+)\$").find(n)
        if (choix != null) {
            val a = choix.groupValues[1].trim()
            val b = choix.groupValues[2].trim()
            if (a.isNotEmpty() && b.isNotEmpty()) {
                return "Je choisis : ${if (Random.nextBoolean()) a else b}."
            }
        }
        return null
    }

    /** Jour de la semaine pour une date explicite (« quel jour sera le 25 décembre 2026 ? »). */
    private fun dateQuestion(n: String): String? {
        val noms = Regex("^(?:quel jour (?:sera|est|tombe)|on sera quel jour)\\s+(?:le\\s+)?([0-9]{1,2})(?:er)?\\s+([a-z]+)\\s+([0-9]{4})\$").find(n)
        val chiffres = Regex("^(?:quel jour (?:sera|est|tombe)|on sera quel jour)\\s+(?:le\\s+)?([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})\$").find(n)
        if (noms == null && chiffres == null) return null
        val mois = mapOf(
            "janvier" to 0, "fevrier" to 1, "mars" to 2, "avril" to 3, "mai" to 4, "juin" to 5,
            "juillet" to 6, "aout" to 7, "septembre" to 8, "octobre" to 9, "novembre" to 10, "decembre" to 11
        )
        val day: Int
        val month: Int
        val year: Int
        if (noms != null) {
            day = noms.groupValues[1].toIntOrNull() ?: return "Date invalide, Monsieur."
            month = mois[noms.groupValues[2]] ?: return "Mois inconnu : « ${noms.groupValues[2]} »."
            year = noms.groupValues[3].toIntOrNull() ?: return "Date invalide, Monsieur."
        } else {
            day = chiffres!!.groupValues[1].toIntOrNull() ?: return "Date invalide, Monsieur."
            month = (chiffres.groupValues[2].toIntOrNull() ?: return "Date invalide, Monsieur.") - 1
            year = chiffres.groupValues[3].toIntOrNull() ?: return "Date invalide, Monsieur."
        }
        return try {
            val cal = Calendar.getInstance()
            cal.isLenient = false
            cal.set(year, month, day, 12, 0, 0)
            cal.time
            val jour = SimpleDateFormat("EEEE", Locale.FRENCH).format(cal.time)
            val date = SimpleDateFormat("d MMMM yyyy", Locale.FRENCH).format(cal.time)
            "Le $date tombe un $jour, Monsieur."
        } catch (_: Exception) {
            "Date invalide, Monsieur."
        }
    }

    /** Évalue un argument numérique ou en mots français. */
    private fun evalFrenchArg(arg: String): Double? {
        val cleaned = arg.trim()
        if (cleaned.isEmpty()) return null
        val compact = cleaned.replace(" ", "")
        if (Regex("^[0-9+\\-*/().]+\$").matches(compact)) {
            evalSimpleMath(compact)?.let { return it }
        }
        val expr = wordsToExpression(cleaned) ?: return null
        return evalSimpleMath(expr.replace(" ", ""))
    }

    private fun formatResultat(d: Double): String =
        if (d % 1.0 == 0.0) d.toLong().toString()
        else String.format(Locale.US, "%.6f", d).trimEnd('0').trimEnd('.')

    /** Maths naturelles : « ajoute 5 à 3 », « multiplie 4 par 7 », « 20 % de 200 », etc. */
    fun mathFrancais(context: Context, raw: String): String? {
        val s = softNorm(raw)
        // Pourcentages : « 20 % de 200 », « combien fait 20 pour cent de 200 »
        Regex("^(?:(?:combien fait|combien font|calcule|calculer)\\s+)?(.+?)\\s*(?:%|pour cent)\\s+de\\s+(.+)\$").find(s)?.let { m ->
            val x = evalFrenchArg(m.groupValues[1]) ?: return@let
            val y = evalFrenchArg(m.groupValues[2]) ?: return@let
            return "Résultat : ${formatResultat(x / 100.0 * y)}."
        }
        // Addition
        Regex("^(?:ajoute|additionne)\\s+(.+?)\\s+a\\s+(.+)\$").find(s)?.let { m ->
            val x = evalFrenchArg(m.groupValues[1]) ?: return@let
            val y = evalFrenchArg(m.groupValues[2]) ?: return@let
            return "Résultat : ${formatResultat(x + y)}."
        }
        // Multiplication
        Regex("^multiplie\\s+(.+?)\\s+par\\s+(.+)\$").find(s)?.let { m ->
            val x = evalFrenchArg(m.groupValues[1]) ?: return@let
            val y = evalFrenchArg(m.groupValues[2]) ?: return@let
            return "Résultat : ${formatResultat(x * y)}."
        }
        // Division
        Regex("^divise\\s+(.+?)\\s+par\\s+(.+)\$").find(s)?.let { m ->
            val x = evalFrenchArg(m.groupValues[1]) ?: return@let
            val y = evalFrenchArg(m.groupValues[2]) ?: return@let
            if (y == 0.0) return "Division par zéro impossible."
            return "Résultat : ${formatResultat(x / y)}."
        }
        // Soustraction : « retire 3 de 10 » = 10 - 3
        Regex("^(?:retire|soustrais)\\s+(.+?)\\s+de\\s+(.+)\$").find(s)?.let { m ->
            val x = evalFrenchArg(m.groupValues[1]) ?: return@let
            val y = evalFrenchArg(m.groupValues[2]) ?: return@let
            return "Résultat : ${formatResultat(y - x)}."
        }
        return null
    }
}

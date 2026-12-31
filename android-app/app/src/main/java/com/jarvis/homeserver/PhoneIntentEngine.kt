package com.jarvis.homeserver

import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.provider.AlarmClock
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

/**
 * Intelligence locale du téléphone : les ordres courants sont compris et exécutés
 * directement par Android, sans serveur ni latence. Chaque détection est stricte :
 * en cas de doute, [handle] renvoie null et l'ordre suit le chemin habituel (serveur).
 *
 * Aucune action destructive : le SMS est seulement pré-rempli, jamais envoyé.
 */
object PhoneIntentEngine {

    private data class AppTarget(val label: String, val pkg: String, val activity: String)

    private var torchOn = false

    /**
     * Exécute l'ordre localement si (et seulement si) il correspond à une intention
     * sûre. Renvoie la réponse à afficher/dire, ou null pour laisser passer l'ordre.
     */
    fun handle(context: Context, raw: String): String? {
        val text = normalize(raw)
        if (text.isBlank()) return null

        return describeCapabilities(text)
            ?: clock(text)
            ?: calculated(text)
            ?: alarm(context, text)
            ?: timer(context, text)
            ?: torch(context, text)
            ?: volume(context, text)
            ?: battery(context, text)
            ?: sms(context, raw)
            ?: navigate(context, raw)
            ?: openApp(context, text)
    }

    /* ------------------------------------------------------------------ */
    /* Normalisation                                                      */
    /* ------------------------------------------------------------------ */

    private fun normalize(input: String): String {
        val lower = input.lowercase(Locale.FRENCH)
            .replace('’', '\'')
            .replace("œ", "oe")
        val decomposed = Normalizer.normalize(lower, Normalizer.Form.NFD)
        return decomposed.replace(Regex("\\p{Mn}+"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    private fun number(value: Double): String {
        if (value.isNaN() || value.isInfinite()) return "?"
        val rounded = Math.round(value * 100.0) / 100.0
        return if (rounded == Math.floor(rounded)) {
            rounded.toLong().toString()
        } else {
            String.format(Locale.FRANCE, "%.2f", rounded).trimEnd('0').trimEnd('.')
        }
    }

    /* ------------------------------------------------------------------ */
    /* Présentation des capacités                                         */
    /* ------------------------------------------------------------------ */

    private val CAPABILITY_PATTERNS = listOf(
        Regex("\\bque sais[- ]tu faire\\b"),
        Regex("\\bqu'est[- ]ce que tu sais faire\\b"),
        Regex("\\btes capacites\\b"),
        Regex("\\bquelles sont tes possibilites\\b"),
        Regex("\\bcomment tu peux m'aider\\b"),
    )

    private fun describeCapabilities(text: String): String? {
        if (CAPABILITY_PATTERNS.none { it.containsMatchIn(text) }) return null
        return "Directement sur le téléphone : réveil, minuteur, lampe, volume, batterie, " +
            "calculs, ouverture d'applications, itinéraire, SMS pré-rempli. " +
            "Via le serveur : photos, vidéos, coffre-fort, mails, notes, agenda, recherche web."
    }

    /* ------------------------------------------------------------------ */
    /* Heure et date                                                      */
    /* ------------------------------------------------------------------ */

    private fun clock(text: String): String? {
        val asksTime = Regex(
            "\\b(quelle heure( est[- ]il)?|il est quelle heure|l'heure qu'il est|donne[- ]moi l'heure)\\b"
        ).containsMatchIn(text)
        if (asksTime) {
            val cal = Calendar.getInstance()
            val h = String.format(Locale.FRANCE, "%02d", cal.get(Calendar.HOUR_OF_DAY))
            val m = String.format(Locale.FRANCE, "%02d", cal.get(Calendar.MINUTE))
            return "Il est $h h $m."
        }
        // « quel jour sera/tombe/est le 25 décembre 2026 » est une date précise, pas la date du jour.
        val preciseDay = Regex("\\bquel jour\\s+(?:sera|serai|tombe|est\\s+le)\\b").containsMatchIn(text)
        val asksDate = !preciseDay && Regex(
            "\\b(quel jour|quelle date|la date d'aujourd'hui|on est quel jour|quelle est la date)\\b"
        ).containsMatchIn(text)
        if (asksDate) {
            val date = SimpleDateFormat("EEEE d MMMM yyyy", Locale.FRENCH).format(Calendar.getInstance().time)
            return "Nous sommes le $date."
        }
        return null
    }

    /* ------------------------------------------------------------------ */
    /* Calcul mental                                                      */
    /* ------------------------------------------------------------------ */

    private val CALC_TRIGGER = Regex(
        "^(?:calcule|calculer|combien (?:fait|font|vaut|donne)|resultat de|resous)\\s+(.+)$"
    )

    private fun calculated(text: String): String? {
        val triggered = CALC_TRIGGER.find(text)?.groupValues?.get(1)?.trim()
        // « 2 fois 3 », « 2 x 3 » : la dictée vocale produit souvent ces formes.
        val expression = (triggered ?: text)
            .replace(Regex("(?<=\\d)\\s*(fois|x|×)\\s*(?=\\d)"), "*")
        val compact = expression.replace(" ", "")
        if (compact.length < 3) return null
        if (!compact.matches(Regex("[0-9+\\-*/%().,]+"))) return null
        if (!compact.any { it.isDigit() }) return null
        if (!compact.any { it in "+-*/%" }) return null
        val value = runCatching { ExpressionParser(compact.replace(',', '.')).parse() }.getOrNull()
            ?: return if (triggered != null) "Expression invalide, Monsieur." else null
        return "${expression.trim()} = ${number(value)}."
    }

    /** Analyseur arithmétique sûr : aucune évaluation de code, aucune dépendance. */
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
                    '/' -> {
                        index++
                        val divisor = factor()
                        if (divisor == 0.0) error("division par zéro")
                        value /= divisor
                    }
                    '%' -> {
                        index++
                        val divisor = factor()
                        if (divisor == 0.0) error("division par zéro")
                        value %= divisor
                    }
                    else -> return value
                }
            }
        }

        private fun factor(): Double {
            skipSpaces()
            when (peek()) {
                '+' -> { index++; return factor() }
                '-' -> { index++; return -factor() }
                '(' -> {
                    index++
                    val value = expression()
                    skipSpaces()
                    if (peek() != ')') error("parenthèse")
                    index++
                    return value
                }
            }
            val start = index
            while (index < source.length && (source[index].isDigit() || source[index] == '.')) {
                index++
            }
            if (start == index) error("nombre attendu")
            return source.substring(start, index).toDouble()
        }

        private fun peek(): Char? = if (index < source.length) source[index] else null

        private fun skipSpaces() {
            while (index < source.length && source[index] == ' ') index++
        }
    }

    /* ------------------------------------------------------------------ */
    /* Réveil et minuteur                                                 */
    /* ------------------------------------------------------------------ */

    private val ALARM_REQUEST = Regex(
        "\\b(reveille[- ]?moi|mets? (un |une )?(reveil|alarme)|programme (un |une )?(reveil|alarme)|" +
            "regle (un |une )?(reveil|alarme)|ajoute (un |une )?(reveil|alarme))\\b"
    )

    private val ALARM_BARE = Regex("^(reveil|alarme) a \\d")

    private val ALARM_TIME = Regex("(\\d{1,2})\\s*(?:h|:)\\s*(\\d{0,2})")

    private fun alarm(context: Context, text: String): String? {
        if (!ALARM_REQUEST.containsMatchIn(text) && !ALARM_BARE.containsMatchIn(text)) return null
        val match = ALARM_TIME.find(text) ?: return "À quelle heure dois-je régler le réveil ?"
        val hour = match.groupValues[1].toIntOrNull() ?: return null
        val minute = match.groupValues[2].toIntOrNull() ?: 0
        if (hour !in 0..23 || minute !in 0..59) return "Heure invalide, Monsieur."

        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour)
            putExtra(AlarmClock.EXTRA_MINUTES, minute)
            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            putExtra(AlarmClock.EXTRA_MESSAGE, "Réveil JARVIS")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return launch(context, intent)?.let {
            String.format(Locale.FRANCE, "Réveil réglé à %02d h %02d.", hour, minute)
        } ?: "Aucune application d'horloge ne répond sur ce téléphone."
    }

    private val TIMER_REQUEST = Regex(
        "(minuteur|compte[- ]?a[- ]?rebours|chronometre).*?(\\d+)\\s*(secondes?|sec|minutes?|min|heures?|h)\\b"
    )

    private fun timer(context: Context, text: String): String? {
        val match = TIMER_REQUEST.find(text) ?: return null
        val amount = match.groupValues[2].toIntOrNull() ?: return null
        val unit = match.groupValues[3]
        val seconds = when {
            unit.startsWith("se") -> amount
            unit.startsWith("min") -> amount * 60
            else -> amount * 3600
        }
        if (seconds !in 1..86_400) return "Durée invalide, Monsieur."

        val label = when {
            unit.startsWith("se") -> "$amount seconde(s)"
            unit.startsWith("min") -> "$amount minute(s)"
            else -> "$amount heure(s)"
        }
        val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
            putExtra(AlarmClock.EXTRA_LENGTH, seconds)
            putExtra(AlarmClock.EXTRA_MESSAGE, "Minuteur JARVIS")
            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return launch(context, intent)?.let { "Minuteur de $label lancé." }
            ?: "Aucune application d'horloge ne répond sur ce téléphone."
    }

    /* ------------------------------------------------------------------ */
    /* Lampe torche                                                       */
    /* ------------------------------------------------------------------ */

    private fun torch(context: Context, text: String): String? {
        val on = Regex("\\b(allume|active|ouvre)\\b.*\\b(lampe|torche|flash)\\b").containsMatchIn(text) ||
            text == "lampe" || text == "torche" || text == "lampe torche"
        val off = Regex("\\b(eteins|eteindre|coupe|desactive|ferme)\\b.*\\b(lampe|torche|flash)\\b").containsMatchIn(text)
        val toggle = Regex("\\b(bascule|inverse|toggle)\\b.*\\b(lampe|torche)\\b").containsMatchIn(text)
        if (!on && !off && !toggle) return null

        val manager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: return "Gestion de la lampe indisponible."
        val target = manager.cameraIdList.firstOrNull { id ->
            runCatching {
                manager.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            }.getOrDefault(false)
        } ?: return "Ce téléphone n'a pas de flash utilisable."

        val desired = when {
            toggle -> !torchOn
            off -> false
            else -> true
        }
        return runCatching {
            manager.setTorchMode(target, desired)
            torchOn = desired
            if (desired) "Lampe allumée." else "Lampe éteinte."
        }.getOrElse { "La lampe est occupée par une autre application." }
    }

    /* ------------------------------------------------------------------ */
    /* Volume                                                             */
    /* ------------------------------------------------------------------ */

    private fun volume(context: Context, text: String): String? {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return null

        val mute = Regex("\\b(coupe|silence|muet|mute)\\b.*\\b(son|volume)\\b").containsMatchIn(text) ||
            text == "mode silencieux"
        val unmute = Regex("\\b(remets|retablis|active)\\b.*\\b(son|volume)\\b").containsMatchIn(text)
        val up = Regex("\\b(monte|augmente|plus fort|hausse)\\b.*\\b(son|volume)\\b").containsMatchIn(text)
        val down = Regex("\\b(baisse|reduis|moins fort|diminue)\\b.*\\b(son|volume)\\b").containsMatchIn(text)

        if (mute) {
            return runCatching {
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, AudioManager.FLAG_SHOW_UI)
                "Son coupé."
            }.getOrNull()
        }
        if (unmute) {
            return runCatching {
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI)
                "Son rétabli."
            }.getOrNull()
        }
        if (up || down) {
            return runCatching {
                audio.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    if (up) AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER,
                    AudioManager.FLAG_SHOW_UI,
                )
                val current = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                "Volume à ${Math.round(current * 100f / max)} %."
            }.getOrNull()
        }
        return null
    }

    /* ------------------------------------------------------------------ */
    /* Batterie                                                           */
    /* ------------------------------------------------------------------ */

    private fun battery(context: Context, text: String): String? {
        val asks = Regex(
            "^(batterie|niveau (de |d' )?(la )?batterie|etat (de |d' )?(la )?batterie|" +
                "pourcentage (de |d' )?(la )?batterie|combien (de |d' )?batterie|" +
                "combien (il )?reste (de |d' )?batterie|batterie restante)$"
        ).containsMatchIn(text)
        if (!asks) return null

        val manager = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            ?: return "Niveau de batterie indisponible."
        val level = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        if (level !in 0..100) return "Niveau de batterie indisponible."
        return "Batterie à $level %."
    }

    /* ------------------------------------------------------------------ */
    /* SMS (pré-rempli, jamais envoyé)                                    */
    /* ------------------------------------------------------------------ */

    private val SMS_REQUEST = Regex(
        "(?i)^(envoie|écris|ecris|rédige|redige|prépare|prepare)\\s+(un\\s+|une\\s+)?(sms|texto)\\s+" +
            "(a|à|au|a la|à la|pour)\\s+(.+)$"
    )

    private val SMS_SPLIT = Regex("(?i)\\s+(disant|contenant|avec le texte|pour dire|:)\\s+")

    private fun sms(context: Context, raw: String): String? {
        val match = SMS_REQUEST.find(raw.trim()) ?: return null
        val rest = match.groupValues[5].trim()
        if (rest.isBlank()) return null
        val parts = SMS_SPLIT.split(rest, limit = 2)
        val target = parts.firstOrNull()?.trim().orEmpty()
        val body = parts.getOrNull(1)?.trim().orEmpty()
        if (target.isBlank()) return null

        val hit = runCatching { resolveContact(context, target) }.getOrNull()
        // Un nom sans contact résolu n'aboutirait qu'à un SMS vide : refus honnête.
        if (hit == null && target.any { it.isLetter() }) {
            return "Aucun contact trouvé pour « $target »."
        }
        val number = hit?.number ?: target
        val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$number")).apply {
            if (body.isNotBlank()) putExtra("sms_body", body)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return launch(context, intent)?.let {
            val who = hit?.name ?: target
            if (body.isBlank()) "SMS préparé pour $who : à rédiger et valider."
            else "SMS préparé pour $who : à valider avant envoi."
        } ?: "Aucune application de SMS ne répond sur ce téléphone."
    }

    /* ------------------------------------------------------------------ */
    /* Itinéraire                                                         */
    /* ------------------------------------------------------------------ */

    private val NAV_REQUEST = Regex(
        "(?i)^(navigue|guide[- ]moi|emmene[- ]moi|itineraire|route|aller a|aller à)\\b(.+)$"
    )

    private fun navigate(context: Context, raw: String): String? {
        val match = NAV_REQUEST.find(raw.trim()) ?: return null
        var destination = match.groupValues[2]
            .replace(Regex("(?i)^\\s*(vers|a|à|au|aux|jusqu'a|jusqu'à|jusque)\\s+"), "")
            .trim()
        if (destination.isBlank()) return null
        destination = destination.trimEnd('.', '!', '?', ' ')

        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode(destination))).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return launch(context, intent)?.let { "Itinéraire vers $destination ouvert." }
            ?: "Aucune application de cartes ne répond sur ce téléphone."
    }

    /* ------------------------------------------------------------------ */
    /* Ouverture d'application                                            */
    /* ------------------------------------------------------------------ */

    private val OPEN_REQUEST = Regex(
        "^(ouvre|ouvrir|lance|lancer|demarre|demarrer|start)\\s+" +
            "(l'application\\s+|l'appli\\s+|l'app\\s+|application\\s+|appli\\s+|app\\s+)?(.+)$"
    )

    private val OPEN_BLOCKLIST = listOf(
        "coffre", "reglage", "parametre", "serveur", "bureau", "dossier", "fichier",
        "video", "mail", "courriel", "itineraire", "wifi", "bluetooth", "portail",
    )

    private fun openApp(context: Context, text: String): String? {
        val match = OPEN_REQUEST.find(text) ?: return null
        var query = match.groupValues[3]
            .replace(Regex("\\s+(s'il te plait|stp|svp|merci)$"), "")
            .removePrefix("l'")
            .trim()
        if (query.length < 3) return null
        if (OPEN_BLOCKLIST.any { query.contains(it) }) return null
        // « ouvre mes photos/vidéos » = onglet JARVIS, pas l'application Photos.
        val genericTab = Regex(
            "^(?:(?:mes|mon|ma|les|la|le)\\s+)?(?:photos?|images?|albums?|videos?|films?|" +
                "galerie|pellicule|mails?|courriels?|messages?|coffre|reglages?|serveur)$",
            RegexOption.IGNORE_CASE,
        )
        if (genericTab.matches(query.trim())) return null
        // « ouvre la note/le rendez-vous X » concerne le carnet JARVIS, pas une
        // application dont le nom contient « note ». « ouvre Notes » reste local.
        val vaultTarget = Regex("\\b(note|notes|agenda|rendez[- ]?vous|rdv)\\b", RegexOption.IGNORE_CASE)
        if (vaultTarget.containsMatchIn(query) && query.trim().split(Regex("\\s+")).size > 1) return null

        val pm = context.packageManager
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = runCatching { pm.queryIntentActivities(launcher, 0) }.getOrDefault(emptyList())
            .mapNotNull { info ->
                val activity = info.activityInfo ?: return@mapNotNull null
                AppTarget(
                    label = info.loadLabel(pm)?.toString().orEmpty(),
                    pkg = activity.packageName,
                    activity = activity.name,
                )
            }
        if (apps.isEmpty()) return null

        val chosen = apps.firstOrNull { normalize(it.label) == query }
            ?: apps.firstOrNull { normalize(it.label).startsWith(query) }
            ?: apps.firstOrNull {
                normalize(it.label).contains(query) || normalize(it.pkg).contains(query)
            }
            ?: return null

        val intent = pm.getLaunchIntentForPackage(chosen.pkg)
            ?: Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
                setClassName(chosen.pkg, chosen.activity)
            }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return launch(context, intent)?.let { "J'ouvre ${chosen.label}." }
            ?: "Impossible d'ouvrir ${chosen.label}."
    }

    /* ------------------------------------------------------------------ */

    private fun launch(context: Context, intent: Intent): Unit? =
        runCatching { context.startActivity(intent) }.getOrNull()
}

package com.jarvis.homeserver

import android.content.Context
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.Manifest
import android.speech.RecognizerIntent
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Base64
import android.util.Log
import android.util.LruCache
import android.widget.VideoView
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.jarvis.homeserver.data.EmailPreset
import com.jarvis.homeserver.data.EmailPresets
import com.jarvis.homeserver.data.OfflineQueue
import com.jarvis.homeserver.data.PhotoThumbDiskCache
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.EmailDraft
import com.jarvis.homeserver.network.JarvisAlbum
import com.jarvis.homeserver.network.JarvisApiManager
import com.jarvis.homeserver.network.JarvisDocument
import com.jarvis.homeserver.network.JarvisEmail
import com.jarvis.homeserver.network.JarvisEmailAccount
import com.jarvis.homeserver.network.JarvisEmailConfig
import com.jarvis.homeserver.network.JarvisInbox
import com.jarvis.homeserver.network.JarvisLearningEntry
import com.jarvis.homeserver.network.JarvisMemoryEntry
import com.jarvis.homeserver.network.JarvisMediaSummary
import com.jarvis.homeserver.network.JarvisPlan
import com.jarvis.homeserver.network.JarvisPermission
import com.jarvis.homeserver.network.JarvisPhoto
import com.jarvis.homeserver.network.JarvisSyncStatus
import com.jarvis.homeserver.network.JarvisTelemetry
import com.jarvis.homeserver.network.JarvisTrashItem
import com.jarvis.homeserver.network.JarvisUpload
import com.jarvis.homeserver.network.JarvisVaultItem
import com.jarvis.homeserver.network.JarvisVaultSummary
import com.jarvis.homeserver.network.JarvisBot
import com.jarvis.homeserver.network.JarvisBotReport
import com.jarvis.homeserver.network.JarvisVideo
import com.jarvis.homeserver.voice.VoiceConversation
import com.jarvis.homeserver.voice.VoiceForegroundService
import com.jarvis.homeserver.voice.VoicePhase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.text.SimpleDateFormat
import java.io.File

/** Demande de suppression en attente de confirmation dans l'onglet MAILS. */
data class MailDeletionRequest(val ids: List<String>, val mode: String)

data class JarvisTtsVoiceOption(val id: String, val label: String)

class MainActivity : ComponentActivity(), TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = null
    private var synthTest = false
    private val ttsVoiceOptionsState = mutableStateOf(listOf(JarvisTtsVoiceOption("auto", "Auto (masculine)")))
    private val ttsSelectedVoiceState = mutableStateOf("auto")

    /**
     * Rappel branché par l'écran Compose : le moteur vocal signale le début et la fin
     * réelle de la synthèse, afin que l'écoute continue reprenne au bon moment.
     */
    var speechStartedHandler: (() -> Unit)? = null
    var speechFinishedHandler: (() -> Unit)? = null

    /**
     * Ordre livré à une activité déjà ouverte. `am start` ne repasse pas par `onCreate` :
     * sans ce canal, l'ordre était purement ignoré tant que l'app tournait.
     */
    private val liveOrderState = mutableStateOf<LiveOrder?>(null)
    private var liveOrderSeq = 0L

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val order = intent.getStringExtra("order")
        if (order.isNullOrBlank()) return
        liveOrderSeq += 1
        liveOrderState.value = LiveOrder(order, liveOrderSeq)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        synthTest = intent?.getBooleanExtra("synthtest", false) ?: false
        tts = TextToSpeech(this, this)
        // Maintient la liaison serveur même quand une autre application prend le
        // premier plan. Sans ce service, HyperOS tue le processus et tout se déconnecte.
        com.jarvis.homeserver.service.JarvisLinkService.start(this)
        setContent {
            MaterialTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = Color(0xFF030712)
                ) {
                    JarvisHudDashboard(
                        initialTab = intent?.getIntExtra("tab", 0) ?: 0,
                        initialOrder = intent?.getStringExtra("order"),
                        initialSync = intent?.getBooleanExtra("fullsync", false) ?: false,
                        initialPhotoIndex = intent?.getIntExtra("photo", 0) ?: 0,
                        initialPhotoAction = intent?.getStringExtra("photoaction"),
                        liveOrder = liveOrderState,
                        onSpeak = { speakOut(it) },
                        ttsVoiceOptions = ttsVoiceOptionsState,
                        selectedTtsVoice = ttsSelectedVoiceState,
                        onSelectTtsVoice = { applyTtsVoice(it, speakSample = true) },
                        onTestTtsVoice = { speakOut("Bonjour, Monsieur. Je suis JARVIS, à votre service.") },
                    )
                }
            }
        }
    }

    override fun onInit(status: Int) {
        if (status != TextToSpeech.SUCCESS) {
            Log.w("JarvisHUD", "Synthèse vocale indisponible (status=$status)")
            return
        }
        val engine = tts ?: return
        val frenchVoices = availableFrenchVoices(engine)
        frenchVoices.forEach { voice ->
            Log.i("JarvisHUD", "voix FR disponible : ${voice.name} | locale=${voice.locale} | qualité=${voice.quality}")
        }

        val languageResult = engine.setLanguage(Locale.FRENCH)
        if (languageResult == TextToSpeech.LANG_MISSING_DATA || languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
            Log.w("JarvisHUD", "Français non supporté par le moteur TTS (code=$languageResult)")
        }

        refreshTtsVoiceOptions(engine, frenchVoices)
        val saved = getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
            .getString(TTS_VOICE_PREF_KEY, "auto") ?: "auto"
        applyTtsVoice(saved, speakSample = false)

        // Parole d'assistant : volume et routage audio prévisibles, y compris en appel.
        runCatching {
            engine.setAudioAttributes(
                android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
        }

        installSpeechListener(engine)

        if (synthTest) {
            probeFrenchVoices(engine, frenchVoices)
        }
    }

    private fun availableFrenchVoices(engine: TextToSpeech): List<Voice> = try {
        engine.voices
            ?.filter { it.locale.language.equals("fr", ignoreCase = true) }
            ?.sortedWith(compareBy<Voice>({ it.locale.toLanguageTag() }, { it.name }))
            ?: emptyList()
    } catch (e: Exception) {
        Log.w("JarvisHUD", "Liste des voix indisponible : ${e.message}")
        emptyList()
    }

    private fun refreshTtsVoiceOptions(engine: TextToSpeech, frenchVoices: List<Voice> = availableFrenchVoices(engine)) {
        val options = mutableListOf(JarvisTtsVoiceOption("auto", "Auto (masculine)"))
        options += frenchVoices.map { voice ->
            val quality = when {
                !voice.isNetworkConnectionRequired && voice.quality >= Voice.QUALITY_HIGH -> "locale"
                voice.isNetworkConnectionRequired -> "réseau"
                else -> "standard"
            }
            val genderHint = if (MALE_VOICE_PATTERN.containsMatchIn(voice.name.lowercase(Locale.ROOT))) "M" else "?"
            JarvisTtsVoiceOption(
                id = voice.name,
                label = "${voice.locale.toLanguageTag()} · ${voice.name} [$genderHint/$quality]",
            )
        }
        ttsVoiceOptionsState.value = options
        val selected = getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
            .getString(TTS_VOICE_PREF_KEY, "auto") ?: "auto"
        ttsSelectedVoiceState.value = options.firstOrNull { it.id == selected }?.id ?: "auto"
    }

    private fun applyTtsVoice(voiceId: String, speakSample: Boolean) {
        val engine = tts ?: return
        val frenchVoices = availableFrenchVoices(engine)
        val selected = if (voiceId == "auto") {
            val measuredMaleNames = listOf(
                "fr-fr-x-frb-local",
                "fr-fr-x-frd-local",
                "fr-ca-x-cad-local",
                "fr-fr-x-frb",
                "fr-fr-x-frd",
                "fr-ca-x-cad",
            )
            measuredMaleNames.firstNotNullOfOrNull { wanted ->
                frenchVoices.firstOrNull { it.name.equals(wanted, ignoreCase = true) }
            } ?: frenchVoices.firstOrNull { voice ->
                MALE_VOICE_PATTERN.containsMatchIn(voice.name.lowercase(Locale.ROOT))
            }
        } else {
            frenchVoices.firstOrNull { it.name == voiceId }
        }

        val appliedId = if (selected != null) {
            val applied = runCatching { engine.setVoice(selected) }.getOrDefault(TextToSpeech.ERROR)
            Log.i("JarvisHUD", "Voix TTS sélectionnée: ${selected.name} (appliquée=$applied)")
            // Pose de majordome : légèrement grave, débit quasi naturel.
            engine.setPitch(0.93f)
            engine.setSpeechRate(0.98f)
            if (voiceId == "auto") "auto" else selected.name
        } else {
            Log.i("JarvisHUD", "Voix TTS: repli voix française par défaut")
            engine.setPitch(0.88f)
            engine.setSpeechRate(0.97f)
            "auto"
        }

        getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE).edit()
            .putString(TTS_VOICE_PREF_KEY, appliedId)
            .apply()
        ttsSelectedVoiceState.value = appliedId
        if (speakSample) {
            speakOut("Voix sélectionnée. Bonjour, Monsieur.")
        }
    }

    /**
     * Signale les débuts et fins réels de synthèse pour l'identifiant utilisé par les réponses.
     * Les autres identifiants (sonde de voix) sont ignorés.
     */
    private fun installSpeechListener(engine: TextToSpeech) {
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                // Première phrase (identifiant suffixé #0) ou réponse d'une seule phrase.
                if (utteranceId == TTS_UTTERANCE_ID || utteranceId == "$TTS_UTTERANCE_ID#0") {
                    runOnUiThread { speechStartedHandler?.invoke() }
                }
            }

            override fun onDone(utteranceId: String?) {
                if (utteranceId == TTS_UTTERANCE_ID) {
                    runOnUiThread { speechFinishedHandler?.invoke() }
                }
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                if (utteranceId == TTS_UTTERANCE_ID) {
                    runOnUiThread { speechFinishedHandler?.invoke() }
                }
            }
        })
    }

    /**
     * Sonde de diagnostic : synthétise la même phrase avec chaque voix française dans un WAV,
     * afin de mesurer objectivement la hauteur (F0) et choisir une voix masculine. Aucune
     * conclusion n'est tirée sans la mesure : les fichiers sont analysés hors de l'application.
     */
    private fun probeFrenchVoices(engine: TextToSpeech, voices: List<Voice>) {
        val targets = voices.distinctBy { it.name }
        val dir = File(getExternalFilesDir(null), "voice-probe").apply { mkdirs() }
        Log.i("JarvisHUD", "SONDE voix : ${targets.size} voix françaises, dossier=${dir.absolutePath}")
        var index = 0

        fun synthesizeNext() {
            if (index >= targets.size) {
                Log.i("JarvisHUD", "SONDE terminée : ${targets.size} fichiers WAV dans ${dir.absolutePath}")
                installSpeechListener(engine)
                return
            }
            val voice = targets[index]
            index += 1
            val file = File(dir, "${voice.name}.wav")
            engine.voice = voice
            val params = Bundle().apply {
                putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, voice.name)
            }
            val code = engine.synthesizeToFile(
                "Bonjour, je suis Jarvis, votre assistant personnel.",
                params,
                file,
                voice.name,
            )
            Log.i("JarvisHUD", "SONDE ${voice.name} | code=$code | fichier=${file.absolutePath}")
        }

        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) = synthesizeNext()
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = synthesizeNext()
        })
        synthesizeNext()
    }

    /**
     * Texte réellement prononcé. Le moteur ne sait ni lire le balisage, ni les
     * unités, ni les horaires : tout est converti en mots français avant synthèse.
     */
    private fun speechNaturalise(text: String): String {
        var s = text
            .replace(Regex("```[\\s\\S]*?```"), " ")
            .replace(Regex("`([^`]*)`"), "${'$'}1")
            .replace(Regex("!?\\[([^\\]]*)\\]\\([^)]*\\)"), "${'$'}1")
            .replace(Regex("https?://\\S+"), " lien à l'écran ")
            .replace(Regex("[*_#>|]+"), " ")
            .replace(Regex("(?m)^[ \\t]*([-–—•·]|\\d+[.)])[ \\t]+"), ", ")
            .replace(Regex("[•·]"), ", ")
            .replace(Regex("\\(([^()]*)\\)"), ", ${'$'}1, ")
            .replace(Regex("\\bJ\\.?A\\.?R\\.?V\\.?I\\.?S\\.?\\b", RegexOption.IGNORE_CASE), "Jarvis")
            .replace(Regex("\\bMM\\.\\s"), "Messieurs ")
            .replace(Regex("\\bM\\.\\s"), "Monsieur ")
            .replace(Regex("\\bMme\\b"), "Madame")
            .replace(Regex("(\\d{1,2}):(\\d{2})"), "${'$'}1 heures ${'$'}2")
            .replace(Regex("(\\d)\\s?h(\\d{2})\\b"), "${'$'}1 heures ${'$'}2")
            .replace(Regex("(\\d)\\s?h\\b"), "${'$'}1 heures")
            .replace(Regex("(\\d)\\s?%"), "${'$'}1 pour cent")
            .replace(Regex("(\\d)\\s?€"), "${'$'}1 euros")
            .replace(Regex("(\\d)\\s?°C?"), "${'$'}1 degrés")
            .replace(Regex("(\\d)\\s?km/h\\b", RegexOption.IGNORE_CASE), "${'$'}1 kilomètres heure")
            .replace(Regex("(\\d)\\s?km\\b", RegexOption.IGNORE_CASE), "${'$'}1 kilomètres")
            .replace(Regex("(\\d)\\s?Go\\b"), "${'$'}1 gigaoctets")
            .replace(Regex("(\\d)\\s?Mo\\b"), "${'$'}1 mégaoctets")
            .replace(Regex("(\\d)\\s?m\\b"), "${'$'}1 mètres")
            .replace(Regex("→"), " vers ")
            .replace(Regex("[«»\"]"), " ")
            .replace(Regex("\\s*;\\s*"), ", ")
            .replace(Regex("\\s*:\\s*"), ", ")
            .replace(Regex("\\s*/\\s*"), " ")
            .replace(Regex("([,.!?…])\\1+"), "${'$'}1")
            .replace(Regex("[ \\t]+"), " ")
            .replace(Regex("\\s+([,.!?…])"), "${'$'}1")
            .trim()
        s = s.replace(Regex(",\\s*,"), ",")
        return s
    }

    /**
     * Phrases réellement prononcées, regroupées en blocs courts : le moteur garde
     * ainsi une prosodie continue au lieu de hacher chaque phrase.
     */
    private fun speechSentences(text: String): List<String> {
        val cleaned = speechNaturalise(text)
        if (cleaned.isBlank()) return emptyList()
        val blocks = mutableListOf<String>()
        var current = StringBuilder()
        for (sentence in cleaned.split(Regex("(?<=[.!?…])\\s+")).map { it.trim() }.filter { it.isNotEmpty() }) {
            when {
                current.isEmpty() -> current.append(sentence)
                current.length + sentence.length + 1 <= 220 -> current.append(' ').append(sentence)
                else -> {
                    blocks.add(current.toString())
                    current = StringBuilder(sentence)
                }
            }
            if (current.length > 400) {
                blocks.add(current.toString())
                current = StringBuilder()
            }
        }
        if (current.isNotEmpty()) blocks.add(current.toString())
        return blocks.take(6)
    }

    private fun speakOut(text: String) {
        val engine = tts
        val sentences = speechSentences(text)
        if (engine == null || sentences.isEmpty()) {
            // Aucun moteur : le mode appel doit tout de même reprendre l'écoute.
            speechFinishedHandler?.invoke()
            return
        }
        var started = TextToSpeech.SUCCESS
        sentences.forEachIndexed { index, sentence ->
            val mode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            // Seule la dernière phrase porte l'identifiant de fin : l'écoute reprend au bon moment.
            val id = if (index == sentences.lastIndex) TTS_UTTERANCE_ID else "$TTS_UTTERANCE_ID#$index"
            val code = engine.speak(sentence, mode, null, id)
            if (code != TextToSpeech.SUCCESS) started = code
        }
        if (started != TextToSpeech.SUCCESS) {
            Log.w("JarvisHUD", "Synthèse refusée par le moteur (code=$started) : reprise d'écoute.")
            speechFinishedHandler?.invoke()
        }
    }

    /** Coupe réellement la voix en cours, sans attendre la fin de la phrase. */
    fun stopSpeaking() {
        tts?.stop()
    }

    override fun onDestroy() {
        speechStartedHandler = null
        speechFinishedHandler = null
        tts?.stop()
        tts?.shutdown()
        super.onDestroy()
    }

    private companion object {
        const val TTS_UTTERANCE_ID = "JARVIS_TTS"
        const val TTS_VOICE_PREF_KEY = "jarvis_tts_voice"

        /**
         * Les moteurs TTS Android n'exposent pas le genre d'une voix. On cible donc les noms
         * masculins connus (Google, Samsung, Xiaomi, Pico), avec un pitch grave en repli.
         */
        val MALE_VOICE_PATTERN = Regex(
            "male|homme|mascul|thomas|paul|daniel|henri|hugo|matthieu|jean|louis|gabriel|arthur|nicolas|alexandre",
            RegexOption.IGNORE_CASE,
        )
    }
}

private const val ONBOARDING_DONE_KEY = "onboarding_done_v1"

@Composable
fun JarvisHudDashboard(
    initialTab: Int = 0,
    initialOrder: String? = null,
    initialSync: Boolean = false,
    initialPhotoIndex: Int = 0,
    initialPhotoAction: String? = null,
    liveOrder: State<LiveOrder?> = mutableStateOf(null),
    onSpeak: (String) -> Unit,
    ttsVoiceOptions: State<List<JarvisTtsVoiceOption>> = mutableStateOf(listOf(JarvisTtsVoiceOption("auto", "Auto (masculine)"))),
    selectedTtsVoice: State<String> = mutableStateOf("auto"),
    onSelectTtsVoice: (String) -> Unit = {},
    onTestTtsVoice: () -> Unit = {},
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var selectedTab by remember { mutableStateOf(initialTab.coerceIn(0, 10)) }
    val tabTitles = listOf(
        "COCKPIT", "MAILS", "PHOTOS", "VIDÉO", "SERVEUR", "RÉGLAGES", "COFFRE", "DOCS", "BOTS", "OBSERVATION",
        "LOCAL"
    )

    var connectionStatus by remember { mutableStateOf("Initialisation de la liaison…") }
    var activeEndpoint by remember { mutableStateOf("Analyse des nœuds…") }
    /** Dernière sonde réelle, pour diagnostiquer les micro-coupures. */
    var lastPingLabel by remember { mutableStateOf("—") }
    /** Phrase secrète du coffre : saisie locale, jamais affichée après envoi. */
    var vaultPassphraseInput by remember { mutableStateOf("") }
    var vaultEncryption by remember { mutableStateOf("AES-256-GCM") }
    var isConnected by remember { mutableStateOf(false) }
    var isThinking by remember { mutableStateOf(false) }
    var inputText by remember { mutableStateOf("") }
    var pendingCount by remember { mutableStateOf(0) }
    // Appel téléphonique : ACTION_DIAL uniquement, jamais d'appel automatique.
    var callInput by remember { mutableStateOf("") }
    var callMessage by remember { mutableStateOf<String?>(null) }
    var callMessageIsError by remember { mutableStateOf(false) }
    // Annuaire Messenger et domotique Alexa : liens publics, aucun compte ni secret.
    var messengerContacts by remember { mutableStateOf(MessengerDirectory.load(context)) }
    var messengerNameInput by remember { mutableStateOf("") }
    var messengerUrlInput by remember { mutableStateOf("") }
    var messengerMessage by remember { mutableStateOf<String?>(null) }
    var messengerMessageIsError by remember { mutableStateOf(false) }
    var alexaInput by remember { mutableStateOf("") }
    var alexaMessage by remember { mutableStateOf<String?>(null) }
    var alexaMessageIsError by remember { mutableStateOf(false) }
    var telemetry by remember { mutableStateOf<JarvisTelemetry?>(null) }
    var emails by remember { mutableStateOf<List<JarvisEmail>>(emptyList()) }
    var albums by remember { mutableStateOf<List<JarvisAlbum>>(emptyList()) }
    var dataMessage by remember { mutableStateOf<String?>(null) }
    var photoUploadMessage by remember { mutableStateOf<String?>(null) }
    var photoUploadError by remember { mutableStateOf(false) }
    var isUploadingPhoto by remember { mutableStateOf(false) }
    var permissions by remember { mutableStateOf<List<JarvisPermission>>(emptyList()) }
    var learningEntries by remember { mutableStateOf<List<JarvisLearningEntry>>(emptyList()) }
    var memoryMirror by remember { mutableStateOf<List<JarvisMemoryEntry>>(emptyList()) }
    var lastPlan by remember { mutableStateOf<JarvisPlan?>(null) }
    var lastMemoryMirrorFetch by remember { mutableStateOf(0L) }
    var settingsMessage by remember { mutableStateOf<String?>(null) }
    var learningInput by remember { mutableStateOf("") }
    var isSavingSettings by remember { mutableStateOf(false) }
    var documents by remember { mutableStateOf<List<JarvisDocument>>(emptyList()) }
    var documentFolders by remember { mutableStateOf<List<String>>(emptyList()) }
    var currentDocumentFolder by remember { mutableStateOf("") }
    var documentMessage by remember { mutableStateOf<String?>(null) }
    var documentMessageIsError by remember { mutableStateOf(false) }
    var isLoadingDocuments by remember { mutableStateOf(false) }
    var newDocumentFolderName by remember { mutableStateOf("") }
    var deleteSourceAfterImport by remember { mutableStateOf(false) }
    var sealDocumentsAfterImport by remember { mutableStateOf(false) }
    var syncStatus by remember { mutableStateOf<JarvisSyncStatus?>(null) }
    var syncMessage by remember { mutableStateOf<String?>(null) }
    var isSyncing by remember { mutableStateOf(false) }
    var isUploadingDocuments by remember { mutableStateOf(false) }
    var settingsInput by remember { mutableStateOf("") }
    var isListening by remember { mutableStateOf(false) }
    var isSyncingMail by remember { mutableStateOf(false) }
    var emailConfig by remember { mutableStateOf<JarvisEmailConfig?>(null) }
    var emailDraft by remember { mutableStateOf(EmailDraft()) }
    var showEmailSetup by remember { mutableStateOf(false) }
    var emailConfigMessage by remember { mutableStateOf<String?>(null) }
    var isSavingEmailConfig by remember { mutableStateOf(false) }
    // Multi-comptes : liste réelle côté serveur, compte affiché dans MAILS et compte en cours d'édition.
    var emailAccounts by remember { mutableStateOf<List<JarvisEmailAccount>>(emptyList()) }
    var selectedEmailAccountId by remember { mutableStateOf<String?>(null) }
    var emailSetupAccountId by remember { mutableStateOf<String?>(null) }
    var pendingDeleteEmailAccount by remember { mutableStateOf<JarvisEmailAccount?>(null) }
    var mailInbox by remember { mutableStateOf<JarvisInbox?>(null) }
    var mailQuery by remember { mutableStateOf("") }
    // Bots internes serveur
    var bots by remember { mutableStateOf<List<JarvisBot>>(emptyList()) }
    var botReports by remember { mutableStateOf<List<JarvisBotReport>>(emptyList()) }
    var botMessage by remember { mutableStateOf<String?>(null) }
    var botMessageIsError by remember { mutableStateOf(false) }
    var isBotBusy by remember { mutableStateOf(false) }
    var newBotName by remember { mutableStateOf("") }
    var newBotMission by remember { mutableStateOf("") }
    var newBotAutonomy by remember { mutableStateOf("idle") }
    var editingBotId by remember { mutableStateOf<String?>(null) }
    var mailFilter by remember { mutableStateOf("all") }
    var mailSort by remember { mutableStateOf("recent") }
    var selectedMailIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var mailActionMessage by remember { mutableStateOf<String?>(null) }
    var mailActionIsError by remember { mutableStateOf(false) }
    var isMailActionBusy by remember { mutableStateOf(false) }
    var pendingMailDeletion by remember { mutableStateOf<MailDeletionRequest?>(null) }

    /* --- Photothèque réelle : recherche, vignettes, gestion --- */
    var photos by remember { mutableStateOf<List<JarvisPhoto>>(emptyList()) }
    var photoQueryLabel by remember { mutableStateOf<String?>(null) }
    var photoSearchMessage by remember { mutableStateOf<String?>(null) }
    var photoSearchError by remember { mutableStateOf(false) }
    var isSearchingPhotos by remember { mutableStateOf(false) }
    /** Pagination : total annoncé par le serveur et nombre déjà chargé. */
    var photoTotal by remember { mutableStateOf(0) }
    var photoOffset by remember { mutableStateOf(0) }
    var photoFromInput by remember { mutableStateOf("") }
    var photoToInput by remember { mutableStateOf("") }
    var photoQueryInput by remember { mutableStateOf("") }
    var selectedPhoto by remember { mutableStateOf<JarvisPhoto?>(null) }
    var photoActionMessage by remember { mutableStateOf<String?>(null) }
    var photoActionIsError by remember { mutableStateOf(false) }
    var isPhotoActionBusy by remember { mutableStateOf(false) }
    var photoViewerDescription by remember { mutableStateOf("") }
    var trashItems by remember { mutableStateOf<List<JarvisTrashItem>>(emptyList()) }
    var showTrash by remember { mutableStateOf(false) }

    /* --- Vidéothèque réelle : pellicule vidéo → serveur, liste et lecture --- */
    var videos by remember { mutableStateOf<List<JarvisVideo>>(emptyList()) }
    var videoMessage by remember { mutableStateOf<String?>(null) }
    var videoMessageIsError by remember { mutableStateOf(false) }
    var activeVideo by remember { mutableStateOf<JarvisVideo?>(null) }
    var isSyncingVideos by remember { mutableStateOf(false) }
    var videoProgressLabel by remember { mutableStateOf<String?>(null) }
    var mediaSummary by remember { mutableStateOf<JarvisMediaSummary?>(null) }

    /* --- Coffre-fort chiffré : résumé, liste réelle, scellement et ouverture --- */
    var vaultSummary by remember { mutableStateOf<JarvisVaultSummary?>(null) }
    var videoSearchQuery by remember { mutableStateOf("") }
    var vaultItems by remember { mutableStateOf<List<JarvisVaultItem>>(emptyList()) }
    var vaultMessage by remember { mutableStateOf<String?>(null) }
    var vaultMessageIsError by remember { mutableStateOf(false) }
    var isVaultBusy by remember { mutableStateOf(false) }
    var vaultProgressLabel by remember { mutableStateOf<String?>(null) }

    /* HyperOS gèle les apps en arrière-plan : proposer l'exemption batterie évite les coupures. */
    var batteryUnrestricted by remember { mutableStateOf(isBatteryUnrestricted(context)) }
    /* DNS cassé (DNS privé + Tailscale) : le dire clairement au lieu d'un faux « injoignable ». */
    var dnsAvailable by remember { mutableStateOf(true) }
    /* Conflit réel détecté avant la panne : DNS privé nommé + Tailscale actif. */
    var networkWarning by remember { mutableStateOf<String?>(null) }
    /* Ordre « synchronise mes photos/vidéos » reçu du serveur : traité après
       déclaration des fonctions de synchronisation (pas de référence avant). */
    var pendingMediaSync by remember { mutableStateOf<String?>(null) }
    var pendingPhotoSyncAfterVideos by remember { mutableStateOf(false) }
    /* Sauvegarde vocale de la pellicule : portée all / today / single. */
    var pendingPhotoBackup by remember { mutableStateOf<String?>(null) }
    var pendingBackupScope by remember { mutableStateOf<String?>(null) }
    var isBackingUpPhotos by remember { mutableStateOf(false) }
    // Automatisation debug : ouvre (et éventuellement sauvegarde) la n-ième photo trouvée.
    var pendingAutomationPhoto by remember {
        mutableStateOf(initialPhotoIndex.takeIf { it > 0 })
    }

    /* --- Mode appel vocal et prise en main --- */
    var voicePhase by remember { mutableStateOf(VoicePhase.IDLE) }
    var voicePartial by remember { mutableStateOf("") }
    var voiceTranscript by remember { mutableStateOf("") }
    var voiceNotice by remember { mutableStateOf<String?>(null) }
    var micGranted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    val voicePrefs = remember { context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE) }
    var onboardingVisible by remember {
        mutableStateOf(!voicePrefs.getBoolean(ONBOARDING_DONE_KEY, false))
    }
    var onboardingServerUrl by remember {
        mutableStateOf(
            JarvisApiManager.serverOverride()
                ?: BuildConfig.JARVIS_LAN_URL.ifBlank { "http://127.0.0.1:${BuildConfig.JARVIS_PORT}" }
        )
    }
    var onboardingProbeMessage by remember { mutableStateOf<String?>(null) }
    var onboardingProbeOk by remember { mutableStateOf(false) }
    var onboardingProbing by remember { mutableStateOf(false) }
    var contactsGranted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var alexaReady by remember { mutableStateOf(isAlexaAvailable(context)) }

    val logs = remember {
        mutableStateListOf(
            "[SYSTEME] Boot JARVIS Mobile Companion v5.1",
            "[RESILIENCE] File d'attente persistante (SharedPreferences) + WorkManager.",
            "[SYNTHÈSE VOCALE] Moteur de voix majordome prêt.",
            "[VOCAL] Dictée continue type appel : texte en direct, interprétation au silence.",
            "[SERVEUR] Recherche des endpoints LAN / USB / Tailscale…"
        )
    }
    // Mémoire locale de l'écran : persistée sur disque, sans secret ni pièce jointe.
    // Le miroir sémantique reste côté serveur (data/learning.json) ; ici, seulement
    // les 20 derniers échanges pour survivre à un redémarrage de l'application.
    val historyPrefs = remember { context.getSharedPreferences("jarvis_history", Context.MODE_PRIVATE) }
    val history = remember {
        mutableStateListOf<Pair<String, String>>().apply {
            val raw = historyPrefs.getString("exchanges", null)
            if (!raw.isNullOrBlank()) {
                try {
                    val array = org.json.JSONArray(raw)
                    for (i in 0 until array.length()) {
                        val item = array.optJSONArray(i) ?: continue
                        add(item.optString(0) to item.optString(1))
                    }
                } catch (_: Exception) {
                    // Historique illisible : on repart proprement, sans planter l'app.
                }
            }
            while (size > 20) removeAt(0)
        }
    }

    fun persistHistory() {
        val array = org.json.JSONArray()
        history.forEach { (role, text) ->
            array.put(org.json.JSONArray().put(role).put(text))
        }
        historyPrefs.edit().putString("exchanges", array.toString()).commit()
    }

    /** Ajoute un échange, applique la limite et sauvegarde en une seule opération. */
    fun recordExchange(user: String, jarvis: String) {
        // Aucun secret ne doit entrer dans l'historique envoyé au serveur.
        val safeUser = if (user.trim().lowercase().startsWith("mot de passe")) {
            "mot de passe email : [masqué]"
        } else {
            user
        }
        history.add("user" to safeUser)
        history.add("jarvis" to jarvis)
        while (history.size > 20) history.removeAt(0)
        persistHistory()
    }

    fun appendLog(line: String) {
        logs.add(0, line)
        while (logs.size > 250) {
            logs.removeAt(logs.lastIndex)
        }
        // Trace exploitable via `adb logcat -s JarvisHUD` sans avoir à regarder l'écran.
        Log.d("JarvisHUD", line)
    }

    fun reloadPending() {
        pendingCount = OfflineQueue.load(context).size
    }

    /**
     * Charge la liste réelle des comptes enregistrés côté serveur et sélectionne le
     * compte affiché (le principal par défaut). Aucun secret n'est renvoyé.
     */
    suspend fun loadEmailAccounts() {
        when (val result = JarvisApiManager.fetchEmailAccounts()) {
            is ApiResult.Success -> {
                emailAccounts = result.value
                val current = selectedEmailAccountId
                val next = result.value.firstOrNull { it.id == current }
                    ?: result.value.firstOrNull { it.primary }
                    ?: result.value.firstOrNull()
                selectedEmailAccountId = next?.id
            }
            is ApiResult.Failure -> Unit
        }
    }

    /**
     * Charge la configuration de la messagerie. Le mot de passe d'application
     * reste sur le serveur : l'API ne renvoie qu'un indicateur `configured`.
     */
    suspend fun loadEmailConfig() {
        when (val result = JarvisApiManager.fetchEmailConfig()) {
            is ApiResult.Success -> {
                emailConfig = result.value
                if (emailConfigMessage == null && result.value.note.isNotBlank()) {
                    emailConfigMessage = result.value.note
                }
            }
            is ApiResult.Failure -> Unit
        }
        loadEmailAccounts()
        if (!showEmailSetup) {
            emailAccounts.firstOrNull { it.id == selectedEmailAccountId }?.let {
                emailDraft = EmailDraft.from(it)
            }
        }
    }

    /** Boîte réelle du compte sélectionné (ou du principal si aucun). */
    suspend fun loadInbox(accountId: String? = selectedEmailAccountId, query: String = mailQuery, filter: String = mailFilter, sort: String = mailSort) {
        selectedMailIds = emptySet()
        when (val result = JarvisApiManager.fetchInbox(accountId, query = query, filter = filter, sort = sort)) {
            is ApiResult.Success -> {
                mailInbox = result.value
                emails = result.value.emails
                dataMessage = null
            }
            is ApiResult.Failure -> dataMessage = result.message
        }
    }

    fun cleanMailOrderText(value: String?): String =
        value?.trim()?.takeIf { it.isNotBlank() && it != "null" }.orEmpty()

    fun normalizeMailFilter(value: String): String = when (value.trim().lowercase()) {
        "urgent", "urgents", "prioritaire", "prioritaires" -> "urgent"
        "info", "informatif", "normal", "normaux" -> "info"
        "unread", "nonlu", "non lus", "non-lus", "pas lus" -> "unread"
        else -> "all"
    }

    fun normalizeMailSort(value: String): String = when (value.trim().lowercase()) {
        "urgent", "urgents", "priorite", "priorité", "importance" -> "urgent"
        "sender", "expediteur", "expéditeur", "from" -> "sender"
        else -> "recent"
    }

    /** Applique une demande JARVIS : recherche, filtre, tri et/ou sélection de courriels. */
    suspend fun applyEmailOrderDetails(details: org.json.JSONObject?) {
        val query = cleanMailOrderText(details?.optString("query"))
        val filter = normalizeMailFilter(cleanMailOrderText(details?.optString("filter")).ifBlank { "all" })
        val sort = normalizeMailSort(cleanMailOrderText(details?.optString("sort")).ifBlank { "recent" })
        val accountId = cleanMailOrderText(details?.optString("accountId"))
        val selectAll = details?.optBoolean("selectAll", false) == true
        val array = details?.optJSONArray("selectedIds")
        val requestedIds = if (array == null) null else (0 until array.length())
            .mapNotNull { array.optString(it).takeIf { id -> id.isNotBlank() && id != "null" } }
            .toSet()

        mailQuery = query
        mailFilter = filter
        mailSort = sort
        loadEmailAccounts()

        val targetAccount = accountId.takeIf { id -> emailAccounts.any { it.id == id } }
        if (targetAccount != null) {
            selectedEmailAccountId = targetAccount
            emailAccounts.firstOrNull { it.id == targetAccount }?.let { emailDraft = EmailDraft.from(it) }
        }
        val loadAccountId = targetAccount ?: selectedEmailAccountId

        loadInbox(accountId = loadAccountId, query = query, filter = filter, sort = sort)
        selectedMailIds = when {
            selectAll -> emails.map { it.id }.toSet()
            requestedIds != null -> requestedIds.intersect(emails.map { it.id }.toSet())
            else -> emptySet()
        }
        appendLog("[MAILS] Ordre appliqué : recherche='$query', filtre=$filter, tri=$sort, sélection=${selectedMailIds.size}.")
    }

    /** Ouvre une vraie recherche Google dans le navigateur du téléphone. */
    fun openGoogleSearch(query: String): Boolean {
        val url = "https://www.google.com/search?q=" + Uri.encode(query)
        return try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            Log.i("JarvisSearch", "Navigateur ouvert : $url")
            true
        } catch (e: Exception) {
            Log.w("JarvisSearch", "Ouverture du navigateur impossible : ${e.message}")
            false
        }
    }

    /** Ouvre le portail Bureau distant dans le navigateur du téléphone. */
    fun openRemoteDesktop(url: String): Boolean {
        return try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            Log.i("JarvisBureau", "Portail Bureau ouvert : $url")
            true
        } catch (e: Exception) {
            Log.w("JarvisBureau", "Ouverture du Bureau impossible : ${e.message}")
            false
        }
    }

    /**
     * Réponse immédiate sans serveur.
     * 1. Recherche réelle depuis le téléphone (DuckDuckGo, Wikipédia) : JARVIS ne reste pas muet.
     * 2. IA directe si une clé Gemini est embarquée dans l'APK.
     * 3. Navigateur pour une recherche explicite, sinon repli local honnête.
     */
    suspend fun answerWithoutServer(
        order: String,
        isSearch: Boolean = false,
        serverReachable: Boolean = false,
    ) {
        isThinking = true
        try {
            // Hors ligne : restituer d'abord une réponse réellement vérifiée
            // par le serveur, plutôt que d'en inventer une.
            val cached = com.jarvis.homeserver.data.ResponseCache.find(context, order)
            if (cached != null && cached.reply.isNotBlank()) {
                appendLog("[JARVIS • cache] ${cached.reply}")
                recordExchange(order, cached.reply)
                onSpeak("Réponse en cache. ${cached.reply}")
                return
            }

            val question = isSearch || JarvisApiManager.looksLikeQuestion(order)
            val query = if (isSearch) JarvisApiManager.searchQuery(order) else order

            if (question) {
                when (val web = JarvisApiManager.searchDirect(query)) {
                    is ApiResult.Success -> {
                        appendLog(web.value.details)
                        recordExchange(order, web.value.answer)
                        onSpeak(web.value.answer)
                        return
                    }
                    is ApiResult.Failure ->
                        appendLog("[INFO] Recherche téléphone indisponible : ${web.message}")
                }
            }

            val prompt = if (isSearch) JarvisApiManager.searchQuery(order) else order
            when (val direct = JarvisApiManager.geminiDirect(prompt, history.toList())) {
                is ApiResult.Success -> {
                    appendLog("[JARVIS • IA directe] ${direct.value}")
                    recordExchange(order, direct.value)
                    onSpeak(direct.value)
                }
                is ApiResult.Failure -> {
                    if (isSearch) {
                        // DNS cassé : ouvrir un navigateur ne servirait à rien, il échouerait aussi.
                        val dnsDown = JarvisApiManager.dnsUnavailable()
                        val opened = if (dnsDown) false else openGoogleSearch(prompt)
                        val message = when {
                            dnsDown ->
                                "Aucun nom de domaine ne se résout sur le téléphone : " +
                                    "DNS privé incompatible avec Tailscale. Passez DNS privé en " +
                                    "Automatique, dans Réseau et Internet, puis redemandez."
                            opened ->
                                "Moteurs du téléphone muets et aucune IA embarquée. " +
                                    "Recherche Google ouverte pour « $prompt »."
                            else ->
                                "Recherche impossible : ${direct.message} Aucun navigateur n'a pu être ouvert."
                        }
                        appendLog("[JARVIS • recherche] $message")
                        Log.i("JarvisSearch", "repli navigateur=$opened requete=$prompt dns=$(!dnsDown)")
                        onSpeak(message)
                    } else {
                        // Serveur joignable mais muet : ne pas annoncer une mise en file
                        // qui n'a pas eu lieu.
                        val local = if (serverReachable) {
                            "Le serveur a reçu l'ordre mais n'a pas produit de réponse vérifiée. " +
                                "Rien n'est en attente : reformulez ou réessayez."
                        } else {
                            OfflineOrderEngine.handle(context, order).reply
                        }
                        appendLog("[JARVIS • local] $local")
                        appendLog("[INFO] ${direct.message}")
                        onSpeak(local)
                    }
                }
            }
        } finally {
            isThinking = false
        }
    }

    /* ------------------------------------------------------------------ */
    /* Photothèque : recherche et gestion réelles                         */
    /* ------------------------------------------------------------------ */

    /** Recharge la liste des albums sans toucher au reste de l'écran. */
    fun refreshPhotoAlbums() {
        coroutineScope.launch {
            when (val result = JarvisApiManager.fetchAlbums()) {
                is ApiResult.Success -> albums = result.value
                is ApiResult.Failure -> Unit
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* Vidéothèque : synchronisation réelle du téléphone vers le serveur   */
    /* ------------------------------------------------------------------ */

    fun refreshVideos(refresh: Boolean = false) {
        coroutineScope.launch {
            when (val result = JarvisApiManager.fetchVideos(limit = 100, refresh = refresh)) {
                is ApiResult.Success -> {
                    videos = result.value
                    Log.i("JarvisVideo", "${videos.size} vidéo(s) chargée(s) depuis le serveur")
                }
                is ApiResult.Failure -> {
                    videoMessage = "Vidéos non listées : ${result.message}"
                    videoMessageIsError = true
                }
            }
            when (val summary = JarvisApiManager.fetchMediaSummary()) {
                is ApiResult.Success -> mediaSummary = summary.value
                is ApiResult.Failure -> Unit
            }
        }
    }

    /** Envoi réel des vidéos récentes de la pellicule, une par une, en flux direct. */
    fun runVideoSync() {
        if (isSyncingVideos) return
        coroutineScope.launch {
            isSyncingVideos = true
            videoMessageIsError = false
            videoProgressLabel = null
            videoMessage = "Recherche des vidéos sur le téléphone…"
            appendLog("[VIDÉO] Lecture de la pellicule vidéo.")

            val candidates = recentVideoUris(context, limit = 12)
            appendLog("[VIDÉO] ${candidates.size} vidéo(s) récente(s) lisible(s).")
            if (candidates.isEmpty()) {
                videoMessage =
                    "Aucune vidéo lisible : la permission « Vidéos » n'est peut-être pas accordée."
                videoMessageIsError = true
                isSyncingVideos = false
                return@launch
            }

            val alreadyOnServer = when (val listed = JarvisApiManager.fetchVideos(limit = 200, refresh = true)) {
                is ApiResult.Success -> listed.value.map { it.name }.toSet()
                is ApiResult.Failure -> emptySet()
            }

            var uploaded = 0
            var skipped = 0
            var failed = 0
            var lastError = ""

            candidates.forEachIndexed { index, item ->
                if (alreadyOnServer.contains(item.name)) {
                    skipped += 1
                    appendLog("[VIDÉO] Déjà sur le serveur, ignorée : ${item.name}")
                    return@forEachIndexed
                }
                videoProgressLabel =
                    "Envoi ${index + 1}/${candidates.size} — ${item.name} " +
                        "(${formatBytes(item.sizeBytes)})"
                when (
                    val result = JarvisApiManager.uploadVideoStream(
                        filename = item.name,
                        album = "Xiaomi_Video",
                        lengthBytes = item.sizeBytes,
                        openStream = { context.contentResolver.openInputStream(item.uri) },
                        onProgress = { sent ->
                            coroutineScope.launch {
                                videoProgressLabel =
                                    "Envoi ${index + 1}/${candidates.size} — " +
                                        "${formatBytes(sent)} / ${formatBytes(item.sizeBytes)}"
                            }
                        },
                    )
                ) {
                    is ApiResult.Success -> {
                        uploaded += 1
                        appendLog(
                            "[VIDÉO] ${result.value.name} — ${result.value.sizeLabel} " +
                                "réellement écrits sur le serveur."
                        )
                    }
                    is ApiResult.Failure -> {
                        failed += 1
                        lastError = result.message
                        appendLog("[VIDÉO] Échec ${item.name} : ${result.message}")
                    }
                }
            }

            videoProgressLabel = null
            refreshVideos(refresh = true)

            videoMessage = buildString {
                append("$uploaded vidéo(s) transférée(s), $skipped déjà présente(s), $failed échec(s).")
                if (lastError.isNotBlank()) append(" Dernière erreur : $lastError")
                if (mediaSummary?.uploadAllowed == false) {
                    append(" Permission « media.upload » désactivée sur le serveur.")
                }
            }
            videoMessageIsError = uploaded == 0 && failed > 0
            isSyncingVideos = false
            onSpeak(
                if (uploaded > 0) "$uploaded vidéo(s) transférée(s) sur le serveur."
                else "Aucune vidéo n'a pu être transférée."
            )
            // Ordre « photos et vidéos » : la pellicule photo passe après les vidéos,
            // jamais en parallèle, pour ne pas saturer le téléphone.
            if (pendingPhotoSyncAfterVideos) {
                pendingPhotoSyncAfterVideos = false
                pendingMediaSync = "photos"
            }
        }
    }

    val videoPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            runVideoSync()
        } else {
            videoMessage =
                "Permission « Vidéos » refusée : la pellicule vidéo ne peut pas être lue. " +
                    "Accordez-la dans les réglages Android de JARVIS."
            videoMessageIsError = true
            appendLog("[VIDÉO] Permission média vidéo refusée par le système.")
            if (pendingPhotoSyncAfterVideos) {
                pendingPhotoSyncAfterVideos = false
                pendingMediaSync = "photos"
            }
        }
    }

    fun startVideoSync() {
        val permission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_VIDEO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
        if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) {
            runVideoSync()
        } else {
            videoPermissionLauncher.launch(permission)
        }
    }

    /* Enregistrement caméra : l'URI est fournie par l'app caméra, donc aucune
       permission READ_MEDIA_VIDEO n'est nécessaire pour lire ce seul fichier. */
    var pendingRecordUri by remember { mutableStateOf<Uri?>(null) }

    val recordVideoLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uri = pendingRecordUri
        pendingRecordUri = null
        if (result.resultCode != android.app.Activity.RESULT_OK || uri == null) {
            videoMessage = "Enregistrement annulé."
            videoMessageIsError = false
            return@rememberLauncherForActivityResult
        }
        val name = fileNameForUri(context, uri) ?: "JARVIS_${System.currentTimeMillis()}.mp4"
        val size = sizeBytesForUri(context, uri)
        videoMessage = "Vidéo enregistrée. Envoi au serveur…"
        videoMessageIsError = false
        coroutineScope.launch {
            when (
                val sent = JarvisApiManager.uploadVideoStream(
                    filename = name,
                    album = "Xiaomi_Video",
                    lengthBytes = size,
                    openStream = { context.contentResolver.openInputStream(uri) },
                )
            ) {
                is ApiResult.Success -> {
                    videoMessage = "Vidéo « $name » envoyée au serveur."
                    appendLog("[VIDÉO] Enregistrement « $name » transféré (${formatBytes(size)}).")
                    refreshVideos(refresh = true)
                    onSpeak("Vidéo enregistrée et envoyée au serveur.")
                }
                is ApiResult.Failure -> {
                    videoMessage = "Envoi impossible : ${sent.message}"
                    videoMessageIsError = true
                    appendLog("[VIDÉO] Échec envoi enregistrement : ${sent.message}")
                }
            }
        }
    }

    fun recordVideo() {
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, "JARVIS_${System.currentTimeMillis()}.mp4")
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/JARVIS")
            }
        }
        val uri = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
        if (uri == null) {
            videoMessage = "Impossible de créer le fichier vidéo."
            videoMessageIsError = true
            return
        }
        pendingRecordUri = uri
        val intent = Intent(MediaStore.ACTION_VIDEO_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        }
        try {
            recordVideoLauncher.launch(intent)
        } catch (e: Exception) {
            videoMessage = "Aucune application caméra : ${e.message ?: e.javaClass.simpleName}"
            videoMessageIsError = true
            pendingRecordUri = null
        }
    }

    /** Ouvre le lecteur du téléphone sur le flux vidéo servi par JARVIS. */
    fun playVideo(video: JarvisVideo) {
        // Flux direct (video/mp4, Range) : lisible par les lecteurs Android.
        val url = JarvisApiManager.videoStreamUrl(video.id)
            ?: video.streamUrl.ifBlank { video.absoluteUrl.ifBlank { video.playUrl } }
        if (url.isBlank()) {
            videoMessage = "Aucun lien de lecture pour ${video.name}."
            videoMessageIsError = true
            return
        }
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(Uri.parse(url), "video/*")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
            appendLog("[VIDÉO] Lecture demandée : ${video.name} → $url")
        } catch (_: Exception) {
            try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                appendLog("[VIDÉO] Lecture navigateur : ${video.name} → $url")
            } catch (e2: Exception) {
                videoMessage = "Lecture impossible : ${e2.message ?: e2.javaClass.simpleName}"
                videoMessageIsError = true
            }
        }
    }

    /** Supprime une vidéo du serveur et la retire de la liste. */
    fun deleteVideoFromServer(video: JarvisVideo) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            videoMessage = null
            when (val result = JarvisApiManager.deleteVideo(video.id)) {
                is ApiResult.Success -> {
                    videos = videos.filterNot { it.id == video.id }
                    if (activeVideo?.id == video.id) activeVideo = null
                    videoMessage = result.value
                    videoMessageIsError = false
                    appendLog("[VIDÉO] ${video.name} supprimée du serveur (corbeille).")
                }
                is ApiResult.Failure -> {
                    videoMessage = "Suppression impossible : ${result.message}"
                    videoMessageIsError = true
                }
            }
            isPhotoActionBusy = false
        }
    }

    /** Scelle une vidéo dans le coffre-fort chiffré du serveur. */
    fun sealVideoInVault(video: JarvisVideo) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            videoMessage = null
            when (val result = JarvisApiManager.sealToVault(video.id)) {
                is ApiResult.Success -> {
                    videoMessage = result.value
                    videoMessageIsError = false
                    appendLog("[VIDÉO] ${video.name} scellée dans le coffre.")
                }
                is ApiResult.Failure -> {
                    videoMessage = "Scellement impossible : ${result.message}"
                    videoMessageIsError = true
                }
            }
            isPhotoActionBusy = false
        }
    }

    /** Enregistre la phrase secrète du coffre sur le serveur, sans l'afficher. */
    fun applyVaultPassphrase() {
        val phrase = vaultPassphraseInput.trim()
        if (phrase.length < 12) {
            settingsMessage = "Phrase trop courte : 12 caractères minimum."
            return
        }
        coroutineScope.launch {
            isSavingSettings = true
            when (val result = JarvisApiManager.setVaultPassphrase(phrase)) {
                is ApiResult.Success -> {
                    settingsMessage = result.value
                    appendLog("[COFFRE] Phrase secrète enregistrée (valeur masquée). Redémarrez JARVIS pour l'activer.")
                    vaultPassphraseInput = ""
                }
                is ApiResult.Failure -> settingsMessage = "Coffre : ${result.message}"
            }
            isSavingSettings = false
        }
    }

    /** Télécharge le contenu d'un média serveur dans la galerie du téléphone. */
    fun downloadToPhone(url: String?, name: String, isVideo: Boolean) {
        if (url.isNullOrBlank()) {
            settingsMessage = "Aucun lien de téléchargement disponible."
            return
        }
        coroutineScope.launch {
            settingsMessage = "Téléchargement de $name…"
            val result = withContext(Dispatchers.IO) {
                try {
                    val connection = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                    connection.connectTimeout = 15000
                    connection.readTimeout = 60000
                    if (BuildConfig.JARVIS_API_KEY.isNotBlank()) {
                        connection.setRequestProperty("X-Jarvis-Key", BuildConfig.JARVIS_API_KEY)
                    }
                    val bytes = if (connection.responseCode in 200..299) {
                        connection.inputStream.use { it.readBytes() }
                    } else return@withContext null
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                        if (isVideo) {
                            put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                            put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/JARVIS")
                        } else {
                            put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
                            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/JARVIS")
                        }
                    }
                    val collection = if (isVideo) {
                        MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                    } else {
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    }
                    val uri = context.contentResolver.insert(collection, values) ?: return@withContext null
                    context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return@withContext null
                    bytes.size
                } catch (e: Exception) {
                    Log.w("JarvisDownload", "Échec : ${e.message}")
                    null
                }
            }
            settingsMessage = if (result != null) "$name enregistré sur le téléphone." else "Téléchargement impossible."
        }
    }

    fun exportEmailToDownloads(email: JarvisEmail) {
        val accountId = selectedEmailAccountId
        coroutineScope.launch {
            isMailActionBusy = true
            mailActionMessage = "Export de ${email.subject.ifBlank { email.id }}…"
            mailActionIsError = false
            val archive = JarvisApiManager.archiveEmails(accountId = accountId, ids = listOf(email.id), scope = "selected")
            if (archive is ApiResult.Failure) {
                mailActionMessage = archive.message
                mailActionIsError = true
                isMailActionBusy = false
                return@launch
            }
            when (val bytesResult = JarvisApiManager.emailEmlBytes(accountId, email.id)) {
                is ApiResult.Success -> {
                    val saved = withContext(Dispatchers.IO) {
                        try {
                            val safe = email.subject.ifBlank { email.id }.replace(Regex("[^A-Za-z0-9 _.-]"), "_").take(60).ifBlank { "courriel" }
                            val name = "$safe.eml"
                            val values = ContentValues().apply {
                                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                                put(MediaStore.MediaColumns.MIME_TYPE, "message/rfc822")
                                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/JARVIS")
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) put(MediaStore.Downloads.IS_PENDING, 1)
                            }
                            val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                            } else {
                                MediaStore.Files.getContentUri("external")
                            }
                            val uri = context.contentResolver.insert(collection, values) ?: return@withContext null
                            context.contentResolver.openOutputStream(uri)?.use { it.write(bytesResult.value) } ?: return@withContext null
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
                                context.contentResolver.update(uri, values, null, null)
                            }
                            name
                        } catch (e: Exception) { Log.w("JarvisMail", "Export .eml impossible: ${e.message}"); null }
                    }
                    mailActionMessage = if (saved != null) "$saved copié dans Téléchargements/JARVIS." else "Export local impossible."
                    mailActionIsError = saved == null
                }
                is ApiResult.Failure -> {
                    mailActionMessage = bytesResult.message
                    mailActionIsError = true
                }
            }
            isMailActionBusy = false
        }
    }

    fun archiveSelectedEmails(scope: String, ids: List<String>, deleteFromCache: Boolean = false, remote: Boolean = false) {
        val accountId = selectedEmailAccountId
        coroutineScope.launch {
            isMailActionBusy = true
            mailActionMessage = "Sauvegarde des courriels sur le serveur…"
            mailActionIsError = false
            when (val result = JarvisApiManager.archiveEmails(accountId, ids, scope = scope, deleteFromCache = deleteFromCache, remote = remote)) {
                is ApiResult.Success -> {
                    mailActionMessage = result.value.message
                    mailActionIsError = false
                    appendLog("[MAIL] ${result.value.message}")
                    loadInbox()
                }
                is ApiResult.Failure -> {
                    mailActionMessage = result.message
                    mailActionIsError = true
                }
            }
            isMailActionBusy = false
        }
    }

    fun confirmDeleteEmails(request: MailDeletionRequest, archiveFirst: Boolean) {
        val accountId = selectedEmailAccountId
        coroutineScope.launch {
            isMailActionBusy = true
            mailActionMessage = when (request.mode) {
                "gmail" -> "Suppression Gmail en cours…"
                "cache" -> "Retrait du serveur JARVIS…"
                else -> "Action en cours…"
            }
            mailActionIsError = false
            when (val result = JarvisApiManager.deleteEmails(accountId, request.ids, request.mode, archiveFirst = archiveFirst)) {
                is ApiResult.Success -> {
                    mailActionMessage = result.value
                    mailActionIsError = false
                    appendLog("[MAIL] ${result.value}")
                    pendingMailDeletion = null
                    selectedMailIds = emptySet()
                    loadInbox()
                }
                is ApiResult.Failure -> {
                    mailActionMessage = result.message
                    mailActionIsError = true
                }
            }
            isMailActionBusy = false
        }
    }

    /** Remplace une photo dans la liste après déplacement ou description. */
    fun replacePhoto(updated: JarvisPhoto, previousId: String) {
        photos = (photos.filterNot { it.id == previousId } + updated)
            .distinctBy { it.id }
            .sortedByDescending { it.takenAt }
        if (selectedPhoto?.id == previousId || selectedPhoto?.id == updated.id) {
            selectedPhoto = updated
            photoViewerDescription = updated.description.orEmpty()
        }
        photoThumbCache.remove(previousId)
        photoThumbCache.remove(updated.id)
    }

    /** Recherche réelle par bornes de date et/ou descriptif ; aucun résultat inventé. */
    fun runPhotoSearch(append: Boolean = false) {
        if (isSearchingPhotos) return
        val from = photoFromInput.trim()
        val to = photoToInput.trim()
        val query = photoQueryInput.trim()
        val datePattern = Regex("^\\d{4}-\\d{2}-\\d{2}$")
        if (from.isNotBlank() && !datePattern.matches(from)) {
            photoSearchMessage = "Date de début invalide : attendu AAAA-MM-JJ."
            photoSearchError = true
            return
        }
        if (to.isNotBlank() && !datePattern.matches(to)) {
            photoSearchMessage = "Date de fin invalide : attendu AAAA-MM-JJ."
            photoSearchError = true
            return
        }
        val offset = if (append) photoOffset else 0
        coroutineScope.launch {
            isSearchingPhotos = true
            photoSearchMessage = null
            val result = JarvisApiManager.searchPhotos(
                from = from.ifBlank { null },
                to = to.ifBlank { null },
                q = query.ifBlank { null },
                limit = 60,
                offset = offset,
            )
            isSearchingPhotos = false
            when (result) {
                is ApiResult.Success -> {
                    photos = if (append) photos + result.value.photos else result.value.photos
                    photoOffset = photos.size
                    photoTotal = result.value.total
                    val label = listOfNotNull(
                        from.takeIf { it.isNotBlank() }?.let { "du $it" },
                        to.takeIf { it.isNotBlank() }?.let { "au $it" },
                        query.takeIf { it.isNotBlank() }?.let { "« $it »" },
                    ).joinToString(" ").ifBlank { "toute la photothèque" }
                    photoQueryLabel = label
                    photoSearchError = result.value.total == 0
                    photoSearchMessage =
                        "${photos.size}/${result.value.total} affichée(s) sur ${result.value.scanned} indexée(s), " +
                            "${result.value.described} décrite(s)."
                }
                is ApiResult.Failure -> {
                    photos = emptyList()
                    photoQueryLabel = null
                    photoSearchError = true
                    photoSearchMessage = result.message
                }
            }
        }
    }

    fun loadPhotoTrash() {
        coroutineScope.launch {
            when (val result = JarvisApiManager.fetchPhotoTrash()) {
                is ApiResult.Success -> trashItems = result.value
                is ApiResult.Failure -> {
                    photoActionMessage = result.message
                    photoActionIsError = true
                }
            }
        }
    }

    fun openPhoto(photo: JarvisPhoto) {
        selectedPhoto = photo
        photoViewerDescription = photo.description.orEmpty()
        photoActionMessage = null
        photoActionIsError = false
        Log.i("JarvisPhotos", "openPhoto : ${photo.id} sélectionnée")
    }

    /** Écrit l'original dans la galerie Android via MediaStore (Pictures/JARVIS). */
    fun savePhotoToGallery(photo: JarvisPhoto) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            photoActionMessage = null
            when (val content = JarvisApiManager.photoContent(photo.id, false)) {
                is ApiResult.Success -> {
                    photoActionMessage = try {
                        val name = photo.name.ifBlank { "jarvis_${System.currentTimeMillis()}.jpg" }
                        val mime = when (name.substringAfterLast('.', "").lowercase()) {
                            "png" -> "image/png"
                            "webp" -> "image/webp"
                            "gif" -> "image/gif"
                            "heic", "heif" -> "image/heic"
                            else -> "image/jpeg"
                        }
                        val values = ContentValues().apply {
                            put(MediaStore.Images.Media.DISPLAY_NAME, name)
                            put(MediaStore.Images.Media.MIME_TYPE, mime)
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                put(
                                    MediaStore.Images.Media.RELATIVE_PATH,
                                    Environment.DIRECTORY_PICTURES + "/JARVIS"
                                )
                                put(MediaStore.Images.Media.IS_PENDING, 1)
                            }
                        }
                        val resolver = context.contentResolver
                        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                            ?: throw IllegalStateException("insertion refusée par Android")
                        resolver.openOutputStream(uri)?.use { it.write(content.value) }
                            ?: throw IllegalStateException("flux d'écriture indisponible")
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            values.clear()
                            values.put(MediaStore.Images.Media.IS_PENDING, 0)
                            resolver.update(uri, values, null, null)
                        }
                        photoActionIsError = false
                        "Photo enregistrée dans la galerie : Pictures/JARVIS/$name."
                    } catch (e: Exception) {
                        photoActionIsError = true
                        "Enregistrement dans la galerie impossible : ${e.message}"
                    }
                    Log.i(
                        "JarvisPhotos",
                        "galerie ${if (photoActionIsError) "ECHEC" else "OK"} : $photoActionMessage"
                    )
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Téléchargement impossible : ${content.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    /** Description par IA vision réelle ; le message d'échec est celui du serveur. */
    fun describePhoto(photo: JarvisPhoto) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            photoActionMessage = null
            when (val result = JarvisApiManager.describePhotos(listOf(photo.id), limit = 1, refresh = true)) {
                is ApiResult.Success -> {
                    when (val refreshed = JarvisApiManager.fetchPhoto(photo.id)) {
                        is ApiResult.Success -> {
                            replacePhoto(refreshed.value, photo.id)
                            photoActionIsError = false
                            photoActionMessage = result.value
                        }
                        is ApiResult.Failure -> {
                            photoActionIsError = true
                            photoActionMessage = "Description écrite, relecture impossible : ${refreshed.message}"
                        }
                    }
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Description impossible : ${result.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    fun setPhotoDescription(photo: JarvisPhoto, text: String) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            when (val result = JarvisApiManager.updatePhoto(photo.id, description = text.trim())) {
                is ApiResult.Success -> {
                    replacePhoto(result.value, photo.id)
                    photoActionIsError = false
                    photoActionMessage = if (text.trim().isEmpty()) "Description effacée."
                    else "Description enregistrée sur le serveur."
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Enregistrement impossible : ${result.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    fun movePhoto(photo: JarvisPhoto, album: String) {
        if (isPhotoActionBusy || album == photo.album) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            when (val result = JarvisApiManager.updatePhoto(photo.id, album = album)) {
                is ApiResult.Success -> {
                    replacePhoto(result.value, photo.id)
                    refreshPhotoAlbums()
                    photoActionIsError = false
                    photoActionMessage = "Photo déplacée vers ${result.value.album}."
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Déplacement impossible : ${result.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    fun deletePhoto(photo: JarvisPhoto) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            when (val result = JarvisApiManager.deletePhoto(photo.id)) {
                is ApiResult.Success -> {
                    photos = photos.filterNot { it.id == photo.id }
                    if (selectedPhoto?.id == photo.id) selectedPhoto = null
                    photoThumbCache.remove(photo.id)
                    photoActionIsError = false
                    photoActionMessage = result.value
                    photoSearchMessage = result.value
                    refreshPhotoAlbums()
                    loadPhotoTrash()
                    when (val refreshed = JarvisApiManager.fetchSyncStatus()) {
                        is ApiResult.Success -> syncStatus = refreshed.value
                        is ApiResult.Failure -> Unit
                    }
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Suppression impossible : ${result.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    fun restoreTrashItem(item: JarvisTrashItem) {
        if (isPhotoActionBusy) return
        coroutineScope.launch {
            isPhotoActionBusy = true
            when (val result = JarvisApiManager.restorePhoto(item.album, item.name)) {
                is ApiResult.Success -> {
                    photoActionIsError = false
                    photoActionMessage = result.value
                    loadPhotoTrash()
                    refreshPhotoAlbums()
                    runPhotoSearch()
                    when (val refreshed = JarvisApiManager.fetchSyncStatus()) {
                        is ApiResult.Success -> syncStatus = refreshed.value
                        is ApiResult.Failure -> Unit
                    }
                }
                is ApiResult.Failure -> {
                    photoActionIsError = true
                    photoActionMessage = "Restauration impossible : ${result.message}"
                }
            }
            isPhotoActionBusy = false
        }
    }

    /** Résout la cible puis ouvre le clavier téléphonique. Aucun appel automatique. */
    fun placeCall(target: String) {
        val hit = resolveContact(context, target)
        if (hit == null) {
            val canAsk = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_CONTACTS,
            ) != PackageManager.PERMISSION_GRANTED
            callMessage = if (canAsk) {
                "Contact introuvable. Autorisez les contacts ou saisissez un numéro."
            } else {
                "Aucun contact pour « $target »."
            }
            callMessageIsError = true
            appendLog("[APPEL] Cible non résolue : $target")
            onSpeak(callMessage ?: "Je n'ai pas trouvé ce contact.")
            return
        }
        callMessage = "${hit.name} — clavier téléphonique ouvert."
        callMessageIsError = false
        appendLog("[APPEL] Clavier ouvert pour ${hit.name} (${hit.number.take(2)}…).")
        dialNumber(context, hit.number)
        onSpeak("Clavier téléphonique préparé pour ${hit.name}.")
    }

    /** Ex?cute les actions d'une fonction locale, avec imbrication born?e (profondeur 3). */
    fun runLocalActions(actions: List<String>, depth: Int = 0) {
        if (depth > 2) return
        coroutineScope.launch {
            for (action in actions) {
                val a = action.trim()
                if (a.isEmpty()) continue
                val localA = PhoneIntentEngine.handle(context, a)
                if (localA != null) {
                    appendLog("[LOCAL] $localA")
                    recordExchange(a, localA)
                    onSpeak(localA)
                    continue
                }
                val nested = LocalBrain.handle(context, a)
                if (nested != null) {
                    appendLog("[LOCAL] ${nested.reply}")
                    recordExchange(a, nested.reply)
                    if (nested.actions.isEmpty()) onSpeak(nested.speak)
                    else runLocalActions(nested.actions, depth + 1)
                    continue
                }
                if (isConnected && JarvisApiManager.ping()) {
                    when (val out = JarvisApiManager.sendCommandOutcome(a, history.toList())) {
                        is ApiResult.Success -> {
                            appendLog("[JARVIS] ${out.value.reply}")
                            recordExchange(a, out.value.reply)
                            onSpeak(out.value.spoken.ifBlank { out.value.reply })
                        }
                        is ApiResult.Failure -> {
                            val q = OfflineQueue.add(context, a)
                            pendingCount = q.size
                            appendLog("[ATTENTE] Action conserv?e (${q.size}).")
                            onSpeak("Action conserv?e hors ligne : $a")
                        }
                    }
                } else {
                    val q = OfflineQueue.add(context, a)
                    pendingCount = q.size
                    appendLog("[ATTENTE] Action conserv?e (${q.size}).")
                    onSpeak("Action conserv?e hors ligne : $a")
                }
            }
        }
    }

    fun executeOrder(cmd: String) {
        val trimmed = cmd.trim()
        if (trimmed.isEmpty()) return
        // Les secrets ne sont jamais affichés dans le journal du HUD.
        val safeLog = if (trimmed.lowercase().startsWith("mot de passe")) {
            "[FABRICE] mot de passe email : •••••••• (masqué)"
        } else {
            "[FABRICE] $trimmed"
        }
        appendLog(safeLog)

        // Intelligence locale : ordres Android sûrs exécutés sans serveur ni latence.
        // Renvoie null quand l'ordre n'est pas reconnu : le chemin serveur reste intact.
        val localReply = PhoneIntentEngine.handle(context, trimmed)
        if (localReply != null) {
            appendLog("[LOCAL] $localReply")
            recordExchange(trimmed, localReply)
            onSpeak(localReply)
            return
        }

        // Ordres encha?n?s : "fais X puis Y" / "X ensuite Y" (hors cr?ation de macro).
        val chainParts = if (Regex("(?i)\\b(quand je dis|si je dis|lorsque je dis|cree une fonction|cr?e une fonction|programme une fonction|ajoute une fonction)\\b").containsMatchIn(trimmed)) {
            emptyList()
        } else {
            trimmed.split(Regex("(?i)\\s+(?:puis|ensuite|et puis|et ensuite)\\s+"))
                .map { it.trim().trim(',', ';', '.') }
                .filter { it.length > 2 }
        }
        if (chainParts.size > 1) {
            appendLog("[LOCAL] Ordre encha?n? : ${chainParts.size} ?tapes.")
            coroutineScope.launch {
                for ((idx, part) in chainParts.withIndex()) {
                    appendLog("[LOCAL] ?tape ${idx + 1}/${chainParts.size} : $part")
                    executeOrder(part)
                    kotlinx.coroutines.delay(350)
                }
            }
            onSpeak("J'ex?cute ${chainParts.size} actions, Monsieur.")
            return
        }

        // Cerveau local : m?moire, notes, fonctions programmables (marche aussi hors ligne).
        val brainReply = LocalBrain.handle(context, trimmed)
        if (brainReply != null) {
            appendLog("[LOCAL] ${brainReply.reply}")
            recordExchange(trimmed, brainReply.reply)
            if (brainReply.actions.isNotEmpty()) {
                runLocalActions(brainReply.actions)
            } else {
                onSpeak(brainReply.speak)
            }
            return
        }

        // Navigation locale entre onglets : « ouvre les mails », « montre les vidéos ».
        // Ciblage strict (nom d'onglet seul) pour ne pas court-circuiter une vraie recherche.
        val tabOrder = Regex(
            "^\\s*(ouvre|affiche(?:-moi)?|montre(?:-moi)?|va\\s+(?:dans|sur|a|à))\\s+" +
                "(?:(?:le|la|les|l['’])\\s+)?([\\p{L}'’ -]{3,40})\\s*[.!]?\\s*$",
            RegexOption.IGNORE_CASE,
        ).find(trimmed)
        if (tabOrder != null) {
            val key = java.text.Normalizer.normalize(
                tabOrder.groupValues[2].lowercase(Locale.FRENCH),
                java.text.Normalizer.Form.NFD,
            ).replace(Regex("\\p{Mn}+"), "")
                // « mes photos », « mon agenda » : le possessif ne change pas l'onglet.
                .replace(Regex("^(?:mes|mon|ma|les|la|le|des)\\s+"), "")
                .trim()
            val tab = when (key) {
                "document", "documents", "doc", "docs", "fichier", "fichiers", "dossier", "dossiers" -> 7
                "coffre", "coffre-fort", "coffre fort" -> 6
                "reglage", "reglages", "parametre", "parametres" -> 5
                "serveur", "telemetrie", "etat du serveur" -> 4
                "video", "videos", "film", "films" -> 3
                "photo", "photos", "album", "albums", "galerie", "pellicule" -> 2
                "mail", "mails", "courriel", "courriels", "messagerie" -> 1
                "cockpit", "accueil", "tableau de bord" -> 0
                else -> null
            }
            if (tab != null) {
                selectedTab = tab
                if (tab == 3) refreshVideos(refresh = true)
                val reply = "Onglet ${tabTitles[tab]} affiché."
                appendLog("[LOCAL] $reply")
                recordExchange(trimmed, reply)
                onSpeak(reply)
                return
            }
        }

        val isSearch = JarvisApiManager.isSearchRequest(trimmed)
        coroutineScope.launch {
            // Au démarrage, l'état peut être encore « hors ligne » alors que le serveur répond.
            // Un seul ping évite de traiter un ordre en local par erreur.
            if (!isConnected && JarvisApiManager.ping()) {
                isConnected = true
                appendLog("[LIAISON] Serveur joignable : ordre transmis normalement.")
            }

            // Appel téléphonique : traité localement, hors file et hors serveur.
            val callMatch = Regex(
                "^\\s*(?:appelle|appeler|appele|num[ée]ro|numero)\\s+(.+)$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (callMatch != null) {
                val target = callMatch.groupValues[1].trim()
                withContext(Dispatchers.IO) { placeCall(target) }
                recordExchange(trimmed, callMessage ?: "Clavier téléphonique ouvert.")
                return@launch
            }

            // Messenger : ouverture d'une conversation depuis l'annuaire local.
            val messengerMatch = Regex(
                "^\\s*(?:messenger|message\\s+(?:sur|via)\\s+messenger)\\s+(.+)$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (messengerMatch != null) {
                val target = messengerMatch.groupValues[1].trim()
                val contact = MessengerDirectory.find(context, target)
                messengerMessage = if (contact != null) {
                    openMessenger(context, contact)
                    "Conversation ouverte : ${contact.name}."
                } else {
                    "Aucun contact Messenger pour « $target »."
                }
                messengerMessageIsError = contact == null
                appendLog("[MESSENGER] $messengerMessage")
                recordExchange(trimmed, messengerMessage ?: "")
                onSpeak(messengerMessage ?: "")
                return@launch
            }

            // Alexa : transmission à l'application locale, sans compte ni secret.
            val alexaMatch = Regex(
                "^\\s*(?:alexa|domotique)\\b\\s*(.*)$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (alexaMatch != null) {
                val request = alexaMatch.groupValues[1].trim().ifBlank { trimmed }
                alexaMessage = askAlexa(context, request)
                alexaMessageIsError = alexaMessage.orEmpty().startsWith("Aucune application")
                appendLog("[ALEXA] $alexaMessage")
                recordExchange(trimmed, alexaMessage ?: "")
                onSpeak(alexaMessage ?: "")
                return@launch
            }

            // Position GPS : accès à la localisation de l'appareil.
            val locationHelper = com.jarvis.homeserver.network.LocationHelper(context)
            val whereAmIMatch = Regex(
                "(?:o[ùu]\\s+suis-je|ma\\s+position|position\\s+actuelle|o[ùu]\\s+je\\s+suis)",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (whereAmIMatch != null) {
                if (!locationHelper.hasPermission()) {
                    appendLog("[GPS] Permission de localisation non accordée.")
                    recordExchange(trimmed, "Permission de localisation non accordée. Activez-la dans les réglages Android (Paramètres → Applications → JARVIS → Autorisations → Localisation).")
                    onSpeak("Permission de localisation non accordée. Activez-la dans les réglages Android.")
                    return@launch
                }
                if (!locationHelper.isLocationEnabled()) {
                    appendLog("[GPS] Localisation désactivée sur l'appareil.")
                    recordExchange(trimmed, "La localisation est désactivée. Activez le GPS dans les réglages Android.")
                    onSpeak("La localisation est désactivée. Activez le GPS dans les réglages Android.")
                    return@launch
                }
                isThinking = true
                appendLog("[GPS] Récupération de la position…")
                val location = locationHelper.requestFreshLocation(60_000L)
                isThinking = false
                if (location == null) {
                    appendLog("[GPS] Position indisponible.")
                    recordExchange(trimmed, "Position indisponible. Allez à l'extérieur ou près d'une fenêtre pour un fix GPS. Vérifiez que le GPS est activé.")
                    onSpeak("Position indisponible. Allez à l'extérieur ou près d'une fenêtre pour un fix GPS.")
                    return@launch
                }
                val locJson = locationHelper.locationToJson(location)
                val sendResult = JarvisApiManager.sendLocation(
                    location.latitude, location.longitude, location.accuracy
                )
                val address = when (val rev = JarvisApiManager.reverseGeocode(location.latitude, location.longitude)) {
                    is ApiResult.Success -> rev.value.optString("address").takeIf { it.isNotBlank() }
                    else -> null
                }
                val precWarn = locationHelper.precisionWarning(location)
                val isFresh = (System.currentTimeMillis() - location.time) < 60_000L
                val freshness = if (isFresh) "" else " (position mémorisée)"
                val reply = if (address != null) {
                    "Vous êtes à $address. ${locationHelper.formatLocation(location)}$freshness${precWarn?.let { " $it" } ?: ""}"
                } else {
                    "Vous êtes à ${location.latitude}, ${location.longitude}. ${locationHelper.formatLocation(location)}$freshness${precWarn?.let { " $it" } ?: ""}"
                }
                appendLog("[GPS] $reply")
                recordExchange(trimmed, reply)
                onSpeak(reply)
                return@launch
            }

            val geocodeMatch = Regex(
                "^\\s*(?:trouve|cherche|localise)\\s+(?:l['’]?\\s*adresse\\s+de\\s+)?(.+)$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (geocodeMatch != null && trimmed.lowercase().contains("adresse")) {
                val query = geocodeMatch.groupValues[1].trim()
                if (query.isNotBlank()) {
                    isThinking = true
                    appendLog("[GPS] Géocodage de « $query »…")
                    when (val geo = JarvisApiManager.geocodeAddress(query)) {
                        is ApiResult.Success -> {
                            val lat = geo.value.optDouble("lat", 0.0)
                            val lon = geo.value.optDouble("lon", 0.0)
                            val addr = geo.value.optString("address").takeIf { it.isNotBlank() } ?: query
                            val fmt = "%.5f, %.5f"
                            val coords = String.format(java.util.Locale.US, fmt, lat, lon)
                            val reply = "$addr se trouve à $coords."
                            isThinking = false
                            appendLog("[GPS] $reply")
                            recordExchange(trimmed, reply)
                            onSpeak(reply)
                        }
                        is ApiResult.Failure -> {
                            isThinking = false
                            appendLog("[GPS] Géocodage échoué : ${geo.message}")
                            recordExchange(trimmed, "Adresse non trouvée : ${geo.message}")
                            onSpeak("Adresse non trouvée. ${geo.message}")
                        }
                    }
                    return@launch
                }
            }

            val createPointMatch = Regex(
                "(?:cr[ée]e|ajoute|sauvegarde).*(?:point\\s+GPS)\\s*(?:\"(.+)\"|'(.+)'|(.*))?$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (createPointMatch != null) {
                val name = (createPointMatch.groupValues[1].ifBlank { createPointMatch.groupValues[2] }
                    .ifBlank { createPointMatch.groupValues[3] }).trim().ifBlank { "Point ${System.currentTimeMillis() % 1000}" }
                if (!locationHelper.hasPermission()) {
                    appendLog("[GPS] Permission de localisation non accordée.")
                    recordExchange(trimmed, "Permission de localisation non accordée. Activez-la dans les réglages Android (Paramètres → Applications → JARVIS → Autorisations → Localisation).")
                    onSpeak("Permission de localisation non accordée. Activez-la dans les réglages Android.")
                    return@launch
                }
                isThinking = true
                appendLog("[GPS] Création du point « $name »…")
                val location = locationHelper.requestFreshLocation(60_000L)
                isThinking = false
                if (location == null) {
                    appendLog("[GPS] Position indisponible pour créer le point.")
                    recordExchange(trimmed, "Position indisponible. Point non créé.")
                    onSpeak("Position indisponible. Point non créé.")
                    return@launch
                }
                val address = when (val rev = JarvisApiManager.reverseGeocode(location.latitude, location.longitude)) {
                    is ApiResult.Success -> rev.value.optString("address").takeIf { it.isNotBlank() }
                    else -> null
                }
                when (val res = JarvisApiManager.createLocationPoint(name, location.latitude, location.longitude, address)) {
                    is ApiResult.Success -> {
                        val coordStr = "${location.latitude}, ${location.longitude}"
                        val reply = "Point « $name » créé à ${address ?: coordStr}. Précision : ${location.accuracy.toInt()} m."
                        appendLog("[GPS] $reply")
                        recordExchange(trimmed, reply)
                        onSpeak(reply)
                    }
                    is ApiResult.Failure -> {
                        appendLog("[GPS] Échec création point : ${res.message}")
                        recordExchange(trimmed, "Point non créé : ${res.message}")
                        onSpeak("Point non créé. ${res.message}")
                    }
                }
                return@launch
            }

            val listPointsMatch = Regex(
                "points\\s+GPS",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (listPointsMatch != null) {
                isThinking = true
                when (val res = JarvisApiManager.listLocationPoints()) {
                    is ApiResult.Success -> {
                        isThinking = false
                        val points = res.value.optJSONArray("points")
                        if (points == null || points.length() == 0) {
                            val reply = "Aucun point GPS mémorisé."
                            appendLog("[GPS] $reply")
                            recordExchange(trimmed, reply)
                            onSpeak(reply)
                        } else {
                            val names = (0 until points.length()).mapNotNull { i ->
                                points.optJSONObject(i)?.optString("name")?.takeIf { it.isNotBlank() }
                            }
                            val separator = ", "
                            val namesStr = names.joinToString(separator)
                            val reply = "Points GPS : $namesStr."
                            appendLog("[GPS] $reply")
                            recordExchange(trimmed, reply)
                            onSpeak(reply)
                        }
                    }
                    is ApiResult.Failure -> {
                        isThinking = false
                        appendLog("[GPS] Échec liste points : ${res.message}")
                        recordExchange(trimmed, "Impossible de lister les points : ${res.message}")
                        onSpeak("Impossible de lister les points. ${res.message}")
                    }
                }
                return@launch
            }

            val deletePointMatch = Regex(
                "(?:supprime|efface|retire).*(?:point\\s+GPS)\\s+\"?(.+?)\"?\\s*$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (deletePointMatch != null) {
                val name = deletePointMatch.groupValues[1].trim()
                isThinking = true
                // Find the point ID by name first
                when (val list = JarvisApiManager.listLocationPoints()) {
                    is ApiResult.Success -> {
                        val points = list.value.optJSONArray("points")
                        val point = (0 until (points?.length() ?: 0)).mapNotNull { i ->
                            points?.optJSONObject(i)
                        }.firstOrNull { it.optString("name") == name }
                        if (point != null) {
                            val id = point.optString("id")
                            when (val del = JarvisApiManager.deleteLocationPoint(id)) {
                                is ApiResult.Success -> {
                                    isThinking = false
                                    val reply = "Point « $name » supprimé."
                                    appendLog("[GPS] $reply")
                                    recordExchange(trimmed, reply)
                                    onSpeak(reply)
                                }
                                is ApiResult.Failure -> {
                                    isThinking = false
                                    appendLog("[GPS] Échec suppression : ${del.message}")
                                    recordExchange(trimmed, "Point non supprimé : ${del.message}")
                                    onSpeak("Point non supprimé. ${del.message}")
                                }
                            }
                        } else {
                            isThinking = false
                            val reply = "Point « $name » introuvable."
                            appendLog("[GPS] $reply")
                            recordExchange(trimmed, reply)
                            onSpeak(reply)
                        }
                    }
                    is ApiResult.Failure -> {
                        isThinking = false
                        appendLog("[GPS] Échec recherche point : ${list.message}")
                        recordExchange(trimmed, "Impossible de trouver le point : ${list.message}")
                        onSpeak("Impossible de trouver le point. ${list.message}")
                    }
                }
                return@launch
            }

            if (!isConnected) {
                // Une recherche ou une question n'est pas une action à rejouer :
                // elle est traitée tout de suite (IA directe si clé, sinon navigateur).
                val secretOrder = trimmed.lowercase().startsWith("mot de passe")
                val searchLike = isSearch || JarvisApiManager.looksLikeQuestion(trimmed) || secretOrder
                val offline = OfflineOrderEngine.handle(context, trimmed)
                if (offline.queued && !searchLike && !secretOrder) {
                    val queue = OfflineQueue.add(context, trimmed)
                    pendingCount = queue.size
                    appendLog("[ATTENTE] Hors-ligne. Ordre enregistr? (${queue.size} en attente).")
                }
                if (!searchLike && !secretOrder) {
                    appendLog("[LOCAL] ${offline.reply}")
                    recordExchange(trimmed, offline.reply)
                    onSpeak(offline.reply)
                } else {
                    answerWithoutServer(trimmed, searchLike)
                }
                return@launch
            }

            // Recherche explicite : route serveur (grounding), repli Gemini direct / navigateur.
            if (isSearch) {
                val query = JarvisApiManager.searchQuery(trimmed)
                isThinking = true
                appendLog("[RECHERCHE] Requête envoyée au serveur : « $query »")
                Log.i("JarvisSearch", "Mode connecté : requête serveur = $query")
                val search = JarvisApiManager.webSearch(query)
                isThinking = false
                when (search) {
                    is ApiResult.Success -> {
                        Log.i("JarvisSearch", "Recherche serveur réussie (sources incluses si présentes)")
                        appendLog("[JARVIS • recherche] ${search.value}")
                        recordExchange(trimmed, search.value)
                        onSpeak(search.value)
                    }
                    is ApiResult.Failure -> {
                        Log.i(
                            "JarvisSearch",
                            "Recherche serveur indisponible (http=${search.httpCode}) : ${search.message}"
                        )
                        appendLog("[INFO] Recherche serveur indisponible : ${search.message}")
                        answerWithoutServer(trimmed, true)
                    }
                }
                return@launch
            }

            // Ordre à développer : décomposition serveur en étapes vérifiables.
            val planMatch = Regex(
                "^\\s*(planifie|d[ée]veloppe|d[ée]compose|pr[ée]pare un plan|plan)\\s+(.+)$",
                RegexOption.IGNORE_CASE,
            ).find(trimmed)
            if (planMatch != null) {
                val goal = planMatch.groupValues[2].trim()
                isThinking = true
                appendLog("[PLAN] Développement de « $goal »")
                when (val planned = JarvisApiManager.developPlan(goal, execute = true)) {
                    is ApiResult.Success -> {
                        lastPlan = planned.value
                        isThinking = false
                        recordExchange(trimmed, planned.value.reply)
                        appendLog("[PLAN] ${planned.value.summary}")
                        onSpeak(planned.value.reply)
                    }
                    is ApiResult.Failure -> {
                        isThinking = false
                        appendLog("[PLAN] Échec : ${planned.message}")
                        onSpeak("Je n'ai pas pu développer cet ordre. ${planned.message}")
                    }
                }
                return@launch
            }

            isThinking = true
            // Affiche réellement l'onglet concerné quand l'ordre parle de réglages.
            if (Regex("\\b(r[ée]glages?|param[èe]tres?)\\b", RegexOption.IGNORE_CASE)
                    .containsMatchIn(trimmed)
            ) {
                selectedTab = 5
            }
            // Même logique pour le coffre-fort : l'ordre affiche la liste réelle.
            if (Regex("\\bcoffre(-fort)?\\b", RegexOption.IGNORE_CASE).containsMatchIn(trimmed)) {
                selectedTab = 6
            }
            // Ordre vidéo : affiche l'onglet dédié et charge la liste réelle.
            if (Regex("\\b(vid[ée]os?|films?|enregistre|cam[ée]ra)\\b", RegexOption.IGNORE_CASE)
                    .containsMatchIn(trimmed)
            ) {
                selectedTab = 3
                refreshVideos(refresh = true)
            }
            val outcome = JarvisApiManager.sendCommandOutcome(trimmed, history.toList())
            isThinking = false

            when (outcome) {
                is ApiResult.Success -> {
                    val reply = outcome.value.reply
                    // Mémoire locale : la réponse réellement vérifiée pourra être
                    // restituée si le serveur devient injoignable.
                    com.jarvis.homeserver.data.ResponseCache.remember(
                        context, trimmed, reply,
                        outcome.value.action, outcome.value.modelUsed,
                    )
                    appendLog("[JARVIS] $reply")
                    recordExchange(trimmed, reply)

                    // Ordre photo : le serveur a réellement cherché. On affiche le résultat.
                    when (outcome.value.action) {
                        "photo_search" -> {
                            selectedTab = 2
                            val details = outcome.value.details
                            val found = JarvisApiManager.photosFromDetails(details)
                            photos = found
                            val query = details?.optJSONObject("query")
                            // optString transforme un JSON null en chaîne "null" : on l'écarte.
                            fun clean(value: String?): String =
                                value?.takeIf { it.isNotBlank() && it != "null" }.orEmpty()
                            val label = clean(query?.optString("label"))
                                .ifBlank { clean(query?.optString("text")) }
                            // Repli lisible : la requête brute du serveur, jamais "null".
                            photoQueryLabel = label.ifBlank {
                                clean(details?.optString("queryText"))
                                    .ifBlank { "recherche photo" }
                            }
                            photoSearchError = found.isEmpty()
                            photoSearchMessage = reply
                            photoActionMessage = null
                            Log.i(
                                "JarvisPhotos",
                                "photo_search : ${found.size} vignette(s) reçue(s) du serveur, total=" +
                                    (details?.optInt("total", found.size) ?: found.size)
                            )
                            // Automatisation debug : ouverture réelle d'une fiche, sans clic.
                            val wanted = pendingAutomationPhoto
                            if (wanted != null && found.isNotEmpty()) {
                                pendingAutomationPhoto = null
                                val chosen = found[(wanted - 1).coerceIn(0, found.size - 1)]
                                openPhoto(chosen)
                                Log.i("JarvisPhotos", "automatisation : fiche ouverte ${chosen.name}")
                                if (initialPhotoAction == "gallery") {
                                    delay(1200)
                                    savePhotoToGallery(chosen)
                                }
                            }
                        }
                        "photo_albums" -> {
                            selectedTab = 2
                            refreshPhotoAlbums()
                        }
                        "media_sync_phone" -> {
                            selectedTab = 2
                            val kind = outcome.value.details?.optString("kind").orEmpty()
                                .ifBlank { "both" }
                            appendLog("[MÉDIA] Ordre de synchronisation reçu : $kind")
                            pendingMediaSync = kind
                        }
                        "photos_backup", "agent_phone_action" -> {
                            selectedTab = 2
                            val phoneAction = outcome.value.details
                                ?.optJSONArray("phoneActions")
                                ?.optJSONObject(0)
                            val scope = phoneAction
                                ?.optJSONObject("details")
                                ?.optString("scope")
                                .orEmpty()
                                .ifBlank {
                                    outcome.value.details?.optString("scope").orEmpty()
                                }
                                .ifBlank { "all" }
                            appendLog("[PHOTO] Ordre de sauvegarde reçu : $scope")
                            pendingPhotoBackup = scope
                        }
                        "open_navigation" -> {
                            val d = outcome.value.details
                            val navApp = d?.optString("app").orEmpty().ifBlank { "maps" }
                            val dest = d?.optString("destination").orEmpty()
                            val encoded = Uri.encode(dest)
                            val uri = when {
                                navApp == "waze" && dest.isNotBlank() -> "https://waze.com/ul?q=$encoded&navigate=yes"
                                navApp == "waze" -> "waze://"
                                dest.isNotBlank() -> "google.navigation:q=$encoded"
                                else -> "geo:0,0"
                            }
                            val fallback = if (dest.isNotBlank()) "https://www.google.com/maps/search/?api=1&query=$encoded" else "https://www.google.com/maps"
                            try {
                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                if (navApp == "waze" && dest.isBlank()) {
                                    try { context.startActivity(intent) } catch (_: Exception) {
                                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://waze.com/ul")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                    }
                                } else {
                                    context.startActivity(intent)
                                }
                                appendLog("[NAV] Ouverture " + navApp + (if (dest.isNotBlank()) " -> " + dest else ""))
                            } catch (e: Exception) {
                                try {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(fallback)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                    appendLog("[NAV] Repli navigateur : $fallback")
                                } catch (e2: Exception) {
                                    appendLog("[NAV] Impossible d'ouvrir la navigation : " + (e2.message ?: ""))
                                }
                            }
                        }
                        "open_remote_pc" -> {
                            val portalUrl = outcome.value.details?.optString("url").orEmpty()
                            if (portalUrl.isNotBlank()) {
                                val opened = openRemoteDesktop(portalUrl)
                                appendLog(
                                    if (opened) "[BUREAU] Portail ouvert : $portalUrl"
                                    else "[BUREAU] Ouverture impossible : $portalUrl"
                                )
                            } else {
                                appendLog("[BUREAU] Adresse du portail absente.")
                            }
                        }
                        "email_list", "email_query", "email_search", "email_filter", "email_sort", "email_select", "email_archive", "email_delete" -> {
                            // Le serveur a interprété la demande : l'onglet MAILS reflète
                            // recherche, filtre, tri et sélection, sans simple réponse vocale.
                            selectedTab = 1
                            coroutineScope.launch { applyEmailOrderDetails(outcome.value.details) }
                        }
                    }

                    onSpeak(outcome.value.spoken.ifBlank { reply })
                }
                is ApiResult.Failure -> {
                    appendLog("[ERREUR] ${outcome.logLabel()}")
                    if (outcome.httpCode == null) {
                        // Le serveur a disparu entre deux sondages : on conserve l'ordre
                        // et on répond immédiatement (recherche téléphone, Gemini ou repli local).
                        val queue = OfflineQueue.add(context, trimmed)
                        pendingCount = queue.size
                        appendLog("[ATTENTE ⌛] Ordre conservé (${queue.size} en attente), rejeu automatique.")
                        // Ne pas écraser la vraie réponse par un message d'échec.
                        answerWithoutServer(trimmed, JarvisApiManager.looksLikeQuestion(trimmed))
                    } else if (outcome.httpCode == 503 || outcome.httpCode == 504) {
                        // Le serveur a bien reçu l'ordre mais n'a pas pu répondre
                        // (recherche infructueuse ou délai dépassé). Pas de mise en file :
                        // il n'y aurait rien à rejouer. On tente les moteurs du téléphone.
                        appendLog("[JARVIS] Serveur ${outcome.httpCode}, repli recherche téléphone.")
                        answerWithoutServer(
                            trimmed,
                            JarvisApiManager.looksLikeQuestion(trimmed),
                            serverReachable = true,
                        )
                    } else {
                        onSpeak("Échec de la transmission. ${outcome.displayMessage()}")
                    }
                }
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* Mode appel vocal continu + prise en main                           */
    /* ------------------------------------------------------------------ */

    val voiceController = remember {
        VoiceConversation(
            context = context,
            onPhase = { voicePhase = it },
            onPartial = { voicePartial = it },
            onFinal = { text ->
                voiceTranscript = text
                voiceNotice = null
                appendLog("[VOCAL] Phrase interprétée : « $text »")
                executeOrder(text)
            },
            onNotice = { notice ->
                voiceNotice = notice
                if (notice.isNotBlank()) appendLog("[VOCAL] $notice")
            },
        )
    }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        micGranted = granted
        if (granted) {
            voiceNotice = "Microphone autorisé par Android."
            appendLog("[VOCAL] Permission microphone accordée.")
        } else {
            voiceNotice = "Microphone refusé : la dictée continue reste indisponible."
            appendLog("[VOCAL] Permission microphone refusée.")
        }
    }

    fun requestMicrophone() {
        micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }

    val contactsPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        contactsGranted = granted
        if (granted) {
            callMessage = "Contacts autorisés. Saisissez un nom, puis APPELER."
            callMessageIsError = false
            appendLog("[APPEL] Lecture des contacts accordée.")
        } else {
            callMessage = "Contacts refusés. Saisissez un numéro, ou autorisez dans les réglages Android."
            callMessageIsError = true
            appendLog("[APPEL] Lecture des contacts refusée.")
        }
    }

    var locationGranted by remember { mutableStateOf(
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
    ) }

    val locationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        locationGranted = granted
        if (granted) {
            appendLog("[GPS] Permission de localisation accordée.")
        } else {
            appendLog("[GPS] Permission de localisation refusée.")
        }
    }

    fun requestLocation() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED) {
            locationGranted = true
        } else {
            locationPermissionLauncher.launch(Manifest.permission.ACCESS_FINE_LOCATION)
        }
    }

    val hostActivity = context as? MainActivity
    DisposableEffect(voiceController) {
        hostActivity?.speechStartedHandler = { voiceController.onAssistantStarted() }
        hostActivity?.speechFinishedHandler = { voiceController.onAssistantSpoken() }
        onDispose {
            hostActivity?.speechStartedHandler = null
            hostActivity?.speechFinishedHandler = null
            VoiceForegroundService.stop(context)
            voiceController.release()
        }
    }

    // Le service de premier plan ne tourne que pendant l'écoute réelle : s'il s'arrête
    // (pause après plusieurs échecs), la notification disparaît aussi.
    LaunchedEffect(voicePhase) {
        if (voicePhase == VoicePhase.IDLE ||
            voicePhase == VoicePhase.PAUSED ||
            voicePhase == VoicePhase.UNAVAILABLE
        ) {
            VoiceForegroundService.stop(context)
        }
    }

    fun toggleVoiceCall() {
        if (!micGranted) {
            requestMicrophone()
            return
        }
        val active = voicePhase == VoicePhase.LISTENING ||
            voicePhase == VoicePhase.THINKING ||
            voicePhase == VoicePhase.SPEAKING
        if (active) {
            voiceController.stop()
            hostActivity?.stopSpeaking()
            VoiceForegroundService.stop(context)
            voiceNotice = "Mode appel coupé."
            appendLog("[VOCAL] Mode appel coupé par l'utilisateur.")
        } else {
            voiceNotice = null
            voiceTranscript = ""
            voicePartial = ""
            // Écran éteint compris : sans premier plan de type microphone, Android
            // coupe le micro et la reconnaissance ne reçoit que du silence.
            VoiceForegroundService.start(context)
            voiceController.start()
            appendLog("[VOCAL] Mode appel continu démarré.")
            if (!voiceController.isAvailable()) {
                voiceNotice = "Aucun service de reconnaissance vocale détecté."
            }
        }
    }

    fun closeOnboarding() {
        voicePrefs.edit().putBoolean(ONBOARDING_DONE_KEY, true).apply()
        onboardingVisible = false
    }

    /** Teste l'adresse saisie sans l'enregistrer : seule une réponse réelle est annoncée. */
    fun probeOnboardingServer() {
        val url = onboardingServerUrl.trim()
        if (url.isBlank()) {
            onboardingProbeOk = false
            onboardingProbeMessage = "Saisissez l'adresse du serveur."
            return
        }
        coroutineScope.launch {
            onboardingProbing = true
            onboardingProbeMessage = null
            when (val result = JarvisApiManager.probeServer(url)) {
                is ApiResult.Success -> {
                    onboardingProbeOk = true
                    onboardingProbeMessage = result.value
                    appendLog("[LIAISON] ${result.value}")
                }
                is ApiResult.Failure -> {
                    onboardingProbeOk = false
                    onboardingProbeMessage = result.message
                    appendLog("[LIAISON] Échec du test : ${result.message}")
                }
            }
            onboardingProbing = false
        }
    }

    /** N'enregistre l'adresse qu'après une réponse réelle du serveur. */
    fun saveOnboardingServer() {
        val url = onboardingServerUrl.trim().trimEnd('/')
        if (url.isBlank()) {
            onboardingProbeOk = false
            onboardingProbeMessage = "Saisissez l'adresse du serveur."
            return
        }
        coroutineScope.launch {
            onboardingProbing = true
            onboardingProbeMessage = null
            when (val result = JarvisApiManager.probeServer(url)) {
                is ApiResult.Success -> {
                    JarvisApiManager.setServerOverride(url)
                    onboardingServerUrl = url
                    onboardingProbeOk = true
                    onboardingProbeMessage = "${result.value} Adresse enregistrée : $url."
                    appendLog("[LIAISON] Adresse serveur enregistrée : $url")
                }
                is ApiResult.Failure -> {
                    onboardingProbeOk = false
                    onboardingProbeMessage = "Non enregistrée : ${result.message}"
                    appendLog("[LIAISON] Adresse non enregistrée : ${result.message}")
                }
            }
            onboardingProbing = false
        }
    }

    /* ------------------------------------------------------------------ */
    /* Déchargement multiple : photos, documents, synchronisation totale   */
    /* ------------------------------------------------------------------ */

    fun refreshSyncData(includeMail: Boolean = false) {
        coroutineScope.launch {
            if (includeMail) {
                when (val mail = JarvisApiManager.syncEmails(accountId = selectedEmailAccountId)) {
                    is ApiResult.Success -> {
                        syncMessage = mail.value
                        appendLog("[SYNC MAIL] ${mail.value}")
                    }
                    is ApiResult.Failure -> {
                        syncMessage = "Mails non synchronisés : ${mail.message}"
                        appendLog("[SYNC MAIL] ${mail.message}")
                    }
                }
            }
            when (val status = JarvisApiManager.fetchSyncStatus()) {
                is ApiResult.Success -> syncStatus = status.value
                is ApiResult.Failure -> Unit
            }
            when (val docs = JarvisApiManager.fetchDocuments()) {
                is ApiResult.Success -> documents = docs.value.documents
                is ApiResult.Failure -> Unit
            }
            when (val refreshed = JarvisApiManager.fetchAlbums()) {
                is ApiResult.Success -> albums = refreshed.value
                is ApiResult.Failure -> Unit
            }
        }
    }

    fun syncMailboxNow() {
        coroutineScope.launch {
            isSyncingMail = true
            appendLog("[MAIL] Synchronisation IMAP réelle en cours…")
            val account = emailAccounts.firstOrNull { it.id == selectedEmailAccountId }
            when (val mail = JarvisApiManager.syncEmails(
                limit = account?.maxSync ?: 25,
                mailbox = account?.mailbox ?: "INBOX",
                accountId = selectedEmailAccountId
            )) {
                is ApiResult.Success -> {
                    dataMessage = mail.value
                    appendLog("[MAIL] ${mail.value}")
                    loadInbox()
                    when (val status = JarvisApiManager.fetchSyncStatus()) {
                        is ApiResult.Success -> syncStatus = status.value
                        is ApiResult.Failure -> Unit
                    }
                    onSpeak(mail.value)
                }
                is ApiResult.Failure -> {
                    dataMessage = "Synchronisation mail impossible : ${mail.message}"
                    appendLog("[ERREUR MAIL] ${mail.message}")
                    onSpeak("Synchronisation mail impossible.")
                }
            }
            isSyncingMail = false
        }
    }

    fun uploadPhotoUris(uris: List<Uri>) {
        if (uris.isEmpty()) {
            appendLog("[PHOTO] Sélection annulée. Aucun fichier envoyé.")
            return
        }
        coroutineScope.launch {
            isUploadingPhoto = true
            photoUploadMessage = null
            photoUploadError = false
            appendLog("[PHOTO] ${uris.size} fichier(s) sélectionné(s) — lecture locale…")

            val prepared = mutableListOf<JarvisUpload>()
            var unreadable = 0
            uris.take(20).forEach { uri ->
                when (val read = readPickedPhoto(context, uri)) {
                    is ApiResult.Success -> prepared.add(
                        JarvisUpload(
                            filename = read.value.filename,
                            contentBase64 = read.value.base64,
                            album = "Xiaomi_Camera",
                            sizeBytes = read.value.sizeBytes,
                        )
                    )
                    is ApiResult.Failure -> {
                        unreadable++
                        appendLog("[ERREUR PHOTO] ${read.message}")
                    }
                }
            }

            if (prepared.isEmpty()) {
                photoUploadMessage = "Aucune photo lisible : $unreadable fichier(s) en erreur."
                photoUploadError = true
                isUploadingPhoto = false
                return@launch
            }

            var saved = 0
            var failed = unreadable
            var lastMessage = ""
            prepared.chunked(5).forEachIndexed { index, batch ->
                appendLog("[PHOTO] Lot ${index + 1} : ${batch.size} photo(s) → serveur…")
                when (val upload = JarvisApiManager.uploadPhotosBatch(batch)) {
                    is ApiResult.Success -> {
                        saved += upload.value.saved
                        failed += upload.value.failed
                        lastMessage = upload.value.message
                        appendLog("[PHOTO] ${upload.value.message}")
                    }
                    is ApiResult.Failure -> {
                        failed += batch.size
                        appendLog("[ERREUR PHOTO] ${upload.message}")
                    }
                }
            }

            photoUploadMessage = "$saved/${prepared.size} photo(s) écrite(s) sur le serveur" +
                (if (failed > 0) " — $failed échec(s)." else ".") +
                (if (lastMessage.isNotBlank()) " $lastMessage" else "")
            photoUploadError = saved == 0
            refreshSyncData()
            isUploadingPhoto = false
            onSpeak(
                if (saved > 0) "$saved photo(s) transférée(s) sur le serveur."
                else "Aucune photo n'a pu être transférée."
            )
        }
    }

    /** Recharge réellement l'état et la liste du coffre-fort. */
    fun refreshVaultData() {
        coroutineScope.launch {
            when (val summary = JarvisApiManager.fetchVaultSummary()) {
                is ApiResult.Success -> vaultSummary = summary.value
                is ApiResult.Failure -> {
                    vaultMessage = summary.message
                    vaultMessageIsError = true
                }
            }
            when (val items = JarvisApiManager.fetchVaultItems()) {
                is ApiResult.Success -> {
                    vaultItems = items.value
                    if (!vaultMessageIsError) vaultMessage = null
                }
                is ApiResult.Failure -> {
                    vaultMessage = items.message
                    vaultMessageIsError = true
                }
            }
        }
    }

    /** Ouvre un élément scellé avec l'application Android adaptée. */

    fun refreshDocuments(folder: String = currentDocumentFolder) {
        coroutineScope.launch {
            isLoadingDocuments = true
            when (val result = JarvisApiManager.fetchDocuments(folder)) {
                is ApiResult.Success -> {
                    documents = result.value.documents
                    documentFolders = result.value.folders
                    currentDocumentFolder = result.value.folder
                    documentMessage = null
                    documentMessageIsError = false
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
            isLoadingDocuments = false
        }
    }


    fun uploadDocumentUris(uris: List<Uri>) {
        if (uris.isEmpty()) {
            appendLog("[DOCUMENT] Sélection annulée. Aucun fichier envoyé.")
            return
        }
        val selectedUris = uris.take(40)
        coroutineScope.launch {
            isUploadingDocuments = true
            photoUploadMessage = null
            photoUploadError = false
            documentMessage = null
            appendLog("[DOCUMENT] " + selectedUris.size + " fichier(s) sélectionné(s) — lecture locale…")

            val prepared = mutableListOf<JarvisUpload>()
            var unreadable = 0
            selectedUris.forEach { uri ->
                when (val read = readPickedDocument(context, uri)) {
                    is ApiResult.Success -> prepared.add(
                        JarvisUpload(
                            filename = read.value.filename,
                            contentBase64 = read.value.base64,
                            sizeBytes = read.value.sizeBytes,
                        )
                    )
                    is ApiResult.Failure -> {
                        unreadable++
                        appendLog("[ERREUR DOCUMENT] " + read.message)
                    }
                }
            }

            if (prepared.isEmpty()) {
                val msg = "Aucun document lisible : " + unreadable + " fichier(s) en erreur."
                photoUploadMessage = msg
                photoUploadError = true
                documentMessage = msg
                documentMessageIsError = true
                isUploadingDocuments = false
                return@launch
            }

            var saved = 0
            var failed = unreadable
            var lastMessage = ""
            prepared.chunked(5).forEach { batch ->
                when (val upload = JarvisApiManager.uploadDocumentsBatch(batch, currentDocumentFolder, sealDocumentsAfterImport)) {
                    is ApiResult.Success -> {
                        saved += upload.value.saved
                        failed += upload.value.failed
                        lastMessage = upload.value.message
                        appendLog("[DOCUMENT] " + upload.value.message)
                    }
                    is ApiResult.Failure -> {
                        failed += batch.size
                        appendLog("[ERREUR DOCUMENT] " + upload.message)
                    }
                }
            }

            var deletedSource = 0
            if (deleteSourceAfterImport && saved == prepared.size && failed == 0) {
                selectedUris.forEach { uri ->
                    val deleted = runCatching {
                        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        runCatching { context.contentResolver.takePersistableUriPermission(uri, flags) }
                        android.provider.DocumentsContract.deleteDocument(context.contentResolver, uri)
                    }.getOrElse {
                        runCatching { context.contentResolver.delete(uri, null, null) == 1 }.getOrDefault(false)
                    }
                    if (deleted) deletedSource++
                }
                if (deletedSource > 0) appendLog("[DOCUMENT] " + deletedSource + " source(s) supprimée(s) après import.")
            }

            val msg = saved.toString() + "/" + prepared.size + " document(s) écrit(s) sur le serveur" +
                (if (failed > 0) " — " + failed + " échec(s)." else ".") +
                (if (deletedSource > 0) " " + deletedSource + " original(aux) supprimé(s)." else "") +
                (if (lastMessage.isNotBlank()) " " + lastMessage else "")
            photoUploadMessage = msg
            photoUploadError = saved == 0
            documentMessage = msg
            documentMessageIsError = saved == 0
            refreshSyncData()
            refreshDocuments(currentDocumentFolder)
            isUploadingDocuments = false
            onSpeak(if (saved > 0) saved.toString() + " document(s) transféré(s) sur le serveur." else "Aucun document n'a pu être transféré.")
        }
    }

    fun createDocumentFolder() {
        val name = newDocumentFolderName.trim()
        if (name.isBlank()) return
        coroutineScope.launch {
            when (val result = JarvisApiManager.createDocumentFolder(name)) {
                is ApiResult.Success -> {
                    newDocumentFolderName = ""
                    documentMessage = "Dossier créé : " + result.value
                    documentMessageIsError = false
                    refreshDocuments(currentDocumentFolder)
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun deleteDocumentFromServer(doc: JarvisDocument) {
        coroutineScope.launch {
            when (val result = JarvisApiManager.deleteDocument(doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } })) {
                is ApiResult.Success -> {
                    documents = documents.filterNot { it.id == doc.id && it.name == doc.name }
                    documentMessage = result.value
                    documentMessageIsError = false
                    refreshSyncData()
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun sealDocumentOnServer(doc: JarvisDocument) {
        coroutineScope.launch {
            when (val result = JarvisApiManager.sealDocument(doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } })) {
                is ApiResult.Success -> {
                    documentMessage = result.value
                    documentMessageIsError = false
                    refreshVaultData()
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun openDocument(doc: JarvisDocument) {
        val id = doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } }
        val url = JarvisApiManager.absoluteUrl("/api/v1/documents/" + java.net.URLEncoder.encode(id, "UTF-8"))
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            documentMessage = "Ouverture impossible : " + (e.message ?: e.javaClass.simpleName)
            documentMessageIsError = true
        }
    }

    fun openVaultItem(item: JarvisVaultItem) {
        val url = if (item.kind == "video") item.playUrl ?: item.contentUrl else item.contentUrl
        if (url.isBlank()) {
            vaultMessage = "Aucun lien d'ouverture pour ${item.name}."
            vaultMessageIsError = true
            return
        }
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            appendLog("[COFFRE] Ouverture demandée : ${item.name} -> $url")
            vaultMessage = "Ouverture de « ${item.name} » avec l'application choisie."
            vaultMessageIsError = false
        } catch (e: Exception) {
            vaultMessage = "Aucun lecteur pour ${item.name} : ${e.message ?: e.javaClass.simpleName}"
            vaultMessageIsError = true
            appendLog("[COFFRE] Lecteur indisponible : ${e.message}")
        }
    }

    /** Scelle des fichiers choisis sur le téléphone dans le coffre, en flux. */
    fun sealUrisIntoVault(uris: List<Uri>) {
        if (uris.isEmpty()) {
            appendLog("[COFFRE] Sélection annulée. Aucun fichier scellé.")
            return
        }
        coroutineScope.launch {
            isVaultBusy = true
            vaultMessage = null
            vaultMessageIsError = false
            var sealedCount = 0
            var failed = 0
            uris.take(20).forEach { uri ->
                val name = fileNameForUri(context, uri) ?: "fichier_${System.currentTimeMillis()}.bin"
                val length = sizeBytesForUri(context, uri)
                vaultProgressLabel = "Scellement de $name…"
                when (
                    val result = JarvisApiManager.sealIntoVaultStream(
                        filename = name,
                        lengthBytes = length,
                        openStream = {
                            runCatching { context.contentResolver.openInputStream(uri) }.getOrNull()
                        },
                        onProgress = { sent ->
                            vaultProgressLabel = if (length > 0) {
                                "Scellement de $name : ${sent * 100 / length} %"
                            } else {
                                "Scellement de $name : ${formatBytes(sent)}"
                            }
                        },
                    )
                ) {
                    is ApiResult.Success -> {
                        sealedCount++
                        appendLog("[COFFRE] Scellé : ${result.value.name} (${result.value.sizeLabel}).")
                    }
                    is ApiResult.Failure -> {
                        failed++
                        appendLog("[ERREUR COFFRE] ${result.message}")
                    }
                }
            }
            vaultProgressLabel = null
            isVaultBusy = false
            vaultMessage = when {
                sealedCount > 0 && failed == 0 -> "$sealedCount fichier(s) scellé(s) dans le coffre."
                sealedCount > 0 -> "$sealedCount fichier(s) scellé(s), $failed échec(s)."
                else -> "Aucun fichier scellé : $failed échec(s)."
            }
            vaultMessageIsError = sealedCount == 0
            refreshVaultData()
        }
    }

    /** Synchronisation réelle : pellicule du téléphone → serveur, puis mails IMAP. */
    fun runFullSync() {
        coroutineScope.launch {
            isSyncing = true
            syncMessage = "Synchronisation complète en cours…"
            appendLog("[SYNC] Pellicule → serveur, mails IMAP, état du stockage.")

            val recent = recentPhotoUris(context, 40)
            appendLog("[SYNC] Pellicule : ${recent.size} photo(s) récente(s) détectée(s).")
            Log.i("JarvisSync", "Pellicule détectée : ${recent.size} photo(s) (max 40)")
            var photoSaved = 0
            if (recent.isNotEmpty()) {
                val prepared = mutableListOf<JarvisUpload>()
                recent.forEach { uri ->
                    when (val read = readPickedPhoto(context, uri)) {
                        is ApiResult.Success -> prepared.add(
                            JarvisUpload(
                                filename = read.value.filename,
                                contentBase64 = read.value.base64,
                                album = "Xiaomi_Camera",
                                sizeBytes = read.value.sizeBytes,
                            )
                        )
                        is ApiResult.Failure -> appendLog("[SYNC] Photo ignorée : ${read.message}")
                    }
                }
                prepared.chunked(5).forEach { batch ->
                    when (val upload = JarvisApiManager.uploadPhotosBatch(batch)) {
                        is ApiResult.Success -> {
                            photoSaved += upload.value.saved
                            appendLog("[SYNC] ${upload.value.message}")
                            Log.i("JarvisSync", "Lot : ${upload.value.message}")
                        }
                        is ApiResult.Failure -> {
                            appendLog("[SYNC] Lot en échec : ${upload.message}")
                            Log.i("JarvisSync", "Lot en échec : ${upload.message}")
                        }
                    }
                }
            }

            val mailAccount = emailAccounts.firstOrNull { it.id == selectedEmailAccountId }
            val mailSummary = when (val mail = JarvisApiManager.syncEmails(
                limit = mailAccount?.maxSync ?: 25,
                mailbox = mailAccount?.mailbox ?: "INBOX",
                accountId = selectedEmailAccountId
            )) {
                is ApiResult.Success -> {
                    appendLog("[SYNC MAIL] ${mail.value}")
                    mail.value
                }
                is ApiResult.Failure -> {
                    appendLog("[SYNC MAIL] ${mail.message}")
                    "Mails : ${mail.message}"
                }
            }

            when (val status = JarvisApiManager.fetchSyncStatus()) {
                is ApiResult.Success -> syncStatus = status.value
                is ApiResult.Failure -> Unit
            }
            when (val docs = JarvisApiManager.fetchDocuments()) {
                is ApiResult.Success -> documents = docs.value.documents
                is ApiResult.Failure -> Unit
            }
            when (val refreshed = JarvisApiManager.fetchAlbums()) {
                is ApiResult.Success -> albums = refreshed.value
                is ApiResult.Failure -> Unit
            }

            syncMessage = "$photoSaved photo(s) transférée(s) sur le serveur. $mailSummary"
            Log.i("JarvisSync", "Fin de synchro : $photoSaved photo(s) transférée(s). $mailSummary")
            isSyncing = false
            onSpeak("Synchronisation terminée. $photoSaved photo(s) transférée(s).")
        }
    }

    /**
     * Sauvegarde réelle de la pellicule : énumération MediaStore, lecture par lots,
     * envoi au serveur, comptage honnête. Portée all / today / single.
     * Aucun nombre n'est annoncé avant la réponse réelle du serveur.
     */
    fun runPhotoBackup(scope: String) {
        if (isBackingUpPhotos) {
            appendLog("[PHOTO] Sauvegarde déjà en cours : ordre ignoré.")
            onSpeak("Une sauvegarde de photos est déjà en cours.")
            return
        }
        coroutineScope.launch {
            isBackingUpPhotos = true
            photoUploadError = false
            photoUploadMessage = null
            val label = when (scope) {
                "today" -> "les photos du jour"
                "single" -> "la photo la plus récente"
                else -> "toutes les photos"
            }
            appendLog("[PHOTO] Sauvegarde demandée : $label.")
            syncMessage = "Sauvegarde des photos : lecture de la pellicule…"
            val uris = withContext(Dispatchers.IO) { photoUrisForBackup(context, scope) }
            if (uris.isEmpty()) {
                val msg = "Aucune photo à sauvegarder ($label)."
                photoUploadMessage = msg
                photoUploadError = true
                syncMessage = msg
                appendLog("[PHOTO] $msg")
                isBackingUpPhotos = false
                onSpeak(msg)
                return@launch
            }

            appendLog("[PHOTO] ${uris.size} photo(s) détectée(s) pour $label.")
            onSpeak("Sauvegarde lancée : ${uris.size} photo(s) à transférer.")
            var saved = 0
            var failed = 0
            var processed = 0
            uris.chunked(5).forEach { chunk ->
                val prepared = mutableListOf<JarvisUpload>()
                chunk.forEach { uri ->
                    when (val read = withContext(Dispatchers.IO) { readPickedPhoto(context, uri) }) {
                        is ApiResult.Success -> prepared.add(
                            JarvisUpload(
                                filename = read.value.filename,
                                contentBase64 = read.value.base64,
                                album = "Xiaomi_Camera",
                                sizeBytes = read.value.sizeBytes,
                            )
                        )
                        is ApiResult.Failure -> {
                            failed++
                            appendLog("[PHOTO] Ignorée : ${read.message}")
                        }
                    }
                }
                chunkUploadsByBase64Size(prepared).forEach { batch ->
                    when (val upload = JarvisApiManager.uploadPhotosBatch(batch)) {
                        is ApiResult.Success -> {
                            saved += upload.value.saved
                            failed += upload.value.failed
                            appendLog("[PHOTO] ${upload.value.message}")
                        }
                        is ApiResult.Failure -> {
                            failed += batch.size
                            appendLog("[ERREUR PHOTO] ${upload.message}")
                        }
                    }
                }
                processed += chunk.size
                val progress =
                    "Sauvegarde des photos : $processed/${uris.size} traitée(s), " +
                        "$saved écrite(s), $failed échec(s)."
                syncMessage = progress
                photoUploadMessage = progress
                appendLog("[PHOTO] $progress")
            }

            val summary =
                "Sauvegarde terminée : $saved photo(s) sur ${uris.size} réellement écrite(s) sur le serveur" +
                    (if (failed > 0) " — $failed échec(s)." else ".")
            photoUploadMessage = summary
            photoUploadError = saved == 0
            syncMessage = summary
            refreshSyncData()
            isBackingUpPhotos = false
            appendLog("[PHOTO] $summary")
            onSpeak(summary)
        }
    }

    val mediaPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            runFullSync()
        } else {
            syncMessage =
                "Permission « Photos » refusée : la pellicule ne peut pas être lue. " +
                    "Accordez-la dans les réglages Android, ou utilisez PHOTOS ×20 (sélecteur, sans permission)."
            appendLog("[SYNC] Permission média refusée par le système.")
        }
    }

    fun startFullSync() {
        val permission = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            android.Manifest.permission.READ_MEDIA_IMAGES
        } else {
            android.Manifest.permission.READ_EXTERNAL_STORAGE
        }
        if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) {
            runFullSync()
        } else {
            mediaPermissionLauncher.launch(permission)
        }
    }

    val backupPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val scope = pendingBackupScope
        pendingBackupScope = null
        if (granted && scope != null) {
            runPhotoBackup(scope)
        } else {
            val msg = "Permission « Photos » refusée : la sauvegarde n'a pas été lancée."
            photoUploadMessage = msg
            photoUploadError = true
            appendLog("[PHOTO] $msg")
            onSpeak(msg)
        }
    }

    /** Vérifie la permission média puis lance la sauvegarde réelle. */
    fun startPhotoBackup(scope: String) {
        val permission =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.READ_MEDIA_IMAGES
            } else {
                Manifest.permission.READ_EXTERNAL_STORAGE
            }
        if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) {
            runPhotoBackup(scope)
        } else {
            pendingBackupScope = scope
            appendLog("[PHOTO] Permission média demandée pour la sauvegarde ($scope).")
            backupPermissionLauncher.launch(permission)
        }
    }

    /**
     * Ordre « synchronise mes photos / mes vidéos » : le serveur répond
     * media_sync_phone et l'application lit réellement la pellicule ici.
     * Placé après les fonctions de synchronisation : Kotlin n'autorise pas
     * de référence à une fonction locale déclarée plus bas.
     */
    LaunchedEffect(pendingPhotoBackup) {
        val scope = pendingPhotoBackup ?: return@LaunchedEffect
        pendingPhotoBackup = null
        startPhotoBackup(scope)
    }

    LaunchedEffect(pendingMediaSync) {
        val kind = pendingMediaSync ?: return@LaunchedEffect
        pendingMediaSync = null
        appendLog("[MÉDIA] Synchronisation déclenchée par ordre : $kind")
        when (kind) {
            "videos" -> startVideoSync()
            "photos" -> startFullSync()
            else -> {
                pendingPhotoSyncAfterVideos = true
                startVideoSync()
            }
        }
    }

    /** Ouvre l'écran Android des autorisations de JARVIS (utile si MIUI a refusé le dialogue). */
    fun openJarvisAppSettings() {
        try {
            context.startActivity(
                Intent(
                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:${context.packageName}")
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            appendLog("[RÉGLAGES] Écran des autorisations Android ouvert.")
        } catch (e: Exception) {
            appendLog("[RÉGLAGES] Impossible d'ouvrir les réglages Android : ${e.message}")
        }
    }

    // Sélecteurs système multiples : aucune permission stockage requise.
    val photoPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(20)
    ) { uris: List<Uri> -> uploadPhotoUris(uris) }

    val documentPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris: List<Uri> -> uploadDocumentUris(uris) }

    // Coffre-fort : scellement direct depuis le sélecteur Android, sans permission stockage.
    val vaultPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris: List<Uri> -> sealUrisIntoVault(uris) }

    // Point d'entrée d'automatisation (build debug) : ordre et synchro par intent.
    // Permet de tester réellement sans interaction tactile.
    // Un même ordre n'est exécuté qu'une fois par minute : `am start` sur une activité
    // déjà ouverte peut livrer l'intent deux fois et dupliquait l'action.
    LaunchedEffect(selectedTab) {
        if (selectedTab == 3) refreshVideos(refresh = true)
        if (selectedTab == 6) refreshVaultData()
        if (selectedTab == 7) refreshDocuments(currentDocumentFolder)
        if (selectedTab == 8 || selectedTab == 9) {
            when (val r = JarvisApiManager.fetchBots()) {
                is ApiResult.Success -> bots = r.value
                is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true }
            }
            when (val r = JarvisApiManager.fetchBotReports(false)) {
                is ApiResult.Success -> botReports = r.value
                is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true }
            }
        }
    }

    LaunchedEffect(Unit) {
        if (!BuildConfig.DEBUG) return@LaunchedEffect
        if (!initialOrder.isNullOrBlank()) {
            if (!AutomationGuard.claim(initialOrder)) {
                appendLog("[AUTOMATION] Ordre identique déjà exécuté, doublon ignoré.")
                return@LaunchedEffect
            }
            appendLog("[AUTOMATION] Ordre reçu par intent : $initialOrder")
            delay(6000)
            executeOrder(initialOrder)
        } else if (initialSync) {
            appendLog("[AUTOMATION] Synchronisation complète demandée par intent.")
            delay(6000)
            // Demande réellement la permission média : si elle est refusée,
            // la synchro s'arrête et le refuse est consigné (aucun faux succès).
            startFullSync()
        }
    }

    // Ordre livré alors que l'app tourne déjà : même garde anti-doublon, même chemin
    // d'exécution que le démarrage à froid.
    val pendingLiveOrder by liveOrder
    LaunchedEffect(pendingLiveOrder) {
        if (!BuildConfig.DEBUG) return@LaunchedEffect
        val text = pendingLiveOrder?.text ?: return@LaunchedEffect
        if (!AutomationGuard.claim(text)) {
            appendLog("[AUTOMATION] Ordre identique déjà exécuté, doublon ignoré.")
            return@LaunchedEffect
        }
        appendLog("[AUTOMATION] Ordre reçu (app ouverte) : $text")
        delay(1_200)
        executeOrder(text)
    }

    /* ------------------------------------------------------------------ */
    /* Réglages dictés à la voix ou écrits                                */
    /* ------------------------------------------------------------------ */

    fun applySettingsOrder(text: String) {
        val message = text.trim()
        if (message.isEmpty()) return
        coroutineScope.launch {
            isSavingSettings = true
            settingsMessage = null
            appendLog("[RÉGLAGES] Ordre : « $message »")
            when (val result = JarvisApiManager.applySettingsIntent(message)) {
                is ApiResult.Success -> {
                    settingsMessage = result.value
                    appendLog("[RÉGLAGES] ${result.value}")
                    onSpeak(result.value)
                    when (val refreshed = JarvisApiManager.fetchPermissions()) {
                        is ApiResult.Success -> permissions = refreshed.value
                        is ApiResult.Failure -> Unit
                    }
                }
                is ApiResult.Failure -> {
                    settingsMessage = result.displayMessage()
                    appendLog("[ERREUR RÉGLAGES] ${result.logLabel()}")
                    onSpeak(result.displayMessage())
                }
            }
            settingsInput = ""
            isSavingSettings = false
        }
    }

    val speechLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        isListening = false
        if (result.resultCode == android.app.Activity.RESULT_OK) {
            val spoken = result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                ?.firstOrNull()
            if (spoken.isNullOrBlank()) {
                settingsMessage = "Aucune phrase reconnue. Réessayez ou tapez l'ordre."
            } else {
                settingsInput = spoken
                appendLog("[RÉGLAGES] Dictée reconnue : « $spoken »")
                applySettingsOrder(spoken)
            }
        } else {
            settingsMessage = "Dictée annulée."
        }
    }

    fun startSettingsDictation() {
        try {
            speechLauncher.launch(
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(
                        RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                        RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                    )
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
                    putExtra(RecognizerIntent.EXTRA_PROMPT, "Dictez un réglage JARVIS")
                }
            )
            isListening = true
        } catch (e: Exception) {
            isListening = false
            settingsMessage = "Aucun service de reconnaissance vocale disponible. Tapez l'ordre."
            appendLog("[RÉGLAGES] Dictée indisponible : ${e.message}")
        }
    }

    // Filet de sécurité : recharge la file persistée au démarrage.
    LaunchedEffect(Unit) {
        reloadPending()
        if (pendingCount > 0) {
            appendLog("[ATTENTE ⌛] $pendingCount ordre(s) restauré(s) depuis le stockage.")
        }
        val backResults = OfflineQueue.loadResults(context)
        if (backResults.isNotEmpty()) {
            backResults.forEach { appendLog("[ARRIÈRE-PLAN ⚡] $it") }
            OfflineQueue.clearResults(context)
        }
    }

    // Boucle de connectivité + télémétrie + rejeu de la file.
    LaunchedEffect(Unit) {
        var wasConnected = false
        var lastHeartbeat = 0L
        var lastNotificationPoll = 0L
        var offlineSince = 0L
        var consecutiveFailures = 0
        while (true) {
            // Hors ligne : nouvelle tentative toutes les 8 s. Le balayage complet
            // reste coûteux, mais 8 s reste discret pour la batterie et les données.
            if (!isConnected && offlineSince > 0L &&
                System.currentTimeMillis() - offlineSince < 8_000L
            ) {
                delay(1_000)
                continue
            }
            // Une seule exception (télémétrie, notification, fichier de file) tuait
            // la coroutine et laissait l'app « connectée » sans plus jamais sonder.
            // Le cycle est isolé : un incident n'arrête pas la boucle.
            try {
            // Sonde réelle d'abord. On ne force la résolution qu'après deux
            // échecs consécutifs : forcer au premier échec faisait osciller
            // l'endpoint (LAN ⇄ Tailscale) alors que le service de liaison
            // venait de le choisir, ce qui coupait le HUD brièvement.
            val pingOk = JarvisApiManager.ping()
            lastPingLabel = if (pingOk) {
                "OK à ${java.text.SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())}"
            } else {
                "échec à ${java.text.SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())}"
            }
            val resolved = if (pingOk || consecutiveFailures < 2) {
                JarvisApiManager.resolveEndpoint()
            } else {
                JarvisApiManager.resolveEndpoint(force = true)
            }
            when (resolved) {
                is ApiResult.Success -> {
                    activeEndpoint = "${resolved.value.label} • ${resolved.value.baseUrl}"
                    if (!isConnected) {
                        appendLog("[OK] Liaison établie sur ${resolved.value.baseUrl}")
                    }
                    isConnected = true
                    consecutiveFailures = 0
                    offlineSince = 0L
                    connectionStatus = "Connecté & synchronisé 24/7"

                    // Présence réelle côté serveur (une fois par minute).
                    if (System.currentTimeMillis() - lastHeartbeat > 60_000) {
                        JarvisApiManager.sendHeartbeat(null)
                        lastHeartbeat = System.currentTimeMillis()
                    }

                    // Notifications mises en file par le serveur, récupérées puis acquittées.
                    if (System.currentTimeMillis() - lastNotificationPoll > 20_000) {
                        when (val pending = JarvisApiManager.fetchNotifications()) {
                            is ApiResult.Success -> {
                                if (pending.value.isNotEmpty()) {
                                    pending.value.forEach { notification ->
                                        appendLog(
                                            "[NOTIF ${notification.priority.uppercase()}] " +
                                                "${notification.title} — ${notification.message}"
                                        )
                                        if (notification.priority.equals("high", true) ||
                                            notification.priority.equals("urgent", true)
                                        ) {
                                            onSpeak("${notification.title}. ${notification.message}")
                                        }
                                    }
                                    JarvisApiManager.ackNotifications(pending.value.map { it.id })
                                }
                            }
                            is ApiResult.Failure -> Unit
                        }
                        lastNotificationPoll = System.currentTimeMillis()
                    }

                    when (val metrics = JarvisApiManager.fetchTelemetry()) {
                        is ApiResult.Success -> telemetry = metrics.value
                        is ApiResult.Failure -> Unit
                    }

                    // Miroir mémoire en lecture seule, rafraîchi au plus toutes les 5 min.
                    if (System.currentTimeMillis() - lastMemoryMirrorFetch > 300_000L) {
                        when (val mirror = JarvisApiManager.fetchMemoryMirror()) {
                            is ApiResult.Success -> {
                                memoryMirror = mirror.value
                                lastMemoryMirrorFetch = System.currentTimeMillis()
                            }
                            is ApiResult.Failure -> Unit
                        }
                    }

                    if (!wasConnected && pendingCount > 0) {
                        val queued = OfflineQueue.claimPending(context)
                        for (order in queued) {
                            if (!OfflineQueue.claim(context, order.id)) continue
                            when (val replay = JarvisApiManager.sendCommand(order.text, history.toList())) {
                                is ApiResult.Success -> {
                                    OfflineQueue.release(context, order.id)
                                    // Conserver la réponse sur disque : si l'app est fermée juste après,
                                    // elle sera affichée à la prochaine ouverture au lieu d'être perdue.
                                    OfflineQueue.appendResult(context, "${order.text} → ${replay.value}")
                                    appendLog("[REPRISE ⚡] ${order.text} → ${replay.value}")
                                    recordExchange(order.text, replay.value)
                                }
                                is ApiResult.Failure -> {
                                    if (replay.httpCode != null) {
                                        OfflineQueue.release(context, order.id)
                                        appendLog("[ERREUR] Rejeu refusé définitivement : ${replay.message}")
                                    } else {
                                        OfflineQueue.unclaim(context, order.id)
                                        appendLog("[ERREUR] Rejeu impossible (transport) : ${replay.message}")
                                    }
                                }
                            }
                        }
                        reloadPending()
                    }
                }
                is ApiResult.Failure -> {
                    consecutiveFailures++
                    if (consecutiveFailures >= 2) {
                        if (wasConnected) {
                            appendLog("[ERREUR] ${resolved.logLabel()}")
                        }
                        if (offlineSince == 0L) offlineSince = System.currentTimeMillis()
                        isConnected = false
                        connectionStatus = "Hors ligne - file d'attente active"
                        activeEndpoint = "Aucun endpoint joignable"
                    } else {
                        appendLog("[INFO] Sonde réseau échouée ($consecutiveFailures/2), nouvelle tentative…")
                    }
                }
            }
            wasConnected = isConnected

            // Android ne notifie pas l'application quand une permission change depuis les
            // réglages système : on relit l'état réel à chaque cycle, sans supposition.
            val grantedNow = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO,
            ) == PackageManager.PERMISSION_GRANTED
            if (grantedNow != micGranted) {
                micGranted = grantedNow
                appendLog(
                    if (grantedNow) "[VOCAL] Permission microphone accordée."
                    else "[VOCAL] Permission microphone retirée."
                )
            }

            } catch (e: Exception) {
                Log.w("JarvisHUD", "cycle de connectivité interrompu : ${e.message}", e)
                appendLog("[ERREUR] Cycle réseau interrompu : ${e.message}")
            }

            delay(10000)
        }
    }

    // Chargement paresseux des données de l'onglet courant.
    LaunchedEffect(selectedTab, isConnected) {
        if (!isConnected) return@LaunchedEffect
        dataMessage = null
        when (selectedTab) {
            1 -> {
                loadInbox()
                when (val status = JarvisApiManager.fetchSyncStatus()) {
                    is ApiResult.Success -> syncStatus = status.value
                    is ApiResult.Failure -> Unit
                }
            }
            2 -> {
                when (val result = JarvisApiManager.fetchAlbums()) {
                    is ApiResult.Success -> albums = result.value
                    is ApiResult.Failure -> dataMessage = result.message
                }
                when (val status = JarvisApiManager.fetchSyncStatus()) {
                    is ApiResult.Success -> syncStatus = status.value
                    is ApiResult.Failure -> Unit
                }
                when (val docs = JarvisApiManager.fetchDocuments()) {
                is ApiResult.Success -> documents = docs.value.documents
                is ApiResult.Failure -> Unit
            }
                // Visibilité immédiate : les photos les plus récentes sans recherche.
                if (photos.isEmpty()) {
                    when (val recent = JarvisApiManager.searchPhotos(limit = 30)) {
                        is ApiResult.Success -> {
                            photos = recent.value.photos
                            photoOffset = photos.size
                            photoTotal = recent.value.total
                            photoQueryLabel = "Photos récentes"
                        }
                        is ApiResult.Failure -> Unit
                    }
                }
                refreshVideos()
            }
            3 -> refreshVideos()
            4 -> when (val result = JarvisApiManager.fetchTelemetry()) {
                is ApiResult.Success -> telemetry = result.value
                is ApiResult.Failure -> dataMessage = result.message
            }
            5 -> {
                batteryUnrestricted = isBatteryUnrestricted(context)
                dnsAvailable = !JarvisApiManager.dnsUnavailable()
                networkWarning = JarvisApiManager.networkWarning()
                when (val result = JarvisApiManager.fetchPermissions()) {
                    is ApiResult.Success -> permissions = result.value
                    is ApiResult.Failure -> settingsMessage = result.message
                }
                when (val result = JarvisApiManager.fetchLearning()) {
                    is ApiResult.Success -> learningEntries = result.value
                    is ApiResult.Failure -> settingsMessage = result.message
                }
                loadEmailConfig()
                android.util.Log.i(
                    "JarvisSettings",
                    "Réglages chargés : ${permissions.size} autorisation(s), ${learningEntries.size} connaissance(s)."
                )
            }
            6 -> {
                when (val summary = JarvisApiManager.fetchVaultSummary()) {
                    is ApiResult.Success -> vaultSummary = summary.value
                    is ApiResult.Failure -> {
                        vaultMessage = summary.message
                        vaultMessageIsError = true
                    }
                }
                when (val items = JarvisApiManager.fetchVaultItems()) {
                    is ApiResult.Success -> {
                        vaultItems = items.value
                        if (!vaultMessageIsError) vaultMessage = null
                    }
                    is ApiResult.Failure -> {
                        vaultMessage = items.message
                        vaultMessageIsError = true
                    }
                }
            }
        }
    }

    // Horloge locale : aucune dépendance réseau, rafraîchie toutes les 30 s.
    var clockText by remember {
        mutableStateOf(
            java.text.SimpleDateFormat("HH:mm", Locale.FRANCE).format(java.util.Date())
        )
    }
    var todayText by remember {
        mutableStateOf(
            java.text.SimpleDateFormat("EEEE d MMMM", Locale.FRANCE).format(java.util.Date())
        )
    }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            val now = java.util.Date()
            clockText = java.text.SimpleDateFormat("HH:mm", Locale.FRANCE).format(now)
            todayText = java.text.SimpleDateFormat("EEEE d MMMM", Locale.FRANCE).format(now)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color(0xFF030712), Color(0xFF0B132B), Color(0xFF030712))
                )
            )
            .padding(14.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // --- 1. EN-TÊTE : identité, heure, état de liaison réel ---
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(JarvisTheme.Surface.copy(alpha = 0.9f))
                .border(1.dp, JarvisTheme.Border, RoundedCornerShape(14.dp))
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(JarvisTheme.Cyan.copy(alpha = 0.14f))
                        .border(
                            1.dp,
                            JarvisTheme.Cyan.copy(alpha = 0.45f),
                            RoundedCornerShape(10.dp),
                        ),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        "J",
                        color = JarvisTheme.Cyan,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
                Spacer(modifier = Modifier.padding(horizontal = 5.dp))
                Column {
                    Text(
                        "J.A.R.V.I.S.",
                        color = JarvisTheme.TextPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                    Text(
                        text = "${todayText.replaceFirstChar { it.uppercase() }} • " +
                            "v${BuildConfig.VERSION_NAME}",
                        color = JarvisTheme.TextSecondary,
                        fontSize = 8.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            Column(horizontalAlignment = Alignment.End) {
                Text(
                    text = clockText,
                    color = JarvisTheme.Cyan,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                )
                Spacer(modifier = Modifier.height(2.dp))
                StatusPill(
                    ok = isConnected,
                    okLabel = "LIAISON ACTIVE",
                    pendingLabel = "HORS LIGNE",
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // --- 2. NAVIGATION : barre segmentée, onglets pillulaires ---
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(JarvisTheme.Surface.copy(alpha = 0.85f))
                .border(1.dp, JarvisTheme.Border, RoundedCornerShape(12.dp))
                .padding(4.dp)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            tabTitles.forEachIndexed { index, title ->
                val selected = selectedTab == index
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(9.dp))
                        .background(
                            if (selected) JarvisTheme.Cyan.copy(alpha = 0.16f)
                            else Color.Transparent
                        )
                        .border(
                            width = if (selected) 1.dp else 0.dp,
                            color = if (selected) JarvisTheme.Cyan.copy(alpha = 0.5f)
                            else Color.Transparent,
                            shape = RoundedCornerShape(9.dp),
                        )
                        .clickable { selectedTab = index }
                        .padding(horizontal = 11.dp, vertical = 7.dp),
                ) {
                    Text(
                        text = title,
                        fontSize = 10.sp,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        color = if (selected) JarvisTheme.Cyan else JarvisTheme.TextSecondary,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // --- 3. CONTENU PAR ONGLET ---
        when (selectedTab) {
            0 -> CockpitTabContent(
                isThinking = isThinking,
                connectionStatus = connectionStatus,
                activeEndpoint = activeEndpoint,
                lastPingLabel = lastPingLabel,
                pendingCount = pendingCount,
                inputText = inputText,
                onInputTextChange = { inputText = it },
                onExecute = { executeOrder(it) },
                onRefresh = {
                    coroutineScope.launch {
                        JarvisApiManager.resolveEndpoint(force = true)
                    }
                },
                logs = logs,
                voiceSection = {
                    VoiceCallPanel(
                        phase = voicePhase,
                        active = voicePhase == VoicePhase.LISTENING ||
                            voicePhase == VoicePhase.THINKING ||
                            voicePhase == VoicePhase.SPEAKING,
                        micGranted = micGranted,
                        partial = voicePartial,
                        transcript = voiceTranscript,
                        lastReply = logs
                            .firstOrNull { it.startsWith("[JARVIS") }
                            ?.substringAfter("] ")
                            ?.trim(),
                        notice = voiceNotice,
                        onToggle = { toggleVoiceCall() },
                        onRequestMic = { requestMicrophone() },
                        onOpenGuide = { onboardingVisible = true },
                    )
                },
                callSection = {
                    CallPanel(
                        input = callInput,
                        onInputChange = { callInput = it },
                        message = callMessage,
                        isError = callMessageIsError,
                        onCall = {
                            val target = callInput.trim()
                            if (target.isBlank()) {
                                callMessage = "Saisissez un nom ou un numéro."
                                callMessageIsError = true
                            } else {
                                placeCall(target)
                            }
                        },
                        onRequestContacts = {
                            contactsPermissionLauncher.launch(Manifest.permission.READ_CONTACTS)
                        },
                    )
                },
                messengerSection = {
                    MessengerPanel(
                        contacts = messengerContacts,
                        nameInput = messengerNameInput,
                        urlInput = messengerUrlInput,
                        message = messengerMessage,
                        isError = messengerMessageIsError,
                        onNameChange = { messengerNameInput = it },
                        onUrlChange = { messengerUrlInput = it },
                        onAdd = {
                            messengerContacts = MessengerDirectory.add(
                                context,
                                messengerNameInput,
                                messengerUrlInput,
                            )
                            messengerMessage = if (messengerNameInput.isNotBlank()) {
                                "Contact « ${messengerNameInput.trim()} » enregistré."
                            } else {
                                "Saisissez un nom."
                            }
                            messengerMessageIsError = messengerNameInput.isBlank()
                            messengerNameInput = ""
                            messengerUrlInput = ""
                            appendLog("[MESSENGER] $messengerMessage")
                        },
                        onOpen = { contact ->
                            openMessenger(context, contact)
                            messengerMessage = "Conversation ouverte : ${contact.name}."
                            messengerMessageIsError = false
                            appendLog("[MESSENGER] $messengerMessage")
                        },
                        onRemove = { contact ->
                            messengerContacts = MessengerDirectory.remove(context, contact.name)
                            messengerMessage = "Contact « ${contact.name} » retiré."
                            messengerMessageIsError = false
                            appendLog("[MESSENGER] $messengerMessage")
                        },
                    )
                },
                alexaSection = {
                    AlexaPanel(
                        input = alexaInput,
                        message = alexaMessage,
                        isError = alexaMessageIsError,
                        onInputChange = { alexaInput = it },
                        onSend = {
                            alexaMessage = askAlexa(context, alexaInput)
                            alexaMessageIsError = alexaMessage.orEmpty()
                                .startsWith("Aucune application")
                            appendLog("[ALEXA] $alexaMessage")
                            alexaInput = ""
                        },
                    )
                },
            )
            1 -> EmailsTabContent(
                emails = emails,
                inbox = mailInbox,
                accounts = emailAccounts,
                selectedAccountId = selectedEmailAccountId,
                message = dataMessage,
                actionMessage = mailActionMessage,
                actionIsError = mailActionIsError,
                isBusy = isMailActionBusy,
                selectedIds = selectedMailIds,
                mailboxConfigured = emailAccounts.firstOrNull { it.id == selectedEmailAccountId }?.configured
                    ?: (syncStatus?.mailboxConfigured ?: false),
                isSyncingMail = isSyncingMail,
                mailQuery = mailQuery,
                mailFilter = mailFilter,
                mailSort = mailSort,
                onSelectAccount = { account ->
                    selectedEmailAccountId = account.id
                    emailDraft = EmailDraft.from(account)
                    selectedMailIds = emptySet()
                    coroutineScope.launch { loadInbox(account.id, query = mailQuery, filter = mailFilter, sort = mailSort) }
                },
                onSyncMail = { syncMailboxNow() },
                onOpenSettings = { selectedTab = 5 },
                onRefresh = { coroutineScope.launch { loadInbox(query = mailQuery, filter = mailFilter, sort = mailSort) } },
                onQueryChange = { mailQuery = it },
                onFilterChange = { mailFilter = it; coroutineScope.launch { loadInbox(query = mailQuery, filter = it, sort = mailSort) } },
                onSortChange = { mailSort = it; coroutineScope.launch { loadInbox(query = mailQuery, filter = mailFilter, sort = it) } },
                onApplyQuery = { coroutineScope.launch { loadInbox(query = mailQuery, filter = mailFilter, sort = mailSort) } },
                onExecute = { executeOrder(it) },
                onToggleSelect = { id -> selectedMailIds = selectedMailIds.toMutableSet().also { if (it.contains(id)) it.remove(id) else it.add(id) } },
                onSelectAllVisible = { selectedMailIds = emails.map { it.id }.toSet() },
                onClearSelection = { selectedMailIds = emptySet() },
                onArchiveSelected = { ids -> archiveSelectedEmails(scope = "selected", ids = ids) },
                onArchiveAll = { archiveSelectedEmails(scope = "mailbox", ids = emptyList(), remote = true) },
                onExportOne = { exportEmailToDownloads(it) },
                onDeleteSelected = { ids, mode -> pendingMailDeletion = MailDeletionRequest(ids = ids, mode = mode) },
            )
            2 -> PhotosTabContent(
                albums = albums,
                documents = documents,
                syncStatus = syncStatus,
                message = dataMessage,
                uploadMessage = photoUploadMessage,
                uploadIsError = photoUploadError,
                isUploading = isUploadingPhoto || isUploadingDocuments,
                isSyncing = isSyncing,
                syncMessage = syncMessage,
                photos = photos,
                photoTotal = photoTotal,
                photoQueryLabel = photoQueryLabel,
                photoMessage = photoSearchMessage,
                photoMessageIsError = photoSearchError,
                isSearchingPhotos = isSearchingPhotos,
                photoFromInput = photoFromInput,
                photoToInput = photoToInput,
                photoQueryInput = photoQueryInput,
                trashItems = trashItems,
                showTrash = showTrash,
                onRefresh = {
                    coroutineScope.launch {
                        when (val result = JarvisApiManager.fetchAlbums()) {
                            is ApiResult.Success -> { albums = result.value; dataMessage = null }
                            is ApiResult.Failure -> dataMessage = result.message
                        }
                    }
                    refreshSyncData()
                    refreshVideos(refresh = true)
                },
                onPickPhotos = {
                    photoPicker.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    )
                },
                onPickDocuments = { documentPicker.launch(arrayOf("*/*")) },
                onFullSync = { startFullSync() },
                onOpenAppSettings = { openJarvisAppSettings() },
                onPhotoFromChange = { photoFromInput = it },
                onPhotoToChange = { photoToInput = it },
                onPhotoQueryChange = { photoQueryInput = it },
                onSearchPhotos = { runPhotoSearch() },
                onLoadMorePhotos = { runPhotoSearch(append = true) },
                onClearPhotoSearch = {
                    photoFromInput = ""
                    photoToInput = ""
                    photoQueryInput = ""
                    photos = emptyList()
                    photoOffset = 0
                    photoTotal = 0
                    photoQueryLabel = null
                    photoSearchMessage = null
                    photoSearchError = false
                    photoThumbCache.evictAll()
                },
                onOpenPhoto = { openPhoto(it) },
                onToggleTrash = {
                    showTrash = !showTrash
                    if (showTrash) loadPhotoTrash()
                },
                onRestoreTrash = { restoreTrashItem(it) },
                videos = videos,
                videoMessage = videoMessage,
                videoMessageIsError = videoMessageIsError,
                isSyncingVideos = isSyncingVideos,
                videoProgressLabel = videoProgressLabel,
                mediaSummary = mediaSummary,
                onSyncVideos = { startVideoSync() },
                onRefreshVideos = { refreshVideos(refresh = true) },
                onPlayVideo = { playVideo(it) }
            )
            3 -> VideoTabContent(
                videos = videos,
                searchQuery = videoSearchQuery,
                onSearchQueryChange = { videoSearchQuery = it },
                message = videoMessage,
                messageIsError = videoMessageIsError,
                progressLabel = videoProgressLabel,
                isSyncing = isSyncingVideos,
                activeVideo = activeVideo,
                onPlay = { activeVideo = it },
                onClosePlayer = { activeVideo = null },
                onPlayerError = { message ->
                    videoMessage = message
                    videoMessageIsError = true
                },
                onOpenExternal = { playVideo(it) },
                onRecord = { recordVideo() },
                onSync = { startVideoSync() },
                onRefresh = { refreshVideos(refresh = true) },
                onDelete = { deleteVideoFromServer(it) },
                onSeal = { sealVideoInVault(it) },
            )
            4 -> ServerTabContent(
                telemetry = telemetry,
                message = dataMessage,
                onRefresh = {
                    coroutineScope.launch {
                        when (val result = JarvisApiManager.fetchTelemetry()) {
                            is ApiResult.Success -> { telemetry = result.value; dataMessage = null }
                            is ApiResult.Failure -> dataMessage = result.message
                        }
                    }
                }
            )
            5 -> SettingsTabContent(
                permissions = permissions,
                learning = learningEntries,
                learningInput = learningInput,
                directGeminiConfigured = JarvisApiManager.directGeminiConfigured,
                emailAccounts = emailAccounts,
                emailConfigMessage = emailConfigMessage,
                isSavingEmailConfig = isSavingEmailConfig,
                onOpenEmailSetup = { account ->
                    emailSetupAccountId = account?.id
                    emailDraft = if (account != null) {
                        EmailDraft.from(account)
                    } else {
                        EmailDraft()
                    }
                    emailConfigMessage = null
                    showEmailSetup = true
                },
                onDeleteEmailAccount = { account -> pendingDeleteEmailAccount = account },
                onSetPrimaryEmailAccount = { account ->
                    coroutineScope.launch {
                        isSavingEmailConfig = true
                        when (val result = JarvisApiManager.setPrimaryEmailAccount(account.id)) {
                            is ApiResult.Success -> {
                                emailConfigMessage =
                                    "Compte principal : ${account.emailAddress}. Les routes /emails/config, /emails/sync et /emails/send sans accountId l'utilisent."
                                appendLog("[RÉGLAGES] Compte principal : ${account.emailAddress}.")
                                loadEmailConfig()
                            }
                            is ApiResult.Failure -> emailConfigMessage = result.message
                        }
                        isSavingEmailConfig = false
                    }
                },
                settingsInput = settingsInput,
                isListening = isListening,
                onSettingsInputChange = { settingsInput = it },
                onApplySettings = { applySettingsOrder(settingsInput) },
                onDictateSettings = { startSettingsDictation() },
                onLearningInputChange = { learningInput = it },
                busy = isSavingSettings,
                message = settingsMessage,
                onRefresh = {
                    coroutineScope.launch {
                        isSavingSettings = true
                        settingsMessage = null
                        when (val result = JarvisApiManager.fetchPermissions()) {
                            is ApiResult.Success -> permissions = result.value
                            is ApiResult.Failure -> settingsMessage = result.message
                        }
                        when (val result = JarvisApiManager.fetchLearning()) {
                            is ApiResult.Success -> learningEntries = result.value
                            is ApiResult.Failure -> settingsMessage = result.message
                        }
                        loadEmailConfig()
                        isSavingSettings = false
                    }
                },
                onTogglePermission = { permission, enabled ->
                    coroutineScope.launch {
                        isSavingSettings = true
                        settingsMessage = null
                        when (val result = JarvisApiManager.updatePermission(permission.key, enabled)) {
                            is ApiResult.Success -> {
                                permissions = result.value
                                settingsMessage =
                                    "« ${permission.label} » : ${if (enabled) "accordée" else "retirée"} côté serveur."
                                appendLog(
                                    "[RÉGLAGES] ${permission.key} = ${if (enabled) "ON" else "OFF"} (enregistré)"
                                )
                            }
                            is ApiResult.Failure -> {
                                settingsMessage = result.message
                                appendLog("[ERREUR RÉGLAGES] ${result.message}")
                            }
                        }
                        isSavingSettings = false
                    }
                },
                onAddLearning = {
                    val text = learningInput.trim()
                    if (text.isNotBlank()) {
                        coroutineScope.launch {
                            isSavingSettings = true
                            settingsMessage = null
                            when (val result = JarvisApiManager.addLearning(text)) {
                                is ApiResult.Success -> {
                                    learningInput = ""
                                    settingsMessage = "Connaissance enregistrée : « ${result.value.text} »."
                                    appendLog("[APPRENTISSAGE] ${result.value.text}")
                                    when (val refreshed = JarvisApiManager.fetchLearning()) {
                                        is ApiResult.Success -> learningEntries = refreshed.value
                                        is ApiResult.Failure -> settingsMessage = refreshed.message
                                    }
                                }
                                is ApiResult.Failure -> settingsMessage = result.message
                            }
                            isSavingSettings = false
                        }
                    }
                },
                onDeleteLearning = { entry ->
                    coroutineScope.launch {
                        isSavingSettings = true
                        settingsMessage = null
                        when (val result = JarvisApiManager.deleteLearning(entry.id)) {
                            is ApiResult.Success -> {
                                settingsMessage = "Connaissance supprimée : « ${entry.text} »."
                                when (val refreshed = JarvisApiManager.fetchLearning()) {
                                    is ApiResult.Success -> learningEntries = refreshed.value
                                    is ApiResult.Failure -> settingsMessage = refreshed.message
                                }
                            }
                            is ApiResult.Failure -> settingsMessage = result.message
                        }
                        isSavingSettings = false
                    }
                },
                onClearLearning = {
                    coroutineScope.launch {
                        isSavingSettings = true
                        settingsMessage = null
                        when (val result = JarvisApiManager.clearLearning()) {
                            is ApiResult.Success -> {
                                learningEntries = emptyList()
                                settingsMessage = "Zone d'apprentissage vidée : ${result.value} connaissance(s)."
                                appendLog("[APPRENTISSAGE] Purge confirmée par le serveur.")
                            }
                            is ApiResult.Failure -> settingsMessage = result.message
                        }
                        isSavingSettings = false
                    }
                },
                batteryUnrestricted = batteryUnrestricted,
                dnsAvailable = dnsAvailable,
                networkWarning = networkWarning,
                onOpenDnsSettings = {
                    val direct = runCatching {
                        context.startActivity(Intent("android.settings.PRIVATE_DNS_SETTINGS"))
                    }.isSuccess
                    if (!direct) {
                        runCatching {
                            context.startActivity(Intent(Settings.ACTION_WIRELESS_SETTINGS))
                        }.onFailure {
                            settingsMessage =
                                "Réglages réseau inaccessibles : ${it.message ?: it.javaClass.simpleName}"
                        }
                    }
                    coroutineScope.launch {
                        delay(3_000)
                        dnsAvailable = !JarvisApiManager.dnsUnavailable()
                        networkWarning = JarvisApiManager.networkWarning()
                        settingsMessage = if (dnsAvailable) {
                            "DNS : les noms se résolvent de nouveau."
                        } else {
                            "DNS : toujours cassé. Choisissez « Automatique » pour le DNS privé."
                        }
                    }
                },
                onRequestBatteryUnrestricted = {
                    val asked = runCatching {
                        context.startActivity(
                            Intent(
                                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                Uri.parse("package:${context.packageName}")
                            )
                        )
                    }.isSuccess
                    if (!asked) {
                        runCatching {
                            context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                        }.onFailure {
                            settingsMessage =
                                "Réglages batterie inaccessibles : ${it.message ?: it.javaClass.simpleName}"
                        }
                    }
                    coroutineScope.launch {
                        // L'utilisateur revient de l'écran système : relire l'état réel.
                        delay(2_500)
                        batteryUnrestricted = isBatteryUnrestricted(context)
                        settingsMessage = if (batteryUnrestricted) {
                            "Batterie : JARVIS n'est plus limité en arrière-plan."
                        } else {
                            "Batterie : exemption non accordée. Choisissez « Sans restriction » pour ce JARVIS."
                        }
                    }
                },
                vaultEncryption = vaultEncryption,
                vaultPassphraseInput = vaultPassphraseInput,
                onVaultPassphraseChange = { vaultPassphraseInput = it },
                onSetVaultPassphrase = { applyVaultPassphrase() },
                photos = photos,
                videos = videos,
                onDownloadPhoto = { photo ->
                    val url = JarvisApiManager.currentEndpoint()?.baseUrl
                        ?.let { "$it/api/v1/photos/${photo.id}/content?download=1" }
                    downloadToPhone(url, photo.name, false)
                },
                onDownloadVideo = { video ->
                    val url = JarvisApiManager.currentEndpoint()?.baseUrl
                        ?.let { "$it/api/v1/media/videos/${video.id}/stream" }
                    downloadToPhone(url, video.name, true)
                },
                ttsVoiceOptions = ttsVoiceOptions.value,
                selectedTtsVoice = selectedTtsVoice.value,
                onSelectTtsVoice = onSelectTtsVoice,
                onTestTtsVoice = onTestTtsVoice,
            )
            6 -> VaultTabContent(
                summary = vaultSummary,
                items = vaultItems,
                message = vaultMessage,
                messageIsError = vaultMessageIsError,
                isBusy = isVaultBusy,
                progressLabel = vaultProgressLabel,
                onRefresh = { refreshVaultData() },
                onSeal = {
                    runCatching {
                        vaultPicker.launch(arrayOf("*/*"))
                    }.onFailure {
                        vaultMessage = "Sélecteur indisponible : " + (it.message ?: it.javaClass.simpleName)
                        vaultMessageIsError = true
                    }
                },
                onOpen = { openVaultItem(it) }
            )
            8 -> BotsTabContent(
                bots = bots,
                newName = newBotName,
                newMission = newBotMission,
                autonomy = newBotAutonomy,
                isBusy = isBotBusy,
                message = botMessage,
                isError = botMessageIsError,
                editingBotId = editingBotId,
                onNameChange = { newBotName = it },
                onMissionChange = { newBotMission = it },
                onAutonomyChange = { newBotAutonomy = it },
                onRefresh = {
                    coroutineScope.launch {
                        isBotBusy = true; botMessage = null
                        when (val r = JarvisApiManager.fetchBots()) {
                            is ApiResult.Success -> { bots = r.value; botMessageIsError = false }
                            is ApiResult.Failure -> { botMessage = "Chargement bots impossible : ${r.message}"; botMessageIsError = true }
                        }
                        isBotBusy = false
                    }
                },
                onCreate = {
                    val name = newBotName.trim(); val mission = newBotMission.trim()
                    if (name.length < 2 || mission.length < 5) { botMessage = "Prénom (>=2) et mission (>=5) requis."; botMessageIsError = true }
                    else coroutineScope.launch {
                        isBotBusy = true; botMessage = null
                        val editId = editingBotId
                        val result = if (editId == null) JarvisApiManager.createBot(name, mission, newBotAutonomy)
                        else JarvisApiManager.updateBot(editId, name, mission, newBotAutonomy, true)
                        when (result) {
                            is ApiResult.Success -> {
                                val label = when (newBotAutonomy) { "off" -> "sur demande"; "idle" -> "au repos (priorité JARVIS)"; else -> "quotidien" }
                                botMessage = if (editId == null) "Bot ${result.value.name} créé. Rapport $label." else "Bot ${result.value.name} modifié ($label)."
                                botMessageIsError = false
                                newBotName = ""; newBotMission = ""; editingBotId = null
                                when (val b = JarvisApiManager.fetchBots()) { is ApiResult.Success -> bots = b.value; is ApiResult.Failure -> {} }
                            }
                            is ApiResult.Failure -> { botMessage = "Action refusée : ${result.message}"; botMessageIsError = true }
                        }
                        isBotBusy = false
                    }
                },
                onRun = { bot ->
                    coroutineScope.launch {
                        isBotBusy = true; botMessage = "Exécution de ${bot.name}..."; botMessageIsError = false
                        when (val r = JarvisApiManager.runBotNow(bot.id)) {
                            is ApiResult.Success -> { botMessage = "Rapport ${bot.name} : ${r.value.take(220)}"; botMessageIsError = false; when (val b = JarvisApiManager.fetchBots()) { is ApiResult.Success -> bots = b.value; is ApiResult.Failure -> {} }; when (val rp = JarvisApiManager.fetchBotReports(false)) { is ApiResult.Success -> botReports = rp.value; is ApiResult.Failure -> {} } }
                            is ApiResult.Failure -> { botMessage = "Échec : ${r.message}"; botMessageIsError = true }
                        }
                        isBotBusy = false
                    }
                },
                onEdit = { bot ->
                    editingBotId = bot.id
                    newBotName = bot.name
                    newBotMission = bot.mission
                    newBotAutonomy = when (bot.autonomy) { "daily", "idle", "off" -> bot.autonomy; else -> "off" }
                    botMessage = "Modification de ${bot.name} : corrigez puis ENREGISTRER."
                    botMessageIsError = false
                },
                onCancelEdit = {
                    editingBotId = null; newBotName = ""; newBotMission = ""; newBotAutonomy = "idle"; botMessage = null
                },
                onDelete = { bot ->
                    coroutineScope.launch {
                        isBotBusy = true
                        when (val r = JarvisApiManager.deleteBot(bot.id)) {
                            is ApiResult.Success -> { botMessage = "Bot ${bot.name} supprimé."; botMessageIsError = false; if (editingBotId == bot.id) { editingBotId = null; newBotName = ""; newBotMission = "" }; when (val b = JarvisApiManager.fetchBots()) { is ApiResult.Success -> bots = b.value; is ApiResult.Failure -> {} } }
                            is ApiResult.Failure -> { botMessage = "Suppression refusée : ${r.message}"; botMessageIsError = true }
                        }
                        isBotBusy = false
                    }
                }
            )
            9 -> BotsObservationTabContent(
                bots = bots,
                reports = botReports,
                isBusy = isBotBusy,
                message = botMessage,
                isError = botMessageIsError,
                onRefresh = {
                    coroutineScope.launch {
                        isBotBusy = true; botMessage = null
                        when (val r = JarvisApiManager.fetchBots()) { is ApiResult.Success -> { bots = r.value; botMessageIsError = false } is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true } }
                        when (val r = JarvisApiManager.fetchBotReports(false)) { is ApiResult.Success -> botReports = r.value; is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true } }
                        isBotBusy = false
                    }
                },
                onAck = { ids ->
                    coroutineScope.launch {
                        when (val r = JarvisApiManager.ackBotReports(ids)) {
                            is ApiResult.Success -> { when (val rp = JarvisApiManager.fetchBotReports(false)) { is ApiResult.Success -> botReports = rp.value; is ApiResult.Failure -> {} } }
                            is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true }
                        }
                    }
                },
                onRun = { bot ->
                    coroutineScope.launch {
                        isBotBusy = true; botMessage = "Ex?cution de ${bot.name}..."; botMessageIsError = false
                        when (val r = JarvisApiManager.runBotNow(bot.id)) {
                            is ApiResult.Success -> { botMessage = "Rapport ${bot.name} re?u."; botMessageIsError = false; when (val rp = JarvisApiManager.fetchBotReports(false)) { is ApiResult.Success -> botReports = rp.value; is ApiResult.Failure -> {} }; when (val b = JarvisApiManager.fetchBots()) { is ApiResult.Success -> bots = b.value; is ApiResult.Failure -> {} } }
                            is ApiResult.Failure -> { botMessage = r.message; botMessageIsError = true }
                        }
                        isBotBusy = false
                    }
                }
            )
            7 -> DocumentsTabContent(
                documents = documents,
                folders = documentFolders,
                currentFolder = currentDocumentFolder,
                message = documentMessage,
                messageIsError = documentMessageIsError,
                isLoading = isLoadingDocuments,
                isUploading = isUploadingDocuments,
                newFolderName = newDocumentFolderName,
                onNewFolderNameChange = { newDocumentFolderName = it },
                deleteSourceAfterImport = deleteSourceAfterImport,
                onDeleteSourceAfterImportChange = { deleteSourceAfterImport = it },
                sealAfterImport = sealDocumentsAfterImport,
                onSealAfterImportChange = { sealDocumentsAfterImport = it },
                onRefresh = { refreshDocuments(currentDocumentFolder) },
                onOpenFolder = { refreshDocuments(it) },
                onCreateFolder = { createDocumentFolder() },
                onPickDocuments = { documentPicker.launch(arrayOf("*/*")) },
                onOpen = { openDocument(it) },
                onSeal = { sealDocumentOnServer(it) },
                onDelete = { deleteDocumentFromServer(it) },
            )
            10 -> LocalBrainTabContent(
                isConnected = isConnected,
                onExecute = { executeOrder(it) },
            )
        }
    }

    // Configuration manuelle de la messagerie : un compte par boîte, n'importe quel fournisseur.
    if (showEmailSetup) {
        val editingAccount = emailAccounts.firstOrNull { it.id == emailSetupAccountId }
        EmailSetupDialog(
            draft = emailDraft,
            passwordSet = editingAccount?.passwordSet == true,
            isNewAccount = editingAccount == null,
            message = emailConfigMessage,
            busy = isSavingEmailConfig,
            onChange = { emailDraft = it },
            onSave = {
                val draft = emailDraft
                val address = draft.address.trim()
                when {
                    !address.contains('@') || address.startsWith('@') ->
                        emailConfigMessage = "Saisissez une adresse e-mail valide."
                    draft.imapHost.isBlank() || draft.smtpHost.isBlank() ->
                        emailConfigMessage = "Renseignez l'hôte IMAP et l'hôte SMTP (bouton du fournisseur ou saisie manuelle)."
                    else -> coroutineScope.launch {
                        isSavingEmailConfig = true
                        emailConfigMessage = null
                        when (val result = JarvisApiManager.saveEmailAccount(draft)) {
                            is ApiResult.Success -> {
                                val saved = result.value
                                emailSetupAccountId = saved.id
                                emailDraft = EmailDraft.from(saved)
                                emailConfigMessage = if (saved.configured) {
                                    "Enregistré. Lancez « TESTER » pour valider les identifiants."
                                } else {
                                    "Adresse et serveurs enregistrés, mais aucun mot de passe : cette boîte reste en démonstration."
                                }
                                appendLog(
                                    "[RÉGLAGES] Compte ${saved.label} enregistré : ${saved.emailAddress} via " +
                                        "${saved.imapHost}:${saved.imapPort} / " +
                                        "${saved.smtpHost}:${saved.smtpPort}."
                                )
                                loadEmailConfig()
                                loadInbox()
                                when (val status = JarvisApiManager.fetchSyncStatus()) {
                                    is ApiResult.Success -> syncStatus = status.value
                                    is ApiResult.Failure -> Unit
                                }
                            }
                            is ApiResult.Failure -> {
                                emailConfigMessage = result.message
                                appendLog("[ERREUR RÉGLAGES] Messagerie : ${result.message}")
                            }
                        }
                        isSavingEmailConfig = false
                    }
                }
            },
            onTest = {
                coroutineScope.launch {
                    isSavingEmailConfig = true
                    emailConfigMessage = "Test réel IMAP et SMTP en cours…"
                    val tested = if (editingAccount != null) {
                        JarvisApiManager.testEmailAccountConnection(editingAccount.id, emailDraft)
                    } else {
                        JarvisApiManager.testEmailConnection(emailDraft)
                    }
                    when (tested) {
                        is ApiResult.Success -> {
                            emailConfigMessage = tested.value
                            appendLog("[RÉGLAGES] Test messagerie réussi : ${tested.value.replace('\n', ' ')}")
                        }
                        is ApiResult.Failure -> {
                            emailConfigMessage = "Test échoué : ${tested.message}"
                            appendLog("[ERREUR RÉGLAGES] Test messagerie : ${tested.message}")
                        }
                    }
                    isSavingEmailConfig = false
                }
            },
            onClearPassword = {
                coroutineScope.launch {
                    isSavingEmailConfig = true
                    when (val result = JarvisApiManager.saveEmailAccount(emailDraft, clearPassword = true)) {
                        is ApiResult.Success -> {
                            emailDraft = EmailDraft.from(result.value)
                            emailConfigMessage = "Mot de passe effacé du serveur : cette boîte repasse en démonstration."
                            appendLog("[RÉGLAGES] Mot de passe effacé pour ${result.value.emailAddress}.")
                            loadEmailConfig()
                        }
                        is ApiResult.Failure -> emailConfigMessage = result.message
                    }
                    isSavingEmailConfig = false
                }
            },
            onDismiss = { if (!isSavingEmailConfig) showEmailSetup = false },
        )
    }

    // Suppression de courriels : confirmation explicite. Gmail = action IMAP réelle.
    pendingMailDeletion?.let { request ->
        var archiveFirst by remember(request) { mutableStateOf(true) }
        val isGmail = request.mode == "gmail" || request.mode == "both"
        AlertDialog(
            onDismissRequest = { if (!isMailActionBusy) pendingMailDeletion = null },
            title = {
                Text(
                    if (isGmail) "Supprimer de Gmail ?" else "Retirer du serveur JARVIS ?",
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold
                )
            },
            text = {
                Column {
                    Text(
                        if (isGmail) {
                            "${request.ids.size} courriel(s) seront supprimés de la boîte IMAP réelle. Action irréversible côté Gmail."
                        } else {
                            "${request.ids.size} courriel(s) seront retirés du cache JARVIS. La boîte Gmail reste intacte."
                        },
                        color = Color(0xFFCBD5E1),
                        fontSize = 10.sp
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = archiveFirst, onCheckedChange = { archiveFirst = it }, colors = CheckboxDefaults.colors(checkedColor = Color(0xFF38BDF8)))
                        Text("Sauvegarder en .eml sur le serveur avant", color = Color.White, fontSize = 9.sp)
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = !isMailActionBusy, onClick = { confirmDeleteEmails(request.copy(mode = request.mode), archiveFirst = archiveFirst) }) {
                    Text(if (isGmail) "SUPPRIMER GMAIL" else "RETIRER", color = if (isGmail) Color(0xFFF87171) else Color(0xFFFBBF24), fontSize = 9.sp, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { if (!isMailActionBusy) pendingMailDeletion = null }, enabled = !isMailActionBusy) {
                    Text("ANNULER", color = Color(0xFF94A3B8), fontSize = 9.sp)
                }
            },
            containerColor = Color(0xFF0B132B),
            shape = RoundedCornerShape(12.dp)
        )
    }

    // Suppression d'un compte : confirmation explicite, aucune suppression silencieuse.
    pendingDeleteEmailAccount?.let { account ->
        AlertDialog(
            onDismissRequest = { if (!isSavingEmailConfig) pendingDeleteEmailAccount = null },
            title = {
                Text("Supprimer ce compte ?", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            },
            text = {
                Text(
                    "${account.label} — ${account.emailAddress}\n" +
                        "Le compte et son cache IMAP seront retirés du serveur. Les autres comptes restent intacts.",
                    color = Color(0xFFCBD5E1),
                    fontSize = 10.sp
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !isSavingEmailConfig,
                    onClick = {
                        coroutineScope.launch {
                            isSavingEmailConfig = true
                            when (val result = JarvisApiManager.deleteEmailAccount(account.id)) {
                                is ApiResult.Success -> {
                                    emailConfigMessage = "Compte supprimé : ${result.value}."
                                    appendLog("[RÉGLAGES] Compte supprimé : ${result.value}.")
                                    pendingDeleteEmailAccount = null
                                    loadEmailConfig()
                                    loadInbox()
                                }
                                is ApiResult.Failure -> emailConfigMessage = result.message
                            }
                            isSavingEmailConfig = false
                        }
                    }
                ) {
                    Text("SUPPRIMER", color = Color(0xFFF87171), fontSize = 9.sp, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteEmailAccount = null }, enabled = !isSavingEmailConfig) {
                    Text("ANNULER", color = Color(0xFF94A3B8), fontSize = 9.sp)
                }
            },
            containerColor = Color(0xFF0B132B),
            shape = RoundedCornerShape(12.dp)
        )
    }

    // Visionneuse photo : ouverte depuis la grille, fermée explicitement.
    selectedPhoto?.let { photo ->
        PhotoViewerDialog(
            photo = photo,
            albums = albums,
            descriptionInput = photoViewerDescription,
            onDescriptionChange = { photoViewerDescription = it },
            actionMessage = photoActionMessage,
            actionIsError = photoActionIsError,
            busy = isPhotoActionBusy,
            onDismiss = { selectedPhoto = null },
            onSaveToGallery = { savePhotoToGallery(photo) },
            onDescribe = { describePhoto(photo) },
            onSetDescription = { setPhotoDescription(photo, photoViewerDescription) },
            onMoveToAlbum = { movePhoto(photo, it) },
            onDelete = { deletePhoto(photo) }
        )
    }

    // Prise en main au premier lancement, rouvrable depuis le panneau d'appel.
    if (onboardingVisible) {
        OnboardingDialog(
            serverUrl = onboardingServerUrl,
            onServerUrlChange = { onboardingServerUrl = it },
            probeMessage = onboardingProbeMessage,
            probeOk = onboardingProbeOk,
            probing = onboardingProbing,
            micGranted = micGranted,
            contactsGranted = contactsGranted,
            messengerCount = messengerContacts.size,
            alexaReady = alexaReady,
            voicePhase = voicePhase,
            onProbe = { probeOnboardingServer() },
            onSaveServer = { saveOnboardingServer() },
            onRequestMic = { requestMicrophone() },
            onRequestContacts = {
                contactsPermissionLauncher.launch(Manifest.permission.READ_CONTACTS)
            },
            onToggleVoice = { toggleVoiceCall() },
            onTestCall = { dialNumber(context, "0") },
            onTestAlexa = { askAlexa(context, "Test JARVIS") },
            onOpenDirectory = { closeOnboarding() },
            onFinish = { closeOnboarding() },
        )
    }
}

@Composable
fun CockpitTabContent(
    isThinking: Boolean,
    connectionStatus: String,
    activeEndpoint: String,
    lastPingLabel: String,
    pendingCount: Int,
    inputText: String,
    onInputTextChange: (String) -> Unit,
    onExecute: (String) -> Unit,
    onRefresh: () -> Unit,
    logs: List<String>,
    voiceSection: @Composable () -> Unit,
    callSection: @Composable () -> Unit,
    messengerSection: @Composable () -> Unit,
    alexaSection: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ArcReactorWidget(isThinking = isThinking, onClick = onRefresh)

        Spacer(modifier = Modifier.height(10.dp))

        voiceSection()

        Spacer(modifier = Modifier.height(8.dp))

        callSection()

        Spacer(modifier = Modifier.height(8.dp))

        messengerSection()

        Spacer(modifier = Modifier.height(8.dp))

        alexaSection()

        Spacer(modifier = Modifier.height(10.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, Color(0xFF00F2FE).copy(alpha = 0.3f), RoundedCornerShape(14.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A).copy(alpha = 0.8f)),
            shape = RoundedCornerShape(14.dp)
        ) {
            Column(modifier = Modifier.padding(10.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "LIAISON SERVEUR DOMESTIQUE",
                        color = Color(0xFF00F2FE),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace
                    )
                    if (pendingCount > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(Color(0xFF78350F))
                                .padding(horizontal = 6.dp, vertical = 2.dp)
                        ) {
                            Text(
                                text = "⌛ $pendingCount EN ATTENTE",
                                color = Color(0xFFFACC15),
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(text = "Statut : ", color = Color(0xFF94A3B8), fontSize = 10.sp)
                    Text(text = connectionStatus, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(text = "Point d'accès : ", color = Color(0xFF94A3B8), fontSize = 10.sp)
                    Text(
                        text = activeEndpoint,
                        color = Color(0xFF38BDF8),
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(text = "Dernière sonde : ", color = Color(0xFF94A3B8), fontSize = 10.sp)
                    Text(
                        text = lastPingLabel,
                        color = if (lastPingLabel.startsWith("OK")) Color(0xFF4ADE80) else Color(0xFFF87171),
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Prise en main : quatre ordres réels, un seul geste, aucune saisie.
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            listOf("État du serveur", "Brief du jour", "Liste le coffre-fort", "Range mes photos").forEach { example ->
                OutlinedButton(
                    onClick = { onExecute(example) },
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Text(
                        text = example,
                        color = Color(0xFF7DD3FC),
                        fontSize = 8.sp,
                        maxLines = 2,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(6.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            OutlinedTextField(
                value = inputText,
                onValueChange = onInputTextChange,
                placeholder = { Text("Tapez un ordre pour JARVIS…", color = Color(0xFF64748B), fontSize = 10.sp) },
                modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Color(0xFF00F2FE),
                    unfocusedBorderColor = Color(0xFF1E293B),
                    focusedContainerColor = Color(0xFF0F172A),
                    unfocusedContainerColor = Color(0xFF0B132B),
                    focusedTextColor = Color.White,
                    unfocusedTextColor = Color.White
                ),
                shape = RoundedCornerShape(10.dp),
                singleLine = true,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                    imeAction = androidx.compose.ui.text.input.ImeAction.Send
                ),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(
                    onSend = {
                        val cmd = inputText.trim()
                        if (cmd.isNotBlank()) {
                            onExecute(cmd)
                            onInputTextChange("")
                        }
                    }
                )
            )

            Button(
                onClick = {
                    val cmd = inputText.trim()
                    if (cmd.isNotBlank()) {
                        onExecute(cmd)
                        onInputTextChange("")
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00F2FE)),
                shape = RoundedCornerShape(10.dp)
            ) {
                Text(
                    "EXÉCUTER",
                    color = Color(0xFF030712),
                    fontWeight = FontWeight.Bold,
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(12.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF020617)),
            shape = RoundedCornerShape(12.dp)
        ) {
            Column(modifier = Modifier.padding(8.dp)) {
                Text(
                    text = "CONSOLE D'EXÉCUTION AUTONOME",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
                Spacer(modifier = Modifier.height(2.dp))
                LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(logs) { log ->
                        ConsoleLine(
                            log = log,
                            color = when {
                                log.startsWith("[OK]") -> Color(0xFF4ADE80)
                                log.startsWith("[ERREUR]") -> Color(0xFFF87171)
                                log.startsWith("[ATTENTE") -> Color(0xFFFACC15)
                                log.startsWith("[REPRISE") -> Color(0xFF38BDF8)
                                log.startsWith("[SYNC]") -> Color(0xFF4ADE80)
                                log.startsWith("[FABRICE]") -> Color(0xFFFACC15)
                                log.startsWith("[JARVIS]") -> Color(0xFF00F2FE)
                                else -> Color(0xFF38BDF8)
                            }
                        )
                    }
                }
            }
        }
    }
}

/** Détecte les URL pour les rendre cliquables dans la console. */
private val CONSOLE_URL_REGEX = Regex("""https?://[^\s<>"']+""")

/**
 * Affiche une ligne de journal et transforme chaque URL en lien ouvrable
 * dans le navigateur du téléphone. Les sources de recherche deviennent
 * donc consultables d'un simple appui.
 */
@Composable
fun ConsoleLine(log: String, color: Color) {
    val annotated: AnnotatedString = remember(log) {
        buildAnnotatedString {
            var cursor = 0
            for (match in CONSOLE_URL_REGEX.findAll(log)) {
                var url = match.value
                var end = match.range.last + 1
                // Retire la ponctuation de phrase collée à la fin de l'URL.
                while (url.isNotEmpty() && url.last() in ".,;:!?)]}\u00BB") {
                    url = url.dropLast(1)
                    end -= 1
                }
                if (url.length < 8) continue
                if (match.range.first > cursor) append(log.substring(cursor, match.range.first))
                withLink(
                    LinkAnnotation.Url(
                        url = url,
                        styles = TextLinkStyles(
                            style = SpanStyle(
                                color = Color(0xFF7DD3FC),
                                textDecoration = TextDecoration.Underline
                            )
                        )
                    )
                ) { append(url) }
                cursor = end
            }
            if (cursor < log.length) append(log.substring(cursor))
        }
    }
    Text(
        text = annotated,
        color = color,
        fontSize = 10.sp,
        fontFamily = FontFamily.Monospace,
        modifier = Modifier.padding(vertical = 1.dp)
    )
}

@Composable
fun ColumnScope.EmailsTabContent(
    emails: List<JarvisEmail>,
    inbox: JarvisInbox?,
    accounts: List<JarvisEmailAccount>,
    selectedAccountId: String?,
    message: String?,
    actionMessage: String?,
    actionIsError: Boolean,
    isBusy: Boolean,
    selectedIds: Set<String>,
    mailboxConfigured: Boolean,
    isSyncingMail: Boolean,
    mailQuery: String,
    mailFilter: String,
    mailSort: String,
    onSelectAccount: (JarvisEmailAccount) -> Unit,
    onSyncMail: () -> Unit,
    onRefresh: () -> Unit,
    onOpenSettings: () -> Unit,
    onQueryChange: (String) -> Unit,
    onFilterChange: (String) -> Unit,
    onSortChange: (String) -> Unit,
    onApplyQuery: () -> Unit,
    onExecute: (String) -> Unit,
    onToggleSelect: (String) -> Unit,
    onSelectAllVisible: () -> Unit,
    onClearSelection: () -> Unit,
    onArchiveSelected: (List<String>) -> Unit,
    onArchiveAll: () -> Unit,
    onExportOne: (JarvisEmail) -> Unit,
    onDeleteSelected: (List<String>, String) -> Unit,
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxWidth()
            .weight(1f),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        item {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("TRIAGE COGNITIF DES COURRIELS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                    Button(onClick = onRefresh, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) {
                        Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                if (accounts.isNotEmpty()) {
                    Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        accounts.forEach { account ->
                            val active = account.id == selectedAccountId
                            val dot = when (account.lastTestOk) { true -> "● "; false -> "○ "; null -> "" }
                            Box(modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (active) Color(0xFF0284C7) else Color(0xFF13233B)).border(1.dp, if (active) Color(0xFF38BDF8) else Color(0xFF1E293B), RoundedCornerShape(8.dp)).clickable { onSelectAccount(account) }.padding(horizontal = 8.dp, vertical = 5.dp)) {
                                Text(dot + (if (account.label.isNotBlank() && account.label != account.emailAddress) account.label else account.emailAddress.substringBefore('@')) + if (account.primary) " ★" else "", color = if (active) Color.White else Color(0xFFCBD5E1), fontSize = 8.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }
                Card(modifier = Modifier.fillMaxWidth().border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)), colors = CardDefaults.cardColors(containerColor = Color(0xFF0B132B)), shape = RoundedCornerShape(10.dp)) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text("BOÎTE MAIL RÉELLE (IMAP)", color = Color(0xFF00F2FE), fontSize = 9.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                        if (inbox?.accountAddress?.isNotBlank() == true) {
                            Text("${inbox.accountLabel.ifBlank { inbox.accountAddress }} · ${inbox.accountAddress}", color = Color(0xFFCBD5E1), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
                        }
                        Text(
                            when {
                                accounts.isEmpty() -> "Aucun compte enregistré côté serveur. Ouvrez RÉGLAGES pour ajouter une boîte IMAP/SMTP."
                                !mailboxConfigured -> "Compte sans mot de passe d'application : la liste affichée est une démonstration."
                                inbox?.source == "imap" -> "${inbox.totalCount.takeIf { it > 0 } ?: emails.size} affiché(s) / ${inbox.totalMessages} réel(s) dans ${inbox.mailbox}. Dernière synchro : ${inbox.lastSyncAt ?: "inconnue"}."
                                else -> "Compte configuré mais aucune synchronisation effectuée : lancez SYNCHRONISER LES MAILS."
                            },
                            color = if (inbox?.source == "imap") Color(0xFF4ADE80) else Color(0xFFFBBF24), fontSize = 9.sp
                        )
                        if (inbox?.syncError?.isNotBlank() == true) { Text("Dernière erreur : ${inbox.syncError}", color = Color(0xFFF87171), fontSize = 8.sp) }
                        if (inbox?.note?.isNotBlank() == true) { Text(inbox.note, color = Color(0xFF64748B), fontSize = 8.sp) }
                        Spacer(modifier = Modifier.height(6.dp))
                        OutlinedTextField(value = mailQuery, onValueChange = onQueryChange, label = { Text("Recherche expéditeur / objet", fontSize = 8.sp) }, singleLine = true, modifier = Modifier.fillMaxWidth(), colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Color(0xFF00F2FE), unfocusedBorderColor = Color(0xFF1E293B), focusedContainerColor = Color(0xFF0F172A), unfocusedContainerColor = Color(0xFF0F172A), focusedTextColor = Color.White, unfocusedTextColor = Color.White))
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                            listOf("all" to "TOUS", "urgent" to "URGENTS", "info" to "INFO", "unread" to "NON LUS").forEach { (key, label) ->
                                val active = mailFilter == key
                                Box(modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (active) Color(0xFF0284C7) else Color(0xFF13233B)).clickable { onFilterChange(key) }.padding(horizontal = 8.dp, vertical = 5.dp)) { Text(label, color = Color.White, fontSize = 8.sp, fontWeight = FontWeight.Bold) }
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                            listOf("recent" to "RÉCENTS", "urgent" to "PRIORITÉ", "sender" to "EXPÉDITEUR").forEach { (key, label) ->
                                val active = mailSort == key
                                Box(modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (active) Color(0xFF334155) else Color(0xFF0F172A)).border(1.dp, if (active) Color(0xFF38BDF8) else Color(0xFF1E293B), RoundedCornerShape(8.dp)).clickable { onSortChange(key) }.padding(horizontal = 8.dp, vertical = 5.dp)) { Text("TRI $label", color = Color(0xFFCBD5E1), fontSize = 8.sp, fontWeight = FontWeight.Bold) }
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Button(onClick = onApplyQuery, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) { Text("FILTRER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color.White) }
                            Button(onClick = onSyncMail, enabled = !isSyncingMail && !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF22C55E), disabledContainerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text(if (isSyncingMail) "SYNCHRONISATION…" else "SYNCHRONISER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = if (isSyncingMail) Color(0xFFCBD5E1) else Color(0xFF03170A), fontFamily = FontFamily.Monospace) }
                            if (!mailboxConfigured) { Button(onClick = onOpenSettings, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text("CONFIGURER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color.White) } }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Button(onClick = onSelectAllVisible, enabled = emails.isNotEmpty() && !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text("TOUT SÉLECTIONNER", fontSize = 8.sp, color = Color.White) }
                            Button(onClick = onClearSelection, enabled = selectedIds.isNotEmpty() && !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1E293B)), shape = RoundedCornerShape(8.dp)) { Text("VIDER", fontSize = 8.sp, color = Color.White) }
                            Button(onClick = onArchiveAll, enabled = !isBusy && mailboxConfigured, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0F766E)), shape = RoundedCornerShape(8.dp)) { Text("SAUVEGARDER TOUT", fontSize = 8.sp, color = Color.White) }
                        }
                    }
                }
                if (selectedIds.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Card(modifier = Modifier.fillMaxWidth().border(1.dp, Color(0xFF334155), RoundedCornerShape(10.dp)), colors = CardDefaults.cardColors(containerColor = Color(0xFF111827)), shape = RoundedCornerShape(10.dp)) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("${selectedIds.size} courriel(s) sélectionné(s)", color = Color(0xFF38BDF8), fontSize = 10.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Button(onClick = { onArchiveSelected(selectedIds.toList()) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) { Text("SAUVEGARDER", fontSize = 8.sp, color = Color.White) }
                                Button(onClick = { onDeleteSelected(selectedIds.toList(), "cache") }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF475569)), shape = RoundedCornerShape(8.dp)) { Text("RETIRER DU SERVEUR", fontSize = 8.sp, color = Color.White) }
                                Button(onClick = { onDeleteSelected(selectedIds.toList(), "gmail") }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF7F1D1D)), shape = RoundedCornerShape(8.dp)) { Text("SUPPRIMER GMAIL", fontSize = 8.sp, color = Color.White) }
                            }
                            Text("Retirer du serveur = cache JARVIS seulement. Supprimer Gmail = action réelle IMAP, après confirmation.", color = Color(0xFF94A3B8), fontSize = 8.sp)
                        }
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                if (message != null) { Text("Erreur : $message", color = Color(0xFFF87171), fontSize = 10.sp); Spacer(modifier = Modifier.height(8.dp)) }
                if (actionMessage != null) { Text(actionMessage, color = if (actionIsError) Color(0xFFF87171) else Color(0xFF4ADE80), fontSize = 10.sp); Spacer(modifier = Modifier.height(8.dp)) }
                Text("${emails.size} courriel(s) chargé(s) dans l'application.", color = Color(0xFF4ADE80), fontSize = 10.sp, fontFamily = FontFamily.Monospace)
            }
        }
        if (emails.isEmpty()) {
            item { Text("Aucun courriel pour ce filtre. Vérifiez la synchro ou la connexion.", color = Color(0xFF64748B), fontSize = 10.sp) }
        } else {
            items(emails, key = { it.id }) { email ->
                val urgent = email.urgency >= 55 || email.category == "urgent"
                EmailCard(
                    email = email,
                    selected = selectedIds.contains(email.id),
                    priority = if (urgent) "URGENT (${email.urgency}%)" else "INFO (${email.urgency}%)",
                    isBusy = isBusy,
                    onToggleSelect = { onToggleSelect(email.id) },
                    onReply = { onExecute("Jarvis, rédige une réponse à ${email.sender} au sujet de : ${email.subject}") },
                    onArchive = { onArchiveSelected(listOf(email.id)) },
                    onExport = { onExportOne(email) },
                    onDeleteCache = { onDeleteSelected(listOf(email.id), "cache") },
                    onDeleteGmail = { onDeleteSelected(listOf(email.id), "gmail") },
                )
            }
        }
    }
}

@Composable
fun EmailCard(
    email: JarvisEmail,
    selected: Boolean,
    priority: String,
    isBusy: Boolean,
    onToggleSelect: () -> Unit,
    onReply: () -> Unit,
    onArchive: () -> Unit,
    onExport: () -> Unit,
    onDeleteCache: () -> Unit,
    onDeleteGmail: () -> Unit,
) {
    val border = when {
        selected -> Color(0xFF38BDF8)
        else -> Color(0xFF1E293B)
    }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, border, RoundedCornerShape(12.dp))
            .clickable { onToggleSelect() },
        colors = CardDefaults.cardColors(containerColor = if (selected) Color(0xFF122033) else Color(0xFF0F172A)),
        shape = RoundedCornerShape(12.dp)
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                    Checkbox(checked = selected, onCheckedChange = { onToggleSelect() }, colors = CheckboxDefaults.colors(checkedColor = Color(0xFF38BDF8)))
                    Text(
                        text = (if (email.seen) "" else "• ") + email.sender,
                        color = Color.White,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(text = priority, color = Color(0xFFF87171), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
            }
            Text(text = email.subject, color = Color(0xFF38BDF8), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            Spacer(modifier = Modifier.height(2.dp))
            Text(text = email.preview, color = Color(0xFF94A3B8), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Button(onClick = onReply, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) {
                    Text("RÉPONSE IA", fontSize = 8.sp, fontWeight = FontWeight.Bold, color = Color.White)
                }
                Button(onClick = onArchive, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0F766E)), shape = RoundedCornerShape(8.dp)) {
                    Text("SAUVER SERVEUR", fontSize = 8.sp, color = Color.White)
                }
                Button(onClick = onExport, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) {
                    Text("COPIER TÉLÉPHONE", fontSize = 8.sp, color = Color.White)
                }
                Button(onClick = onDeleteCache, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF475569)), shape = RoundedCornerShape(8.dp)) {
                    Text("RETIRER CACHE", fontSize = 8.sp, color = Color.White)
                }
                Button(onClick = onDeleteGmail, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF7F1D1D)), shape = RoundedCornerShape(8.dp)) {
                    Text("SUPPRIMER GMAIL", fontSize = 8.sp, color = Color.White)
                }
            }
        }
    }
}

/** Lecteur intégré : lit le flux HTTP du serveur sans quitter l'application. */
@Composable
fun InAppVideoPlayer(
    url: String,
    onClose: () -> Unit,
    onError: (String) -> Unit,
    videoModifier: Modifier = Modifier
        .fillMaxWidth()
        .height(240.dp)
        .background(Color.Black),
    showClose: Boolean = true,
) {
    val headers = remember(url) {
        hashMapOf<String, String>().apply {
            if (BuildConfig.JARVIS_API_KEY.isNotBlank()) {
                put("X-Jarvis-Key", BuildConfig.JARVIS_API_KEY)
            }
        }
    }
    Column(modifier = Modifier.fillMaxWidth()) {
        AndroidView(
            modifier = videoModifier,
            factory = { ctx ->
                VideoView(ctx).apply {
                    val controller = android.widget.MediaController(ctx)
                    controller.setAnchorView(this)
                    setMediaController(controller)
                    val uri = Uri.parse(url)
                    setOnErrorListener { _, what, extra ->
                        onError("Lecture impossible (erreur $what/$extra).")
                        true
                    }
                    setOnPreparedListener { mp ->
                        mp.isLooping = false
                        start()
                    }
                    if (headers.isEmpty()) setVideoURI(uri) else setVideoURI(uri, headers)
                }
            },
            update = { view ->
                val uri = Uri.parse(url)
                if (headers.isEmpty()) view.setVideoURI(uri) else view.setVideoURI(uri, headers)
            },
        )
        if (showClose) {
            Spacer(modifier = Modifier.height(6.dp))
            Button(
                onClick = onClose,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                shape = RoundedCornerShape(8.dp),
            ) {
                Text("FERMER LE LECTEUR", fontSize = 9.sp, color = Color.White)
            }
        }
    }
}

/** Onglet VIDÉO dédié : lecture intégrée, enregistrement caméra, synchronisation. */
@Composable
fun VideoTabContent(
    videos: List<JarvisVideo>,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    message: String?,
    messageIsError: Boolean,
    progressLabel: String?,
    isSyncing: Boolean,
    activeVideo: JarvisVideo?,
    onPlay: (JarvisVideo) -> Unit,
    onClosePlayer: () -> Unit,
    onPlayerError: (String) -> Unit,
    onOpenExternal: (JarvisVideo) -> Unit,
    onRecord: () -> Unit,
    onSync: () -> Unit,
    onRefresh: () -> Unit,
    onDelete: (JarvisVideo) -> Unit,
    onSeal: (JarvisVideo) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
    ) {
        Text(
            "VIDÉOTHÈQUE JARVIS",
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            color = Color(0xFF38BDF8),
        )
        Spacer(modifier = Modifier.height(8.dp))
        OutlinedTextField(
            value = searchQuery,
            onValueChange = onSearchQueryChange,
            label = { Text("Recherche complète (nom, date, dossier)", fontSize = 8.sp) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            colors = photoFieldColors()
        )
        Spacer(modifier = Modifier.height(6.dp))
        if (activeVideo != null) {
            val url = activeVideo.streamUrl
                .ifBlank { JarvisApiManager.videoStreamUrl(activeVideo.id).orEmpty() }
                .ifBlank { activeVideo.absoluteUrl.ifBlank { activeVideo.playUrl } }
            var fullScreen by remember(activeVideo.id) { mutableStateOf(false) }
            Text(activeVideo.name, color = Color(0xFFE2E8F0), fontSize = 10.sp, fontWeight = FontWeight.Bold)
            Spacer(modifier = Modifier.height(4.dp))
            InAppVideoPlayer(url = url, onClose = onClosePlayer, onError = onPlayerError)
            Spacer(modifier = Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { fullScreen = true },
                    modifier = Modifier.weight(1f),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF22C55E)),
                    shape = RoundedCornerShape(8.dp),
                ) {
                    Text("PLEIN ÉCRAN", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF03170A))
                }
                OutlinedButton(
                    onClick = { onOpenExternal(activeVideo) },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(8.dp),
                ) {
                    Text("LECTEUR TÉLÉPHONE", fontSize = 9.sp, color = Color(0xFF38BDF8))
                }
            }
            Spacer(modifier = Modifier.height(8.dp))

            if (fullScreen) {
                Dialog(
                    onDismissRequest = { fullScreen = false },
                    properties = DialogProperties(usePlatformDefaultWidth = false)
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color.Black)
                    ) {
                        InAppVideoPlayer(
                            url = url,
                            onClose = { fullScreen = false },
                            onError = { fullScreen = false; onPlayerError(it) },
                            videoModifier = Modifier.fillMaxSize().background(Color.Black),
                            showClose = false,
                        )
                        TextButton(
                            onClick = { fullScreen = false },
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(12.dp)
                        ) {
                            Text("FERMER", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Button(
                onClick = onRecord,
                modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF3B82F6)),
                shape = RoundedCornerShape(8.dp),
            ) {
                Text("ENREGISTRER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color.White)
            }
            Button(
                onClick = onSync,
                modifier = Modifier.weight(1f),
                enabled = !isSyncing,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)),
                shape = RoundedCornerShape(8.dp),
            ) {
                Text("SYNCHRONISER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        TextButton(onClick = onRefresh, modifier = Modifier.fillMaxWidth()) {
            Text("ACTUALISER LA LISTE", fontSize = 9.sp, color = Color(0xFF94A3B8))
        }
        if (progressLabel != null) {
            Text(progressLabel, color = Color(0xFFFBBF24), fontSize = 9.sp)
        }
        if (message != null) {
            Text(
                message,
                color = if (messageIsError) Color(0xFFF87171) else Color(0xFF4ADE80),
                fontSize = 9.sp,
            )
        }
        Spacer(modifier = Modifier.height(6.dp))
        val q = searchQuery.trim().lowercase()
        val filteredVideos = if (q.isBlank()) videos else videos.filter { v ->
            val day = formatPhotoTimestamp(v.takenAt).lowercase()
            v.name.lowercase().contains(q) || day.contains(q) || v.id.lowercase().contains(q)
        }
        if (videos.isEmpty()) {
            Text(
                "Aucune vidéo sur le serveur. ENREGISTRER filme et envoie la vidéo " +
                    "sans permission de lecture de la pellicule.",
                color = Color(0xFF64748B),
                fontSize = 9.sp,
            )
        } else if (filteredVideos.isEmpty()) {
            Text("Aucune vidéo pour « $searchQuery ».", color = Color(0xFF64748B), fontSize = 9.sp)
        } else {
            groupVideosByDay(filteredVideos).forEach { (label, dayVideos) ->
                Text(
                    "$label — ${dayVideos.size}",
                    color = Color(0xFFD98B2B),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(top = 8.dp, bottom = 3.dp)
                )
                dayVideos.chunked(2).forEach { rowVideos ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        rowVideos.forEach { video ->
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .clickable { onPlay(video) }
                            ) {
                                VideoThumbnail(
                                    video = video,
                                    modifier = Modifier.fillMaxWidth().aspectRatio(16f / 10f)
                                )
                                Text(
                                    formatPhotoTimestamp(video.takenAt).substringAfter(' '),
                                    color = Color(0xFF38BDF8),
                                    fontSize = 7.sp,
                                    maxLines = 1
                                )
                                Text(video.name, color = Color(0xFF94A3B8), fontSize = 7.sp, maxLines = 1)
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    TextButton(
                                        onClick = { onSeal(video) },
                                        modifier = Modifier.weight(1f),
                                        contentPadding = PaddingValues(horizontal = 2.dp, vertical = 0.dp)
                                    ) { Text("COFFRE", color = Color(0xFFFBBF24), fontSize = 7.sp) }
                                    TextButton(
                                        onClick = { onDelete(video) },
                                        modifier = Modifier.weight(1f),
                                        contentPadding = PaddingValues(horizontal = 2.dp, vertical = 0.dp)
                                    ) { Text("SUPPRIMER", color = Color(0xFFF87171), fontSize = 7.sp) }
                                }
                            }
                        }
                        if (rowVideos.size == 1) Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
fun PhotosTabContent(
    albums: List<JarvisAlbum>,
    documents: List<JarvisDocument>,
    syncStatus: JarvisSyncStatus?,
    message: String?,
    uploadMessage: String?,
    uploadIsError: Boolean,
    isUploading: Boolean,
    isSyncing: Boolean,
    syncMessage: String?,
    photos: List<JarvisPhoto>,
    photoTotal: Int,
    photoQueryLabel: String?,
    photoMessage: String?,
    photoMessageIsError: Boolean,
    isSearchingPhotos: Boolean,
    photoFromInput: String,
    photoToInput: String,
    photoQueryInput: String,
    trashItems: List<JarvisTrashItem>,
    showTrash: Boolean,
    videos: List<JarvisVideo>,
    videoMessage: String?,
    videoMessageIsError: Boolean,
    isSyncingVideos: Boolean,
    videoProgressLabel: String?,
    mediaSummary: JarvisMediaSummary?,
    onSyncVideos: () -> Unit,
    onRefreshVideos: () -> Unit,
    onPlayVideo: (JarvisVideo) -> Unit,
    onRefresh: () -> Unit,
    onPickPhotos: () -> Unit,
    onPickDocuments: () -> Unit,
    onFullSync: () -> Unit,
    onOpenAppSettings: () -> Unit,
    onPhotoFromChange: (String) -> Unit,
    onPhotoToChange: (String) -> Unit,
    onPhotoQueryChange: (String) -> Unit,
    onSearchPhotos: () -> Unit,
    onLoadMorePhotos: () -> Unit,
    onClearPhotoSearch: () -> Unit,
    onOpenPhoto: (JarvisPhoto) -> Unit,
    onToggleTrash: () -> Unit,
    onRestoreTrash: (JarvisTrashItem) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "PHOTOTHÈQUE & FICHIERS",
                color = Color(0xFF00F2FE),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
            Button(
                onClick = onRefresh,
                enabled = !isUploading && !isSyncing,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFF0284C7),
                    disabledContainerColor = Color(0xFF334155)
                ),
                shape = RoundedCornerShape(8.dp)
            ) {
                Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
            }
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (message != null) {
            Text("Erreur : $message", color = Color(0xFFF87171), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(8.dp))
        }
        // Visibilité immédiate : combien de photos sont réellement affichées et d'où elles viennent.
        Text(
            "${photos.size} photo(s) affichée(s) · ${photoQueryLabel ?: "serveur"}${albums.size.takeIf { it > 0 }?.let { " · $it album(s)" } ?: ""}",
            color = if (photos.isEmpty()) Color(0xFF64748B) else Color(0xFF4ADE80),
            fontSize = 9.sp
        )
        Spacer(modifier = Modifier.height(6.dp))

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFF00F2FE).copy(alpha = 0.45f), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF071426)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "RECHERCHE PHOTO SERVEUR",
                                color = Color(0xFF00F2FE),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace
                            )
                            Text(
                                photoQueryLabel?.takeIf { it.isNotBlank() && it != "null" }
                                    ?: "aucune recherche",
                                color = Color(0xFF64748B),
                                fontSize = 8.sp,
                                maxLines = 1
                            )
                        }
                        if (photoMessage != null) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                photoMessage,
                                color = if (photoMessageIsError) Color(0xFFF87171) else Color(0xFF4ADE80),
                                fontSize = 9.sp
                            )
                        }
                        if (photos.isEmpty()) {
                            if (photoMessage == null) {
                                Text(
                                    "Aucune vignette affichée. Saisissez une date ou un descriptif, puis CHERCHER.",
                                    color = Color(0xFF64748B),
                                    fontSize = 9.sp
                                )
                            }
                        } else {
                            // Galerie groupée par date de prise de vue, comme le portail.
                            groupPhotosByDay(photos).forEach { (label, dayPhotos) ->
                                Text(
                                    "$label — ${dayPhotos.size}",
                                    color = Color(0xFFD98B2B),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(top = 10.dp, bottom = 4.dp)
                                )
                                // Deux colonnes sur mobile : vignettes lisibles au doigt.
                                dayPhotos.chunked(2).forEach { rowPhotos ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(top = 4.dp),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        rowPhotos.forEach { photo ->
                                            Column(
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .clickable { onOpenPhoto(photo) }
                                            ) {
                                                PhotoThumbnail(
                                                    photo = photo,
                                                    modifier = Modifier
                                                        .fillMaxWidth()
                                                        .aspectRatio(1f)
                                                )
                                                Text(
                                                    formatPhotoTimestamp(photo.takenAt).substringAfter(' '),
                                                    color = Color(0xFF38BDF8),
                                                    fontSize = 7.sp,
                                                    maxLines = 1
                                                )
                                                Text(
                                                    photo.name,
                                                    color = Color(0xFF94A3B8),
                                                    fontSize = 7.sp,
                                                    maxLines = 1
                                                )
                                            }
                                        }
                                        if (rowPhotos.size == 1) Spacer(modifier = Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                        // Chargement progressif : toutes les photos, par pages de 60.
                        if (photos.isNotEmpty() && photoTotal > photos.size) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Button(
                                onClick = onLoadMorePhotos,
                                enabled = !isSearchingPhotos,
                                modifier = Modifier.fillMaxWidth(),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFF1E3A5F),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    if (isSearchingPhotos) "CHARGEMENT…"
                                    else "AFFICHER LA SUITE (${photoTotal - photos.size})",
                                    fontSize = 9.sp,
                                    color = Color.White
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        // Raccourcis de dates pour un accès immédiat.
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(5.dp)
                        ) {
                            val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
                            val weekKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(System.currentTimeMillis() - 7 * 86_400_000L))
                            Button(
                                onClick = {
                                    onPhotoFromChange(todayKey)
                                    onPhotoToChange(todayKey)
                                },
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1E3A5F)),
                                shape = RoundedCornerShape(8.dp)
                            ) { Text("AUJOURD'HUI", fontSize = 8.sp, color = Color.White) }
                            Button(
                                onClick = {
                                    onPhotoFromChange(weekKey)
                                    onPhotoToChange(todayKey)
                                },
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1E3A5F)),
                                shape = RoundedCornerShape(8.dp)
                            ) { Text("7 JOURS", fontSize = 8.sp, color = Color.White) }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            OutlinedTextField(
                                value = photoFromInput,
                                onValueChange = onPhotoFromChange,
                                label = { Text("Du (AAAA-MM-JJ)", fontSize = 8.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                                colors = photoFieldColors()
                            )
                            OutlinedTextField(
                                value = photoToInput,
                                onValueChange = onPhotoToChange,
                                label = { Text("Au (AAAA-MM-JJ)", fontSize = 8.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                                colors = photoFieldColors()
                            )
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        OutlinedTextField(
                            value = photoQueryInput,
                            onValueChange = onPhotoQueryChange,
                            label = { Text("Descriptif, lieu, mot-clé (ex. madrid, plage)", fontSize = 8.sp) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                            colors = photoFieldColors()
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Button(
                                onClick = onSearchPhotos,
                                enabled = !isSearchingPhotos,
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFF00F2FE),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    if (isSearchingPhotos) "RECHERCHE…" else "CHERCHER",
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSearchingPhotos) Color(0xFFCBD5E1) else Color(0xFF030712)
                                )
                            }
                            OutlinedButton(
                                onClick = onClearPhotoSearch,
                                enabled = !isSearchingPhotos,
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text("EFFACER", fontSize = 9.sp, color = Color(0xFF94A3B8))
                            }
                        }
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            "Dates : EXIF d'abord, sinon nom de fichier, sinon fichier (source affichée dans la fiche). " +
                                "Le descriptif ne trouve que les photos déjà décrites par l'IA ou par vous.",
                            color = Color(0xFF64748B),
                            fontSize = 8.sp
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        TextButton(
                            onClick = onToggleTrash,
                            contentPadding = PaddingValues(0.dp)
                        ) {
                            Text(
                                if (showTrash) "MASQUER LA CORBEILLE (${trashItems.size})"
                                else "AFFICHER LA CORBEILLE",
                                color = Color(0xFF38BDF8),
                                fontSize = 8.sp,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                        if (showTrash) {
                            if (trashItems.isEmpty()) {
                                Text(
                                    "Corbeille vide : aucune photo supprimée.",
                                    color = Color(0xFF64748B),
                                    fontSize = 9.sp
                                )
                            } else {
                                trashItems.take(20).forEach { item ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            "${item.album}/${item.name}",
                                            color = Color(0xFF94A3B8),
                                            fontSize = 8.sp,
                                            maxLines = 1,
                                            modifier = Modifier.weight(1f)
                                        )
                                        TextButton(onClick = { onRestoreTrash(item) }) {
                                            Text(
                                                "RESTAURER",
                                                color = Color(0xFF4ADE80),
                                                fontSize = 8.sp
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFF00F2FE).copy(alpha = 0.35f), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            "DÉCHARGER DEPUIS LE TÉLÉPHONE",
                            color = Color(0xFF00F2FE),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            "Sélection multiple : jusqu'à 20 photos ou 40 documents par envoi, " +
                                "écrits réellement sur le disque du serveur.",
                            color = Color(0xFF94A3B8),
                            fontSize = 9.sp
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Button(
                                onClick = onPickPhotos,
                                enabled = !isUploading && !isSyncing,
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFF00F2FE),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    if (isUploading) "ENVOI…" else "PHOTOS ×20",
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isUploading) Color(0xFFCBD5E1) else Color(0xFF030712)
                                )
                            }
                            Button(
                                onClick = onPickDocuments,
                                enabled = !isUploading && !isSyncing,
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFF38BDF8),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    "DOCUMENTS ×40",
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isUploading) Color(0xFFCBD5E1) else Color(0xFF030712)
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Button(
                            onClick = onFullSync,
                            enabled = !isSyncing && !isUploading,
                            modifier = Modifier.fillMaxWidth(),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = Color(0xFF22C55E),
                                disabledContainerColor = Color(0xFF334155)
                            ),
                            shape = RoundedCornerShape(8.dp)
                        ) {
                            Text(
                                if (isSyncing) "SYNCHRONISATION EN COURS…" else "TOUT SYNCHRONISER",
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (isSyncing) Color(0xFFCBD5E1) else Color(0xFF03170A),
                                fontFamily = FontFamily.Monospace
                            )
                        }
                        if (syncMessage != null) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(syncMessage, color = Color(0xFF4ADE80), fontSize = 9.sp)
                        }
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            "« TOUT SYNCHRONISER » lit la pellicule : la permission « Photos » doit être " +
                                "accordée. Sinon utilisez PHOTOS ×20 (sélecteur, aucune permission).",
                            color = Color(0xFF64748B),
                            fontSize = 8.sp
                        )
                        TextButton(
                            onClick = onOpenAppSettings,
                            contentPadding = PaddingValues(0.dp)
                        ) {
                            Text(
                                "OUVRIR LES RÉGLAGES ANDROID DE JARVIS",
                                color = Color(0xFF38BDF8),
                                fontSize = 8.sp,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                        if (uploadMessage != null) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                uploadMessage,
                                color = if (uploadIsError) Color(0xFFF87171) else Color(0xFF4ADE80),
                                fontSize = 10.sp
                            )
                        }
                    }
                }
            }

            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFFF472B6).copy(alpha = 0.4f), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF160B1F)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "VIDÉOTHÈQUE DU SERVEUR",
                                color = Color(0xFFF472B6),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace
                            )
                            Text(
                                "${videos.size} fichier(s)",
                                color = Color(0xFF64748B),
                                fontSize = 8.sp
                            )
                        }
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            "Envoi en flux direct, sans mémoire ni base64 : le serveur écrit le " +
                                "fichier dans data/videos. Les vidéos déjà présentes (même nom) sont ignorées.",
                            color = Color(0xFF94A3B8),
                            fontSize = 9.sp
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Button(
                                onClick = onSyncVideos,
                                enabled = !isSyncingVideos,
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFFF472B6),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    if (isSyncingVideos) "ENVOI…" else "SYNCHRONISER VIDÉOS",
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSyncingVideos) Color(0xFFCBD5E1) else Color(0xFF1A0710)
                                )
                            }
                            Button(
                                onClick = onRefreshVideos,
                                enabled = !isSyncingVideos,
                                modifier = Modifier.weight(1f),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Color(0xFF38BDF8),
                                    disabledContainerColor = Color(0xFF334155)
                                ),
                                shape = RoundedCornerShape(8.dp)
                            ) {
                                Text(
                                    "LISTE DES VIDÉOS",
                                    fontSize = 9.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSyncingVideos) Color(0xFFCBD5E1) else Color(0xFF030712)
                                )
                            }
                        }
                        if (videoProgressLabel != null) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(videoProgressLabel, color = Color(0xFFFBBF24), fontSize = 9.sp)
                        }
                        if (videoMessage != null) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                videoMessage,
                                color = if (videoMessageIsError) Color(0xFFF87171) else Color(0xFF4ADE80),
                                fontSize = 9.sp
                            )
                        }
                        if (videos.isEmpty()) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                "Aucune vidéo sur le serveur pour l'instant. " +
                                    "« SYNCHRONISER VIDÉOS » envoie jusqu'à 12 vidéos récentes.",
                                color = Color(0xFF64748B),
                                fontSize = 8.sp
                            )
                        } else {
                            Spacer(modifier = Modifier.height(4.dp))
                            // Galerie vidéo groupée par date, comme le portail.
                            groupVideosByDay(videos).forEach { (label, dayVideos) ->
                                Text(
                                    "$label — ${dayVideos.size}",
                                    color = Color(0xFFD98B2B),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(top = 8.dp, bottom = 3.dp)
                                )
                                dayVideos.forEach { video ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(video.name, color = Color(0xFFE2E8F0), fontSize = 9.sp, maxLines = 1)
                                            Text(
                                                "${video.album} — ${video.sizeLabel} — " +
                                                    formatPhotoTimestamp(video.takenAt),
                                                color = Color(0xFF64748B),
                                                fontSize = 8.sp
                                            )
                                        }
                                        TextButton(onClick = { onPlayVideo(video) }) {
                                            Text("LIRE", color = Color(0xFF4ADE80), fontSize = 8.sp)
                                        }
                                    }
                                }
                            }
                        }
                        if (mediaSummary != null && !mediaSummary.uploadAllowed) {
                            Text(
                                "Permission « media.upload » désactivée sur le serveur : aucun envoi ne sera accepté.",
                                color = Color(0xFFF87171),
                                fontSize = 8.sp
                            )
                        }
                    }
                }
            }

            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF0B132B)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            "ÉTAT DU STOCKAGE SERVEUR",
                            color = Color(0xFF64748B),
                            fontSize = 9.sp,
                            fontFamily = FontFamily.Monospace
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        if (syncStatus == null) {
                            Text(
                                "Compteurs non chargés (serveur injoignable ou actualisation en cours).",
                                color = Color(0xFF64748B),
                                fontSize = 10.sp
                            )
                        } else {
                            Text(
                                "Photos : ${syncStatus.photoFiles} fichier(s) / ${syncStatus.photoAlbums} album(s)",
                                color = Color(0xFF38BDF8),
                                fontSize = 10.sp
                            )
                            if (mediaSummary != null) {
                                Text(
                                    "Vidéos : ${mediaSummary.videoCount} fichier(s) — ${mediaSummary.videoLabel}",
                                    color = Color(0xFF38BDF8),
                                    fontSize = 10.sp
                                )
                                Text(
                                    "Médiathèque : ${mediaSummary.photoLabel} de photos",
                                    color = Color(0xFF64748B),
                                    fontSize = 9.sp
                                )
                            }
                            Text(
                                "Documents : ${syncStatus.documents} fichier(s) — " +
                                    formatBytes(syncStatus.documentBytes),
                                color = Color(0xFF38BDF8),
                                fontSize = 10.sp
                            )
                            Text(
                                "Mails synchronisés : ${syncStatus.cachedEmails}" +
                                    (if (syncStatus.mailboxConfigured) "" else " (compte non configuré)"),
                                color = Color(0xFF38BDF8),
                                fontSize = 10.sp
                            )
                        }
                    }
                }
            }

            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            "ALBUMS PHOTOS (${albums.size})",
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        if (albums.isEmpty()) {
                            Text("Aucun album chargé.", color = Color(0xFF64748B), fontSize = 10.sp)
                        } else {
                            albums.forEach { album ->
                                Text(
                                    "• ${album.name}",
                                    color = Color(0xFF38BDF8),
                                    fontSize = 10.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                        }
                    }
                }
            }

            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(12.dp)),
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            "DOCUMENTS SERVEUR (${documents.size})",
                            color = Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        if (documents.isEmpty()) {
                            Text(
                                "Aucun document sur le serveur. Utilisez DOCUMENTS ×40 pour en décharger.",
                                color = Color(0xFF64748B),
                                fontSize = 10.sp
                            )
                        } else {
                            documents.take(10).forEach { document ->
                                Row(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        document.name,
                                        color = Color(0xFF38BDF8),
                                        fontSize = 10.sp,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Text(
                                        formatBytes(document.sizeBytes),
                                        color = Color(0xFF64748B),
                                        fontSize = 9.sp,
                                        fontFamily = FontFamily.Monospace
                                    )
                                }
                            }
                            if (documents.size > 10) {
                                Text(
                                    "… et ${documents.size - 10} autre(s) fichier(s).",
                                    color = Color(0xFF64748B),
                                    fontSize = 9.sp
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Cache mémoire borné des vignettes réellement téléchargées (48 max). */
private val photoThumbCache = object : LruCache<String, Bitmap>(48) {}

/**
 * Ordre reçu par intent sur une activité déjà ouverte. La séquence force la
 * recomposition même quand le texte est identique au précédent.
 */
data class LiveOrder(val text: String, val seq: Long)

/**
 * Garde d'automatisation des intents : un ordre déjà exécuté il y a moins d'une minute
 * n'est pas rejoué. `am start` sur une activité déjà au premier plan peut livrer
 * l'intent deux fois ; sans cette garde, l'action partait en double.
 */
private object AutomationGuard {
    private const val WINDOW_MS = 60_000L
    private var lastOrder: String? = null
    private var lastAt: Long = 0L

    @Synchronized
    fun claim(order: String): Boolean {
        val now = System.currentTimeMillis()
        if (order == lastOrder && now - lastAt < WINDOW_MS) return false
        lastOrder = order
        lastAt = now
        return true
    }
}

@Composable
private fun photoFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = Color.White,
    unfocusedTextColor = Color.White,
    focusedBorderColor = Color(0xFF00F2FE),
    unfocusedBorderColor = Color(0xFF334155),
    focusedLabelColor = Color(0xFF38BDF8),
    unfocusedLabelColor = Color(0xFF64748B),
    cursorColor = Color(0xFF00F2FE),
)

/** Date EXIF en UTC -> heure locale lisible. Renvoie la chaîne brute si illisible. */
private fun formatPhotoTimestamp(iso: String): String {
    if (iso.isBlank()) return "date inconnue"
    return try {
        val parser = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val date = parser.parse(iso)
        if (date == null) iso
        else SimpleDateFormat("dd/MM/yyyy HH:mm", Locale.FRANCE).format(date)
    } catch (e: Exception) {
        iso
    }
}

/** Clé de regroupement par jour (AAAA-MM-JJ). */
private fun photoDayKey(iso: String): String = iso.take(10).ifBlank { "inconnue" }

/** Libellé de groupe : Aujourd'hui, Hier, puis date complète en français. */
private fun photoDayLabel(key: String): String {
    if (key == "inconnue") return "Date inconnue"
    val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    val yesterday = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(System.currentTimeMillis() - 86_400_000L))
    if (key == today) return "Aujourd'hui"
    if (key == yesterday) return "Hier"
    return try {
        val d = SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(key)
        if (d != null) SimpleDateFormat("d MMMM yyyy", Locale.FRANCE).format(d) else key
    } catch (e: Exception) { key }
}

/** Vidéos regroupées par date, du plus récent au plus ancien. */
private fun groupVideosByDay(videos: List<JarvisVideo>): List<Pair<String, List<JarvisVideo>>> {
    val groups = LinkedHashMap<String, MutableList<JarvisVideo>>()
    for (video in videos) {
        val key = photoDayKey(video.takenAt)
        groups.getOrPut(key) { mutableListOf() }.add(video)
    }
    return groups.toList().sortedByDescending { it.first }.map { (key, items) -> photoDayLabel(key) to items }
}

/** Photos regroupées par date de prise de vue, du plus récent au plus ancien. */
private fun groupPhotosByDay(photos: List<JarvisPhoto>): List<Pair<String, List<JarvisPhoto>>> {
    val groups = LinkedHashMap<String, MutableList<JarvisPhoto>>()
    for (photo in photos) {
        val key = photoDayKey(photo.takenAt)
        groups.getOrPut(key) { mutableListOf() }.add(photo)
    }
    return groups.toList().sortedByDescending { it.first }.map { (key, items) -> photoDayLabel(key) to items }
}

/** Vignette vidéo extraite d'une frame du flux serveur, avec cache disque. */
@Composable
fun VideoThumbnail(video: JarvisVideo, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var bitmap by remember(video.id) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(video.id) { mutableStateOf(false) }

    LaunchedEffect(video.id) {
        if (bitmap != null) return@LaunchedEffect
        val size = video.sizeBytes

        // 1. Cache disque.
        val cachedBytes = withContext(Dispatchers.IO) {
            com.jarvis.homeserver.data.VideoThumbDiskCache.read(context, video.id, size)
        }
        if (cachedBytes != null) {
            val decoded = withContext(Dispatchers.Default) {
                BitmapFactory.decodeByteArray(cachedBytes, 0, cachedBytes.size)
            }
            if (decoded != null) {
                bitmap = decoded
                return@LaunchedEffect
            }
        }

        // 2. Extraction d'une frame via MediaMetadataRetriever sur le flux HTTP.
        val url = JarvisApiManager.videoStreamUrl(video.id)
        if (url.isNullOrBlank()) {
            failed = true
            return@LaunchedEffect
        }
        val extracted = withContext(Dispatchers.IO) {
            var retriever: MediaMetadataRetriever? = null
            try {
                retriever = MediaMetadataRetriever()
                val headers = HashMap<String, String>()
                if (BuildConfig.JARVIS_API_KEY.isNotBlank()) {
                    headers["X-Jarvis-Key"] = BuildConfig.JARVIS_API_KEY
                }
                @Suppress("DEPRECATION")
                retriever.setDataSource(url, headers)
                val frame = retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    ?: retriever.frameAtTime
                if (frame != null) {
                    val scaled = Bitmap.createScaledBitmap(frame, 320, 200, true)
                    val stream = java.io.ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 78, stream)
                    val bytes = stream.toByteArray()
                    com.jarvis.homeserver.data.VideoThumbDiskCache.write(context, video.id, size, bytes)
                    Pair(scaled, bytes)
                } else null
            } catch (e: Exception) {
                Log.w("JarvisVideo", "Miniature impossible pour ${video.name} : ${e.message}")
                null
            } finally {
                try { retriever?.release() } catch (_: Exception) { }
            }
        }
        if (extracted != null) bitmap = extracted.first else failed = true
    }

    Box(
        modifier = modifier
            .background(Color(0xFF0B132B), RoundedCornerShape(8.dp))
            .clip(RoundedCornerShape(8.dp)),
        contentAlignment = Alignment.Center
    ) {
        val image = bitmap
        when {
            image != null -> Image(
                bitmap = image.asImageBitmap(),
                contentDescription = video.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
            failed -> Text("▶", color = Color(0xFFD98B2B), fontSize = 24.sp)
            else -> Text("…", color = Color(0xFF64748B), fontSize = 12.sp)
        }
    }
}

/** Vignette réelle servie par le serveur (480 px), décodée une seule fois. */
@Composable
fun PhotoThumbnail(photo: JarvisPhoto, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var bitmap by remember(photo.id) { mutableStateOf(photoThumbCache.get(photo.id)) }
    var failed by remember(photo.id) { mutableStateOf(false) }

    LaunchedEffect(photo.id) {
        if (bitmap != null) return@LaunchedEffect

        // 1. Cache disque : évite de retélécharger une vignette déjà vue, même après redémarrage.
        val cachedBytes = withContext(Dispatchers.IO) {
            PhotoThumbDiskCache.read(context, photo.id, photo.sizeBytes)
        }
        if (cachedBytes != null) {
            val decoded = withContext(Dispatchers.Default) {
                BitmapFactory.decodeByteArray(cachedBytes, 0, cachedBytes.size)
            }
            if (decoded != null) {
                photoThumbCache.put(photo.id, decoded)
                bitmap = decoded
                return@LaunchedEffect
            }
            // Octets corrompus : on purge et on repasse par le réseau.
            withContext(Dispatchers.IO) { PhotoThumbDiskCache.remove(context, photo.id, photo.sizeBytes) }
        }

        // 2. Réseau, puis écriture du cache disque pour la prochaine ouverture.
        when (val result = JarvisApiManager.photoContent(photo.id, true)) {
            is ApiResult.Success -> {
                val decoded = withContext(Dispatchers.Default) {
                    BitmapFactory.decodeByteArray(result.value, 0, result.value.size)
                }
                if (decoded != null) {
                    photoThumbCache.put(photo.id, decoded)
                    bitmap = decoded
                    withContext(Dispatchers.IO) {
                        PhotoThumbDiskCache.write(context, photo.id, photo.sizeBytes, result.value)
                    }
                } else {
                    failed = true
                }
            }
            is ApiResult.Failure -> failed = true
        }
    }

    Box(
        modifier = modifier
            .background(Color(0xFF0B132B), RoundedCornerShape(8.dp))
            .clip(RoundedCornerShape(8.dp)),
        contentAlignment = Alignment.Center
    ) {
        val image = bitmap
        when {
            image != null -> Image(
                bitmap = image.asImageBitmap(),
                contentDescription = photo.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
            failed -> Text("indisponible", color = Color(0xFFF87171), fontSize = 7.sp)
            else -> Text("…", color = Color(0xFF64748B), fontSize = 12.sp)
        }
    }
}

/**
 * Décode une photo sans saturer la mémoire : un cliché 50 Mpx décodé en pleine
 * résolution occupe ~200 Mo et rend l'écran noir. On échantillonne au-delà de 2048 px.
 */
private fun decodePhotoPreview(bytes: ByteArray, maxDimension: Int = 2048): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    while (longest > 0 && longest / sample > maxDimension) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

/** Fiche plein écran : original, métadonnées réelles, description, déplacement, suppression. */
@Composable
fun PhotoViewerDialog(
    photo: JarvisPhoto,
    albums: List<JarvisAlbum>,
    descriptionInput: String,
    onDescriptionChange: (String) -> Unit,
    actionMessage: String?,
    actionIsError: Boolean,
    busy: Boolean,
    onDismiss: () -> Unit,
    onSaveToGallery: () -> Unit,
    onDescribe: () -> Unit,
    onSetDescription: () -> Unit,
    onMoveToAlbum: (String) -> Unit,
    onDelete: () -> Unit
) {
    var bitmap by remember(photo.id) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(photo.id) { mutableStateOf(true) }
    var loadError by remember(photo.id) { mutableStateOf<String?>(null) }
    var confirmDelete by remember(photo.id) { mutableStateOf(false) }

    LaunchedEffect(photo.id) {
        Log.i("JarvisPhotos", "visionneuse : chargement de ${photo.name}")
        loading = true
        loadError = null
        when (val result = JarvisApiManager.photoDisplayContent(photo.id)) {
            is ApiResult.Success -> {
                val bytes = result.value
                Log.i("JarvisPhotos", "visionneuse : ${bytes.size / 1024} Ko reçus")
                val decoded = try {
                    withContext(Dispatchers.Default) { decodePhotoPreview(bytes) }
                } catch (e: Throwable) {
                    Log.e("JarvisPhotos", "visionneuse : décodage impossible (${bytes.size} octets)", e)
                    null
                }
                if (decoded != null) {
                    Log.i("JarvisPhotos", "visionneuse : ${decoded.width}×${decoded.height} affichée")
                    bitmap = decoded
                } else {
                    loadError = "Image illisible."
                }
            }
            is ApiResult.Failure -> {
                Log.w("JarvisPhotos", "visionneuse : échec — ${result.message}")
                loadError = result.message
            }
        }
        loading = false
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.94f)
                .padding(10.dp)
                .border(1.dp, Color(0xFF00F2FE).copy(alpha = 0.45f), RoundedCornerShape(14.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF071426)),
            shape = RoundedCornerShape(14.dp)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        photo.name,
                        color = Color(0xFF00F2FE),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(onClick = onDismiss, contentPadding = PaddingValues(0.dp)) {
                        Text("FERMER", color = Color(0xFF94A3B8), fontSize = 9.sp)
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(300.dp)
                        .background(Color.Black, RoundedCornerShape(10.dp)),
                    contentAlignment = Alignment.Center
                ) {
                    when {
                        loading -> Text("CHARGEMENT DE L'ORIGINAL…", color = Color(0xFF64748B), fontSize = 9.sp)
                        loadError != null -> Text(loadError!!, color = Color(0xFFF87171), fontSize = 9.sp)
                        bitmap != null -> Image(
                            bitmap = bitmap!!.asImageBitmap(),
                            contentDescription = photo.name,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize()
                        )
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    "${formatPhotoTimestamp(photo.takenAt)} — ${photo.album}",
                    color = Color(0xFF38BDF8),
                    fontSize = 10.sp
                )
                Text(
                    buildString {
                        append("Date source : ${photo.dateSource}")
                        photo.width?.let { width ->
                            photo.height?.let { height -> append(" • ${width}×$height") }
                        }
                        append(" • ${formatBytes(photo.sizeBytes)}")
                        photo.camera?.let { append(" • $it") }
                    },
                    color = Color(0xFF64748B),
                    fontSize = 8.sp
                )
                if (photo.place != null) {
                    Text(
                        "Lieu : ${photo.place}",
                        color = Color(0xFF64748B),
                        fontSize = 8.sp
                    )
                }
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Button(
                        onClick = onSaveToGallery,
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF22C55E),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text("GALERIE", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF03170A))
                    }
                    Button(
                        onClick = onDescribe,
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF38BDF8),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text("DÉCRIRE IA", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    if (photo.description.isNullOrBlank()) "DESCRIPTION : aucune (IA indisponible ou non demandée)"
                    else "DESCRIPTION (${photo.describedBy ?: "?"}) : ${photo.description}",
                    color = if (photo.description.isNullOrBlank()) Color(0xFF64748B) else Color(0xFF4ADE80),
                    fontSize = 9.sp
                )
                if (photo.tags.isNotEmpty()) {
                    Text(
                        "Mots-clés : ${photo.tags.joinToString(", ")}",
                        color = Color(0xFF64748B),
                        fontSize = 8.sp
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                OutlinedTextField(
                    value = descriptionInput,
                    onValueChange = onDescriptionChange,
                    label = { Text("Description manuelle", fontSize = 8.sp) },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    maxLines = 4,
                    colors = photoFieldColors()
                )
                Spacer(modifier = Modifier.height(4.dp))
                Button(
                    onClick = onSetDescription,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFF0284C7),
                        disabledContainerColor = Color(0xFF334155)
                    ),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        if (descriptionInput.isBlank()) "EFFACER LA DESCRIPTION" else "ENREGISTRER LA DESCRIPTION",
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
                if (albums.any { it.name != photo.album }) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text("DÉPLACER VERS UN AUTRE ALBUM", color = Color(0xFF64748B), fontSize = 8.sp)
                    albums.filter { it.name != photo.album }.take(8).forEach { album ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                album.name,
                                color = Color(0xFF94A3B8),
                                fontSize = 9.sp,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = { onMoveToAlbum(album.name) }, enabled = !busy) {
                                Text("DÉPLACER", color = Color(0xFF38BDF8), fontSize = 8.sp)
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Button(
                    onClick = {
                        if (confirmDelete) onDelete() else confirmDelete = true
                    },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (confirmDelete) Color(0xFFDC2626) else Color(0xFF1E293B),
                        disabledContainerColor = Color(0xFF334155)
                    ),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        if (confirmDelete) "CONFIRMER : METTRE À LA CORBEILLE"
                        else "METTRE À LA CORBEILLE",
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                }
                if (actionMessage != null) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        actionMessage,
                        color = if (actionIsError) Color(0xFFF87171) else Color(0xFF4ADE80),
                        fontSize = 9.sp
                    )
                }
            }
        }
    }
}

/** Taille lisible (o, Ko, Mo) sans arrondi trompeur. */
private fun formatBytes(bytes: Long): String = when {
    bytes >= 1024L * 1024L -> String.format("%.1f Mo", bytes / (1024.0 * 1024.0))
    bytes >= 1024L -> String.format("%.1f Ko", bytes / 1024.0)
    else -> "$bytes o"
}

@Composable
fun BotsTabContent(
    bots: List<JarvisBot>,
    newName: String,
    newMission: String,
    autonomy: String,
    isBusy: Boolean,
    message: String?,
    isError: Boolean,
    editingBotId: String?,
    onNameChange: (String) -> Unit,
    onMissionChange: (String) -> Unit,
    onAutonomyChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onCreate: () -> Unit,
    onRun: (JarvisBot) -> Unit,
    onEdit: (JarvisBot) -> Unit,
    onCancelEdit: () -> Unit,
    onDelete: (JarvisBot) -> Unit,
) {
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Color(0xFF00F2FE),
        unfocusedBorderColor = Color(0xFF1E293B),
        focusedContainerColor = Color(0xFF0F172A),
        unfocusedContainerColor = Color(0xFF0F172A),
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White,
        focusedLabelColor = Color(0xFF00F2FE),
        unfocusedLabelColor = Color(0xFF94A3B8),
        cursorColor = Color(0xFF00F2FE),
    )
    Column(modifier = Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("BOTS JARVIS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            Button(onClick = onRefresh, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) { Text("ACTUALISER", fontSize = 9.sp, color = Color.White) }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text("Créez un bot par prénom. Il travaille sur le serveur au repos, quotidiennement ou sur demande.", color = Color(0xFF94A3B8), fontSize = 9.sp)
        Spacer(modifier = Modifier.height(8.dp))
        if (message != null) {
            Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = if (isError) Color(0xFF3F1010) else Color(0xFF0B2A3A)), shape = RoundedCornerShape(8.dp)) {
                Text(message, color = if (isError) Color(0xFFFCA5A5) else Color(0xFF7DD3FC), fontSize = 10.sp, modifier = Modifier.padding(10.dp))
            }
            Spacer(modifier = Modifier.height(8.dp))
        }
        Card(modifier = Modifier.fillMaxWidth().border(1.dp, if (editingBotId != null) Color(0xFFF59E0B).copy(alpha = 0.6f) else Color(0xFF22C55E).copy(alpha = 0.35f), RoundedCornerShape(10.dp)), colors = CardDefaults.cardColors(containerColor = Color(0xFF071A12)), shape = RoundedCornerShape(10.dp)) {
            Column(modifier = Modifier.padding(10.dp)) {
                Text(if (editingBotId == null) "NOUVEAU BOT" else "MODIFIER LE BOT", color = if (editingBotId == null) Color(0xFF4ADE80) else Color(0xFFF59E0B), fontSize = 9.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                Spacer(modifier = Modifier.height(6.dp))
                OutlinedTextField(value = newName, onValueChange = onNameChange, singleLine = true, label = { Text("Prénom du bot (ex: Alice)", fontSize = 9.sp) }, modifier = Modifier.fillMaxWidth(), colors = fieldColors)
                Spacer(modifier = Modifier.height(6.dp))
                OutlinedTextField(value = newMission, onValueChange = onMissionChange, label = { Text("Mission (ce qu'il doit faire)", fontSize = 9.sp) }, modifier = Modifier.fillMaxWidth(), minLines = 2, colors = fieldColors)
                Spacer(modifier = Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Autonomie :", color = Color(0xFF94A3B8), fontSize = 9.sp)
                    Button(
                        onClick = { onAutonomyChange(when (autonomy) { "off" -> "idle"; "idle" -> "daily"; else -> "off" }) },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1E293B)),
                        shape = RoundedCornerShape(6.dp),
                    ) {
                        Text(when (autonomy) { "off" -> "SUR DEMANDE"; "idle" -> "AU REPOS (PRIORITÉ JARVIS)"; else -> "QUOTIDIEN" }, fontSize = 8.sp, color = Color(0xFF00F2FE))
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onCreate, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = if (editingBotId == null) Color(0xFF00F2FE) else Color(0xFFF59E0B)), shape = RoundedCornerShape(8.dp)) {
                        Text(if (editingBotId == null) "CRÉER LE BOT" else "ENREGISTRER", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
                    }
                    if (editingBotId != null) {
                        OutlinedButton(onClick = onCancelEdit, enabled = !isBusy, shape = RoundedCornerShape(8.dp)) {
                            Text("ANNULER", fontSize = 9.sp, color = Color.White)
                        }
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(10.dp))
        Text("BOTS EXISTANTS (${bots.size})", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
        Spacer(modifier = Modifier.height(6.dp))
        if (bots.isEmpty()) {
            Text("Aucun bot. Créez-en un ci-dessus.", color = Color(0xFF64748B), fontSize = 10.sp)
        }
        bots.forEach { bot ->
            Card(modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp).border(1.dp, if (editingBotId == bot.id) Color(0xFFF59E0B).copy(alpha = 0.6f) else Color(0xFF1E293B), RoundedCornerShape(10.dp)), colors = CardDefaults.cardColors(containerColor = Color(0xFF0B132B)), shape = RoundedCornerShape(10.dp)) {
                Column(modifier = Modifier.padding(10.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(bot.name, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Text(when (bot.autonomy) { "daily" -> "QUOTIDIEN"; "idle" -> "AU REPOS"; else -> "SUR DEMANDE" }, color = if (bot.autonomy == "off") Color(0xFFF59E0B) else Color(0xFF4ADE80), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
                    }
                    Text(bot.mission, color = Color(0xFF94A3B8), fontSize = 9.sp)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("Passages: ${bot.runs} | Échecs: ${bot.failures} | Dernier: ${bot.lastRunAt?.take(19)?.replace('T',' ') ?: "jamais"}", color = Color(0xFF64748B), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
                    if (!bot.lastStatus.isNullOrBlank()) Text("Statut: ${bot.lastStatus}", color = Color(0xFF64748B), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Button(onClick = { onRun(bot) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)), shape = RoundedCornerShape(8.dp)) { Text("RAPPORT", fontSize = 8.sp, color = Color(0xFF030712)) }
                        Button(onClick = { onEdit(bot) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFF59E0B)), shape = RoundedCornerShape(8.dp)) { Text("MODIFIER", fontSize = 8.sp, color = Color(0xFF030712)) }
                        Button(onClick = { onDelete(bot) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF7F1D1D)), shape = RoundedCornerShape(8.dp)) { Text("SUPPRIMER", fontSize = 8.sp, color = Color.White) }
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(120.dp))
    }
}

@Composable
fun BotsObservationTabContent(
    bots: List<JarvisBot>,
    reports: List<JarvisBotReport>,
    isBusy: Boolean,
    message: String?,
    isError: Boolean,
    onRefresh: () -> Unit,
    onAck: (List<String>) -> Unit,
    onRun: (JarvisBot) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("OBSERVATION DES BOTS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            Button(onClick = onRefresh, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) { Text("ACTUALISER", fontSize = 9.sp, color = Color.White) }
        }
        Spacer(modifier = Modifier.height(6.dp))
        if (message != null) {
            Text(message, color = if (isError) Color(0xFFF87171) else Color(0xFF38BDF8), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(6.dp))
        }
        Text("ÉTAT (${bots.size})", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
        Spacer(modifier = Modifier.height(4.dp))
        bots.forEach { bot ->
            Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("${bot.name} — ${bot.role.take(40)}", color = Color.White, fontSize = 10.sp)
                    Text("dernier: ${bot.lastRunAt?.take(19)?.replace('T',' ') ?: "jamais"} | ${bot.lastStatus ?: "-"}", color = Color(0xFF64748B), fontSize = 8.sp)
                }
                Button(onClick = { onRun(bot) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text("RUN", fontSize = 8.sp, color = Color.White) }
            }
        }
        Spacer(modifier = Modifier.height(10.dp))
        val pending = reports.filter { !it.acknowledged }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("RAPPORTS (${reports.size}) — ${pending.size} non lu(s)", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
            if (pending.isNotEmpty()) {
                TextButton(onClick = { onAck(pending.map { it.id }) }) { Text("Marquer lus", color = Color(0xFF38BDF8), fontSize = 9.sp) }
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        if (reports.isEmpty()) {
            Text("Aucun rapport pour l'instant. Lancez un bot ou attendez son passage au repos.", color = Color(0xFF64748B), fontSize = 10.sp)
        }
        reports.forEach { report ->
            Card(modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp).border(1.dp, if (report.acknowledged) Color(0xFF1E293B) else Color(0xFF38BDF8).copy(alpha = 0.4f), RoundedCornerShape(10.dp)), colors = CardDefaults.cardColors(containerColor = if (report.acknowledged) Color(0xFF0B132B) else Color(0xFF082033)), shape = RoundedCornerShape(10.dp)) {
                Column(modifier = Modifier.padding(10.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(report.botName, color = Color(0xFF38BDF8), fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        Text(report.at.take(19).replace('T',' '), color = Color(0xFF64748B), fontSize = 8.sp)
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(report.content, color = Color(0xFFE2E8F0), fontSize = 9.sp)
                    if (!report.error.isNullOrBlank()) Text("Erreur: ${report.error}", color = Color(0xFFF87171), fontSize = 8.sp)
                }
            }
        }
        Spacer(modifier = Modifier.height(120.dp))
    }
}

@Composable
fun DocumentsTabContent(
    documents: List<JarvisDocument>,
    folders: List<String>,
    currentFolder: String,
    message: String?,
    messageIsError: Boolean,
    isLoading: Boolean,
    isUploading: Boolean,
    newFolderName: String,
    onNewFolderNameChange: (String) -> Unit,
    deleteSourceAfterImport: Boolean,
    onDeleteSourceAfterImportChange: (Boolean) -> Unit,
    sealAfterImport: Boolean,
    onSealAfterImportChange: (Boolean) -> Unit,
    onRefresh: () -> Unit,
    onOpenFolder: (String) -> Unit,
    onCreateFolder: () -> Unit,
    onPickDocuments: () -> Unit,
    onOpen: (JarvisDocument) -> Unit,
    onSeal: (JarvisDocument) -> Unit,
    onDelete: (JarvisDocument) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("DOCUMENTS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            Button(onClick = onRefresh, enabled = !isLoading, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) {
                Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
            }
        }
        Spacer(modifier = Modifier.height(8.dp))
        Text("Dossier : /" + currentFolder.ifBlank { "racine" }, color = Color(0xFF94A3B8), fontSize = 9.sp)
        Spacer(modifier = Modifier.height(6.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedTextField(value = newFolderName, onValueChange = onNewFolderNameChange, modifier = Modifier.weight(1f), singleLine = true, label = { Text("Nouveau dossier", fontSize = 9.sp) })
            Button(onClick = onCreateFolder, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text("CRÉER", fontSize = 9.sp, color = Color.White) }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Button(onClick = onPickDocuments, enabled = !isUploading, modifier = Modifier.weight(1f), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)), shape = RoundedCornerShape(8.dp)) {
                Text(if (isUploading) "ENVOI…" else "IMPORTER (TÉL / DRIVE)", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
            }
            if (currentFolder.isNotBlank()) {
                OutlinedButton(onClick = { onOpenFolder(currentFolder.substringBeforeLast('/', "")) }, shape = RoundedCornerShape(8.dp)) { Text("RETOUR", fontSize = 9.sp, color = Color(0xFF94A3B8)) }
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Switch(checked = deleteSourceAfterImport, onCheckedChange = onDeleteSourceAfterImportChange)
            Spacer(modifier = Modifier.width(6.dp))
            Text("Après import réussi : supprimer l'original sélectionné (téléphone/Drive)", color = Color(0xFF94A3B8), fontSize = 8.sp)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Switch(checked = sealAfterImport, onCheckedChange = onSealAfterImportChange)
            Spacer(modifier = Modifier.width(6.dp))
            Text("Copier aussi dans le coffre chiffré (AES-256)", color = Color(0xFF94A3B8), fontSize = 8.sp)
        }
        if (message != null) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(message, color = if (messageIsError) Color(0xFFF87171) else Color(0xFF34D399), fontSize = 9.sp)
        }
        Spacer(modifier = Modifier.height(8.dp))
        val visibleFolders = folders.map { f -> if (currentFolder.isBlank()) f.substringBefore('/') else if (f.startsWith(currentFolder + "/")) f.removePrefix(currentFolder + "/").substringBefore('/') else "" }.filter { it.isNotBlank() }.distinct().sorted()
        if (visibleFolders.isEmpty() && documents.isEmpty()) {
            Text("Aucun document dans ce dossier.", color = Color(0xFF64748B), fontSize = 10.sp)
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(visibleFolders, key = { "d:" + it }) { name ->
                    val target = if (currentFolder.isBlank()) name else currentFolder + "/" + name
                    Card(modifier = Modifier.fillMaxWidth().clickable { onOpenFolder(target) }, colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)), shape = RoundedCornerShape(10.dp)) {
                        Text("📁 " + name, color = Color(0xFFE2E8F0), fontSize = 10.sp, modifier = Modifier.padding(12.dp))
                    }
                }
                items(documents, key = { it.id.ifBlank { it.relativePath.ifBlank { it.name } } }) { doc ->
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)), shape = RoundedCornerShape(10.dp)) {
                        Column(modifier = Modifier.padding(10.dp)) {
                            Text(doc.name, color = Color(0xFFE2E8F0), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                            Text((doc.relativePath.ifBlank { doc.name }) + " · " + formatBytes(doc.sizeBytes), color = Color(0xFF64748B), fontSize = 8.sp)
                            Spacer(modifier = Modifier.height(4.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                TextButton(onClick = { onOpen(doc) }, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) { Text("OUVRIR", color = Color(0xFF38BDF8), fontSize = 8.sp) }
                                TextButton(onClick = { onSeal(doc) }, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) { Text("COFFRE", color = Color(0xFFFBBF24), fontSize = 8.sp) }
                                TextButton(onClick = { onDelete(doc) }, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) { Text("SUPPRIMER SERVEUR", color = Color(0xFFF87171), fontSize = 8.sp) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun VaultTabContent(
    summary: JarvisVaultSummary?,
    items: List<JarvisVaultItem>,
    message: String?,
    messageIsError: Boolean,
    isBusy: Boolean,
    progressLabel: String?,
    onRefresh: () -> Unit,
    onSeal: () -> Unit,
    onOpen: (JarvisVaultItem) -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "COFFRE-FORT CHIFFRÉ",
                color = Color(0xFF00F2FE),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
            Row {
                Button(
                    onClick = onSeal,
                    enabled = !isBusy && summary?.writeAllowed != false,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text("SCELLER", fontSize = 9.sp, color = Color.White)
                }
                Spacer(modifier = Modifier.width(6.dp))
                Button(
                    onClick = onRefresh,
                    enabled = !isBusy,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
                }
            }
        }
        Spacer(modifier = Modifier.height(8.dp))

        Text(
            summary?.let { "${it.items} élément(s) — ${it.bytesLabel} — ${it.encryption}" }
                ?: "État du coffre indisponible.",
            color = Color(0xFF38BDF8),
            fontSize = 10.sp,
            fontFamily = FontFamily.Monospace
        )
        summary?.let {
            Text(
                "Lecture ${if (it.readAllowed) "autorisée" else "refusée"} — " +
                    "écriture ${if (it.writeAllowed) "autorisée" else "refusée"}",
                color = if (it.readAllowed) Color(0xFF64748B) else Color(0xFFF87171),
                fontSize = 9.sp
            )
        }

        if (progressLabel != null) {
            Spacer(modifier = Modifier.height(6.dp))
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(5.dp)
                    .clip(RoundedCornerShape(3.dp)),
                color = Color(0xFF00F2FE),
                trackColor = Color(0xFF1E293B)
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(progressLabel, color = Color(0xFF38BDF8), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
        }

        if (message != null) {
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                message,
                color = if (messageIsError) Color(0xFFF87171) else Color(0xFF34D399),
                fontSize = 10.sp
            )
        }

        Spacer(modifier = Modifier.height(10.dp))

        if (items.isEmpty()) {
            Text(
                "Aucun élément scellé. Utilisez SCELLER pour choisir un fichier : il sera copié chiffré sur le serveur.",
                color = Color(0xFF64748B),
                fontSize = 10.sp
            )
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(items, key = { it.id }) { item ->
                    VaultItemCard(item = item, onOpen = { onOpen(item) })
                }
            }
        }
    }
}

@Composable
fun VaultItemCard(item: JarvisVaultItem, onOpen: () -> Unit) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
        shape = RoundedCornerShape(10.dp)
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    item.name,
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2
                )
                Text(
                    "${vaultKindLabel(item.kind)} — ${item.sizeLabel.ifBlank { formatBytes(item.sizeBytes) }} — " +
                        formatPhotoTimestamp(item.addedAt),
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            TextButton(onClick = onOpen) {
                Text("OUVRIR", color = Color(0xFF00F2FE), fontSize = 9.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}

private fun vaultKindLabel(kind: String): String = when (kind.lowercase()) {
    "video" -> "Vidéo"
    "photo" -> "Photo"
    "document" -> "Document"
    else -> kind.replaceFirstChar { it.uppercase() }.ifBlank { "Fichier" }
}

@Composable
fun ServerTabContent(
    telemetry: JarvisTelemetry?,
    message: String?,
    onRefresh: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "TÉLÉMÉTRIE RÉELLE & SERVICES",
                color = Color(0xFF00F2FE),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
            Button(
                onClick = onRefresh,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                shape = RoundedCornerShape(8.dp)
            ) {
                Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
            }
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (message != null) {
            Text("Erreur : $message", color = Color(0xFFF87171), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(8.dp))
        }

        val t = telemetry
        if (t == null) {
            Text(
                "Télémétrie indisponible. Vérifiez que le serveur expose /api/server/status.",
                color = Color(0xFF64748B),
                fontSize = 10.sp
            )
        } else {
            Text("${t.hostname} • ${t.ip}", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Text(t.os, color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
            Text("Uptime : ${t.uptime}", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
            Spacer(modifier = Modifier.height(8.dp))

            MetricGaugeCard("Processeur", t.cpuPercent / 100f, "${t.cpuPercent}% — ${t.cpuModel}")
            Spacer(modifier = Modifier.height(6.dp))
            MetricGaugeCard("Mémoire", t.ramPercent / 100f, "${t.ramPercent}% — ${t.ramTotal}")
            Spacer(modifier = Modifier.height(6.dp))
            MetricGaugeCard("GPU", t.gpuPercent / 100f, "${t.gpuPercent}% — ${t.gpuModel}")
            Spacer(modifier = Modifier.height(6.dp))
            MetricGaugeCard(
                "Stockage",
                if (t.storageTotalGb > 0) t.storageUsedGb.toFloat() / t.storageTotalGb else 0f,
                "${t.storageUsedGb} Go / ${t.storageTotalGb} Go"
            )

            Spacer(modifier = Modifier.height(10.dp))
            Text("RÉSEAU", color = Color(0xFF00F2FE), fontSize = 10.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            t.lan.forEach { Text("LAN : $it", color = Color(0xFF38BDF8), fontSize = 9.sp, fontFamily = FontFamily.Monospace) }
            t.tailscale.forEach { Text("Tailscale : $it", color = Color(0xFF38BDF8), fontSize = 9.sp, fontFamily = FontFamily.Monospace) }
        }
    }
}

@Composable
fun MetricGaugeCard(label: String, progress: Float, detail: String) {
    Card(
        modifier = Modifier.fillMaxWidth().border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
        shape = RoundedCornerShape(10.dp)
    ) {
        Column(modifier = Modifier.padding(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(text = label, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    text = detail,
                    color = Color(0xFF38BDF8),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.weight(1f, fill = false)
                )
            }
            Spacer(modifier = Modifier.height(4.dp))
            LinearProgressIndicator(
                progress = { progress.coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                color = Color(0xFF00F2FE),
                trackColor = Color(0xFF1E293B)
            )
        }
    }
}

@Composable
fun ArcReactorWidget(
    isThinking: Boolean,
    onClick: () -> Unit
) {
    val infiniteTransition = rememberInfiniteTransition(label = "ArcReactor")
    val rotation by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(4000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "Rotation"
    )

    val scalePulse by infiniteTransition.animateFloat(
        initialValue = 0.95f,
        targetValue = 1.05f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "Pulse"
    )

    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(100.dp)
            .scale(if (isThinking) scalePulse * 1.1f else scalePulse)
            .clickable { onClick() }
    ) {
        Canvas(modifier = Modifier.size(90.dp).rotate(rotation)) {
            val center = Offset(size.width / 2, size.height / 2)
            val radius = size.minDimension / 2

            drawCircle(
                color = Color(0xFF00F2FE).copy(alpha = 0.25f),
                radius = radius,
                style = Stroke(width = 6f)
            )

            for (i in 0 until 12) {
                val angle = (i * 30) * (Math.PI / 180)
                val startX = center.x + (radius - 12) * Math.cos(angle).toFloat()
                val startY = center.y + (radius - 12) * Math.sin(angle).toFloat()
                val endX = center.x + radius * Math.cos(angle).toFloat()
                val endY = center.y + radius * Math.sin(angle).toFloat()
                drawLine(
                    color = Color(0xFF38BDF8),
                    start = Offset(startX, startY),
                    end = Offset(endX, endY),
                    strokeWidth = 3f
                )
            }
        }

        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(
                    Brush.radialGradient(
                        colors = listOf(Color(0xFFE0F2FE), Color(0xFF00F2FE), Color(0xFF0284C7))
                    )
                )
                .border(2.dp, Color.White, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = if (isThinking) "SCAN" else "JARVIS",
                color = Color(0xFF030712),
                fontSize = 9.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
        }
    }
}

/** Vrai si Android n'applique plus d'optimisation batterie à cette application. */
private fun isBatteryUnrestricted(context: Context): Boolean =
    runCatching {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        pm.isIgnoringBatteryOptimizations(context.packageName)
    }.getOrDefault(false)

@Composable
fun SettingsTabContent(
    permissions: List<JarvisPermission>,
    learning: List<JarvisLearningEntry>,
    learningInput: String,
    directGeminiConfigured: Boolean,
    emailAccounts: List<JarvisEmailAccount>,
    emailConfigMessage: String?,
    isSavingEmailConfig: Boolean,
    onOpenEmailSetup: (JarvisEmailAccount?) -> Unit,
    onDeleteEmailAccount: (JarvisEmailAccount) -> Unit,
    onSetPrimaryEmailAccount: (JarvisEmailAccount) -> Unit,
    settingsInput: String,
    isListening: Boolean,
    onSettingsInputChange: (String) -> Unit,
    onApplySettings: () -> Unit,
    onDictateSettings: () -> Unit,
    onLearningInputChange: (String) -> Unit,
    onTogglePermission: (JarvisPermission, Boolean) -> Unit,
    onAddLearning: () -> Unit,
    onDeleteLearning: (JarvisLearningEntry) -> Unit,
    onClearLearning: () -> Unit,
    onRefresh: () -> Unit,
    batteryUnrestricted: Boolean,
    dnsAvailable: Boolean,
    networkWarning: String?,
    onOpenDnsSettings: () -> Unit,
    onRequestBatteryUnrestricted: () -> Unit,
    vaultEncryption: String,
    vaultPassphraseInput: String,
    onVaultPassphraseChange: (String) -> Unit,
    onSetVaultPassphrase: () -> Unit,
    photos: List<JarvisPhoto>,
    videos: List<JarvisVideo>,
    onDownloadPhoto: (JarvisPhoto) -> Unit,
    onDownloadVideo: (JarvisVideo) -> Unit,
    ttsVoiceOptions: List<JarvisTtsVoiceOption>,
    selectedTtsVoice: String,
    onSelectTtsVoice: (String) -> Unit,
    onTestTtsVoice: () -> Unit,
    busy: Boolean,
    message: String?
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "RÉGLAGES & APPRENTISSAGE",
                color = Color(0xFF00F2FE),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
            Button(
                onClick = onRefresh,
                enabled = !busy,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFF0284C7),
                    disabledContainerColor = Color(0xFF334155)
                ),
                shape = RoundedCornerShape(8.dp)
            ) {
                Text("ACTUALISER", fontSize = 9.sp, color = Color.White)
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        if (message != null) {
            Text(message, color = Color(0xFF38BDF8), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(6.dp))
        }

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, Color(0xFF22C55E).copy(alpha = 0.4f), RoundedCornerShape(10.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF071A12)),
            shape = RoundedCornerShape(10.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                Text(
                    "RÉGLAGES PAR LA VOIX OU LE TEXTE",
                    color = Color(0xFF4ADE80),
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    "Ex. : « active la synchronisation des mails », « désactive l’écriture Git », " +
                        "« ton sarcastique », « niveau d’ironie 60 », « appelle-moi Fabrice », « montre les réglages ».",
                    color = Color(0xFF94A3B8),
                    fontSize = 9.sp
                )
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedTextField(
                        value = settingsInput,
                        onValueChange = onSettingsInputChange,
                        placeholder = {
                            Text(
                                if (isListening) "Écoute en cours…" else "Tapez un réglage…",
                                color = Color(0xFF64748B),
                                fontSize = 9.sp
                            )
                        },
                        modifier = Modifier.weight(1f),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = Color(0xFF22C55E),
                            unfocusedBorderColor = Color(0xFF1E293B),
                            focusedContainerColor = Color(0xFF0F172A),
                            unfocusedContainerColor = Color(0xFF0B132B),
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White
                        ),
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                    Button(
                        onClick = onDictateSettings,
                        enabled = !busy && !isListening,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF22C55E),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            if (isListening) "…" else "🎙",
                            fontSize = 12.sp,
                            color = Color(0xFF03170A)
                        )
                    }
                    Button(
                        onClick = onApplySettings,
                        enabled = settingsInput.isNotBlank() && !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF00F2FE),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            "APPLIQUER",
                            color = if (settingsInput.isNotBlank() && !busy) Color(0xFF030712) else Color(0xFFCBD5E1),
                            fontSize = 8.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, Color(0xFF38BDF8).copy(alpha = 0.35f), RoundedCornerShape(10.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF081827)),
            shape = RoundedCornerShape(10.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                Text(
                    "VOIX JARVIS",
                    color = Color(0xFF38BDF8),
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    "Choisissez la voix de synthèse (français). Le choix est enregistré sur ce téléphone.",
                    color = Color(0xFF94A3B8),
                    fontSize = 9.sp
                )
                Spacer(modifier = Modifier.height(6.dp))
                ttsVoiceOptions.forEach { option ->
                    val selected = option.id == selectedTtsVoice
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 2.dp)
                            .border(
                                1.dp,
                                if (selected) Color(0xFF38BDF8) else Color(0xFF1E293B),
                                RoundedCornerShape(8.dp)
                            )
                            .background(
                                if (selected) Color(0xFF0C2A3A) else Color(0xFF0B132B),
                                RoundedCornerShape(8.dp)
                            )
                            .clickable { onSelectTtsVoice(option.id) }
                            .padding(horizontal = 8.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = if (selected) "●" else "○",
                            color = if (selected) Color(0xFF38BDF8) else Color(0xFF64748B),
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = option.label,
                            color = if (selected) Color.White else Color(0xFFCBD5E1),
                            fontSize = 9.sp,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Button(
                    onClick = onTestTtsVoice,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text("TESTER LA VOIX", fontSize = 9.sp, color = Color.White)
                }
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF0B132B)),
            shape = RoundedCornerShape(10.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                Text(
                    "RECHERCHE WEB ET CONVERSATION",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    "Serveur connecté : JARVIS interroge les vrais moteurs de recherche " +
                        "(Google, DuckDuckGo, Brave, Bing) et cite les liens trouvés, sans IA ni clé. " +
                        "Hors serveur, le téléphone interroge lui-même DuckDuckGo puis Wikipédia et cite " +
                        "ses sources" +
                        if (directGeminiConfigured) {
                            " ; Gemini direct complète la réponse, le navigateur sert de dernier recours."
                        } else {
                            " ; le navigateur ne sert qu'en dernier recours."
                        },
                    color = Color(0xFF4ADE80),
                    fontSize = 10.sp
                )
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(
                    1.dp,
                    when {
                        !dnsAvailable -> Color(0xFFF87171).copy(alpha = 0.6f)
                        networkWarning != null -> Color(0xFFF87171).copy(alpha = 0.6f)
                        batteryUnrestricted -> Color(0xFF22C55E).copy(alpha = 0.4f)
                        else -> Color(0xFFF59E0B).copy(alpha = 0.5f)
                    },
                    RoundedCornerShape(10.dp)
                ),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF0B132B)),
            shape = RoundedCornerShape(10.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                Text(
                    "RÉSEAU, BATTERIE ET VEILLE",
                    color = when {
                        !dnsAvailable -> Color(0xFFF87171)
                        networkWarning != null -> Color(0xFFF87171)
                        batteryUnrestricted -> Color(0xFF4ADE80)
                        else -> Color(0xFFF59E0B)
                    },
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    if (batteryUnrestricted) {
                        "JARVIS est exempté d'optimisation batterie : le suivi et le VPN survivent à la veille."
                    } else {
                        "HyperOS gèle JARVIS en veille : les notifications et la connexion tombent. " +
                            "Accordez « Sans restriction »."
                    },
                    color = if (batteryUnrestricted) Color(0xFF4ADE80) else Color(0xFFFBBF24),
                    fontSize = 9.sp
                )
                if (!batteryUnrestricted) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Button(
                        onClick = onRequestBatteryUnrestricted,
                        enabled = !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFFF59E0B),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            "AUTORISER SANS RESTRICTION",
                            color = Color(0xFF030712),
                            fontSize = 8.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
                if (networkWarning != null) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        networkWarning,
                        color = Color(0xFFF87171),
                        fontSize = 9.sp
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    if (dnsAvailable) {
                        "DNS : les noms se résolvent normalement."
                    } else {
                        "DNS cassé : aucun nom ne se résout. « DNS privé » (DoT) entre en conflit " +
                            "avec Tailscale. Choisissez Automatique."
                    },
                    color = if (dnsAvailable) Color(0xFF4ADE80) else Color(0xFFF87171),
                    fontSize = 9.sp
                )
                if (!dnsAvailable) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Button(
                        onClick = onOpenDnsSettings,
                        enabled = !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFFF87171),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            "RÉGLER LE DNS PRIVÉ",
                            color = Color(0xFF030712),
                            fontSize = 8.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, Color(0xFF22C55E).copy(alpha = 0.4f), RoundedCornerShape(10.dp)),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF071A12)),
            shape = RoundedCornerShape(10.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                Text(
                    "COMPTES MAIL (IMAP / SMTP)",
                    color = Color(0xFF4ADE80),
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    when {
                        emailAccounts.isEmpty() ->
                            "Aucun compte enregistré. Ajoutez une boîte : chaque compte garde ses propres serveurs et son mot de passe."
                        emailAccounts.any { it.configured } ->
                            "${emailAccounts.count { it.configured }} compte(s) sur ${emailAccounts.size} avec mot de passe : " +
                                "synchronisation IMAP et envoi SMTP disponibles."
                        else ->
                            "${emailAccounts.size} compte(s) enregistré(s), aucun mot de passe : les boîtes restent en démonstration."
                    },
                    color = Color(0xFF94A3B8),
                    fontSize = 9.sp
                )
                Text(
                    "Pour saisir ou remplacer un mot de passe : MODIFIER sur le compte, champ « Mot de passe », puis TESTER et ENREGISTRER.",
                    color = Color(0xFF38BDF8),
                    fontSize = 8.sp
                )

                emailAccounts.forEach { account ->
                    Spacer(modifier = Modifier.height(6.dp))
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(8.dp))
                            .padding(horizontal = 8.dp, vertical = 6.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    (if (account.primary) "★ " else "") + account.label,
                                    color = Color.White,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.SemiBold
                                )
                                Text(
                                    account.emailAddress,
                                    color = Color(0xFF94A3B8),
                                    fontSize = 8.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                            Text(
                                if (account.passwordSet) "MDP OK" else "SANS MDP",
                                color = if (account.passwordSet) Color(0xFF4ADE80) else Color(0xFFFBBF24),
                                fontSize = 7.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                        Text(
                            "IMAP ${account.imapHost}:${account.imapPort} · SMTP ${account.smtpHost}:${account.smtpPort}",
                            color = Color(0xFF64748B),
                            fontSize = 7.sp,
                            fontFamily = FontFamily.Monospace
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            TextButton(
                                onClick = { onOpenEmailSetup(account) },
                                enabled = !isSavingEmailConfig
                            ) {
                                Text("MODIFIER", color = Color(0xFF38BDF8), fontSize = 7.sp)
                            }
                            if (!account.primary) {
                                TextButton(
                                    onClick = { onSetPrimaryEmailAccount(account) },
                                    enabled = !isSavingEmailConfig
                                ) {
                                    Text("PRINCIPAL", color = Color(0xFF4ADE80), fontSize = 7.sp)
                                }
                                TextButton(
                                    onClick = { onDeleteEmailAccount(account) },
                                    enabled = !isSavingEmailConfig
                                ) {
                                    Text("SUPPRIMER", color = Color(0xFFF87171), fontSize = 7.sp)
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))
                Button(
                    onClick = { onOpenEmailSetup(null) },
                    enabled = !isSavingEmailConfig,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFF22C55E),
                        disabledContainerColor = Color(0xFF334155)
                    ),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        "AJOUTER UN COMPTE MAIL",
                        color = Color(0xFF03170A),
                        fontSize = 8.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace
                    )
                }
                if (!emailConfigMessage.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(5.dp))
                    Text(emailConfigMessage, color = Color(0xFF38BDF8), fontSize = 9.sp)
                }
            }
        }
        Spacer(modifier = Modifier.height(6.dp))

        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(7.dp)
        ) {
            run {
                Text(
                    "AUTORISATIONS APPLIQUÉES PAR LE SERVEUR",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
            }

            if (permissions.isEmpty()) {
                run {
                    Text(
                        "Aucune autorisation chargée. Vérifiez que le serveur est en ligne, puis ACTUALISER.",
                        color = Color(0xFF64748B),
                        fontSize = 10.sp
                    )
                }
            } else {
                permissions.forEach { permission ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
                        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    permission.label,
                                    color = if (permission.enabled) Color.White else Color(0xFF94A3B8),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold
                                )
                                Text(
                                    permission.key,
                                    color = Color(0xFF64748B),
                                    fontSize = 8.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                            Switch(
                                checked = permission.enabled,
                                onCheckedChange = { onTogglePermission(permission, it) },
                                enabled = !busy,
                                colors = SwitchDefaults.colors(
                                    checkedThumbColor = Color(0xFF030712),
                                    checkedTrackColor = Color(0xFF00F2FE),
                                    uncheckedThumbColor = Color(0xFF94A3B8),
                                    uncheckedTrackColor = Color(0xFF1E293B)
                                )
                            )
                        }
                    }
                }
            }

            run {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    "COFFRE-FORT & CRYPTAGE",
                    color = Color(0xFFFBBF24),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    "Chiffrement actif : $vaultEncryption. La phrase secrète n'est jamais affichée ni envoyée ailleurs.",
                    color = Color(0xFF64748B),
                    fontSize = 8.sp
                )
                OutlinedTextField(
                    value = vaultPassphraseInput,
                    onValueChange = onVaultPassphraseChange,
                    label = { Text("Nouvelle phrase secrète (12 caractères min.)", fontSize = 8.sp) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    colors = photoFieldColors(),
                    visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation()
                )
                Button(
                    onClick = onSetVaultPassphrase,
                    enabled = !busy && vaultPassphraseInput.length >= 12,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFFFBBF24),
                        disabledContainerColor = Color(0xFF334155)
                    ),
                    shape = RoundedCornerShape(8.dp)
                ) { Text("ENREGISTRER LA PHRASE DU COFFRE", fontSize = 9.sp, color = Color(0xFF1A1200)) }
                Text(
                    "Après enregistrement, redémarrez JARVIS pour activer la nouvelle clé.",
                    color = Color(0xFF64748B),
                    fontSize = 8.sp
                )
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    "TÉLÉCHARGER SUR LE TÉLÉPHONE",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Button(
                        onClick = { onDownloadVideo(videos.firstOrNull() ?: return@Button) },
                        enabled = !busy && videos.isNotEmpty(),
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF1E3A5F),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) { Text("1RE VIDÉO", fontSize = 8.sp, color = Color.White) }
                    Button(
                        onClick = { onDownloadPhoto(photos.firstOrNull() ?: return@Button) },
                        enabled = !busy && photos.isNotEmpty(),
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF1E3A5F),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) { Text("1RE PHOTO", fontSize = 8.sp, color = Color.White) }
                }
                Text(
                    "Pour télécharger un média précis, utilisez le bouton sous sa vignette.",
                    color = Color(0xFF64748B),
                    fontSize = 8.sp
                )
            }

            run {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    "ZONE D'APPRENTISSAGE (${learning.size})",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace
                )
            }

            run {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedTextField(
                        value = learningInput,
                        onValueChange = onLearningInputChange,
                        placeholder = {
                            Text(
                                "Ex. : retiens que le NAS est sur 192.168.1.50",
                                color = Color(0xFF64748B),
                                fontSize = 9.sp
                            )
                        },
                        modifier = Modifier.weight(1f),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = Color(0xFF00F2FE),
                            unfocusedBorderColor = Color(0xFF1E293B),
                            focusedContainerColor = Color(0xFF0F172A),
                            unfocusedContainerColor = Color(0xFF0B132B),
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White
                        ),
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                    Button(
                        onClick = onAddLearning,
                        enabled = learningInput.isNotBlank() && !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF00F2FE),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            "AJOUTER",
                            color = if (learningInput.isNotBlank() && !busy) Color(0xFF030712) else Color(0xFFCBD5E1),
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
            }

            if (learning.isEmpty()) {
                run {
                    Text(
                        "Aucune connaissance enregistrée. JARVIS réutilise ici tout ce que vous lui apprenez.",
                        color = Color(0xFF64748B),
                        fontSize = 10.sp
                    )
                }
            } else {
                learning.forEach { entry ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
                        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(entry.text, color = Color.White, fontSize = 10.sp)
                                Text(
                                    entry.kind.uppercase(),
                                    color = Color(0xFF38BDF8),
                                    fontSize = 8.sp,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                            TextButton(
                                onClick = { onDeleteLearning(entry) },
                                enabled = !busy
                            ) {
                                Text("SUPPRIMER", color = Color(0xFFF87171), fontSize = 8.sp)
                            }
                        }
                    }
                }
            }

            run {
                Spacer(modifier = Modifier.height(4.dp))
                Button(
                    onClick = onClearLearning,
                    enabled = learning.isNotEmpty() && !busy,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFF7F1D1D),
                        disabledContainerColor = Color(0xFF334155)
                    ),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Text(
                        "TOUT OUBLIER",
                        color = Color(0xFFFCA5A5),
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    "Les interrupteurs modifient réellement les autorisations du serveur " +
                        "(data/permissions.json). Une autorisation retirée renvoie une erreur 403.",
                    color = Color(0xFF64748B),
                    fontSize = 9.sp
                )
            }
        }
    }
}

/**
 * Fenêtre de configuration de la boîte mail : n'importe quel fournisseur, saisie manuelle
 * des hôtes et ports, chiffrement réglable, test réel avant enregistrement.
 *
 * Le mot de passe n'est jamais réaffiché : le champ vide signifie « conserver celui du
 * serveur », et un bouton explicite permet de l'effacer.
 */
@Composable
fun EmailSetupDialog(
    draft: EmailDraft,
    passwordSet: Boolean,
    isNewAccount: Boolean,
    message: String?,
    busy: Boolean,
    onChange: (EmailDraft) -> Unit,
    onSave: () -> Unit,
    onTest: () -> Unit,
    onClearPassword: () -> Unit,
    onDismiss: () -> Unit,
) {
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Color(0xFF22C55E),
        unfocusedBorderColor = Color(0xFF1E293B),
        focusedContainerColor = Color(0xFF0F172A),
        unfocusedContainerColor = Color(0xFF0B132B),
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White
    )
    val selectedPreset: EmailPreset? = EmailPresets.all.firstOrNull { preset ->
        preset.imapHost.isNotBlank() &&
            preset.imapHost == draft.imapHost &&
            preset.smtpHost == draft.smtpHost
    }
    val serverHint = draft.imapHost.lowercase()
    // Consigne connue pour les fournisseurs qui refusent le mot de passe habituel.
    val credentialHint: String? = when {
        serverHint.contains("gmail.com") ->
            "Gmail refuse le mot de passe habituel pour IMAP/SMTP : créez un mot de passe d'application " +
                "(Compte Google → Sécurité → validation en 2 étapes → Mots de passe des applications → « Mail ») " +
                "et collez les 16 caractères ici."
        serverHint.contains("outlook") || serverHint.contains("office365") ->
            "Outlook personnel exige en général OAuth ; en IMAP classique, seul un mot de passe d'application " +
                "(compte protégé par la validation en 2 étapes) peut être accepté."
        else -> null
    }

    Dialog(onDismissRequest = { if (!busy) onDismiss() }) {
        Surface(
            color = Color(0xFF0B132B),
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.92f)
                .border(1.dp, Color(0xFF22C55E).copy(alpha = 0.5f), RoundedCornerShape(14.dp))
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 10.dp)
            ) {
                Text(
                    if (isNewAccount) "NOUVEAU COMPTE MAIL" else "COMPTE MAIL — MODIFICATION",
                    color = Color(0xFF4ADE80),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace
                )
                Text(
                    "Choisissez un fournisseur ou saisissez vous-même les serveurs IMAP et SMTP. " +
                        "Le mot de passe reste sur le serveur local et n'est jamais renvoyé au téléphone.",
                    color = Color(0xFF94A3B8),
                    fontSize = 9.sp
                )
                Spacer(modifier = Modifier.height(6.dp))

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    EmailPresets.all.forEach { preset ->
                        val active = preset == selectedPreset
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (active) Color(0xFF22C55E) else Color(0xFF13233B))
                                .border(
                                    1.dp,
                                    if (active) Color(0xFF22C55E) else Color(0xFF1E293B),
                                    RoundedCornerShape(8.dp)
                                )
                                .clickable(enabled = !busy) {
                                    onChange(
                                        draft.copy(
                                            imapHost = preset.imapHost,
                                            imapPort = preset.imapPort.toString(),
                                            imapSecure = preset.imapSecure,
                                            smtpHost = preset.smtpHost,
                                            smtpPort = preset.smtpPort.toString(),
                                            smtpSecure = preset.smtpSecure
                                        )
                                    )
                                }
                                .padding(horizontal = 8.dp, vertical = 5.dp)
                        ) {
                            Text(
                                preset.label,
                                color = if (active) Color(0xFF03170A) else Color(0xFFCBD5E1),
                                fontSize = 8.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                    }
                }

                selectedPreset?.takeIf { it.note.isNotBlank() }?.let {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(it.note, color = Color(0xFFFBBF24), fontSize = 8.sp)
                }

                Spacer(modifier = Modifier.height(6.dp))
                OutlinedTextField(
                    value = draft.address,
                    onValueChange = { value ->
                        val detected = EmailPresets.forAddress(value)
                        val base = draft.copy(address = value)
                        onChange(
                            if (detected != null && detected != selectedPreset && detected.domains.isNotEmpty()) {
                                base.copy(
                                    imapHost = detected.imapHost,
                                    imapPort = detected.imapPort.toString(),
                                    imapSecure = detected.imapSecure,
                                    smtpHost = detected.smtpHost,
                                    smtpPort = detected.smtpPort.toString(),
                                    smtpSecure = detected.smtpSecure
                                )
                            } else {
                                base
                            }
                        )
                    },
                    placeholder = { Text("adresse@exemple.fr", color = Color(0xFF64748B), fontSize = 9.sp) },
                    label = { Text("Adresse e-mail", color = Color(0xFF64748B), fontSize = 8.sp) },
                    modifier = Modifier.fillMaxWidth(),
                    colors = fieldColors,
                    shape = RoundedCornerShape(10.dp),
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email)
                )
                Spacer(modifier = Modifier.height(4.dp))
                OutlinedTextField(
                    value = draft.label,
                    onValueChange = { onChange(draft.copy(label = it.take(60))) },
                    placeholder = { Text("Nom du compte (ex. Personnel, Travail)", color = Color(0xFF64748B), fontSize = 9.sp) },
                    label = { Text("Nom du compte", color = Color(0xFF64748B), fontSize = 8.sp) },
                    modifier = Modifier.fillMaxWidth(),
                    colors = fieldColors,
                    shape = RoundedCornerShape(10.dp),
                    singleLine = true
                )
                Spacer(modifier = Modifier.height(4.dp))
                var showMailPassword by remember { mutableStateOf(false) }
                OutlinedTextField(
                    value = draft.password,
                    onValueChange = { onChange(draft.copy(password = it)) },
                    placeholder = {
                        Text(
                            if (passwordSet) "•••••••• (conserver le mot de passe enregistré)"
                            else "mot de passe ou mot de passe d'application",
                            color = Color(0xFF64748B),
                            fontSize = 9.sp
                        )
                    },
                    label = { Text("Mot de passe", color = Color(0xFF64748B), fontSize = 8.sp) },
                    modifier = Modifier.fillMaxWidth(),
                    colors = fieldColors,
                    trailingIcon = {
                        TextButton(onClick = { showMailPassword = !showMailPassword }) {
                            Text(if (showMailPassword) "MASQUER" else "VOIR", color = Color(0xFF38BDF8), fontSize = 8.sp)
                        }
                    },
                    visualTransformation = if (showMailPassword) androidx.compose.ui.text.input.VisualTransformation.None else PasswordVisualTransformation(),
                    shape = RoundedCornerShape(10.dp),
                    singleLine = true
                )

                if (credentialHint != null) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(credentialHint, color = Color(0xFFFBBF24), fontSize = 8.sp)
                }

                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    "SERVEUR IMAP (RÉCEPTION)",
                    color = Color(0xFF38BDF8),
                    fontSize = 8.sp,
                    fontFamily = FontFamily.Monospace
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedTextField(
                        value = draft.imapHost,
                        onValueChange = { onChange(draft.copy(imapHost = it.trim())) },
                        placeholder = { Text("imap.exemple.fr", color = Color(0xFF64748B), fontSize = 9.sp) },
                        modifier = Modifier.weight(1f),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = draft.imapPort,
                        onValueChange = { value ->
                            val port = value.filter { it.isDigit() }.take(5)
                            val secure = when (port) { "993" -> true; "143" -> false; else -> draft.imapSecure }
                            onChange(draft.copy(imapPort = port, imapSecure = secure))
                        },
                        modifier = Modifier.width(76.dp),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("TLS direct (port 993)", color = Color(0xFFCBD5E1), fontSize = 9.sp)
                        Text(
                            "Désactivé : connexion 143 puis STARTTLS.",
                            color = Color(0xFF64748B),
                            fontSize = 8.sp
                        )
                    }
                    Switch(
                        checked = draft.imapSecure,
                        onCheckedChange = { onChange(draft.copy(imapSecure = it)) },
                        enabled = !busy,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color(0xFF03170A),
                            checkedTrackColor = Color(0xFF22C55E),
                            uncheckedThumbColor = Color(0xFF94A3B8),
                            uncheckedTrackColor = Color(0xFF1E293B)
                        )
                    )
                }

                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    "SERVEUR SMTP (ENVOI)",
                    color = Color(0xFF38BDF8),
                    fontSize = 8.sp,
                    fontFamily = FontFamily.Monospace
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedTextField(
                        value = draft.smtpHost,
                        onValueChange = { onChange(draft.copy(smtpHost = it.trim())) },
                        placeholder = { Text("smtp.exemple.fr", color = Color(0xFF64748B), fontSize = 9.sp) },
                        modifier = Modifier.weight(1f),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = draft.smtpPort,
                        onValueChange = { value ->
                            val port = value.filter { it.isDigit() }.take(5)
                            val secure = when (port) { "465" -> true; "587" -> false; else -> draft.smtpSecure }
                            onChange(draft.copy(smtpPort = port, smtpSecure = secure))
                        },
                        modifier = Modifier.width(76.dp),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("SSL direct (port 465)", color = Color(0xFFCBD5E1), fontSize = 9.sp)
                        Text(
                            "Désactivé : connexion 587 puis STARTTLS.",
                            color = Color(0xFF64748B),
                            fontSize = 8.sp
                        )
                    }
                    Switch(
                        checked = draft.smtpSecure,
                        onCheckedChange = { onChange(draft.copy(smtpSecure = it)) },
                        enabled = !busy,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color(0xFF03170A),
                            checkedTrackColor = Color(0xFF22C55E),
                            uncheckedThumbColor = Color(0xFF94A3B8),
                            uncheckedTrackColor = Color(0xFF1E293B)
                        )
                    )
                }

                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    "SYNCHRONISATION IMAP",
                    color = Color(0xFF38BDF8),
                    fontSize = 8.sp,
                    fontFamily = FontFamily.Monospace
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    OutlinedTextField(
                        value = draft.mailbox,
                        onValueChange = { onChange(draft.copy(mailbox = it.take(60))) },
                        placeholder = { Text("INBOX", color = Color(0xFF64748B), fontSize = 9.sp) },
                        label = { Text("Boîte IMAP", color = Color(0xFF64748B), fontSize = 8.sp) },
                        modifier = Modifier.weight(1f),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = draft.maxSync,
                        onValueChange = { value ->
                            val n = value.filter { it.isDigit() }.take(3)
                            onChange(draft.copy(maxSync = n))
                        },
                        label = { Text("Max sync", color = Color(0xFF64748B), fontSize = 8.sp) },
                        modifier = Modifier.width(92.dp),
                        colors = fieldColors,
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                    )
                }
                Text(
                    "Boîte = dossier IMAP (ex. INBOX). Max sync = nombre de mails récupérés (1-100).",
                    color = Color(0xFF64748B),
                    fontSize = 8.sp
                )
                Spacer(modifier = Modifier.height(4.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Synchronisation automatique", color = Color(0xFFCBD5E1), fontSize = 9.sp)
                        Text("Vérifie la boîte côté serveur (pas sur le téléphone).", color = Color(0xFF64748B), fontSize = 8.sp)
                    }
                    Switch(
                        checked = draft.autoSyncEnabled,
                        onCheckedChange = { onChange(draft.copy(autoSyncEnabled = it)) },
                        enabled = !busy,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color(0xFF03170A),
                            checkedTrackColor = Color(0xFF22C55E),
                            uncheckedThumbColor = Color(0xFF94A3B8),
                            uncheckedTrackColor = Color(0xFF1E293B)
                        )
                    )
                }
                OutlinedTextField(
                    value = draft.autoSyncIntervalSec,
                    onValueChange = { value -> onChange(draft.copy(autoSyncIntervalSec = value.filter { it.isDigit() }.take(4))) },
                    label = { Text("Intervalle auto-sync (sec, 60-3600)", color = Color(0xFF64748B), fontSize = 8.sp) },
                    modifier = Modifier.fillMaxWidth(),
                    colors = fieldColors,
                    shape = RoundedCornerShape(10.dp),
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                )

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Button(
                        onClick = onTest,
                        enabled = !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF0284C7),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text(
                            "TESTER",
                            color = Color.White,
                            fontSize = 8.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                    Button(
                        onClick = onSave,
                        enabled = !busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF22C55E),
                            disabledContainerColor = Color(0xFF334155)
                        ),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text(
                            "ENREGISTRER",
                            color = Color(0xFF03170A),
                            fontSize = 8.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                    TextButton(onClick = onDismiss, enabled = !busy) {
                        Text("FERMER", color = Color(0xFF94A3B8), fontSize = 8.sp)
                    }
                }
                if (busy) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("Opération en cours…", color = Color(0xFF38BDF8), fontSize = 9.sp)
                }
                if (!message.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(message, color = Color(0xFF38BDF8), fontSize = 9.sp)
                }
                if (passwordSet) {
                    TextButton(onClick = onClearPassword, enabled = !busy) {
                        Text("EFFACER LE MOT DE PASSE ENREGISTRÉ", color = Color(0xFFF87171), fontSize = 8.sp)
                    }
                }
            }
        }
    }
}

/** Photo sélectionnée, prête à être transmise au serveur. */
private data class PickedPhoto(
    val filename: String,
    val base64: String,
    val sizeBytes: Long,
)

/**
 * Lit réellement le fichier choisi via le sélecteur Android.
 * Aucune permission stockage n'est nécessaire (Photo Picker / SAF).
 */
private fun readPickedPhoto(context: Context, uri: Uri): ApiResult<PickedPhoto> =
    readPickedFile(context, uri, "photo", 20)

/** Lit un document sélectionné (PDF, texte, archive…), jusqu'à 25 Mo. */
private fun readPickedDocument(context: Context, uri: Uri): ApiResult<PickedPhoto> =
    readPickedFile(context, uri, "document", 25)

/** Nom réel du fichier choisi, sans permission stockage (SAF). */
private fun fileNameForUri(context: Context, uri: Uri): String? = runCatching {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (index < 0) null else cursor.getString(index)?.takeIf { it.isNotBlank() }
        }
}.getOrNull()

/** Taille annoncée du fichier choisi, ou 0 si le fournisseur ne la publie pas. */
private fun sizeBytesForUri(context: Context, uri: Uri): Long = runCatching {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)
        ?.use { cursor ->
            if (!cursor.moveToFirst()) return@use 0L
            val index = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (index < 0 || cursor.isNull(index)) 0L else cursor.getLong(index)
        } ?: 0L
}.getOrDefault(0L)

private fun readPickedFile(
    context: Context,
    uri: Uri,
    fallbackPrefix: String,
    maxMegabytes: Int,
): ApiResult<PickedPhoto> {
    return try {
        val resolver = context.contentResolver
        var filename = "${fallbackPrefix}_${System.currentTimeMillis()}.bin"

        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0) {
                    cursor.getString(index)?.takeIf { it.isNotBlank() }?.let { filename = it }
                }
            }
        }

        val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
            ?: return ApiResult.Failure("Impossible d'ouvrir le fichier sélectionné.")

        if (bytes.isEmpty()) {
            return ApiResult.Failure("Le fichier sélectionné est vide.")
        }
        if (bytes.size > maxMegabytes * 1024 * 1024) {
            return ApiResult.Failure(
                "Fichier trop volumineux (${bytes.size / (1024 * 1024)} Mo, maximum $maxMegabytes Mo)."
            )
        }

        ApiResult.Success(
            PickedPhoto(
                filename = filename,
                base64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
                sizeBytes = bytes.size.toLong(),
            )
        )
    } catch (e: Exception) {
        ApiResult.Failure("Lecture impossible : ${e.message ?: e.javaClass.simpleName}")
    }
}

/**
 * Photos récentes de la pellicule du téléphone (MediaStore), les plus récentes d'abord.
 * Retourne une liste vide si la permission n'est pas accordée ou si la lecture échoue.
 */
private fun recentPhotoUris(context: Context, limit: Int): List<Uri> {
    val uris = mutableListOf<Uri>()
    try {
        val projection = arrayOf(MediaStore.Images.Media._ID)
        context.contentResolver.query(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            projection,
            null,
            null,
            "${MediaStore.Images.Media.DATE_TAKEN} DESC",
        )?.use { cursor ->
            val idIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
            while (cursor.moveToNext() && uris.size < limit) {
                val id = cursor.getLong(idIndex)
                uris.add(
                    Uri.withAppendedPath(
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                        id.toString()
                    )
                )
            }
        }
    } catch (e: Exception) {
        Log.w("JarvisSync", "Lecture MediaStore impossible : ${e.message}")
    }
    return uris
}

/**
 * Photos de la pellicule selon la portée demandée : all, today, single.
 * DATE_TAKEN est en millisecondes ; DATE_ADDED en secondes. Si DATE_TAKEN est
 * absent, DATE_ADDED sert de repli. Aucune photo n'est inventée.
 */
private fun photoUrisForBackup(context: Context, scope: String): List<Uri> {
    val uris = mutableListOf<Uri>()
    try {
        val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val projection = arrayOf(MediaStore.Images.Media._ID)
        val selection: String?
        val args: Array<String>?
        if (scope == "today") {
            val start = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }.timeInMillis
            selection =
                "(${MediaStore.Images.Media.DATE_TAKEN} >= ?) OR " +
                    "((${MediaStore.Images.Media.DATE_TAKEN} IS NULL OR " +
                    "${MediaStore.Images.Media.DATE_TAKEN} = 0) AND " +
                    "${MediaStore.Images.Media.DATE_ADDED} >= ?)"
            args = arrayOf(start.toString(), (start / 1000L).toString())
        } else {
            selection = null
            args = null
        }
        val sort =
            "${MediaStore.Images.Media.DATE_TAKEN} DESC, " +
                "${MediaStore.Images.Media.DATE_ADDED} DESC"
        context.contentResolver.query(collection, projection, selection, args, sort)?.use { cursor ->
            val idIndex = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
            val limit = if (scope == "single") 1 else Int.MAX_VALUE
            while (cursor.moveToNext() && uris.size < limit) {
                val id = cursor.getLong(idIndex)
                uris.add(Uri.withAppendedPath(collection, id.toString()))
            }
        }
    } catch (e: Exception) {
        Log.w("JarvisPhotos", "Énumération MediaStore impossible : ${e.message}")
    }
    return uris
}

/**
 * Découpe un lot de photos pour rester sous la limite JSON du serveur (30 Mo).
 * Le base64 pèse environ 4/3 du fichier : 18 Mo de base64 laissent une marge.
 */
private fun chunkUploadsByBase64Size(
    photos: List<JarvisUpload>,
    maxBase64Chars: Int = 18 * 1024 * 1024,
    maxItems: Int = 20,
): List<List<JarvisUpload>> {
    val batches = mutableListOf<List<JarvisUpload>>()
    var current = mutableListOf<JarvisUpload>()
    var currentSize = 0
    for (photo in photos) {
        val size = photo.contentBase64.length
        // Deux limites : la taille JSON du serveur (30 Mo) et le maximum de
        // 20 photos par lot imposé par /api/v1/photos/upload-batch.
        if (current.isNotEmpty() &&
            (currentSize + size > maxBase64Chars || current.size >= maxItems)
        ) {
            batches.add(current)
            current = mutableListOf()
            currentSize = 0
        }
        current.add(photo)
        currentSize += size
    }
    if (current.isNotEmpty()) batches.add(current)
    return batches
}

/** Vidéo de la pellicule prête à être envoyée en flux, sans passer par la mémoire. */
private data class PickedVideo(
    val uri: Uri,
    val name: String,
    val sizeBytes: Long,
)

/**
 * Vidéos récentes de la pellicule (MediaStore), les plus récentes d'abord.
 * Le nom et la taille viennent du système ; aucune estimation inventée.
 */
private fun recentVideoUris(context: Context, limit: Int): List<PickedVideo> {
    val found = mutableListOf<PickedVideo>()
    try {
        val resolver = context.contentResolver
        val projection = arrayOf(
            MediaStore.Video.Media._ID,
            MediaStore.Video.Media.DISPLAY_NAME,
            MediaStore.Video.Media.SIZE,
        )
        resolver.query(
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            projection,
            null,
            null,
            "${MediaStore.Video.Media.DATE_TAKEN} DESC",
        )?.use { cursor ->
            val idIndex = cursor.getColumnIndexOrThrow(MediaStore.Video.Media._ID)
            val nameIndex = cursor.getColumnIndex(MediaStore.Video.Media.DISPLAY_NAME)
            val sizeIndex = cursor.getColumnIndex(MediaStore.Video.Media.SIZE)
            while (cursor.moveToNext() && found.size < limit) {
                val id = cursor.getLong(idIndex)
                val rawName = if (nameIndex >= 0) cursor.getString(nameIndex) else null
                val name = rawName?.takeIf { it.isNotBlank() }
                    ?: "VID_${System.currentTimeMillis()}_${found.size}.mp4"
                val size = if (sizeIndex >= 0) cursor.getLong(sizeIndex) else 0L
                found.add(
                    PickedVideo(
                        uri = Uri.withAppendedPath(
                            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                            id.toString()
                        ),
                        name = name,
                        sizeBytes = size,
                    )
                )
            }
        }
    } catch (e: Exception) {
        Log.w("JarvisVideo", "Lecture MediaStore vidéo impossible : ${e.message}")
    }
    return found
}

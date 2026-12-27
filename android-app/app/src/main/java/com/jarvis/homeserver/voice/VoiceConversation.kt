package com.jarvis.homeserver.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log

/** États visibles du mode appel. Aucun état n'est simulé : chaque transition vient du moteur. */
enum class VoicePhase {
    IDLE,
    LISTENING,
    THINKING,
    SPEAKING,
    PAUSED,
    UNAVAILABLE,
}

/**
 * Dictée continue type appel téléphonique.
 *
 * - Les résultats partiels sont remontés en direct pour que le texte s'écrive pendant la parole.
 * - Le résultat final est envoyé à JARVIS, puis l'écoute reprend automatiquement après la réponse.
 * - Un silence prolongé met le mode en pause au lieu de boucler indéfiniment.
 * - Aucune reconnaissance n'est inventée : le texte affiché vient du moteur Android.
 */
class VoiceConversation(
    private val context: Context,
    private val onPhase: (VoicePhase) -> Unit,
    private val onPartial: (String) -> Unit,
    private val onFinal: (String) -> Unit,
    private val onNotice: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var continuous = false
    private var waitingForReply = false
    private var consecutiveMisses = 0
    private var released = false

    private val watchdog = Runnable {
        if (continuous && waitingForReply && !released) {
            waitingForReply = false
            onNotice("Aucune réponse vocale reçue à temps : je reprends l'écoute.")
            beginListening()
        }
    }

    fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    /** Démarre (ou relance) le mode appel continu. */
    fun start() {
        if (released) return
        if (!isAvailable()) {
            continuous = false
            onNotice("Aucun service de reconnaissance vocale sur cet appareil.")
            onPhase(VoicePhase.UNAVAILABLE)
            return
        }
        continuous = true
        waitingForReply = false
        consecutiveMisses = 0
        beginListening()
    }

    /** Coupe l'écoute et le mode continu. La réponse en cours n'est pas rejouée. */
    fun stop() {
        continuous = false
        waitingForReply = false
        consecutiveMisses = 0
        main.removeCallbacks(watchdog)
        main.removeCallbacksAndMessages(null)
        runCatching { recognizer?.cancel() }
        onPartial("")
        onPhase(VoicePhase.IDLE)
    }

    /** JARVIS commence à parler : on affiche l'état et on laisse le moteur TTS finir. */
    fun onAssistantStarted() {
        if (!continuous || released) return
        main.removeCallbacks(watchdog)
        onPhase(VoicePhase.SPEAKING)
    }

    /** JARVIS a fini de parler : la parole revient à l'utilisateur. */
    fun onAssistantSpoken() {
        if (!continuous || released) return
        main.removeCallbacks(watchdog)
        if (!waitingForReply) return
        waitingForReply = false
        main.postDelayed({ if (continuous && !released) beginListening() }, 450)
    }

    fun release() {
        released = true
        continuous = false
        waitingForReply = false
        main.removeCallbacksAndMessages(null)
        runCatching { recognizer?.destroy() }
        recognizer = null
    }

    private fun ensureRecognizer(): SpeechRecognizer? {
        recognizer?.let { return it }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) return null
        val created = SpeechRecognizer.createSpeechRecognizer(context)
        created.setRecognitionListener(listener)
        recognizer = created
        return created
    }

    private fun beginListening() {
        if (released || !continuous) return
        main.removeCallbacksAndMessages(null)
        val engine = ensureRecognizer()
        if (engine == null) {
            continuous = false
            onNotice("Service de reconnaissance vocale indisponible.")
            onPhase(VoicePhase.UNAVAILABLE)
            return
        }
        onPartial("")
        onPhase(VoicePhase.LISTENING)
        runCatching { engine.cancel() }
        // Laisse au moteur le temps de libérer le micro avant de réécouter.
        main.postDelayed({
            if (released || !continuous) return@postDelayed
            runCatching { engine.startListening(recognizerIntent()) }
                .onFailure { error ->
                    Log.w(TAG, "startListening impossible : ${error.message}")
                    scheduleRestart(1_200)
                }
        }, 180)
    }

    private fun scheduleRestart(delayMs: Long) {
        if (!continuous || released) return
        main.removeCallbacksAndMessages(null)
        onPartial("")
        onPhase(VoicePhase.LISTENING)
        main.postDelayed({ if (continuous && !released) beginListening() }, delayMs)
    }

    private fun recognizerIntent(): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "fr-FR")
            putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, true)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
            // Fin de phrase naturelle : ni coupe trop tôt, ni attente interminable.
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1_100L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1_300L)
        }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
            onPhase(VoicePhase.LISTENING)
        }

        override fun onBeginningOfSpeech() {}

        override fun onRmsChanged(rmsdB: Float) {}

        override fun onBufferReceived(buffer: ByteArray?) {}

        override fun onEndOfSpeech() {}

        override fun onError(error: Int) {
            if (released || !continuous) {
                onPhase(VoicePhase.IDLE)
                return
            }
            when (error) {
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
                    continuous = false
                    onNotice("Micro refusé par Android : accordez « Microphone » dans les réglages de l'application.")
                    onPhase(VoicePhase.UNAVAILABLE)
                }
                SpeechRecognizer.ERROR_NO_MATCH,
                SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {
                    consecutiveMisses += 1
                    if (consecutiveMisses >= 6) {
                        continuous = false
                        onNotice("Aucune parole détectée depuis un moment. Mode appel en pause.")
                        onPhase(VoicePhase.PAUSED)
                    } else {
                        scheduleRestart(650)
                    }
                }
                SpeechRecognizer.ERROR_NETWORK,
                SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> {
                    consecutiveMisses += 1
                    if (consecutiveMisses >= 4) {
                        continuous = false
                        onNotice("Reconnaissance vocale en ligne indisponible : vérifiez la connexion, puis relancez.")
                        onPhase(VoicePhase.PAUSED)
                    } else {
                        scheduleRestart(1_400)
                    }
                }
                SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> scheduleRestart(1_000)
                SpeechRecognizer.ERROR_CLIENT -> scheduleRestart(600)
                else -> {
                    consecutiveMisses += 1
                    if (consecutiveMisses >= 6) {
                        continuous = false
                        onNotice("Le moteur vocal a échoué plusieurs fois. Mode appel en pause.")
                        onPhase(VoicePhase.PAUSED)
                    } else {
                        scheduleRestart(900)
                    }
                }
            }
        }

        override fun onResults(results: Bundle?) {
            if (released || !continuous) {
                onPhase(VoicePhase.IDLE)
                return
            }
            val text = results
                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull()
                ?.trim()
                .orEmpty()
            if (text.isBlank()) {
                consecutiveMisses += 1
                scheduleRestart(650)
                return
            }
            consecutiveMisses = 0
            waitingForReply = true
            onPartial("")
            onPhase(VoicePhase.THINKING)
            main.removeCallbacks(watchdog)
            main.postDelayed(watchdog, WATCHDOG_MS)
            onFinal(text)
        }

        override fun onPartialResults(partialResults: Bundle?) {
            if (!continuous || released) return
            val text = partialResults
                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull()
                ?.trim()
                .orEmpty()
            if (text.isNotBlank()) onPartial(text)
        }

        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private companion object {
        const val TAG = "JarvisVoice"
        const val WATCHDOG_MS = 25_000L
    }
}

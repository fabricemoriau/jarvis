package com.jarvis.homeserver.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Réveil périodique : replanifie l'alarme puis relance le service de liaison
 * s'il a été tué par le système. Aucun démarrage d'activité, aucune action
 * visible pour l'utilisateur.
 */
class JarvisWatchdogReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != JarvisWatchdog.ACTION_WATCHDOG) return
        val app = context.applicationContext
        // Replanifier d'abord : même si le démarrage est refusé, le prochain
        // réveil aura lieu.
        JarvisWatchdog.schedule(app)
        if (JarvisLinkService.isRunning) return
        runCatching { JarvisLinkService.start(app) }
            .onSuccess { Log.i(TAG, "Service de liaison relancé par le chien de garde.") }
            .onFailure { Log.w(TAG, "Relance refusée : ${it.message}") }
    }

    private companion object {
        private const val TAG = "JarvisWatchdog"
    }
}

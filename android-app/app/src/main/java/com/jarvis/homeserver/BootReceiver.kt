package com.jarvis.homeserver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.jarvis.homeserver.network.JarvisApiManager
import com.jarvis.homeserver.service.JarvisLinkService
import com.jarvis.homeserver.service.JarvisWatchdog
import com.jarvis.homeserver.service.JarvisWorkScheduler

/**
 * Réamorce la synchronisation après un redémarrage, une mise à jour ou un
 * déverrouillage. HyperOS ne relance pas toujours un service collant : le
 * déverrouillage est l'occasion la plus fiable de repartir sans intervention.
 *
 * Le service de liaison est de type `specialUse` : contrairement à `dataSync`,
 * Android 15 autorise son démarrage depuis BOOT_COMPLETED. WorkManager reste
 * planifié pour le heartbeat et le rejeu de la file hors-ligne.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val accepted = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_USER_PRESENT,
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
        )
        if (action !in accepted) return

        val app = context.applicationContext
        JarvisApiManager.init(app)
        JarvisWorkScheduler.schedule(app)
        JarvisWatchdog.schedule(app)
        // USER_PRESENT arrive à chaque déverrouillage : inutile de redémarrer
        // un service déjà vivant.
        if (JarvisLinkService.isRunning) return
        // HyperOS ne relance pas toujours un service collant après un reboot :
        // on le démarre explicitement, sans bloquer la réception du broadcast.
        runCatching { JarvisLinkService.start(app) }
            .onSuccess { Log.i("JarvisBoot", "Service de liaison démarré ($action).") }
            .onFailure { Log.w("JarvisBoot", "Démarrage refusé ($action) : ${it.message}") }
    }
}

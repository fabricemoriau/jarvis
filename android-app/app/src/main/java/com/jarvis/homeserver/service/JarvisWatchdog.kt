package com.jarvis.homeserver.service

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Chien de garde de la liaison JARVIS.
 *
 * HyperOS tue les processus en arrière-plan malgré le service `specialUse`.
 * Une alarme toutes les cinq minutes réveille l'application et relance le
 * service s'il n'est plus vivant. `setAndAllowWhileIdle` fonctionne en Doze
 * sans permission d'alarme exacte ; le système peut espacer le réveil (une
 * fois par neuf minutes au plus en veille profonde), jamais le supprimer.
 */
object JarvisWatchdog {

    const val ACTION_WATCHDOG = "com.jarvis.homeserver.action.WATCHDOG"

    private const val TAG = "JarvisWatchdog"
    private const val INTERVAL_MS = 5 * 60 * 1000L
    private const val REQUEST_CODE = 47

    fun schedule(context: Context) {
        val app = context.applicationContext
        val manager = app.getSystemService(AlarmManager::class.java) ?: return
        val triggerAt = System.currentTimeMillis() + INTERVAL_MS
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent(app))
            } else {
                manager.set(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent(app))
            }
        } catch (error: Exception) {
            Log.w(TAG, "Planification du chien de garde impossible : ${error.message}")
        }
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, JarvisWatchdogReceiver::class.java).apply {
            action = ACTION_WATCHDOG
        }
        return PendingIntent.getBroadcast(
            context,
            REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}

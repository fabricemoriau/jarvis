package com.jarvis.homeserver.service

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.jarvis.homeserver.data.OfflineQueue
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.JarvisApiManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Synchronisation de fond : heartbeat serveur + rejeu des ordres mis en file
 * lorsque le téléphone était hors-ligne.
 */
class JarvisSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        JarvisApiManager.init(applicationContext)

        if (!JarvisApiManager.ping()) {
            return@withContext Result.retry()
        }

        // Important : ne pas démarrer JarvisLinkService ici. Un startForegroundService
        // lancé depuis l'arrière-plan est mis en file pendant que HyperOS gèle le
        // processus ; il expire alors avec ForegroundServiceDidNotStopInTimeException
        // et tue la liaison. Le service de liaison ne démarre que depuis l'activité.
        JarvisApiManager.sendHeartbeat(batteryLevel(), Build.MODEL)
        // Même si le service de liaison a été tué, l'alarme du chien de garde
        // reste planifiée et le relancera au prochain réveil.
        JarvisWatchdog.schedule(applicationContext)

        var pending = 0
        OfflineQueue.claimPending(applicationContext).forEach { queued ->
            if (!OfflineQueue.claim(applicationContext, queued.id)) return@forEach
            when (val replay = JarvisApiManager.sendCommand(queued.text)) {
                is ApiResult.Success -> {
                    OfflineQueue.release(applicationContext, queued.id)
                    OfflineQueue.appendResult(applicationContext, "${queued.text} → ${replay.value}")
                }
                is ApiResult.Failure -> {
                    // Échec définitif (réponse HTTP) : on retire l'ordre au lieu de le
                    // rejouer indéfiniment. Seule une panne de transport est réessayée.
                    if (replay.httpCode != null) {
                        OfflineQueue.release(applicationContext, queued.id)
                        OfflineQueue.appendResult(
                            applicationContext,
                            "Échec définitif de « ${queued.text} » : ${replay.message}"
                        )
                    } else {
                        OfflineQueue.unclaim(applicationContext, queued.id)
                        pending++
                    }
                }
            }
        }

        if (pending == 0) Result.success() else Result.retry()
    }

    private fun batteryLevel(): Int? {
        return try {
            val intent = applicationContext.registerReceiver(
                null,
                IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            )
            val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            if (level >= 0 && scale > 0) level * 100 / scale else null
        } catch (_: Exception) {
            null
        }
    }
}

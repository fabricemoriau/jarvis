package com.jarvis.homeserver.service

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.JarvisApiManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Lecture des notifications du téléphone, résumé uniquement.
 *
 * Aucune action n'est effectuée : pas de réponse, pas de clic, pas de
 * suppression. Les notifications sont envoyées au serveur pour consultation
 * via « résume mes notifications ». L'utilisateur doit activer l'accès dans
 * Paramètres → Notifications → Accès aux notifications.
 */
class JarvisNotificationListener : NotificationListenerService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onListenerConnected() {
        super.onListenerConnected()
        Log.i(TAG, "Accès aux notifications accordé.")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val notification = sbn ?: return
        // Le résumé seul : on ne lit que le titre et le texte, aucune action.
        val extras = notification.notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        if (title.isBlank() && text.isBlank()) return

        val pkg = notification.packageName.orEmpty()
        // On ignore les notifications de JARVIS lui-même pour éviter les boucles.
        if (pkg == applicationContext.packageName) return

        val payload = org.json.JSONObject().apply {
            put("package", pkg)
            put("title", title.take(200))
            put("text", text.take(1000))
            put("postedAt", notification.postTime)
            put("client", "android")
        }

        scope.launch {
            JarvisApiManager.init(applicationContext)
            val result = JarvisApiManager.sendPhoneNotifications(listOf(payload))
            if (result is ApiResult.Failure) {
                Log.w(TAG, "Envoi notification impossible : ${result.message}")
            }
        }
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        Log.w(TAG, "Accès aux notifications perdu.")
    }

    private companion object {
        private const val TAG = "JarvisNotif"
    }
}

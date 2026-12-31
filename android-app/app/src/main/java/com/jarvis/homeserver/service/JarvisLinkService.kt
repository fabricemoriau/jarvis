package com.jarvis.homeserver.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.JarvisApiManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Liaison persistante avec le serveur JARVIS.
 *
 * Constat du 19/11/2026 : HyperOS tue le processus dès qu'une autre application
 * prend le premier plan. Le micro-restaurant [com.jarvis.homeserver.voice.VoiceForegroundService]
 * ne couvre que le mode appel ; il ne doit pas tourner en permanence.
 * Ce service de type `specialUse` maintient la connexion, la file hors-ligne et
 * les notifications sans toucher au micro. Android 15 coupe un service `dataSync`
 * après 6 h par 24 h ; `specialUse` évite cette limite et peut démarrer au boot.
 * Notification discrète, importance basse.
 */
class JarvisLinkService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var pingJob: Job? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        createChannel()
        startForegroundCompat()
        // Chaque démarrage replanifie le chien de garde : une alarme perdue ne
        // doit pas laisser la liaison morte jusqu'au prochain redémarrage.
        JarvisWatchdog.schedule(this)
        // HyperOS endort le VPN et le Wi-Fi : une bascule doit invalider le cache
        // d'endpoint immédiatement, sans attendre le prochain cycle de 30 s.
        registerNetworkCallback()
        // Si la boucle précédente s'est arrêtée (exception, mort du scope), on la
        // relance : un service de liaison ne doit jamais rester muet.
        if (pingJob?.isActive != true) {
            pingJob = scope.launch {
                JarvisApiManager.init(applicationContext)
                while (true) {
                    val ok = runCatching {
                        // Sur réseau mobile, sans tunnel Tailscale le serveur est
                        // injoignable : on redemande le VPN avant la résolution.
                        if (JarvisApiManager.isCellular()) JarvisApiManager.ensureTailscale()
                        if (JarvisApiManager.ping()) {
                            true
                        } else {
                            // Sonde réelle en échec : on force une nouvelle résolution
                            // au lieu d'attendre le retour de l'application.
                            JarvisApiManager.resolveEndpoint(force = true) is ApiResult.Success
                        }
                    }.getOrDefault(false)
                    Log.d(TAG, "ping liaison = $ok")
                    delay(PING_INTERVAL_MS)
                }
            }
        }
        return START_STICKY
    }

    /**
     * Suit les changements de transport (Wi-Fi, cellulaire, VPN Tailscale).
     * Toute modification force une résolution : c'est ce qui manquait quand le
     * téléphone passait du Wi-Fi aux données mobiles sans se reconnecter.
     */
    private fun registerNetworkCallback() {
        if (networkCallback != null) return
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                // Wi-Fi ET cellulaire peuvent être actifs en même temps : Android
                // bascule le réseau par défaut plusieurs fois par minute. Ne pas
                // réagir ici évite les résolutions forcées en cascade.
            }

            override fun onLost(network: Network) {
                // Le réseau perdu peut être le cellulaire alors que le Wi-Fi reste
                // joignable : on vérifie d'abord l'endpoint réel avant de changer.
                forceReconnect("réseau perdu", verifyFirst = true)
            }

            override fun onCapabilitiesChanged(
                network: Network,
                capabilities: NetworkCapabilities,
            ) {
                // Ne réagir qu'à un VRAI changement de transport. Android appelle
                // ce callback à chaque variation de signal ou de liaison VPN :
                // forcer une résolution à chaque fois provoquait des oscillations
                // d'endpoint et des micro-coupures du HUD.
                val transport = when {
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    else -> "other"
                }
                if (transport != lastTransport) {
                    val previous = lastTransport
                    lastTransport = transport
                    if (previous != null) forceReconnect("transport $previous → $transport")
                }
            }
        }
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        runCatching { manager.registerNetworkCallback(request, callback) }
            .onSuccess {
                networkCallback = callback
                Log.i(TAG, "Suivi réseau actif (Wi-Fi, mobile, VPN).")
            }
            .onFailure {
                Log.w(TAG, "Suivi réseau indisponible : ${it.message}")
            }
    }

    @Volatile private var lastTransport: String? = null
    private var lastForceReconnectAt = 0L
    private fun forceReconnect(reason: String, verifyFirst: Boolean = false) {
        val now = System.currentTimeMillis()
        // Debounce : ignorer les changements réseau trop rapprochés (5 s)
        if (now - lastForceReconnectAt < 5_000L) return
        lastForceReconnectAt = now
        scope.launch {
            // Ne changer d'endpoint que si l'actuel est réellement mort.
            if (verifyFirst && JarvisApiManager.ping()) {
                Log.i(TAG, "Réseau $reason mais endpoint toujours joignable : aucun changement.")
                return@launch
            }
            Log.i(TAG, "Changement réseau ($reason) : résolution forcée.")
            runCatching { JarvisApiManager.resolveEndpoint(force = true) }
                .onFailure {
                    Log.w(TAG, "Résolution après changement réseau impossible : ${it.message}")
                }
        }
    }

    private fun startForegroundCompat() {
        val notification = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("JARVIS — liaison active")
            .setContentText("Connexion au serveur maintenue")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14+ : type déclaré dans le manifeste, sans plafond de 6 h.
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // Android 10–13 : type non imposé pour cette liaison sans capteur.
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Liaison JARVIS",
                NotificationManager.IMPORTANCE_MIN,
            ).apply { setShowBadge(false) }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // L'utilisateur a balayé l'application : le service peut survivre, mais
        // si HyperOS le tue ensuite, l'alarme doit le relancer.
        JarvisWatchdog.schedule(this)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        pingJob?.cancel()
        pingJob = null
        networkCallback?.let { callback ->
            runCatching {
                getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
            }
        }
        networkCallback = null
        super.onDestroy()
    }

    companion object {
        private const val TAG = "JarvisLink"
        private const val CHANNEL_ID = "jarvis-link"
        private const val NOTIFICATION_ID = 43
        private const val PING_INTERVAL_MS = 15_000L

        /** Vrai tant que le service tourne dans ce processus. */
        @Volatile
        var isRunning = false
            private set

        /** À appeler quand l'application est visible (lancement d'activité autorisé). */
        fun start(context: Context) {
            val intent = Intent(context, JarvisLinkService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, JarvisLinkService::class.java))
        }
    }
}

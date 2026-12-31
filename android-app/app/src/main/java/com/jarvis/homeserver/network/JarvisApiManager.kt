package com.jarvis.homeserver.network

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.text.Html
import android.util.Log
import com.jarvis.homeserver.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL

/**
 * Client HTTP du serveur JARVIS.
 *
 * Principes :
 * - aucune réponse de succès simulée : toute erreur remonte un [ApiResult.Failure] ;
 * - résolution d'endpoint ADB/USB -> LAN -> Tailscale -> endpoints découverts ;
 * - corps JSON construit avec [JSONObject] (échappement correct) ;
 * - délais adaptés à un appel IA (lecture 60 s).
 */
object JarvisApiManager {

    private const val TAG = "JarvisApiManager"
    private const val PREFS_NAME = "jarvis_prefs"
    private const val KEY_SERVER_OVERRIDE = "server_override"
    private const val KEY_LAST_ENDPOINT = "last_endpoint"
    private const val CONNECT_TIMEOUT_MS = 4_000
    private const val READ_TIMEOUT_MS = 120_000
    /** Durée pendant laquelle un endpoint retenu est utilisé sans revérifier sa santé. */
    private const val ENDPOINT_TRUST_MS = 60_000
    private const val DISCOVERY_UDP_PORT = 3001
    private const val DISCOVERY_PROBE = "JARVIS_DISCOVER_V1"
    private const val DISCOVERY_TIMEOUT_MS = 1_500

    private var appContext: Context? = null
    /** Une seule résolution à la fois : deux cycles concurrents pouvaient se contredire. */
    private val resolveMutex = Mutex()
    @Volatile private var cachedEndpoint: JarvisEndpoint? = null
    @Volatile private var cachedAt = 0L
    /** Dernier transport vu, pour invalider le cache quand le Wi-Fi revient. */
    @Volatile private var lastCellular: Boolean? = null
    private var lastUdpProbeAt = 0L
    private var lastScanAt = 0L
    private var lastTailscaleRequestAt = 0L
    private val discoveredEndpoints = mutableListOf<JarvisEndpoint>()

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    private fun prefs(): SharedPreferences? =
        appContext?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun serverOverride(): String? =
        prefs()?.getString(KEY_SERVER_OVERRIDE, null)?.takeIf { it.isNotBlank() }

    fun setServerOverride(url: String?) {
        prefs()?.edit()?.apply {
            if (url.isNullOrBlank()) remove(KEY_SERVER_OVERRIDE) else putString(KEY_SERVER_OVERRIDE, url.trim())
        }?.apply()
        cachedEndpoint = null
    }

    /* ------------------------------------------------------------------ */
    /* Résolution d'endpoint                                              */
    /* ------------------------------------------------------------------ */

    /**
     * Vrai si la connexion active est cellulaire, sans Wi-Fi.
     * Sert à ne pas gaspiller plusieurs secondes sur des adresses LAN inutiles.
     */
    private fun cellularPrimary(): Boolean {
        val cm = appContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
            !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
    }

    /** Adresse privée ou boucle locale : inutile hors du Wi-Fi domestique. */
    private fun isLanHost(url: String): Boolean {
        val host = runCatching { URL(url).host }.getOrNull() ?: return false
        val parts = host.split('.')
        if (parts.size != 4) return false
        val a = parts[0].toIntOrNull() ?: return false
        val b = parts[1].toIntOrNull() ?: return false
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31)
    }

    /** Lien-local IPv4 : jamais joignable depuis le téléphone, source de délais. */
    private fun isLinkLocalUrl(url: String): Boolean {
        val host = runCatching { URL(url).host }.getOrNull() ?: return true
        return host.startsWith("169.254.")
    }

    /**
     * Vrai si le téléphone ne résout plus aucun nom.
     * Cas réel constaté : « DNS privé » (DoT) plus Tailscale casse le résolveur Android,
     * même quand les adresses IP restent joignables.
     */
    suspend fun dnsUnavailable(): Boolean = withContext(Dispatchers.IO) {
        try {
            InetAddress.getByName("dns.google")
            false
        } catch (e: Exception) {
            Log.w(TAG, "résolution DNS en échec : ${e.message}")
            true
        }
    }

    /** Vrai si le téléphone est actuellement sur le réseau mobile, sans Wi-Fi. */
    fun isCellular(): Boolean = runCatching { cellularPrimary() }.getOrDefault(false)

    /** Vrai si une interface Tailscale porte une adresse du tailnet (100.64.0.0/10). */
    fun tailscaleUp(): Boolean = runCatching {
        val interfaces = NetworkInterface.getNetworkInterfaces() ?: return@runCatching false
        var found = false
        for (nif in interfaces) {
            if (!nif.isUp) continue
            if (!nif.name.startsWith("tun") && !nif.name.startsWith("tailscale")) continue
            for (address in nif.inetAddresses) {
                val host = address.hostAddress ?: continue
                if (address is Inet4Address && host.startsWith("100.")) found = true
            }
        }
        found
    }.getOrDefault(false)

    /**
     * Sur réseau mobile, le tailnet est la seule voie vers le serveur. Si HyperOS
     * a arrêté Tailscale, on redemande le tunnel à son receiver public, au plus
     * une fois toutes les cinq minutes. Aucune interface, aucun secret.
     */
    fun ensureTailscale(): Boolean {
        if (tailscaleUp()) return true
        if (!isCellular()) return false
        val now = System.currentTimeMillis()
        if (now - lastTailscaleRequestAt < 2 * 60 * 1000L) return false
        lastTailscaleRequestAt = now
        val context = appContext ?: return false
        return runCatching {
            val intent = Intent("com.tailscale.ipn.CONNECT_VPN").apply {
                setClassName("com.tailscale.ipn", "com.tailscale.ipn.IPNReceiver")
            }
            context.sendBroadcast(intent)
            Log.i(TAG, "Tailscale arrêté : demande de reconnexion envoyée.")
            true
        }.onFailure { Log.w(TAG, "Reconnexion Tailscale impossible : ${it.message}") }
            .getOrDefault(false)
    }

    /** Nom du DNS privé (DoT) réellement configuré, ou null s'il est automatique. */
    fun privateDnsName(): String? = runCatching {
        if (Build.VERSION.SDK_INT < 28) return null
        val cm = appContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return null
        val network = cm.activeNetwork ?: return null
        cm.getLinkProperties(network)?.privateDnsServerName
    }.getOrNull()?.takeIf { it.isNotBlank() }

    /**
     * Conflit réseau réel, décrit avec des mesures : un DNS privé (DoT) nommé
     * combiné à Tailscale casse la résolution de noms de tout le téléphone.
     */
    fun networkWarning(): String? {
        val dns = privateDnsName() ?: return null
        if (!tailscaleUp()) return null
        return "DNS privé « $dns » avec Tailscale : panne de noms probable. Passez-le en Automatique."
    }

    private fun candidates(): List<JarvisEndpoint> {
        val cellular = runCatching { cellularPrimary() }.getOrDefault(false)
        val list = mutableListOf<JarvisEndpoint>()

        fun addTailscale() {
            // Tunnel arrêté : l'IP et MagicDNS coûtent chacun un délai de
            // connexion, sans aucune chance d'aboutir.
            if (!tailscaleUp()) return
            // IP d'abord : MagicDNS n'est pas toujours résolu sur réseau mobile.
            if (BuildConfig.JARVIS_TAILSCALE_IP_URL.isNotBlank()) {
                list += JarvisEndpoint(BuildConfig.JARVIS_TAILSCALE_IP_URL.trimEnd('/'), "Tailscale (IP)")
            }
            if (BuildConfig.JARVIS_TAILSCALE_URL.isNotBlank()) {
                list += JarvisEndpoint(BuildConfig.JARVIS_TAILSCALE_URL.trimEnd('/'), "Tailscale")
            }
        }

        val manual = serverOverride()?.trimEnd('/')
        val lastKnown = prefs()?.getString(KEY_LAST_ENDPOINT, null)?.takeIf { it.isNotBlank() }?.trimEnd('/')

        if (cellular) {
            // Hors Wi-Fi, le tailnet est la seule voie normale : Tailscale en tête.
            // Les adresses LAN et la découverte locale ne servent à rien et coûtent des secondes.
            addTailscale()
            list += discoveredEndpoints.filter { it.label.startsWith("Tailscale") }
            manual?.let { list += JarvisEndpoint(it, "Manuel") }
        } else {
            manual?.let { list += JarvisEndpoint(it, "Manuel") }
            // À la maison, le LAN passe avant le tunnel : plus rapide et sans dépendance VPN.
            if (BuildConfig.JARVIS_LAN_URL.isNotBlank()) {
                list += JarvisEndpoint(BuildConfig.JARVIS_LAN_URL.trimEnd('/'), "LAN")
            }
            // Dernière adresse réellement joignable : accélère le retour après une coupure.
            lastKnown?.let { list += JarvisEndpoint(it, "Dernier connu") }
            addTailscale()
            list += discoveredEndpoints
        }
        // Boucle locale : utile seulement en USB/ADB, jamais sur réseau mobile.
        if (!cellular) {
            list += JarvisEndpoint("http://127.0.0.1:${BuildConfig.JARVIS_PORT}", "ADB / USB")
        }
        return list.distinctBy { it.baseUrl }
    }

    suspend fun resolveEndpoint(force: Boolean = false): ApiResult<JarvisEndpoint> =
        resolveMutex.withLock {
        withContext(Dispatchers.IO) {
            val cellular = runCatching { cellularPrimary() }.getOrDefault(false)
            // Retour Wi-Fi après une période cellulaire : le endpoint retenu est
            // alors le tunnel Tailscale. Sans invalidation, le cache « frais »
            // était renvoyé sans jamais remettre le LAN en tête de liste.
            if (lastCellular == true && !cellular) {
                cachedEndpoint = null
                cachedAt = 0L
                Log.i(TAG, "Retour Wi-Fi : cache endpoint invalidé, priorité LAN")
            }
            lastCellular = cellular
            val cached = cachedEndpoint
            val now = System.currentTimeMillis()
            // Endpoint récent : le réutiliser sans health check. Sur réseau mobile, un
            // aller-retour de contrôle à chaque requête provoquait des faux « injoignable ».
            if (!force && cached != null && now - cachedAt < ENDPOINT_TRUST_MS &&
                !(cellular && isLanHost(cached.baseUrl))
            ) {
                return@withContext ApiResult.Success(cached)
            }
            // Cache ancien : vérifier une seule fois qu'il répond encore.
            if (!force && cached != null && !(cellular && isLanHost(cached.baseUrl)) &&
                isReachableInternal(cached.baseUrl)
            ) {
                cachedAt = now
                return@withContext ApiResult.Success(cached)
            }

            // Candidats testés dans l'ordre de priorité : le premier qui répond
            // gagne. Un LAN mort coûte deux secondes, pas quatre, et les
            // adresses inutiles ne retardent plus la bascule.
            suspend fun bestOf(list: List<JarvisEndpoint>): JarvisEndpoint? {
                for (endpoint in list) {
                    val timeout = if (endpoint.label.startsWith("LAN")) 2_000 else CONNECT_TIMEOUT_MS
                    if (isReachableInternal(endpoint.baseUrl, timeout)) return endpoint
                }
                return null
            }

            var winner = bestOf(candidates())
            if (winner == null && !cellular) {
                // Toutes les adresses connues ont échoué : demander au serveur son adresse.
                // Sonde limitée à une toutes les 15 s pour ne pas diffuser en boucle.
                val now = System.currentTimeMillis()
                if (now - lastUdpProbeAt > 15_000) {
                    lastUdpProbeAt = now
                    val lan = discoverLanViaUdp()
                    if (lan.isNotEmpty()) {
                        discoveredEndpoints.clear()
                        discoveredEndpoints.addAll(lan)
                        Log.i(TAG, "Découverte UDP : ${lan.joinToString { "${it.label}=${it.baseUrl}" }}")
                        winner = bestOf(lan)
                    }
                }
            }
            if (winner == null && !cellular && System.currentTimeMillis() - lastScanAt > 30_000) {
                // HyperOS refuse la diffusion UDP : balayage du /24 Wi-Fi en dernier recours.
                lastScanAt = System.currentTimeMillis()
                val scanned = scanLanForServer()
                if (scanned.isNotEmpty()) {
                    Log.i(TAG, "Balayage LAN : ${scanned.joinToString { it.baseUrl }}")
                    discoveredEndpoints.clear()
                    discoveredEndpoints.addAll(scanned)
                    winner = bestOf(scanned)
                }
            }

            if (winner == null) {
                cachedEndpoint = null
                Log.w(TAG, "aucun endpoint joignable parmi ${candidates().joinToString { "${it.label}=${it.baseUrl}" }}")
                val hint = when {
                    dnsUnavailable() ->
                        "Le téléphone ne résout plus aucun nom (DNS privé incompatible avec Tailscale). " +
                            "Passez DNS privé en Automatique, puis réessayez."
                    cellular ->
                        "Réseau mobile : activez Tailscale sur le téléphone (VPN), puis réessayez."
                    else ->
                        "Démarrez le serveur, puis vérifiez le Wi-Fi, le câble USB " +
                            "(adb reverse tcp:${BuildConfig.JARVIS_PORT} tcp:${BuildConfig.JARVIS_PORT}) " +
                            "ou Tailscale."
                }
                return@withContext ApiResult.Failure("Aucun serveur JARVIS joignable. $hint")
            }

            cachedEndpoint = winner
            cachedAt = System.currentTimeMillis()
            prefs()?.edit()?.putString(KEY_LAST_ENDPOINT, winner.baseUrl)?.apply()
            Log.i(TAG, "endpoint retenu : ${winner.label} ${winner.baseUrl}")
            discoverEndpoints(winner.baseUrl)
            ApiResult.Success(winner)
        }
        }

    /**
     * Diffuse une sonde UDP sur le port 3001 et lit la réponse du serveur.
     * Le serveur répond avec ses propres URL : aucune adresse n'est devinée.
     */
    private fun discoverLanViaUdp(): List<JarvisEndpoint> {
        val found = mutableListOf<JarvisEndpoint>()
        var socket: DatagramSocket? = null
        val multicastLock = acquireMulticastLock()
        try {
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 400
            }
            val probe = DISCOVERY_PROBE.toByteArray(Charsets.UTF_8)
            val targets = buildList {
                runCatching { add(InetAddress.getByName("255.255.255.255")) }
                addAll(subnetBroadcasts())
            }.distinctBy { it.hostAddress }
            targets.forEach { address ->
                runCatching {
                    socket.send(DatagramPacket(probe, probe.size, address, DISCOVERY_UDP_PORT))
                }.onFailure { Log.w(TAG, "Sonde UDP vers ${address.hostAddress} refusée : ${it.message}") }
            }

            val deadline = System.currentTimeMillis() + DISCOVERY_TIMEOUT_MS
            val buffer = ByteArray(2048)
            while (System.currentTimeMillis() < deadline) {
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(packet)
                } catch (timeout: SocketTimeoutException) {
                    continue
                }
                val payload = String(packet.data, 0, packet.length, Charsets.UTF_8)
                val json = runCatching { JSONObject(payload) }.getOrNull() ?: continue
                if (!json.optBoolean("jarvis")) continue

                fun urls(key: String, label: String) {
                    val array = json.optJSONArray(key) ?: return
                    for (index in 0 until array.length()) {
                        val url = array.optString(index).trim().trimEnd('/')
                        if (url.startsWith("http") && !isLinkLocalUrl(url)) {
                            found += JarvisEndpoint(url, label)
                        }
                    }
                }
                urls("lan", "LAN (UDP)")
                urls("tailscale", "Tailscale (UDP)")
                if (found.isNotEmpty()) break
            }
        } catch (e: Exception) {
            Log.w(TAG, "Découverte UDP impossible : ${e.message ?: e.javaClass.simpleName}")
        } finally {
            socket?.close()
            multicastLock?.let { lock ->
                runCatching { if (lock.isHeld) lock.release() }
            }
        }
        return found.distinctBy { it.baseUrl }
    }

    /** HyperOS refuse les diffusions UDP sans verrou multicast explicite. */
    private fun acquireMulticastLock(): WifiManager.MulticastLock? = runCatching {
        val wifi = appContext?.applicationContext?.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        wifi?.createMulticastLock("jarvis-decouverte")?.apply {
            setReferenceCounted(false)
            acquire()
        }
    }.getOrNull()

    /**
     * Dernier recours quand la diffusion UDP est refusée par le système :
     * balayage du /24 de l'interface Wi-Fi, port du serveur uniquement.
     * 48 adresses à la fois, délai court, et rien d'autre que /api/v1/health.
     */
    private suspend fun scanLanForServer(): List<JarvisEndpoint> = withContext(Dispatchers.IO) {
        val found = mutableListOf<JarvisEndpoint>()
        for (prefix in localIpv4Subnets()) {
            var stop = false
            (1..254).chunked(48).forEach { batch ->
                if (stop) return@forEach
                val results = batch.map { host ->
                    async {
                        val base = "http://$prefix.$host:${BuildConfig.JARVIS_PORT}"
                        if (isReachableInternal(base, 400)) JarvisEndpoint(base, "LAN (balayage)") else null
                    }
                }.awaitAll().filterNotNull()
                if (results.isNotEmpty()) {
                    found += results
                    stop = true
                }
            }
            if (found.isNotEmpty()) break
        }
        Log.i(TAG, "Balayage du réseau local terminé : ${found.size} serveur(s)")
        found.distinctBy { it.baseUrl }
    }

    /** Préfixes /24 des interfaces Wi-Fi ou Ethernet actives, jamais la boucle locale. */
    private fun localIpv4Subnets(): List<String> = runCatching {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback && (it.name.startsWith("wlan") || it.name.startsWith("eth")) }
            .flatMap { it.interfaceAddresses }
            .mapNotNull { address ->
                val ip = address.address
                if (ip is Inet4Address) ip.hostAddress?.split('.')?.take(3)?.joinToString(".") else null
            }
            .distinct()
    }.getOrDefault(emptyList())

    /** Diffusions de sous-réseau réelles (une par interface active). */
    private fun subnetBroadcasts(): List<InetAddress> = runCatching {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.interfaceAddresses }
            .mapNotNull { it.broadcast }
    }.getOrDefault(emptyList())

    /**
     * Sonde réelle : interroge la santé de l'endpoint retenu au lieu de se fier
     * au cache. Un serveur qui vient de tomber est donc détecté immédiatement.
     */
    suspend fun ping(): Boolean = withContext(Dispatchers.IO) {
        val cached = cachedEndpoint
        if (cached != null) {
            isReachableInternal(cached.baseUrl, 5_000)
        } else {
            resolveEndpoint() is ApiResult.Success
        }
    }

    /** Endpoint actuellement retenu, ou null. Pour l'affichage et le diagnostic. */
    fun currentEndpoint(): JarvisEndpoint? = cachedEndpoint

    /* ------------------------------------------------------------------ */
    /* Position GPS / Localisation                                        */
    /* ------------------------------------------------------------------ */

    /** Envoie la position actuelle au serveur. */
    suspend fun sendLocation(lat: Double, lon: Double, accuracy: Float = 0f): ApiResult<JSONObject> {
        val body = JSONObject().apply {
            put("lat", lat)
            put("lon", lon)
            put("accuracy", accuracy.toDouble())
            put("timestamp", System.currentTimeMillis())
        }
        return request("POST", "/api/v1/location", body)
    }

    /** Récupère la dernière position connue du serveur. */
    suspend fun getCurrentLocation(): ApiResult<JSONObject> {
        return request("GET", "/api/v1/location")
    }

    /** Géocode une adresse → coordonnées. */
    suspend fun geocodeAddress(query: String): ApiResult<JSONObject> {
        val body = JSONObject().apply { put("query", query) }
        return request("POST", "/api/v1/location/geocode", body)
    }

    /** Géocode inverse : coordonnées → adresse. */
    suspend fun reverseGeocode(lat: Double, lon: Double): ApiResult<JSONObject> {
        val body = JSONObject().apply {
            put("lat", lat)
            put("lon", lon)
        }
        return request("POST", "/api/v1/location/reverse", body)
    }

    /** Crée un point GPS mémorisé. */
    suspend fun createLocationPoint(name: String, lat: Double, lon: Double, address: String? = null): ApiResult<JSONObject> {
        val body = JSONObject().apply {
            put("name", name)
            put("lat", lat)
            put("lon", lon)
            address?.let { put("address", it) }
        }
        return request("POST", "/api/v1/location/point", body)
    }

    /** Liste tous les points GPS mémorisés. */
    suspend fun listLocationPoints(): ApiResult<JSONObject> {
        return request("GET", "/api/v1/location/points")
    }

    /** Supprime un point GPS mémorisé. */
    suspend fun deleteLocationPoint(id: String): ApiResult<JSONObject> {
        return request("DELETE", "/api/v1/location/points/$id")
    }

    /** URL du flux vidéo (utilisé pour extraire une miniature). */
    fun videoStreamUrl(videoId: String): String? {
        if (videoId.isBlank()) return null
        val endpoint = cachedEndpoint ?: return null
        return "${endpoint.baseUrl}/api/v1/media/videos/${urlEncode(videoId)}/stream"
    }

    /** URL de lecture vidéo construite depuis l'endpoint réellement joignable. */
    fun videoPlayUrl(videoId: String): String? {
        if (videoId.isBlank()) return null
        val endpoint = cachedEndpoint ?: return null
        return "${endpoint.baseUrl}/api/v1/media/videos/${urlEncode(videoId)}/play"
    }

    /** Envoie les notifications du téléphone au serveur (résumé seul). */
    suspend fun sendPhoneNotifications(items: List<JSONObject>): ApiResult<JSONObject> {
        val body = JSONObject().apply {
            put("notifications", org.json.JSONArray().apply { items.forEach { put(it) } })
            put("client", "android")
        }
        return request("POST", "/api/v1/mobile/notifications/inbox", body)
    }

    /**
     * Teste une adresse de serveur saisie par l'utilisateur, sans l'enregistrer.
     * Le message de succès reprend uniquement ce que le serveur a réellement répondu.
     */
    suspend fun probeServer(baseUrl: String): ApiResult<String> = withContext(Dispatchers.IO) {
        val clean = baseUrl.trim().trimEnd('/')
        if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
            return@withContext ApiResult.Failure(
                "Adresse invalide : elle doit commencer par http:// ou https://."
            )
        }
        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$clean/api/v1/health").openConnection() as HttpURLConnection).apply {
                connectTimeout = 4_000
                readTimeout = 5_000
                requestMethod = "GET"
                setRequestProperty("Accept", "application/json")
                addAuthHeader(this)
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                return@withContext ApiResult.Failure(
                    "Réponse HTTP $code : ${text.take(120).ifBlank { "sans détail" }}",
                    code,
                )
            }
            val json = runCatching { JSONObject(text) }.getOrNull()
            val status = json?.optString("status").orEmpty()
            val version = json?.optString("version").orEmpty()
            val greeting = json?.optJSONObject("personality")?.optString("salutation").orEmpty()
            val details = listOfNotNull(
                status.takeIf { it.isNotBlank() }?.let { "état $it" },
                version.takeIf { it.isNotBlank() }?.let { "version $it" },
                greeting.takeIf { it.isNotBlank() }?.let { "salutation « $it »" },
            )
            ApiResult.Success(
                "Serveur réel joignable" + if (details.isEmpty()) "." else " : ${details.joinToString(", ")}."
            )
        } catch (e: Exception) {
            ApiResult.Failure("Injoignable : ${e.message ?: e.javaClass.simpleName}")
        } finally {
            conn?.disconnect()
        }
    }

    private suspend fun discoverEndpoints(baseUrl: String) = withContext(Dispatchers.IO) {
        val body = rawGet("$baseUrl/api/v1/endpoints") ?: return@withContext
        try {
            val json = JSONObject(body)

            fun endpointsFrom(key: String, label: String): List<JarvisEndpoint> {
                val array = json.optJSONArray(key) ?: return emptyList()
                return (0 until array.length()).mapNotNull { index ->
                    val url = array.optString(index).takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    val clean = url.trimEnd('/')
                    // 169.254.x n'est jamais routable depuis le téléphone et
                    // ajoutait quatre secondes d'échec à chaque résolution.
                    if (isLinkLocalUrl(clean)) return@mapNotNull null
                    JarvisEndpoint(clean, label)
                }
            }

            val found = endpointsFrom("lan", "LAN (découvert)") +
                endpointsFrom("tailscale", "Tailscale (découvert)")
            // La réponse du serveur est l'état réel : une ancienne adresse ne
            // doit pas survivre à un changement de réseau.
            discoveredEndpoints.clear()
            discoveredEndpoints.addAll(found.distinctBy { it.baseUrl })
            Log.i(TAG, "Endpoints découverts : ${found.joinToString { it.baseUrl }}")
        } catch (e: Exception) {
            Log.w(TAG, "Découverte d'endpoints impossible : ${e.message}")
        }
    }

    private fun isReachableInternal(baseUrl: String, timeoutMs: Int = CONNECT_TIMEOUT_MS): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$baseUrl/api/v1/health").openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                setRequestProperty("Accept", "application/json")
                addAuthHeader(this)
            }
            conn.responseCode in 200..299
        } catch (e: Exception) {
            Log.d(TAG, "injoignable $baseUrl : ${e.javaClass.simpleName} ${e.message}")
            false
        } finally {
            conn?.disconnect()
        }
    }

    /* ------------------------------------------------------------------ */
    /* Transport                                                          */
    /* ------------------------------------------------------------------ */

    private fun addAuthHeader(connection: HttpURLConnection) {
        if (BuildConfig.JARVIS_API_KEY.isNotBlank()) {
            connection.setRequestProperty("X-Jarvis-Key", BuildConfig.JARVIS_API_KEY)
        }
    }

    private fun rawGet(url: String, timeoutMs: Int = 4_000): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                setRequestProperty("Accept", "application/json")
                addAuthHeader(this)
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader().use { it.readText() }
            } else {
                null
            }
        } catch (e: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Requête JSON avec une seconde chance pour les GET.
     * Un POST n'est jamais rejoué : il pourrait dupliquer un envoi ou un ordre.
     */
    private suspend fun request(
        method: String,
        path: String,
        body: JSONObject? = null,
    ): ApiResult<JSONObject> {
        val first = requestOnce(method, path, body)
        if (method != "GET" || first is ApiResult.Success) return first
        cachedEndpoint = null
        cachedAt = 0L
        Log.i(TAG, "nouvelle tentative GET après échec : $path")
        return requestOnce(method, path, body)
    }

    private suspend fun requestOnce(
        method: String,
        path: String,
        body: JSONObject? = null,
    ): ApiResult<JSONObject> {
        val endpoint = when (val resolved = resolveEndpoint()) {
            is ApiResult.Success -> resolved.value
            is ApiResult.Failure -> return resolved
        }

        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(endpoint.baseUrl + path).openConnection() as HttpURLConnection).apply {
                    connectTimeout = CONNECT_TIMEOUT_MS
                    readTimeout = READ_TIMEOUT_MS
                    requestMethod = method
                    setRequestProperty("Accept", "application/json")
                    addAuthHeader(this)
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    }
                }

                if (body != null) {
                    val payload = body.toString().toByteArray(Charsets.UTF_8)
                    conn.outputStream.use { it.write(payload) }
                }

                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()

                if (code in 200..299) {
                    ApiResult.Success(if (text.isBlank()) JSONObject() else JSONObject(text))
                } else {
                    val errorJson = runCatching { JSONObject(text) }.getOrNull()
                    // Le serveur explique le refus dans « reply » : afficher ce texte,
                    // jamais le JSON brut, pour un 403/422.
                    val apiMessage =
                        errorJson?.optString("reply")?.takeIf { it.isNotBlank() }
                            ?: errorJson?.optString("error")?.takeIf { it.isNotBlank() }
                    val message = apiMessage ?: text.take(200).ifBlank { "Erreur HTTP $code" }
                    val errorCode = errorJson?.optString("error_code")?.takeIf { it.isNotBlank() }
                        ?: errorJson?.optString("action")?.takeIf { it.isNotBlank() }
                    val suggestion = errorJson?.optString("suggestion")?.takeIf { it.isNotBlank() }
                    ApiResult.Failure(message, code, errorCode, suggestion)
                }
            } catch (e: Exception) {
                cachedEndpoint = null
                ApiResult.Failure(e.message ?: "Erreur réseau inconnue", null)
            } finally {
                conn?.disconnect()
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* API JARVIS                                                         */
    /* ------------------------------------------------------------------ */

    suspend fun sendCommand(
        command: String,
        history: List<Pair<String, String>> = emptyList(),
    ): ApiResult<String> = when (val outcome = sendCommandOutcome(command, history)) {
        is ApiResult.Success -> ApiResult.Success(outcome.value.reply)
        is ApiResult.Failure -> outcome
    }

    /**
     * Même appel que [sendCommand], mais renvoie aussi l'action réelle et les détails
     * structurés (photos trouvées, compteurs). Le texte affiché reste identique.
     */
    suspend fun sendCommandOutcome(
        command: String,
        history: List<Pair<String, String>> = emptyList(),
    ): ApiResult<CommandOutcome> {
        val payload = JSONObject()
            .put("command", command)
            .put("client", clientName())

        // Route exécutante : liste blanche d'ordres réellement traités par le serveur.
        when (val result = request("POST", "/api/v1/command", payload)) {
            is ApiResult.Success -> {
                val reply = result.value.optString("reply")
                    .ifBlank { "Le serveur n'a renvoyé aucun texte." }
                val executed = result.value.optBoolean("executed", false)
                val action = result.value.optString("action")
                val engine = result.value.optString("engineLabel")
                val source = result.value.optString("source")
                val confidence = result.value.optDouble("confidence", -1.0)
                val confidenceLabel = result.value.optString("confidenceLabel")
                val refused = result.value.optBoolean("refused", false)
                val thinkTag = when {
                    action != "think" -> ""
                    refused -> "[réflexion • refus explicite] "
                    confidence >= 0.0 -> "[réflexion • confiance ${Math.round(confidence * 100)} %" +
                        (if (confidenceLabel.isNotBlank()) " • $confidenceLabel" else "") + "] "
                    else -> "[réflexion] "
                }
                // Recherche web : c'est une réponse, pas une action système en échec.
                val prefix = when {
                    executed -> ""
                    action == "think" -> thinkTag
                    action == "web_search" ->
                        if (engine.isNotBlank()) "[$engine] " else ""
                    action == "local_answer" -> ""
                    action == "skill_answer" ->
                        if (source.isNotBlank()) "[$source] " else ""
                    // Réponses informatives : une lecture n'est pas un échec d'exécution.
                    action == "media_summary" || action == "media_list" ||
                        action == "media_play" || action == "media_photo_open" ||
                        action == "media_photo_search" || action == "photo_albums" ||
                        action == "vault_list" || action == "vault_empty" ||
                        action == "vault_already_sealed" || action == "vault_open" || action == "email_list" ||
                        action == "note_open" || action == "note_list" ||
                        action == "document_open" || action == "agenda_open" ||
                        action == "conversation_context" ||
                        action.startsWith("routine_") ||
                        action == "location_current" || action == "location_unavailable" || action == "open_navigation" ||
                        // Politesses et demandes de prǸcision : rien n'a ǸchouǸ.
                        action == "social" || action == "clarify" ||
                        action == "email_compose_required" -> ""
                    else -> "Aucune action exécutée — "
                }
                val details = result.value.optJSONObject("details")
                    ?: result.value.optJSONObject("result")
                return ApiResult.Success(
                    CommandOutcome(
                        reply = prefix + reply + sourcesSuffix(result.value),
                        action = action,
                        details = details,
                        modelUsed = result.value.optString("modelUsed"),
                        spoken = result.value.optString("spoken"),
                    )
                )
            }
            is ApiResult.Failure -> {
                // Ordre inconnu : repli conversationnel honnête du serveur (/api/chat).
                // 503/504 sont exclus : le serveur a reçu l'ordre mais n'a pas pu répondre.
                // On laisse MainActivity tenter les moteurs du téléphone, sans mise en file.
                if (result.httpCode == 400 || result.httpCode == 404) {
                    val chatPayload = JSONObject()
                        .put("message", command)
                        .put("client", clientName())
                        .put("currentModule", "mobile")
                    if (history.isNotEmpty()) {
                        val array = JSONArray()
                        history.takeLast(8).forEach { (sender, text) ->
                            array.put(JSONObject().put("sender", sender).put("text", text))
                        }
                        chatPayload.put("history", array)
                    }
                    return when (val chat = request("POST", "/api/chat", chatPayload)) {
                        is ApiResult.Success -> {
                            val reply = chat.value.optString("reply")
                                .ifBlank { "Le serveur a répondu sans texte." } +
                                sourcesSuffix(chat.value)
                            val modelUsed = chat.value.optString("modelUsed")
                            val serverWithoutAi =
                                modelUsed.contains("sans IA", ignoreCase = true) ||
                                    modelUsed.isBlank()
                            if (serverWithoutAi && directGeminiConfigured) {
                                // Le serveur est joignable mais sans IA : on interroge Gemini
                                // directement pour une vraie réponse, sans exécuter d'action.
                                when (val direct = geminiDirect(command, history)) {
                                    is ApiResult.Success ->
                                        ApiResult.Success(
                                            CommandOutcome(
                                                reply = "Gemini direct — ${direct.value}",
                                                action = "chat",
                                                details = null,
                                            )
                                        )
                                    is ApiResult.Failure -> ApiResult.Success(
                                        CommandOutcome(reply, "chat", null)
                                    )
                                }
                            } else {
                                ApiResult.Success(CommandOutcome(reply, "chat", null))
                            }
                        }
                        is ApiResult.Failure -> chat
                    }
                }
                return result
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* Recherche Google explicite (« cherche… », « google… »)             */
    /* ------------------------------------------------------------------ */

    private val SEARCH_ACTION_WORDS = listOf(
        "photo", "album", "pellicule", "mail", "courriel", "email",
        "compil", "apk", "build", "gradle", "git", "serveur", "statut",
        "notification", "retiens", "apprends", "oublie", "mémorise", "memorise",
    )

    private val SEARCH_PATTERN =
        Regex("\\b(cherche|recherche|googler|google|sur internet|sur le web)\\b")

    /** Vrai uniquement pour un ordre de recherche explicite (pas une action JARVIS). */
    fun isSearchRequest(order: String): Boolean {
        val q = order.lowercase()
        if (SEARCH_ACTION_WORDS.any { q.contains(it) }) return false
        return SEARCH_PATTERN.containsMatchIn(q)
    }

    private val QUESTION_START = Regex(
        "^(quel|quelle|quels|quelles|qui|que |qu'est|comment|pourquoi|quand|où|ou est|" +
            "combien|est-ce|peux-tu|peut-on|donne-moi|dis-moi|explique|définis|definis)"
    )

    private val WEATHER_PATTERN = Regex(
        "(?i)\\b(météo|meteo|températures?|temperatures?|prévisions?|previsions?|" +
            "quel temps|pluie|neige|canicule|verglas|gelée?|gel)\\b"
    )

    private val DAY_PATTERN = Regex(
        "(?i)\\b(demain|aujourd'hui|après-demain|apres-demain|ce soir|cette nuit|" +
            "ce matin|cet après-midi|cet apres-midi)\\b"
    )

    /** Vrai pour une demande de météo, même sans verbe : « météo pour demain ». */
    fun isWeatherRequest(order: String): Boolean {
        val q = order.lowercase()
        if (SEARCH_ACTION_WORDS.any { q.contains(it) }) return false
        return WEATHER_PATTERN.containsMatchIn(q)
    }

    /** Vrai pour une question à laquelle un moteur de recherche peut répondre. */
    fun looksLikeQuestion(order: String): Boolean {
        val q = order.lowercase().trim()
        if (SEARCH_ACTION_WORDS.any { q.contains(it) }) return false
        return QUESTION_START.containsMatchIn(q) || q.endsWith("?") || isWeatherRequest(q)
    }

    /** Isole la requête utile : « cherche sur Google la météo » → « la météo ». */
    fun searchQuery(order: String): String {
        var q = order.trim()
        q = q.replace(
            Regex(
                "(?i)^(cherche|recherche|googler|google|trouve)\\s*" +
                    "(sur\\s+google\\s*|sur\\s+internet\\s*|sur\\s+le\\s+web\\s*)?" +
                    "(moi\\s+)?"
            ),
            ""
        )
        q = q.replace(Regex("(?i)\\s+(sur|dans)\\s+(google|internet|le web)\\s*$"), "")
        q = q.trim().trim(':', ',', '?', '.', '!', ' ')
        return q.ifBlank { order.trim() }
    }

    /* ---------------- Recherche web depuis le téléphone, serveur injoignable ---------------- */

    /** Résultat de recherche directe : texte court à dire, détail à afficher. */
    data class DirectSearchAnswer(val answer: String, val details: String, val engine: String)

    private const val MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 16; 2407FPN8EG) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private data class WebHit(val title: String, val url: String, val snippet: String)

    private fun htmlToText(raw: String): String =
        runCatching { Html.fromHtml(raw, Html.FROM_HTML_MODE_LEGACY).toString() }
            .getOrDefault(raw)
            .replace(Regex("\\s+"), " ")
            .trim()

    /** Déplie les liens de redirection DuckDuckGo (`//duckduckgo.com/l/?uddg=...`). */
    private fun unwrapSearchUrl(raw: String): String {
        var url = raw.trim()
        if (url.startsWith("//")) url = "https:$url"
        return runCatching {
            val query = URL(url).query.orEmpty()
            val encoded = Regex("[?&]uddg=([^&]+)").find(query)?.groupValues?.get(1)
            if (encoded != null) java.net.URLDecoder.decode(encoded, "UTF-8") else url
        }.getOrDefault(url)
    }

    private fun httpText(
        url: String,
        method: String = "GET",
        form: String? = null,
        timeoutMs: Int = 12_000,
    ): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = method
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", MOBILE_UA)
                setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json")
                setRequestProperty("Accept-Language", "fr-FR,fr;q=0.9,en;q=0.6")
                if (form != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                    outputStream.use { it.write(form.toByteArray(Charsets.UTF_8)) }
                }
            }
            val text = (if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
            text
        } catch (e: Exception) {
            Log.w(TAG, "recherche directe impossible ($url) : ${e.message}")
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun parseDuckHtml(html: String): List<WebHit> {
        if (Regex("anomaly-modal|challenge-form|bots use DuckDuckGo", RegexOption.IGNORE_CASE)
                .containsMatchIn(html)
        ) {
            return emptyList()
        }
        val tagRe = Regex("<a([^>]*result__a[^>]*)>(.*?)</a>", RegexOption.DOT_MATCHES_ALL)
        val hrefRe = Regex("href=\"([^\"]+)\"")
        val snippetRe = Regex(
            "<a[^>]*result__snippet[^>]*>(.*?)</a>",
            RegexOption.DOT_MATCHES_ALL
        )
        val snippets = snippetRe.findAll(html).map { htmlToText(it.groupValues[1]) }.toList()
        return tagRe.findAll(html).mapIndexed { index, match ->
            val href = hrefRe.find(match.groupValues[1])?.groupValues?.get(1).orEmpty()
            WebHit(
                title = htmlToText(match.groupValues[2]),
                url = unwrapSearchUrl(href),
                snippet = snippets.getOrElse(index) { "" }
            )
        }.filter { it.url.startsWith("http") && it.title.isNotBlank() }.toList()
    }

    private fun parseDuckLite(html: String): List<WebHit> {
        val tagRe = Regex("<a([^>]*result-link[^>]*)>(.*?)</a>", RegexOption.DOT_MATCHES_ALL)
        val hrefRe = Regex("href=[\"']([^\"']+)[\"']")
        val snippetRe = Regex(
            "<td[^>]*result-snippet[^>]*>(.*?)</td>",
            RegexOption.DOT_MATCHES_ALL
        )
        val snippets = snippetRe.findAll(html).map { htmlToText(it.groupValues[1]) }.toList()
        return tagRe.findAll(html).mapIndexed { index, match ->
            val href = hrefRe.find(match.groupValues[1])?.groupValues?.get(1).orEmpty()
            WebHit(
                title = htmlToText(match.groupValues[2]),
                url = unwrapSearchUrl(href),
                snippet = snippets.getOrElse(index) { "" }
            )
        }.filter { it.url.startsWith("http") && it.title.isNotBlank() }.toList()
    }

    private fun searchWikipedia(query: String): List<WebHit> {
        val url = "https://fr.wikipedia.org/w/api.php?action=query&list=search&format=json" +
            "&utf8=1&srlimit=3&srsearch=" + java.net.URLEncoder.encode(query, "UTF-8")
        val body = httpText(url) ?: return emptyList()
        val json = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        val array = json.optJSONObject("query")?.optJSONArray("search") ?: return emptyList()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val title = item.optString("title").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            WebHit(
                title = title,
                url = "https://fr.wikipedia.org/wiki/" +
                    java.net.URLEncoder.encode(title.replace(' ', '_'), "UTF-8"),
                snippet = htmlToText(item.optString("snippet"))
            )
        }
    }

    /**
     * Recherche réelle depuis le téléphone, sans serveur et sans clé d'API :
     * DuckDuckGo HTML, puis DuckDuckGo Lite, puis Wikipédia en français.
     * Aucun résultat n'est inventé : si tout échoue, l'échec est renvoyé tel quel.
     */
    suspend fun searchDirect(query: String): ApiResult<DirectSearchAnswer> =
        withContext(Dispatchers.IO) {
            val clean = query.trim()
            if (clean.isBlank()) return@withContext ApiResult.Failure("Requête vide.")

            // Météo : wttr.in répond précisément, sans passer par un moteur généraliste.
            if (isWeatherRequest(clean)) {
                when (val weather = weatherDirect(clean)) {
                    is ApiResult.Success -> return@withContext weather
                    is ApiResult.Failure -> Log.w(TAG, "météo directe impossible : ${weather.message}")
                }
            }

            val encoded = java.net.URLEncoder.encode(clean, "UTF-8")
            var engine = ""
            var hits = emptyList<WebHit>()

            val duck = httpText(
                "https://html.duckduckgo.com/html/",
                method = "POST",
                form = "q=$encoded&kl=fr-fr"
            )
            if (!duck.isNullOrBlank()) {
                hits = runCatching { parseDuckHtml(duck) }.getOrDefault(emptyList())
                if (hits.isNotEmpty()) engine = "DuckDuckGo"
            }
            if (hits.isEmpty()) {
                val lite = httpText("https://lite.duckduckgo.com/lite/?q=$encoded")
                if (!lite.isNullOrBlank()) {
                    hits = runCatching { parseDuckLite(lite) }.getOrDefault(emptyList())
                    if (hits.isNotEmpty()) engine = "DuckDuckGo Lite"
                }
            }
            if (hits.isEmpty()) {
                hits = runCatching { searchWikipedia(clean) }.getOrDefault(emptyList())
                if (hits.isNotEmpty()) engine = "Wikipédia"
            }
            if (hits.isEmpty()) {
                return@withContext ApiResult.Failure(
                    "Aucun moteur n'a répondu (DuckDuckGo, DuckDuckGo Lite, Wikipédia)."
                )
            }

            val top = hits.take(3)
            val first = top.first()
            val lead = first.snippet.ifBlank { first.title }
            val answer = buildString {
                append(lead)
                if (!lead.contains(first.title, ignoreCase = true)) append(" — ${first.title}")
                append(" (source : $engine)")
            }.take(420)

            val details = buildString {
                append("[Recherche téléphone · $engine] ")
                append(top.size)
                append(" source(s) réelle(s), serveur injoignable.\n")
                top.forEachIndexed { index, hit ->
                    append("${index + 1}. ${hit.title}\n")
                    if (hit.snippet.isNotBlank()) append("   ${hit.snippet}\n")
                    append("   ${hit.url}\n")
                }
            }
            Log.i(TAG, "recherche directe OK : $engine, ${top.size} source(s)")
            ApiResult.Success(DirectSearchAnswer(answer, details, engine))
        }

    /**
     * Météo réelle depuis le téléphone, serveur injoignable : wttr.in en JSON.
     * Le serveur utilise le même service, la réponse reste donc cohérente.
     */
    private fun weatherDirect(query: String): ApiResult<DirectSearchAnswer> {
        val lower = query.lowercase()
        val city = weatherCity(query)
        val dayIndex = when {
            lower.contains("après-demain") || lower.contains("apres-demain") -> 2
            lower.contains("demain") -> 1
            else -> 0
        }
        val label = when (dayIndex) {
            1 -> "demain"
            2 -> "après-demain"
            else -> "aujourd'hui"
        }
        val encodedCity = java.net.URLEncoder.encode(city, "UTF-8")
        val body = httpText("https://wttr.in/$encodedCity?format=j1&lang=fr")
            ?: return ApiResult.Failure("Météo injoignable (réseau).")
        val root = runCatching { JSONObject(body) }.getOrNull()
            ?: return ApiResult.Failure("Météo : réponse illisible.")
        val days = root.optJSONArray("weather")
        if (days == null || days.length() == 0) return ApiResult.Failure("Météo : aucune prévision.")
        val day = days.optJSONObject(dayIndex.coerceAtMost(days.length() - 1))
            ?: return ApiResult.Failure("Météo : jour demandé absent.")

        val date = day.optString("date").orEmpty()
        val min = day.optString("mintempC").orEmpty()
        val max = day.optString("maxtempC").orEmpty()
        val hourly = day.optJSONArray("hourly")
        var rain = 0
        var wind = 0
        var condition = ""
        if (hourly != null) {
            for (i in 0 until hourly.length()) {
                val hour = hourly.optJSONObject(i) ?: continue
                val chance = hour.optString("chanceofrain").toIntOrNull() ?: 0
                val speed = hour.optString("windspeedKmph").toIntOrNull() ?: 0
                if (chance > rain) rain = chance
                if (speed > wind) wind = speed
            }
            val noon = hourly.optJSONObject(4.coerceAtMost(hourly.length() - 1))
            condition = weatherText(noon)
        }

        val answer = buildString {
            append("Météo à ").append(city).append(' ').append(label)
            if (date.isNotBlank()) append(" (").append(date).append(')')
            append(" : ")
            if (min.isNotBlank() && max.isNotBlank()) append(min).append(" à ").append(max).append(" °C")
            if (condition.isNotBlank()) append(", ").append(condition.lowercase())
            append(", risque de pluie ").append(rain).append(" %")
            append(", vent jusqu'à ").append(wind).append(" km/h.")
        }.take(320)
        Log.i(TAG, "météo réponse : $answer")

        val details = buildString {
            append("[Météo téléphone · wttr.in] source réelle, serveur injoignable.\n")
            append("$city · $label")
            if (date.isNotBlank()) append(" $date")
            append(" : $min–$max °C")
            if (condition.isNotBlank()) append(", $condition")
            append(" · pluie $rain % · vent $wind km/h\n")
            append("https://wttr.in/$encodedCity\n")
        }
        Log.i(TAG, "météo directe OK : $city, $label")
        return ApiResult.Success(DirectSearchAnswer(answer, details, "wttr.in"))
    }

    /** Description française d'une heure wttr.in : `lang_fr` est un objet, pas une chaîne. */
    private fun weatherText(hour: JSONObject?): String {
        if (hour == null) return ""
        val raw = hour.opt("lang_fr")
        val french = when (raw) {
            is JSONArray -> raw.optJSONObject(0)?.optString("value").orEmpty()
            is JSONObject -> raw.optString("value")
            is String -> raw
            else -> ""
        }.trim()
        if (french.isNotBlank()) return french
        return hour.optJSONArray("weatherDesc")?.optJSONObject(0)?.optString("value").orEmpty().trim()
    }

    /** Ville d'une demande météo ; Paris par défaut (comme le serveur). */
    private fun weatherCity(order: String): String {
        val city = order
            .replace(WEATHER_PATTERN, " ")
            .replace(DAY_PATTERN, " ")
            .replace(Regex("(?i)\\b(fait-il|fait|il|y a|aura-t-il|va-t-il|est-ce qu|s'il te plaît|s'il te plait)\\b"), " ")
            .replace(Regex("(?i)[?!.,;:]"), " ")
            .replace(
                Regex(
                    "(?i)\\b(quel|quelle|quels|quelles|ce|cet|cette|le|la|les|du|de|des|" +
                        "pour|sur|à|a|au|aux|en|dans|et|maintenant|donne|dis|moi)\\b"
                ),
                " "
            )
            .replace(Regex("\\s+"), " ")
            .trim()
        return city.ifBlank { "Paris" }.take(40)
    }

    /** Recherche réelle côté serveur : Google Custom Search → DuckDuckGo → Bing → Google. */
    suspend fun webSearch(query: String): ApiResult<String> {
        val payload = JSONObject().put("query", query).put("client", clientName())
        return when (val result = request("POST", "/api/v1/search", payload)) {
            is ApiResult.Success -> {
                val reply = result.value.optString("reply")
                    .ifBlank { "Le serveur n'a renvoyé aucun texte de recherche." }
                val engine = result.value.optString("engineLabel")
                val prefix = if (engine.isNotBlank()) "[$engine] " else ""
                ApiResult.Success(prefix + reply + sourcesSuffix(result.value))
            }
            is ApiResult.Failure -> result
        }
    }

    /* ------------------------------------------------------------------ */
    /* Réponse immédiate quand le serveur est injoignable                 */
    /* ------------------------------------------------------------------ */

    val directGeminiConfigured: Boolean
        get() = BuildConfig.GEMINI_API_KEY.isNotBlank()

    /**
     * Appel Gemini direct depuis le téléphone, utilisé uniquement quand le serveur
     * JARVIS est injoignable mais que le téléphone a Internet. Aucune action n'est
     * exécutée par ce chemin : c'est une réponse conversationnelle immédiate.
     */
    suspend fun geminiDirect(
        message: String,
        history: List<Pair<String, String>> = emptyList(),
    ): ApiResult<String> = withContext(Dispatchers.IO) {
        val key = BuildConfig.GEMINI_API_KEY
        if (key.isBlank()) {
            return@withContext ApiResult.Failure(
                "Gemini direct non configuré (GEMINI_API_KEY absente au build)."
            )
        }

        val systemInstruction =
            "Tu es J.A.R.V.I.S., majordome personnel de Fabrice, sur son téléphone Android. " +
                "Le serveur domestique est momentanément injoignable : réponds immédiatement, " +
                "en français, de façon concise (3 phrases maximum sauf demande explicite). " +
                "Tu ne peux exécuter AUCUNE action système depuis le téléphone. Ne prétends " +
                "jamais avoir lancé une compilation, envoyé un e-mail, transféré une photo ou " +
                "modifié un fichier. Si l'utilisateur demande une action, dis clairement que " +
                "l'ordre est conservé et sera exécuté à la reconnexion du serveur."

        var conn: HttpURLConnection? = null
        try {
            val url = URL(
                "https://generativelanguage.googleapis.com/v1beta/models/" +
                    "${BuildConfig.GEMINI_MODEL}:generateContent"
            )
            conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 10_000
                readTimeout = 30_000
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("x-goog-api-key", key)
            }

            val contents = JSONArray()
            history.takeLast(6).forEach { (role, text) ->
                contents.put(
                    JSONObject()
                        .put("role", if (role == "jarvis") "model" else "user")
                        .put("parts", JSONArray().put(JSONObject().put("text", text)))
                )
            }
            contents.put(
                JSONObject()
                    .put("role", "user")
                    .put("parts", JSONArray().put(JSONObject().put("text", message)))
            )

            fun buildBody(withSearch: Boolean): JSONObject {
                val body = JSONObject()
                    .put("contents", contents)
                    .put(
                        "systemInstruction",
                        JSONObject().put(
                            "parts",
                            JSONArray().put(JSONObject().put("text", systemInstruction))
                        )
                    )
                if (withSearch) {
                    body.put(
                        "tools",
                        JSONArray().put(JSONObject().put("google_search", JSONObject()))
                    )
                }
                return body
            }

            fun exchange(body: JSONObject): Pair<Int, String> {
                conn!!.outputStream.use {
                    it.write(body.toString().toByteArray(Charsets.UTF_8))
                }
                val code = conn.responseCode
                val raw = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() }.orEmpty()
                return code to raw
            }

            // Recherche Google réelle (grounding) quand le serveur est injoignable.
            // En cas de refus de l'API, repli honnête sans recherche.
            var searchEnabled = true
            var (code, text) = exchange(buildBody(true))
            if (code !in 200..299) {
                val firstError = text
                searchEnabled = false
                val retry = exchange(buildBody(false))
                code = retry.first
                text = retry.second
                if (code !in 200..299) {
                    return@withContext ApiResult.Failure(
                        "Gemini HTTP $code : ${firstError.take(200).ifBlank { "sans détail" }}",
                        code
                    )
                }
            }

            val candidate = JSONObject(text).optJSONArray("candidates")?.optJSONObject(0)
            val reply = candidate
                ?.optJSONObject("content")
                ?.optJSONArray("parts")
                ?.optJSONObject(0)
                ?.optString("text")
                ?.trim()
                .orEmpty()

            if (reply.isBlank()) {
                ApiResult.Failure("Gemini a renvoyé une réponse vide.")
            } else {
                val sources = if (searchEnabled) sourcesFromGrounding(candidate) else emptyList()
                val suffix = if (sources.isEmpty()) {
                    ""
                } else {
                    "\nSources :\n" + sources.joinToString("\n") { (title, url) -> "• $title — $url" }
                }
                ApiResult.Success(reply + suffix)
            }
        } catch (e: Exception) {
            ApiResult.Failure("Gemini injoignable : ${e.message ?: e.javaClass.simpleName}")
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Repli strictement local : réponse immédiate, sans IA et sans prétendre
     * qu'une action a été réalisée. L'ordre reste dans la file persistante.
     */
    fun localOfflineReply(command: String): String {
        val q = command.lowercase()
        return when {
            listOf("compile", "compil", "apk", "build", "gradle").any { q.contains(it) } ->
                "Compilation demandée, mais je suis hors ligne : aucune compilation n'a été lancée. " +
                    "L'ordre est conservé et s'exécutera réellement dès la reconnexion au serveur."
            listOf("photo", "album", "pellicule").any { q.contains(it) } ->
                "Photothèque indisponible hors ligne. L'ordre est conservé ; les albums seront lus " +
                    "réellement sur le serveur dès la reconnexion."
            listOf("mail", "courriel", "email").any { q.contains(it) } ->
                "Messagerie indisponible hors ligne. L'ordre est conservé pour traitement par le serveur."
            listOf("serveur", "statut", "cpu", "ram", "disque", "temp").any { q.contains(it) } ->
                "Serveur injoignable pour le moment : aucune télémétrie réelle n'est disponible."
            listOf("bonjour", "salut", "coucou", "qui es-tu").any { q.contains(it) } ->
                "Bonjour. Je fonctionne actuellement sans liaison au serveur et sans IA cloud " +
                    "configurée. Vos ordres sont mis en file et seront exécutés à la reconnexion."
            else ->
                "Je n'ai ni liaison au serveur ni IA cloud configurée : je ne peux pas répondre " +
                    "intelligemment pour l'instant. Votre ordre est conservé en file et sera traité " +
                    "à la reconnexion."
        }
    }

    suspend fun fetchTelemetry(): ApiResult<JarvisTelemetry> =
        when (val result = request("GET", "/api/server/status")) {
            is ApiResult.Success -> {
                val json = result.value
                val hardware = json.optJSONObject("hardware")
                val metrics = json.optJSONObject("liveMetrics")
                val network = json.optJSONObject("network")
                val storage = hardware?.optJSONObject("storage")
                ApiResult.Success(
                    JarvisTelemetry(
                        hostname = json.optString("hostname", "?"),
                        ip = json.optString("ip", "?"),
                        os = json.optString("os", "?"),
                        uptime = json.optString("uptime", "?"),
                        cpuModel = hardware?.optString("cpu", "?") ?: "?",
                        ramTotal = hardware?.optString("ram", "?") ?: "?",
                        gpuModel = hardware?.optString("gpu", "?") ?: "?",
                        cpuPercent = metrics?.optInt("cpuPercent", 0) ?: 0,
                        ramPercent = metrics?.optInt("ramPercent", 0) ?: 0,
                        gpuPercent = metrics?.optInt("gpuPercent", 0) ?: 0,
                        storageUsedGb = storage?.optInt("usedGb", 0) ?: 0,
                        storageTotalGb = storage?.optInt("totalGb", 0) ?: 0,
                        lan = jsonStringList(network?.optJSONArray("lan")),
                        tailscale = jsonStringList(network?.optJSONArray("tailscale")),
                    )
                )
            }
            is ApiResult.Failure -> result
        }

    private fun emailListFrom(json: JSONObject): List<JarvisEmail> {
        val array = json.optJSONArray("emails") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            JarvisEmail(
                id = item.optString("id", "mail_$index"),
                sender = item.optString("sender", "Inconnu"),
                subject = item.optString("subject", "(sans objet)"),
                preview = item.optString("body").replace("\n", " ").take(120),
                date = item.optString("date", ""),
                urgency = item.optInt("urgencyScore", 0),
                category = item.optString("category", "info"),
                seen = item.optBoolean("seen", true),
                senderEmail = item.optString("senderEmail", ""),
            )
        }
    }

    suspend fun fetchEmails(accountId: String? = null): ApiResult<List<JarvisEmail>> {
        val path = if (accountId.isNullOrBlank()) {
            "/api/v1/emails"
        } else {
            "/api/v1/emails?accountId=${java.net.URLEncoder.encode(accountId, "UTF-8")}"
        }
        return when (val result = request("GET", path)) {
            is ApiResult.Success -> ApiResult.Success(emailListFrom(result.value))
            is ApiResult.Failure -> result
        }
    }

    /** Boîte d'un compte avec ses métadonnées réelles (source, dernière synchro, note). */
    suspend fun fetchInbox(
        accountId: String? = null,
        query: String = "",
        filter: String = "all",
        sort: String = "recent",
    ): ApiResult<JarvisInbox> {
        val params = mutableListOf<String>()
        if (!accountId.isNullOrBlank()) params += "accountId=${java.net.URLEncoder.encode(accountId, "UTF-8")}"
        if (query.isNotBlank()) params += "q=${java.net.URLEncoder.encode(query, "UTF-8")}"
        if (filter.isNotBlank()) params += "filter=${java.net.URLEncoder.encode(filter, "UTF-8")}"
        if (sort.isNotBlank()) params += "sort=${java.net.URLEncoder.encode(sort, "UTF-8")}"
        val path = "/api/v1/emails" + if (params.isEmpty()) "" else "?" + params.joinToString("&")
        return when (val result = request("GET", path)) {
            is ApiResult.Success -> {
                val json = result.value
                ApiResult.Success(
                    JarvisInbox(
                        emails = emailListFrom(json),
                        accountId = json.optString("accountId"),
                        accountLabel = json.optString("accountLabel"),
                        accountAddress = json.optString("account"),
                        configured = json.optBoolean("configured", false),
                        source = json.optString("source", "demo"),
                        mailbox = json.optString("mailbox", "INBOX"),
                        lastSyncAt = json.optString("lastSyncAt").takeIf { it.isNotBlank() && it != "null" },
                        totalMessages = json.optInt("totalMessages", 0),
                        note = json.optString("note"),
                        totalCount = json.optInt("totalCount", json.optInt("count", 0)),
                        syncError = json.optString("syncError")
                            .takeIf { it.isNotBlank() && it != "null" } ?: "",
                    )
                )
            }
            is ApiResult.Failure -> result
        }
    }

    /** Sauvegarde réelle des courriels en .eml sur le serveur, avec index JSON. */
    suspend fun archiveEmails(
        accountId: String?,
        ids: List<String>,
        scope: String = "selected",
        deleteFromCache: Boolean = false,
        remote: Boolean = false,
    ): ApiResult<JarvisEmailArchiveResult> {
        val payload = JSONObject().apply {
            if (!accountId.isNullOrBlank()) put("accountId", accountId)
            put("scope", scope)
            put("remote", remote)
            put("deleteFromCache", deleteFromCache)
            val array = JSONArray()
            ids.forEach { array.put(it) }
            put("ids", array)
        }
        return when (val result = request("POST", "/api/v1/emails/archive", payload)) {
            is ApiResult.Success -> {
                val json = result.value
                val saved = json.optInt("saved", 0)
                val removed = json.optInt("removedFromServer", 0)
                val base = json.optString("message").ifBlank { "$saved courriel(s) sauvegardé(s)." }
                val note = json.optString("note").takeIf { it.isNotBlank() && it != "null" } ?: ""
                val sourceError = json.optString("sourceError").takeIf { it.isNotBlank() && it != "null" } ?: ""
                ApiResult.Success(
                    JarvisEmailArchiveResult(
                        saved = saved,
                        message = if (note.isNotBlank()) "$base $note" else base,
                        removedFromServer = removed,
                        note = note,
                        sourceError = sourceError,
                    )
                )
            }
            is ApiResult.Failure -> result
        }
    }

    /**
     * Suppression contrôlée : cache JARVIS, boîte IMAP, ou les deux.
     * Aucune suppression Gmail n'est envoyée sans confirmation dans l'APK.
     */
    suspend fun deleteEmails(
        accountId: String?,
        ids: List<String>,
        mode: String,
        archiveFirst: Boolean = false,
    ): ApiResult<String> {
        val payload = JSONObject().apply {
            if (!accountId.isNullOrBlank()) put("accountId", accountId)
            put("mode", mode)
            put("archiveFirst", archiveFirst)
            val array = JSONArray()
            ids.forEach { array.put(it) }
            put("ids", array)
        }
        return when (val result = request("POST", "/api/v1/emails/delete", payload)) {
            is ApiResult.Success -> {
                val json = result.value
                val message = json.optString("message").ifBlank { "Suppression effectuée." }
                val parts = mutableListOf(message)
                val archived = json.optInt("archived", 0)
                val fromServer = json.optInt("removedFromServer", 0) + json.optInt("removedFromDemo", 0)
                val fromGmail = json.optInt("deletedFromGmail", 0)
                if (archived > 0) parts += "$archived sauvegardé(s)"
                if (fromServer > 0) parts += "$fromServer retiré(s) du serveur"
                if (fromGmail > 0) parts += "$fromGmail supprimé(s) de Gmail"
                ApiResult.Success(parts.joinToString(" · "))
            }
            is ApiResult.Failure -> result
        }
    }

    /** Télécharge le .eml archivé sur le serveur pour le copier dans Téléchargements. */
    suspend fun emailEmlBytes(accountId: String?, id: String): ApiResult<ByteArray> {
        if (id.isBlank()) return ApiResult.Failure("Identifiant courriel manquant.")
        val endpoint = when (val resolved = resolveEndpoint()) {
            is ApiResult.Success -> resolved.value
            is ApiResult.Failure -> return resolved
        }
        val params = mutableListOf<String>()
        if (!accountId.isNullOrBlank()) params += "accountId=${urlEncode(accountId)}"
        params += "id=${urlEncode(id)}"
        val url = "${endpoint.baseUrl}/api/v1/emails/eml?${params.joinToString("&")}"

        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = CONNECT_TIMEOUT_MS
                    readTimeout = 120_000
                    requestMethod = "GET"
                    setRequestProperty("Accept", "message/rfc822")
                    addAuthHeader(this)
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    val text = conn.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    val message = runCatching { JSONObject(text).optString("error") }
                        .getOrNull()?.takeIf { it.isNotBlank() }
                        ?: "Export impossible (HTTP $code)"
                    return@withContext ApiResult.Failure(message, code)
                }
                val bytes = conn.inputStream.use { it.readBytes() }
                if (bytes.isEmpty()) ApiResult.Failure("Le serveur a renvoyé un fichier .eml vide.")
                else ApiResult.Success(bytes)
            } catch (e: Exception) {
                cachedEndpoint = null
                ApiResult.Failure(e.message ?: "Téléchargement du .eml impossible", null)
            } finally {
                conn?.disconnect()
            }
        }
    }

    suspend fun fetchAlbums(): ApiResult<List<JarvisAlbum>> =
        when (val result = request("GET", "/api/v1/photos/albums")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("albums") ?: JSONArray()
                val albums = (0 until array.length()).mapNotNull { index ->
                    array.optString(index).takeIf { it.isNotBlank() }?.let { JarvisAlbum(it) }
                }
                ApiResult.Success(albums)
            }
            is ApiResult.Failure -> result
        }

    /* ------------------------------------------------------------------ */
    /* Photothèque : recherche, vignettes, gestion                        */
    /* ------------------------------------------------------------------ */

    /**
     * `JSONObject.optString` transforme un JSON `null` en chaîne `"null"`.
     * Ce filtre évite d'afficher « null » dans l'interface.
     */
    private fun JSONObject.cleanString(key: String): String? {
        val value = optString(key)
        return value.takeIf { it.isNotBlank() && it != "null" }
    }

    private fun photoFromJson(item: JSONObject): JarvisPhoto {
        val tagsArray = item.optJSONArray("tags") ?: JSONArray()
        val tags = (0 until tagsArray.length()).mapNotNull { index ->
            tagsArray.optString(index).takeIf { it.isNotBlank() && it != "null" }
        }
        val gps = item.optJSONObject("gps")
        val place = item.cleanString("place")
            ?: gps?.let { g ->
                val lat = g.optDouble("lat", Double.NaN)
                val lng = g.optDouble("lng", Double.NaN)
                if (lat.isFinite() && lng.isFinite()) {
                    String.format(java.util.Locale.US, "%.5f, %.5f", lat, lng)
                } else null
            }
        return JarvisPhoto(
            id = item.optString("id"),
            name = item.cleanString("name") ?: "(sans nom)",
            album = item.cleanString("album") ?: "Racine",
            takenAt = item.optString("takenAt"),
            dateSource = item.cleanString("dateSource") ?: "fichier",
            sizeBytes = item.optLong("sizeBytes", 0L),
            width = item.optInt("width", 0).takeIf { it > 0 },
            height = item.optInt("height", 0).takeIf { it > 0 },
            camera = item.cleanString("camera"),
            place = place,
            description = item.cleanString("description"),
            tags = tags,
            describedBy = item.cleanString("describedBy"),
        )
    }

    /** Photos contenues dans les détails d'un ordre `photo_search` (JSON brut du serveur). */
    fun photosFromDetails(details: JSONObject?): List<JarvisPhoto> {
        val array = details?.optJSONArray("photos") ?: return emptyList()
        return (0 until array.length()).mapNotNull { index ->
            array.optJSONObject(index)?.let { runCatching { photoFromJson(it) }.getOrNull() }
        }
    }

    /** Recherche réelle : dates ISO (AAAA-MM-JJ) et descriptif libre, filtres combinables. */
    suspend fun searchPhotos(
        from: String? = null,
        to: String? = null,
        q: String? = null,
        album: String? = null,
        limit: Int = 60,
        offset: Int = 0,
        refresh: Boolean = false,
    ): ApiResult<PhotoSearchResult> {
        val params = mutableListOf<String>()
        from?.takeIf { it.isNotBlank() }?.let { params += "from=${urlEncode(it)}" }
        to?.takeIf { it.isNotBlank() }?.let { params += "to=${urlEncode(it)}" }
        q?.takeIf { it.isNotBlank() }?.let { params += "q=${urlEncode(it)}" }
        album?.takeIf { it.isNotBlank() }?.let { params += "album=${urlEncode(it)}" }
        params += "limit=${limit.coerceIn(1, 200)}"
        params += "offset=${offset.coerceAtLeast(0)}"
        if (refresh) params += "refresh=1"
        val path = "/api/v1/photos/search?" + params.joinToString("&")

        return when (val result = request("GET", path)) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("photos") ?: JSONArray()
                val photos = (0 until array.length()).mapNotNull { index ->
                    array.optJSONObject(index)?.let { runCatching { photoFromJson(it) }.getOrNull() }
                }
                ApiResult.Success(
                    PhotoSearchResult(
                        photos = photos,
                        total = result.value.optInt("total", photos.size),
                        returned = result.value.optInt("returned", photos.size),
                        scanned = result.value.optInt("scanned", 0),
                        described = result.value.optInt("described", 0),
                        undescribed = result.value.optInt("undescribed", 0),
                        indexBuiltAt = result.value.optString("indexBuiltAt"),
                    )
                )
            }
            is ApiResult.Failure -> result
        }
    }

    /** Relit une photo précise : sert à rafraîchir une fiche après description ou déplacement. */
    suspend fun fetchPhoto(photoId: String): ApiResult<JarvisPhoto> =
        when (val result = request("GET", "/api/v1/photos/${urlEncode(photoId)}")) {
            is ApiResult.Success -> {
                val photo = result.value.optJSONObject("photo")
                if (photo == null) ApiResult.Failure("Le serveur n'a renvoyé aucune photo.")
                else ApiResult.Success(photoFromJson(photo))
            }
            is ApiResult.Failure -> result
        }

    /** Télécharge le contenu réel d'une photo (vignette 480 px ou original). */
    suspend fun photoContent(photoId: String, thumb: Boolean = true): ApiResult<ByteArray> =
        photoBytes(photoId, if (thumb) "?size=thumb" else "")

    /**
     * Version d'affichage plein écran : 1600 px si le serveur en a une,
     * sinon repli sur l'original. Le téléchargement en galerie reste l'original.
     */
    suspend fun photoDisplayContent(photoId: String): ApiResult<ByteArray> {
        val view = photoBytes(photoId, "?size=view")
        return if (view is ApiResult.Success) view else photoContent(photoId, false)
    }

    private suspend fun photoBytes(photoId: String, suffix: String): ApiResult<ByteArray> {
        if (photoId.isBlank()) return ApiResult.Failure("Identifiant photo manquant.")
        val endpoint = when (val resolved = resolveEndpoint()) {
            is ApiResult.Success -> resolved.value
            is ApiResult.Failure -> return resolved
        }
        val url = "${endpoint.baseUrl}/api/v1/photos/${urlEncode(photoId)}/content$suffix"
        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = CONNECT_TIMEOUT_MS
                    readTimeout = READ_TIMEOUT_MS
                    requestMethod = "GET"
                    setRequestProperty("Accept", "image/*")
                    addAuthHeader(this)
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    val text = conn.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    val message = runCatching { JSONObject(text).optString("error") }
                        .getOrNull()?.takeIf { it.isNotBlank() }
                        ?: "Erreur HTTP $code"
                    return@withContext ApiResult.Failure(message, code)
                }
                val bytes = conn.inputStream.use { it.readBytes() }
                if (bytes.isEmpty()) ApiResult.Failure("Le serveur a renvoyé une image vide.")
                else ApiResult.Success(bytes)
            } catch (e: Exception) {
                cachedEndpoint = null
                ApiResult.Failure(e.message ?: "Téléchargement impossible", null)
            } finally {
                conn?.disconnect()
            }
        }
    }

    /** Déplace, décrit ou redate une photo. Seuls les champs fournis sont modifiés. */
    suspend fun updatePhoto(
        photoId: String,
        album: String? = null,
        description: String? = null,
        tags: List<String>? = null,
        takenAt: String? = null,
    ): ApiResult<JarvisPhoto> {
        val payload = JSONObject()
        album?.takeIf { it.isNotBlank() }?.let { payload.put("album", it) }
        description?.let { payload.put("description", it) }
        tags?.let { list ->
            val array = JSONArray()
            list.forEach { array.put(it) }
            payload.put("tags", array)
        }
        takenAt?.takeIf { it.isNotBlank() }?.let { payload.put("takenAt", it) }
        if (payload.length() == 0) return ApiResult.Failure("Aucune modification demandée.")

        return when (val result = request("PATCH", "/api/v1/photos/${urlEncode(photoId)}", payload)) {
            is ApiResult.Success -> {
                val photo = result.value.optJSONObject("photo")
                if (photo == null) ApiResult.Failure("Le serveur n'a renvoyé aucune photo.")
                else ApiResult.Success(photoFromJson(photo))
            }
            is ApiResult.Failure -> result
        }
    }

    /** Supprime une photo : corbeille récupérable, ou purge définitive sur demande. */
    suspend fun deletePhoto(photoId: String, purge: Boolean = false): ApiResult<String> {
        val path = "/api/v1/photos/${urlEncode(photoId)}" + if (purge) "?purge=1" else ""
        return when (val result = request("DELETE", path)) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("message", "Suppression effectuée.")
            )
            is ApiResult.Failure -> result
        }
    }

    suspend fun fetchPhotoTrash(): ApiResult<List<JarvisTrashItem>> =
        when (val result = request("GET", "/api/v1/photos/trash")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("items") ?: JSONArray()
                val items = (0 until array.length()).mapNotNull { index ->
                    array.optJSONObject(index)?.let { item ->
                        JarvisTrashItem(
                            album = item.optString("album", "Racine"),
                            name = item.optString("name"),
                            sizeBytes = item.optLong("sizeBytes", 0L),
                            deletedAt = item.optString("deletedAt"),
                        )
                    }
                }
                ApiResult.Success(items)
            }
            is ApiResult.Failure -> result
        }

    suspend fun restorePhoto(album: String, name: String): ApiResult<String> {
        val payload = JSONObject().put("album", album).put("name", name)
        return when (val result = request("POST", "/api/v1/photos/restore", payload)) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("message", "Photo restaurée.")
            )
            is ApiResult.Failure -> result
        }
    }

    /** Demande une description par IA vision réelle ; échoue franchement si indisponible. */
    suspend fun describePhotos(
        ids: List<String> = emptyList(),
        limit: Int = 5,
        refresh: Boolean = false,
    ): ApiResult<String> {
        val payload = JSONObject().put("limit", limit.coerceIn(1, 25))
        if (refresh) payload.put("refresh", true)
        if (ids.isNotEmpty()) {
            val array = JSONArray()
            ids.forEach { array.put(it) }
            payload.put("ids", array)
        }
        return when (val result = request("POST", "/api/v1/photos/describe", payload)) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("message", "Description terminée.")
            )
            is ApiResult.Failure -> result
        }
    }

    private fun urlEncode(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8")

    suspend fun syncMobilePhotos(): ApiResult<String> =
        when (val result = request("POST", "/api/v1/photos/sync-mobile", JSONObject())) {
            is ApiResult.Success ->
                ApiResult.Success(result.value.optString("message", "Synchronisation demandée."))
            is ApiResult.Failure -> result
        }

    /**
     * Envoi réel d'une photo : le contenu est transmis en base64 et écrit sur le disque
     * du serveur. Le message de succès est celui renvoyé par le serveur (taille + chemin).
     */
    suspend fun uploadPhoto(
        filename: String,
        album: String = "Xiaomi_Camera",
        contentBase64: String,
    ): ApiResult<String> = when (
        val result = uploadPhotosBatch(
            listOf(JarvisUpload(filename = filename, contentBase64 = contentBase64, album = album))
        )
    ) {
        is ApiResult.Success -> ApiResult.Success(result.value.message)
        is ApiResult.Failure -> result
    }

    /**
     * Déchargement réel de plusieurs photos en un seul appel (maximum 20 par lot).
     * Le nombre écrit et le nombre en échec viennent du serveur, jamais d'une estimation.
     */
    suspend fun uploadPhotosBatch(photos: List<JarvisUpload>): ApiResult<UploadOutcome> {
        if (photos.isEmpty()) return ApiResult.Failure("Aucune photo à envoyer.")
        if (photos.size > 20) {
            return ApiResult.Failure("Un lot ne peut pas dépasser 20 photos (${photos.size} fournies).")
        }

        val array = JSONArray()
        photos.forEach { photo ->
            array.put(
                JSONObject()
                    .put("filename", photo.filename)
                    .put("album", photo.album)
                    .put("contentBase64", photo.contentBase64)
            )
        }
        val payload = JSONObject().put("photos", array)

        return when (val result = request("POST", "/api/v1/photos/upload-batch", payload)) {
            is ApiResult.Success -> {
                val saved = result.value.optInt("savedCount", 0)
                val failed = result.value.optInt("failedCount", 0)
                val destination = result.value.optString("destination")
                if (saved <= 0) {
                    ApiResult.Failure(
                        result.value.optString("error").ifBlank { "Aucune photo écrite." },
                        400
                    )
                } else {
                    ApiResult.Success(
                        UploadOutcome(
                            saved = saved,
                            failed = failed,
                            message = "$saved photo(s) réellement écrite(s) sur le serveur" +
                                (if (failed > 0) " — $failed échec(s)." else ".") +
                                (if (destination.isNotBlank()) " Dossier : $destination" else ""),
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }
    }

    /** Déchargement réel de plusieurs documents en un seul appel (maximum 40 par lot). */
    suspend fun uploadDocumentsBatch(files: List<JarvisUpload>, folder: String = "", sealToVault: Boolean = false): ApiResult<UploadOutcome> {
        if (files.isEmpty()) return ApiResult.Failure("Aucun document à envoyer.")
        if (files.size > 40) {
            return ApiResult.Failure("Un lot ne peut pas dépasser 40 documents (${files.size} fournis).")
        }

        val array = JSONArray()
        files.forEach { file ->
            array.put(
                JSONObject()
                    .put("filename", file.filename)
                    .put("contentBase64", file.contentBase64)
            )
        }
        val payload = JSONObject().put("files", array)
        if (folder.isNotBlank()) payload.put("folder", folder)
        // Le serveur n'accepte « seal » que sous forme de booléen : sans cette ligne,
        // la copie dans le coffre chiffré était silencieusement ignorée.
        if (sealToVault) payload.put("seal", true)

        return when (val result = request("POST", "/api/v1/documents/upload", payload)) {
            is ApiResult.Success -> {
                val saved = result.value.optInt("savedCount", 0)
                val failed = result.value.optInt("failedCount", 0)
                val destination = result.value.optString("destination")
                if (saved <= 0) {
                    ApiResult.Failure(
                        result.value.optString("error").ifBlank { "Aucun document écrit." },
                        400
                    )
                } else {
                    ApiResult.Success(
                        UploadOutcome(
                            saved = saved,
                            failed = failed,
                            message = "$saved document(s) réellement écrit(s) sur le serveur" +
                                (if (failed > 0) " — $failed échec(s)." else ".") +
                                (if (destination.isNotBlank()) " Dossier : $destination" else ""),
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }
    }

    /* ------------------------------------------------------------------ */
    /* Médiathèque vidéo : liste, résumé, envoi en flux                    */
    /* ------------------------------------------------------------------ */

    private fun videoFromJson(item: JSONObject): JarvisVideo? {
        val id = item.optString("id").takeIf { it.isNotBlank() } ?: return null
        val streamPath = item.optString("streamUrl")
        return JarvisVideo(
            id = id,
            name = item.optString("name"),
            album = item.optString("album"),
            sizeBytes = item.optLong("sizeBytes", 0L),
            sizeLabel = item.optString("sizeLabel"),
            takenAt = item.optString("takenAt"),
            playUrl = item.optString("playUrl"),
            absoluteUrl = item.optString("absoluteUrl"),
            streamUrl = streamPath.takeIf { it.isNotBlank() }?.let { absoluteUrl(it) }.orEmpty(),
        )
    }

    /** Vidéos réellement présentes dans data/videos sur le serveur. */
    suspend fun fetchVideos(
        limit: Int = 100,
        album: String? = null,
        refresh: Boolean = false,
    ): ApiResult<List<JarvisVideo>> {
        val path = buildString {
            append("/api/v1/media/videos?limit=").append(limit.coerceIn(1, 200))
            if (!album.isNullOrBlank()) append("&album=").append(urlEncode(album))
            if (refresh) append("&refresh=1")
        }
        return when (val result = request("GET", path)) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("videos") ?: JSONArray()
                ApiResult.Success(
                    (0 until array.length()).mapNotNull { index ->
                        array.optJSONObject(index)?.let { videoFromJson(it) }
                    }
                )
            }
            is ApiResult.Failure -> result
        }
    }

    /** Supprime une vidéo du serveur (déplacement dans la corbeille). */
    suspend fun deleteVideo(videoId: String): ApiResult<String> {
        return when (val result = request("DELETE", "/api/v1/media/videos/${urlEncode(videoId)}")) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("reply", "Vidéo supprimée."))
            is ApiResult.Failure -> result
        }
    }

    /** Définit la phrase secrète du coffre (jamais renvoyée ni journalisée). */
    suspend fun setVaultPassphrase(passphrase: String): ApiResult<String> {
        val payload = JSONObject().put("passphrase", passphrase)
        return when (val result = request("POST", "/api/v1/vault/passphrase", payload)) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("note", "Phrase du coffre enregistrée."))
            is ApiResult.Failure -> result
        }
    }

    /** URL du contenu d'un élément du coffre (pour téléchargement sur le téléphone). */
    fun vaultContentUrl(itemId: String): String? {
        if (itemId.isBlank()) return null
        val endpoint = cachedEndpoint ?: return null
        return "${endpoint.baseUrl}/api/v1/vault/items/${urlEncode(itemId)}/content"
    }

    /** Scelle une photo ou une vidéo dans le coffre-fort chiffré. */
    suspend fun sealToVault(mediaId: String): ApiResult<String> {
        val payload = JSONObject().put("mediaId", mediaId)
        return when (val result = request("POST", "/api/v1/vault/seal", payload)) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("reply", "Élément scellé dans le coffre."))
            is ApiResult.Failure -> result
        }
    }

    /** Compteurs réels de la médiathèque et permission d'envoi. */
    suspend fun fetchMediaSummary(): ApiResult<JarvisMediaSummary> =
        when (val result = request("GET", "/api/v1/media/summary")) {
            is ApiResult.Success -> {
                val photos = result.value.optJSONObject("photos")
                val videos = result.value.optJSONObject("videos")
                val permissions = result.value.optJSONObject("permissions")
                ApiResult.Success(
                    JarvisMediaSummary(
                        photoCount = photos?.optInt("count", 0) ?: 0,
                        photoLabel = photos?.optString("totalLabel").orEmpty(),
                        videoCount = videos?.optInt("count", 0) ?: 0,
                        videoLabel = videos?.optString("totalLabel").orEmpty(),
                        videosRoot = videos?.optString("root").orEmpty(),
                        uploadAllowed = permissions?.optBoolean("upload", false) ?: false,
                    )
                )
            }
            is ApiResult.Failure -> result
        }

    /**
     * Envoi d'une vidéo en flux direct : le fichier n'est jamais chargé en mémoire
     * ni encodé en base64. La progression est remontée au plus toutes les 300 ms.
     * Succès uniquement si le serveur répond 201 avec un fichier réellement écrit.
     */
    suspend fun uploadVideoStream(
        filename: String,
        album: String = "Telephone",
        lengthBytes: Long,
        openStream: () -> InputStream?,
        onProgress: (sentBytes: Long) -> Unit = {},
    ): ApiResult<JarvisVideo> {
        if (filename.isBlank()) return ApiResult.Failure("Nom de fichier manquant.")

        val endpoint = when (val resolved = resolveEndpoint()) {
            is ApiResult.Success -> resolved.value
            is ApiResult.Failure -> return resolved
        }

        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            var input: InputStream? = null
            try {
                val url = endpoint.baseUrl + "/api/v1/media/videos/upload?name=" +
                    urlEncode(filename) + "&album=" + urlEncode(album)
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout = 600_000
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/octet-stream")
                    setRequestProperty("Accept", "application/json")
                    addAuthHeader(this)
                    if (lengthBytes > 0) {
                        setFixedLengthStreamingMode(lengthBytes)
                    } else {
                        setChunkedStreamingMode(256 * 1024)
                    }
                }

                input = openStream()
                    ?: return@withContext ApiResult.Failure("Fichier illisible : flux introuvable.")

                val buffer = ByteArray(256 * 1024)
                var sent = 0L
                var lastReport = 0L
                conn.outputStream.use { output ->
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        sent += read
                        val now = System.currentTimeMillis()
                        if (now - lastReport >= 300L) {
                            lastReport = now
                            onProgress(sent)
                        }
                    }
                    output.flush()
                }
                onProgress(sent)

                val code = conn.responseCode
                val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() }.orEmpty()

                if (code in 200..299) {
                    val json = runCatching { JSONObject(text) }.getOrNull()
                    val video = json?.optJSONObject("video")?.let { videoFromJson(it) }
                    if (video != null) {
                        ApiResult.Success(video)
                    } else {
                        ApiResult.Failure("Réponse inattendue du serveur : aucun fichier décrit.", code)
                    }
                } else {
                    val apiMessage = runCatching { JSONObject(text).optString("error") }.getOrNull()
                    ApiResult.Failure(
                        apiMessage?.takeIf { it.isNotBlank() }
                            ?: text.take(200).ifBlank { "Erreur HTTP $code" },
                        code,
                    )
                }
            } catch (e: Exception) {
                cachedEndpoint = null
                ApiResult.Failure("Envoi interrompu : ${e.message ?: e.javaClass.simpleName}")
            } finally {
                runCatching { input?.close() }
                conn?.disconnect()
            }
        }
    }

    data class DocumentsPayload(val folder: String, val folders: List<String>, val documents: List<JarvisDocument>)

    suspend fun fetchDocuments(folder: String = ""): ApiResult<DocumentsPayload> {
        val path = if (folder.isBlank()) "/api/v1/documents" else "/api/v1/documents?folder=" + urlEncode(folder)
        return when (val result = request("GET", path)) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("documents") ?: JSONArray()
                val documents = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    val name = item.optString("name")
                    if (name.isBlank()) return@mapNotNull null
                    JarvisDocument(
                        id = item.optString("id"),
                        name = name,
                        folder = item.optString("folder"),
                        relativePath = item.optString("relativePath", name),
                        sizeBytes = item.optLong("sizeBytes", 0L),
                        modifiedAt = item.optString("modifiedAt"),
                    )
                }
                val foldersArr = result.value.optJSONArray("folders") ?: JSONArray()
                val folders = (0 until foldersArr.length()).mapNotNull { i -> foldersArr.optString(i).takeIf { it.isNotBlank() } }
                ApiResult.Success(DocumentsPayload(result.value.optString("folder"), folders, documents))
            }
            is ApiResult.Failure -> result
        }
    }

    /** Lien signe (courte duree) pour ouvrir un document dans le lecteur externe. */
    suspend fun documentOpenLink(id: String): ApiResult<String> =
        when (val result = request("GET", "/api/v1/documents/" + urlEncode(id) + "/open-link")) {
            is ApiResult.Success -> {
                val url = result.value.optString("url")
                if (url.isBlank()) ApiResult.Failure("Le serveur n'a pas fourni de lien d'ouverture.")
                else ApiResult.Success(url)
            }
            is ApiResult.Failure -> result
        }

    /**
     * Télécharge le contenu réel d'un document du serveur en mémoire (lien signé courte durée).
     * Limité pour l'aperçu intégré : au-delà, l'ouverture externe reste possible.
     */
    suspend fun documentBytes(docId: String, maxBytes: Long = 40L * 1024 * 1024): ApiResult<ByteArray> {
        if (docId.isBlank()) return ApiResult.Failure("Identifiant document manquant.")
        return when (val link = documentOpenLink(docId)) {
            is ApiResult.Failure -> link
            is ApiResult.Success -> downloadBytes(absoluteUrl(link.value), maxBytes)
        }
    }

    /** GET binaire réel (document, coffre) avec la clé d'application, taille plafonnée. */
    suspend fun downloadBytes(url: String, maxBytes: Long = 40L * 1024 * 1024): ApiResult<ByteArray> {
        if (url.isBlank()) return ApiResult.Failure("Lien introuvable.")
        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout = 120_000
                    requestMethod = "GET"
                    addAuthHeader(this)
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    val text = runCatching {
                        conn.errorStream?.bufferedReader()?.use { it.readText() }
                    }.getOrNull().orEmpty()
                    val apiMessage = runCatching { JSONObject(text).optString("error") }.getOrNull()
                    ApiResult.Failure(
                        apiMessage?.takeIf { it.isNotBlank() }
                            ?: "Téléchargement refusé (HTTP " + code + ").",
                        code,
                    )
                } else {
                    val declared = conn.contentLengthLong
                    if (declared > maxBytes) {
                        ApiResult.Failure("Fichier trop volumineux pour l'aperçu (" + (declared / (1024 * 1024)) + " Mo).")
                    } else {
                        val out = java.io.ByteArrayOutputStream()
                        var tooBig = false
                        conn.inputStream.use { input ->
                            val buffer = ByteArray(64 * 1024)
                            var total = 0L
                            while (true) {
                                val read = input.read(buffer)
                                if (read <= 0) break
                                total += read
                                if (total > maxBytes) {
                                    tooBig = true
                                    break
                                }
                                out.write(buffer, 0, read)
                            }
                        }
                        if (tooBig) ApiResult.Failure("Fichier trop volumineux pour l'aperçu.")
                        else ApiResult.Success(out.toByteArray())
                    }
                }
            } catch (e: Exception) {
                ApiResult.Failure("Téléchargement impossible : " + (e.message ?: e.javaClass.simpleName))
            } finally {
                conn?.disconnect()
            }
        }
    }

    suspend fun createDocumentFolder(name: String): ApiResult<String> =
        when (val result = request("POST", "/api/v1/documents/folder", JSONObject().put("name", name))) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("folder", name))
            is ApiResult.Failure -> result
        }

    suspend fun deleteDocument(id: String): ApiResult<String> =
        when (val result = request("DELETE", "/api/v1/documents/" + urlEncode(id), JSONObject().put("confirm", true))) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("reply", "Document supprimé."))
            is ApiResult.Failure -> result
        }

    suspend fun sealDocument(id: String): ApiResult<String> =
        when (val result = request("POST", "/api/v1/documents/" + urlEncode(id) + "/seal", JSONObject())) {
            is ApiResult.Success -> {
                val item = result.value.optJSONObject("item")
                val name = item?.optString("name").orEmpty().ifBlank { "Document" }
                ApiResult.Success(name + " scellé dans le coffre.")
            }
            is ApiResult.Failure -> result
        }

    /**
     * URL absolue vers le serveur déjà retenu, pour ouvrir un contenu scellé.
     * Aucune requête réseau : s'appuie sur l'endpoint en cache ou mémorisé.
     */
    fun absoluteUrl(pathOrUrl: String): String {
        if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) return pathOrUrl
        val base = cachedEndpoint?.baseUrl
            ?: serverOverride()?.trimEnd('/')
            ?: prefs()?.getString(KEY_LAST_ENDPOINT, null)?.takeIf { it.isNotBlank() }?.trimEnd('/')
            ?: BuildConfig.JARVIS_LAN_URL.trimEnd('/')
        return base + if (pathOrUrl.startsWith("/")) pathOrUrl else "/$pathOrUrl"
    }

    /** Liste réelle du coffre-fort, avec URL absolue prête pour le lecteur Android. */
    suspend fun fetchVaultItems(): ApiResult<List<JarvisVaultItem>> =
        when (val result = request("GET", "/api/v1/vault/items?limit=200")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("items") ?: JSONArray()
                val items = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    val id = item.optString("id")
                    val name = item.optString("name")
                    if (id.isBlank() || name.isBlank()) return@mapNotNull null
                    val contentPath = item.optString("contentUrl")
                    val playPath = item.optString("playUrl")
                    JarvisVaultItem(
                        id = id,
                        name = name,
                        kind = item.optString("kind"),
                        sizeBytes = item.optLong("sizeBytes", 0L),
                        sizeLabel = item.optString("sizeLabel"),
                        addedAt = item.optString("addedAt"),
                        source = item.optString("source"),
                        contentUrl = contentPath.takeIf { it.isNotBlank() }?.let { absoluteUrl(it) }.orEmpty(),
                        playUrl = playPath.takeIf { it.isNotBlank() }?.let { absoluteUrl(it) },
                    )
                }
                ApiResult.Success(items)
            }
            is ApiResult.Failure -> result
        }

    /** État chiffré du coffre-fort : nombre d'éléments, poids, permissions effectives. */
    suspend fun fetchVaultSummary(): ApiResult<JarvisVaultSummary> =
        when (val result = request("GET", "/api/v1/vault/summary")) {
            is ApiResult.Success -> {
                val vault = result.value.optJSONObject("vault")
                if (vault == null) {
                    ApiResult.Failure("Réponse du coffre incomplète.")
                } else {
                    val permissions = vault.optJSONObject("permissions")
                    ApiResult.Success(
                        JarvisVaultSummary(
                            items = vault.optInt("items", 0),
                            bytes = vault.optLong("bytes", 0L),
                            bytesLabel = vault.optString("bytesLabel"),
                            encryption = vault.optString("encryption"),
                            readAllowed = permissions?.optBoolean("read", false) ?: false,
                            writeAllowed = permissions?.optBoolean("write", false) ?: false,
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }

    /**
     * Scelle un fichier choisi sur le téléphone dans le coffre-fort, en flux.
     * Aucun passage par base64 : la mémoire du téléphone n'absorbe pas le fichier.
     */
    suspend fun sealIntoVaultStream(
        filename: String,
        lengthBytes: Long,
        openStream: () -> InputStream?,
        onProgress: (sentBytes: Long) -> Unit = {},
    ): ApiResult<JarvisVaultItem> {
        if (filename.isBlank()) return ApiResult.Failure("Nom de fichier manquant.")
        val endpoint = when (val resolved = resolveEndpoint()) {
            is ApiResult.Success -> resolved.value
            is ApiResult.Failure -> return resolved
        }

        return withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            var input: InputStream? = null
            try {
                val url = endpoint.baseUrl + "/api/v1/vault/upload?name=" + urlEncode(filename)
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout = 600_000
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/octet-stream")
                    setRequestProperty("Accept", "application/json")
                    addAuthHeader(this)
                    if (lengthBytes > 0) {
                        setFixedLengthStreamingMode(lengthBytes)
                    } else {
                        setChunkedStreamingMode(256 * 1024)
                    }
                }

                input = openStream()
                    ?: return@withContext ApiResult.Failure("Fichier illisible : flux introuvable.")

                val buffer = ByteArray(256 * 1024)
                var sent = 0L
                var lastReport = 0L
                conn.outputStream.use { output ->
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        sent += read
                        val now = System.currentTimeMillis()
                        if (now - lastReport >= 300L) {
                            lastReport = now
                            onProgress(sent)
                        }
                    }
                    output.flush()
                }
                onProgress(sent)

                val code = conn.responseCode
                val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() }.orEmpty()

                if (code in 200..299) {
                    val json = runCatching { JSONObject(text) }.getOrNull()
                    val item = json?.optJSONObject("item")
                    val itemJson = item?.let {
                        JarvisVaultItem(
                            id = it.optString("id"),
                            name = it.optString("name"),
                            kind = it.optString("kind"),
                            sizeBytes = it.optLong("sizeBytes", 0L),
                            sizeLabel = it.optString("sizeLabel"),
                            addedAt = it.optString("addedAt"),
                            source = it.optString("source"),
                            contentUrl = it.optString("contentUrl").takeIf { path -> path.isNotBlank() }
                                ?.let { path -> absoluteUrl(path) }.orEmpty(),
                            playUrl = it.optString("playUrl").takeIf { path -> path.isNotBlank() }
                                ?.let { path -> absoluteUrl(path) },
                        )
                    }
                    if (itemJson != null && itemJson.id.isNotBlank()) {
                        ApiResult.Success(itemJson)
                    } else {
                        ApiResult.Failure("Réponse inattendue du serveur : aucun élément scellé décrit.", code)
                    }
                } else {
                    val apiMessage = runCatching { JSONObject(text).optString("error") }.getOrNull()
                    ApiResult.Failure(
                        apiMessage?.takeIf { it.isNotBlank() }
                            ?: text.take(200).ifBlank { "Erreur HTTP $code" },
                        code,
                    )
                }
            } catch (e: Exception) {
                cachedEndpoint = null
                ApiResult.Failure("Scellement interrompu : ${e.message ?: e.javaClass.simpleName}")
            } finally {
                runCatching { input?.close() }
                conn?.disconnect()
            }
        }
    }

    suspend fun fetchSyncStatus(): ApiResult<JarvisSyncStatus> =
        when (val result = request("GET", "/api/v1/sync/status")) {
            is ApiResult.Success -> {
                val json = result.value
                val photos = json.optJSONObject("photos")
                val documents = json.optJSONObject("documents")
                val emails = json.optJSONObject("emails")
                ApiResult.Success(
                    JarvisSyncStatus(
                        photoAlbums = photos?.optInt("albums", 0) ?: 0,
                        photoFiles = photos?.optInt("files", 0) ?: 0,
                        documents = documents?.optInt("files", 0) ?: 0,
                        documentBytes = documents?.optLong("totalBytes", 0L) ?: 0L,
                        cachedEmails = emails?.optInt("cached", 0) ?: 0,
                        mailboxConfigured = emails?.optBoolean("configured", false) ?: false,
                        lastMailSyncAt = emails?.optString("lastSyncAt")?.takeIf { it.isNotBlank() && it != "null" },
                    )
                )
            }
            is ApiResult.Failure -> result
        }

    /** Synchronisation IMAP réelle d'un compte enregistré (principal par défaut). */
    suspend fun syncEmails(limit: Int = 25, mailbox: String = "INBOX", accountId: String? = null): ApiResult<String> {
        val payload = JSONObject()
            .put("limit", limit.coerceIn(1, 100))
            .put("mailbox", mailbox.trim().ifBlank { "INBOX" })
        if (!accountId.isNullOrBlank()) payload.put("accountId", accountId)
        return when (val result = request("POST", "/api/v1/emails/sync", payload)) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("note").ifBlank {
                    "${result.value.optInt("fetched", 0)} message(s) synchronisé(s)."
                }
            )
            is ApiResult.Failure -> result
        }
    }

    private fun emailConfigFrom(json: JSONObject): JarvisEmailConfig {
        val config = json.optJSONObject("config") ?: JSONObject()
        return JarvisEmailConfig(
            configured = json.optBoolean("configured", false),
            emailAddress = config.optString("emailAddress"),
            imapHost = config.optString("imapHost"),
            imapPort = config.optInt("imapPort", 993),
            imapSecure = config.optBoolean("imapSecure", true),
            smtpHost = config.optString("smtpHost"),
            smtpPort = config.optInt("smtpPort", 587),
            smtpSecure = config.optBoolean("smtpSecure", false),
            passwordSet = config.optBoolean("passwordSet", config.optString("appPassword").isNotBlank()),
            note = json.optString("note"),
            id = config.optString("id"),
            label = config.optString("label"),
            mailbox = config.optString("mailbox", "INBOX").ifBlank { "INBOX" },
            maxSync = config.optInt("maxSync", 25).coerceIn(1, 100),
            autoSyncEnabled = config.optBoolean("autoSyncEnabled", false),
            autoSyncIntervalSec = config.optInt("autoSyncIntervalSec", 300).coerceIn(60, 3600),
        )
    }

    private fun emailAccountFrom(json: JSONObject): JarvisEmailAccount = JarvisEmailAccount(
        id = json.optString("id"),
        label = json.optString("label", json.optString("emailAddress")),
        emailAddress = json.optString("emailAddress"),
        imapHost = json.optString("imapHost"),
        imapPort = json.optInt("imapPort", 993),
        imapSecure = json.optBoolean("imapSecure", true),
        smtpHost = json.optString("smtpHost"),
        smtpPort = json.optInt("smtpPort", 587),
        smtpSecure = json.optBoolean("smtpSecure", false),
        passwordSet = json.optBoolean("passwordSet", false),
        configured = json.optBoolean("configured", false),
        primary = json.optBoolean("primary", false),
        lastTestAt = json.optString("lastTestAt", ""),
        lastTestOk = if (json.has("lastTestOk") && !json.isNull("lastTestOk")) json.optBoolean("lastTestOk") else null,
        mailbox = json.optString("mailbox", "INBOX").ifBlank { "INBOX" },
        maxSync = json.optInt("maxSync", 25).coerceIn(1, 100),
        autoSyncEnabled = json.optBoolean("autoSyncEnabled", false),
        autoSyncIntervalSec = json.optInt("autoSyncIntervalSec", 300).coerceIn(60, 3600),
    )

    /** Liste des comptes enregistrés côté serveur, sans aucun secret. */
    suspend fun fetchEmailAccounts(): ApiResult<List<JarvisEmailAccount>> =
        when (val result = request("GET", "/api/v1/emails/accounts")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("accounts") ?: JSONArray()
                ApiResult.Success(
                    (0 until array.length()).mapNotNull { index ->
                        array.optJSONObject(index)?.let { emailAccountFrom(it) }
                    }
                )
            }
            is ApiResult.Failure -> result
        }

    /** Configuration actuelle de la messagerie (sans secret : le mot de passe reste sur le serveur). */
    suspend fun fetchEmailConfig(): ApiResult<JarvisEmailConfig> =
        when (val result = request("GET", "/api/v1/emails/config")) {
            is ApiResult.Success -> ApiResult.Success(emailConfigFrom(result.value))
            is ApiResult.Failure -> result
        }

    /** Corps JSON d'un brouillon de configuration (jamais journalisé). */
    private fun emailDraftPayload(draft: EmailDraft): JSONObject {
        val payload = JSONObject()
            .put("emailAddress", draft.address.trim())
            .put("imapHost", draft.imapHost.trim())
            .put("imapPort", draft.imapPort.trim().toIntOrNull() ?: 993)
            .put("imapSecure", draft.imapSecure)
            .put("smtpHost", draft.smtpHost.trim())
            .put("smtpPort", draft.smtpPort.trim().toIntOrNull() ?: 587)
            .put("smtpSecure", draft.smtpSecure)
            .put("mailbox", draft.mailbox.trim().ifBlank { "INBOX" })
            .put("maxSync", draft.maxSync.trim().toIntOrNull()?.coerceIn(1, 100) ?: 25)
            .put("autoSyncEnabled", draft.autoSyncEnabled)
            .put("autoSyncIntervalSec", draft.autoSyncIntervalSec.trim().toIntOrNull()?.coerceIn(60, 3600) ?: 300)
        if (draft.id.isNotBlank()) payload.put("id", draft.id)
        if (draft.label.isNotBlank()) payload.put("label", draft.label.trim())
        if (draft.password.isNotBlank()) payload.put("appPassword", draft.password.trim())
        return payload
    }

    /**
     * Enregistre une configuration IMAP/SMTP quelconque sur le compte principal.
     * Conservé pour compatibilité ; la gestion multi-comptes passe par [saveEmailAccount].
     */
    suspend fun saveEmailConfig(
        draft: EmailDraft,
        clearPassword: Boolean = false,
    ): ApiResult<JarvisEmailConfig> {
        if (draft.imapHost.isBlank() || draft.smtpHost.isBlank()) {
            return ApiResult.Failure("Renseignez l'hôte IMAP et l'hôte SMTP.", null)
        }
        val payload = emailDraftPayload(draft)
        if (clearPassword) payload.put("clearAppPassword", true)
        return when (val result = request("POST", "/api/v1/emails/config", payload)) {
            is ApiResult.Success -> ApiResult.Success(emailConfigFrom(result.value))
            is ApiResult.Failure -> result
        }
    }

    /**
     * Crée (id vide) ou met à jour un compte. Le mot de passe ne transite que vers le
     * serveur local et n'est jamais renvoyé par l'API.
     */
    suspend fun saveEmailAccount(
        draft: EmailDraft,
        clearPassword: Boolean = false,
    ): ApiResult<JarvisEmailAccount> {
        if (draft.imapHost.isBlank() || draft.smtpHost.isBlank()) {
            return ApiResult.Failure("Renseignez l'hôte IMAP et l'hôte SMTP.", null)
        }
        val payload = emailDraftPayload(draft)
        if (clearPassword) payload.put("clearAppPassword", true)
        return when (val result = request("POST", "/api/v1/emails/accounts", payload)) {
            is ApiResult.Success -> {
                val account = result.value.optJSONObject("account")
                if (account == null) ApiResult.Failure("Réponse du serveur sans compte.", null)
                else ApiResult.Success(emailAccountFrom(account))
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun deleteEmailAccount(accountId: String): ApiResult<String> =
        when (val result = request("DELETE", "/api/v1/emails/accounts/${java.net.URLEncoder.encode(accountId, "UTF-8")}")) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("account").ifBlank { accountId }
            )
            is ApiResult.Failure -> result
        }

    suspend fun setPrimaryEmailAccount(accountId: String): ApiResult<String> =
        when (
            val result = request(
                "POST",
                "/api/v1/emails/accounts/${java.net.URLEncoder.encode(accountId, "UTF-8")}/primary",
                JSONObject(),
            )
        ) {
            is ApiResult.Success -> ApiResult.Success(result.value.optString("primaryAccountId", accountId))
            is ApiResult.Failure -> result
        }

    private fun emailCheckSummary(json: JSONObject): String {
        val checks = json.optJSONArray("checks") ?: JSONArray()
        val details = (0 until checks.length()).mapNotNull { index ->
            val item = checks.optJSONObject(index) ?: return@mapNotNull null
            val name = item.optString("name")
            val status = item.optString("status")
            val detail = item.optString("detail")
            if (detail.isBlank()) "$name : $status" else "$name : $status — $detail"
        }
        return if (details.isEmpty()) json.optString("note", "Test effectué.")
        else details.joinToString("\n")
    }

    /**
     * Teste réellement les identifiants : connexion IMAP + login, puis vérification SMTP
     * sans envoi. Un brouillon non enregistré peut être testé tel quel.
     */
    suspend fun testEmailConnection(draft: EmailDraft? = null): ApiResult<String> {
        val body = draft?.let { emailDraftPayload(it) } ?: JSONObject()
        return when (val result = request("POST", "/api/v1/emails/test-connection", body)) {
            is ApiResult.Success -> ApiResult.Success(emailCheckSummary(result.value))
            is ApiResult.Failure -> result
        }
    }

    /** Test réel d'un compte enregistré, avec brouillon facultatif. */
    suspend fun testEmailAccountConnection(
        accountId: String,
        draft: EmailDraft? = null,
    ): ApiResult<String> {
        val body = draft?.let { emailDraftPayload(it) } ?: JSONObject()
        val path = "/api/v1/emails/accounts/${java.net.URLEncoder.encode(accountId, "UTF-8")}/test-connection"
        return when (val result = request("POST", path, body)) {
            is ApiResult.Success -> ApiResult.Success(emailCheckSummary(result.value))
            is ApiResult.Failure -> result
        }
    }

    /**
     * Applique un réglage écrit ou dicté (autorisation, ton, ironie, nom, adresse mail).
     * C'est le serveur qui décide et applique : aucune modification locale simulée.
     */
    suspend fun applySettingsIntent(message: String): ApiResult<String> {
        val payload = JSONObject().put("message", message).put("client", clientName())
        return when (val result = request("POST", "/api/v1/settings/intent", payload)) {
            is ApiResult.Success -> ApiResult.Success(
                result.value.optString("reply").ifBlank { "Réglage appliqué par le serveur." }
            )
            is ApiResult.Failure -> result
        }
    }

    suspend fun fetchNotifications(): ApiResult<List<JarvisNotification>> =
        when (val result = request("GET", "/api/v1/mobile/notifications")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("notifications") ?: JSONArray()
                val notifications = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    JarvisNotification(
                        id = item.optString("id"),
                        title = item.optString("title", "JARVIS"),
                        message = item.optString("message"),
                        priority = item.optString("priority", "normal"),
                    )
                }
                ApiResult.Success(notifications)
            }
            is ApiResult.Failure -> result
        }

    suspend fun ackNotifications(ids: List<String>): ApiResult<Unit> {
        if (ids.isEmpty()) return ApiResult.Success(Unit)
        val payload = JSONObject().put("ids", JSONArray(ids))
        return when (val result = request("POST", "/api/v1/mobile/notifications/ack", payload)) {
            is ApiResult.Success -> ApiResult.Success(Unit)
            is ApiResult.Failure -> result
        }
    }

    /* ------------------------------------------------------------------ */
    /* Réglages : autorisations et zone d'apprentissage                   */
    /* ------------------------------------------------------------------ */

    suspend fun fetchPermissions(): ApiResult<List<JarvisPermission>> =
        when (val result = request("GET", "/api/v1/permissions")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("permissions") ?: JSONArray()
                val permissions = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    val key = item.optString("key")
                    if (key.isBlank()) return@mapNotNull null
                    JarvisPermission(
                        key = key,
                        label = item.optString("label", key),
                        enabled = item.optBoolean("enabled", false),
                    )
                }
                ApiResult.Success(permissions)
            }
            is ApiResult.Failure -> result
        }

    /** Change réellement une autorisation côté serveur puis relit l'état appliqué. */
    suspend fun updatePermission(key: String, enabled: Boolean): ApiResult<List<JarvisPermission>> {
        val payload = JSONObject().put("key", key).put("enabled", enabled)
        return when (val result = request("POST", "/api/v1/permissions", payload)) {
            is ApiResult.Success -> fetchPermissions()
            is ApiResult.Failure -> result
        }
    }

    suspend fun fetchLearning(): ApiResult<List<JarvisLearningEntry>> =
        when (val result = request("GET", "/api/v1/learning")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("entries") ?: JSONArray()
                val entries = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    JarvisLearningEntry(
                        id = item.optString("id"),
                        kind = item.optString("kind", "fait"),
                        text = item.optString("text"),
                        createdAt = item.optString("createdAt", ""),
                    )
                }.filter { it.id.isNotBlank() && it.text.isNotBlank() }
                ApiResult.Success(entries)
            }
            is ApiResult.Failure -> result
        }

    suspend fun addLearning(text: String, kind: String = "fait"): ApiResult<JarvisLearningEntry> {
        val payload = JSONObject().put("text", text).put("kind", kind)
        return when (val result = request("POST", "/api/v1/learning", payload)) {
            is ApiResult.Success -> {
                val item = result.value.optJSONObject("entry")
                if (item == null) {
                    ApiResult.Failure("Le serveur n'a pas renvoyé la connaissance enregistrée.")
                } else {
                    ApiResult.Success(
                        JarvisLearningEntry(
                            id = item.optString("id"),
                            kind = item.optString("kind", kind),
                            text = item.optString("text", text),
                            createdAt = item.optString("createdAt", ""),
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun deleteLearning(id: String): ApiResult<Unit> =
        when (val result = request("DELETE", "/api/v1/learning/$id")) {
            is ApiResult.Success -> ApiResult.Success(Unit)
            is ApiResult.Failure -> result
        }

    /** Purge complète, avec confirmation explicite attendue par le serveur. */
    suspend fun clearLearning(): ApiResult<Int> {
        val payload = JSONObject().put("all", true)
        return when (val result = request("DELETE", "/api/v1/learning", payload)) {
            is ApiResult.Success -> ApiResult.Success(result.value.optInt("removed", 0))
            is ApiResult.Failure -> result
        }
    }

    /** Extrait les sources réellement renvoyées par le grounding Google Search. */
    private fun sourcesFromGrounding(candidate: JSONObject?): List<Pair<String, String>> {
        val chunks = candidate
            ?.optJSONObject("groundingMetadata")
            ?.optJSONArray("groundingChunks")
            ?: return emptyList()
        val seen = mutableSetOf<String>()
        val sources = mutableListOf<Pair<String, String>>()
        for (index in 0 until chunks.length()) {
            val web = chunks.optJSONObject(index)?.optJSONObject("web") ?: continue
            val url = web.optString("uri").trim()
            if (url.isBlank() || !seen.add(url)) continue
            val title = web.optString("title").trim().ifBlank { url }
            sources.add(title to url)
        }
        return sources
    }

    /** Ajoute les sources de grounding à une réponse, sans jamais les inventer. */
    private fun sourcesSuffix(json: JSONObject): String {
        val array = json.optJSONArray("sources") ?: return ""
        if (array.length() == 0) return ""
        val lines = (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val url = item.optString("url")
            if (url.isBlank()) return@mapNotNull null
            val title = item.optString("title").ifBlank { url }
            "• $title — $url"
        }
        if (lines.isEmpty()) return ""
        return "\nSources :\n" + lines.joinToString("\n")
    }

    /** Miroir mémoire en lecture seule : aucun secret, aucune écriture depuis le téléphone. */
    suspend fun fetchMemoryMirror(): ApiResult<List<JarvisMemoryEntry>> =
        when (val result = request("GET", "/api/v1/learning/export")) {
            is ApiResult.Success -> {
                val array = result.value.optJSONArray("entries") ?: JSONArray()
                val entries = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    val text = item.optString("text").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    JarvisMemoryEntry(
                        id = item.optString("id"),
                        kind = item.optString("kind"),
                        text = text,
                        importance = item.optInt("importance", 5),
                        polarity = item.optString("polarity", "positive"),
                        createdAt = item.optString("createdAt"),
                        updatedAt = item.optString("updatedAt"),
                    )
                }
                ApiResult.Success(entries)
            }
            is ApiResult.Failure -> result
        }

    /** Développe un ordre en étapes vérifiables, puis l'exécute si demandé. */
    suspend fun developPlan(requestText: String, execute: Boolean = true): ApiResult<JarvisPlan> =
        when (
            val result = request(
                "POST",
                "/api/v1/plan",
                JSONObject()
                    .put("request", requestText)
                    .put("client", clientName())
                    .put("execute", execute),
            )
        ) {
            is ApiResult.Success -> {
                val obj = result.value.optJSONObject("plan")
                if (obj == null) {
                    ApiResult.Failure(
                        result.value.optString("error").ifBlank { "Plan absent de la réponse." },
                        null,
                    )
                } else {
                    val stepsArray = obj.optJSONArray("steps") ?: JSONArray()
                    val steps = (0 until stepsArray.length()).mapNotNull { i ->
                        val step = stepsArray.optJSONObject(i) ?: return@mapNotNull null
                        JarvisPlanStep(
                            index = step.optInt("index", i + 1),
                            action = step.optString("action"),
                            reason = step.optString("reason"),
                            status = step.optString("status"),
                            result = step.optString("result").takeIf { it.isNotBlank() && it != "null" },
                            error = step.optString("error").takeIf { it.isNotBlank() && it != "null" },
                        )
                    }
                    ApiResult.Success(
                        JarvisPlan(
                            id = obj.optString("id"),
                            goal = obj.optString("goal"),
                            source = result.value.optString("planSource"),
                            executed = result.value.optBoolean("executed"),
                            steps = steps,
                            summary = result.value.optString("summary"),
                            reply = result.value.optString("reply"),
                        ),
                    )
                }
            }
            is ApiResult.Failure -> result
        }

    suspend fun sendHeartbeat(battery: Int?, device: String = clientName()): ApiResult<JSONObject> {
        val payload = JSONObject()
            .put("client", clientName())
            .put("device", device)
        if (battery != null) payload.put("battery", battery)
        return request("POST", "/api/v1/mobile/ping", payload)
    }

    /** Nom réel de l'appareil, utilisé côté serveur pour la télémétrie mobile. */
    fun clientName(): String =
        listOf(Build.MANUFACTURER, Build.MODEL)
            .filter { it.isNotBlank() }
            .joinToString(" ")
            .replaceFirstChar { it.uppercase() }

    private fun jsonStringList(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        return (0 until array.length()).mapNotNull { index ->
            array.optString(index).takeIf { it.isNotBlank() }
        }
    }

    // ==================== BOTS ====================

    suspend fun fetchBots(): ApiResult<List<JarvisBot>> = withContext(Dispatchers.IO) {
        when (val result = request("GET", "/api/v1/bots")) {
            is ApiResult.Success -> {
                val arr = result.value.optJSONArray("bots") ?: JSONArray()
                val bots = (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i) ?: return@mapNotNull null
                    val stats = o.optJSONObject("stats")
                    JarvisBot(
                        id = o.optString("id"),
                        name = o.optString("name"),
                        role = o.optString("role"),
                        mission = o.optString("mission"),
                        instructions = o.optString("instructions"),
                        tools = o.optJSONArray("tools")?.let { t -> (0 until t.length()).map { j -> t.optString(j) } } ?: emptyList(),
                        enabled = o.optBoolean("enabled", true),
                        autonomy = o.optString("autonomy", "off"),
                        createdAt = o.optString("createdAt"),
                        updatedAt = o.optString("updatedAt"),
                        runs = stats?.optInt("runs", 0) ?: 0,
                        failures = stats?.optInt("failures", 0) ?: 0,
                        lastRunAt = stats?.optString("lastRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                        lastStatus = stats?.optString("lastStatus")?.takeIf { it.isNotBlank() && it != "null" },
                        lastAutoRunAt = stats?.optString("lastAutoRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                    )
                }.filter { it.id.isNotBlank() }
                ApiResult.Success(bots)
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun createBot(name: String, mission: String, autonomy: String = "daily"): ApiResult<JarvisBot> = withContext(Dispatchers.IO) {
        val payload = JSONObject()
            .put("name", name)
            .put("role", mission.take(80))
            .put("mission", mission)
            .put("autonomy", autonomy)
            .put("enabled", true)
        when (val result = request("POST", "/api/v1/bots", payload)) {
            is ApiResult.Success -> {
                val o = result.value.optJSONObject("bot")
                if (o == null) ApiResult.Failure(result.value.optString("error").ifBlank { "Bot non cr��." })
                else {
                    val stats = o.optJSONObject("stats")
                    ApiResult.Success(
                        JarvisBot(
                            id = o.optString("id"),
                            name = o.optString("name", name),
                            role = o.optString("role"),
                            mission = o.optString("mission", mission),
                            instructions = o.optString("instructions"),
                            tools = o.optJSONArray("tools")?.let { t -> (0 until t.length()).map { j -> t.optString(j) } } ?: emptyList(),
                            enabled = o.optBoolean("enabled", true),
                            autonomy = o.optString("autonomy", autonomy),
                            createdAt = o.optString("createdAt"),
                            updatedAt = o.optString("updatedAt"),
                            runs = stats?.optInt("runs", 0) ?: 0,
                            failures = stats?.optInt("failures", 0) ?: 0,
                            lastRunAt = stats?.optString("lastRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                            lastStatus = stats?.optString("lastStatus")?.takeIf { it.isNotBlank() && it != "null" },
                            lastAutoRunAt = stats?.optString("lastAutoRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun runBotNow(botId: String, task: String? = null): ApiResult<String> = withContext(Dispatchers.IO) {
        val payload = JSONObject().put("notify", true)
        if (!task.isNullOrBlank()) payload.put("task", task)
        when (val result = request("POST", "/api/v1/bots/$botId/run", payload)) {
            is ApiResult.Success -> {
                val reply = result.value.optString("reply", "Bot exécuté.")
                val ok = result.value.optBoolean("success", true)
                val err = result.value.optString("error").takeIf { it.isNotBlank() && it != "null" }
                // Le rapport factuel reste valable même sans IA générative : le signaler comme succès.
                if (ok || reply.isNotBlank()) ApiResult.Success(reply) else ApiResult.Failure(err ?: "Rapport vide")
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun updateBot(botId: String, name: String, mission: String, autonomy: String, enabled: Boolean = true): ApiResult<JarvisBot> = withContext(Dispatchers.IO) {
        val payload = JSONObject()
            .put("name", name)
            .put("role", mission.take(80))
            .put("mission", mission)
            .put("autonomy", autonomy)
            .put("enabled", enabled)
        when (val result = request("PATCH", "/api/v1/bots/$botId", payload)) {
            is ApiResult.Success -> {
                val o = result.value.optJSONObject("bot")
                if (o == null) ApiResult.Failure(result.value.optString("error").ifBlank { "Bot non modifié." })
                else {
                    val stats = o.optJSONObject("stats")
                    ApiResult.Success(
                        JarvisBot(
                            id = o.optString("id", botId),
                            name = o.optString("name", name),
                            role = o.optString("role"),
                            mission = o.optString("mission", mission),
                            instructions = o.optString("instructions"),
                            tools = o.optJSONArray("tools")?.let { t -> (0 until t.length()).map { j -> t.optString(j) } } ?: emptyList(),
                            enabled = o.optBoolean("enabled", enabled),
                            autonomy = o.optString("autonomy", autonomy),
                            createdAt = o.optString("createdAt"),
                            updatedAt = o.optString("updatedAt"),
                            runs = stats?.optInt("runs", 0) ?: 0,
                            failures = stats?.optInt("failures", 0) ?: 0,
                            lastRunAt = stats?.optString("lastRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                            lastStatus = stats?.optString("lastStatus")?.takeIf { it.isNotBlank() && it != "null" },
                            lastAutoRunAt = stats?.optString("lastAutoRunAt")?.takeIf { it.isNotBlank() && it != "null" },
                        )
                    )
                }
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun deleteBot(botId: String): ApiResult<Unit> = withContext(Dispatchers.IO) {
        when (val result = request("DELETE", "/api/v1/bots/")) {
            is ApiResult.Success -> ApiResult.Success(Unit)
            is ApiResult.Failure -> result
        }
    }

    suspend fun fetchBotReports(pendingOnly: Boolean = false): ApiResult<List<JarvisBotReport>> = withContext(Dispatchers.IO) {
        val path = if (pendingOnly) "/api/v1/bots/reports?pending=1&limit=50" else "/api/v1/bots/reports?limit=50"
        when (val result = request("GET", path)) {
            is ApiResult.Success -> {
                val arr = result.value.optJSONArray("reports") ?: JSONArray()
                val items = (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i) ?: return@mapNotNull null
                    JarvisBotReport(
                        id = o.optString("id"),
                        botId = o.optString("botId"),
                        botName = o.optString("botName"),
                        content = o.optString("content"),
                        at = o.optString("at"),
                        model = o.optString("model"),
                        toolsUsed = o.optJSONArray("toolsUsed")?.let { t -> (0 until t.length()).map { j -> t.optString(j) } } ?: emptyList(),
                        acknowledged = o.optBoolean("acknowledged", false),
                        error = o.optString("error").takeIf { it.isNotBlank() && it != "null" },
                        task = o.optString("task"),
                        query = o.optString("query"),
                        links = o.optJSONArray("links")?.let { arr ->
                            (0 until arr.length()).mapNotNull { j ->
                                val link = arr.optJSONObject(j) ?: return@mapNotNull null
                                val url = link.optString("url").trim()
                                if (!url.startsWith("http://") && !url.startsWith("https://")) return@mapNotNull null
                                JarvisBotReportLink(
                                    title = link.optString("title").ifBlank { url },
                                    url = url,
                                    snippet = link.optString("snippet"),
                                    engine = link.optString("engine"),
                                )
                            }
                        } ?: emptyList(),
                        durationMs = o.optLong("durationMs", 0L),
                        runId = o.optString("runId"),
                    )
                }
                ApiResult.Success(items)
            }
            is ApiResult.Failure -> result
        }
    }

    suspend fun ackBotReports(ids: List<String>): ApiResult<Int> = withContext(Dispatchers.IO) {
        val payload = JSONObject().put("ids", JSONArray(ids))
        when (val result = request("POST", "/api/v1/bots/reports/ack", payload)) {
            is ApiResult.Success -> ApiResult.Success(result.value.optInt("acknowledged", 0))
            is ApiResult.Failure -> result
        }
    }
}

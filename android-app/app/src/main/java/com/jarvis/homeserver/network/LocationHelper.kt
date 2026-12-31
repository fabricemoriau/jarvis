package com.jarvis.homeserver.network

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.GpsSatellite
import android.location.GpsStatus
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Accès à la position GPS de l'appareil via LocationManager (pas de Google Play Services).
 * Compatible avec tous les appareils Android, y compris Huawei sans GMS.
 *
 * Améliorations précision :
 * - Demande GPS + réseau simultanément, retourne la position la plus précise.
 * - Attend une précision < 10 m avant de retourner (timeout 20 s).
 * - Fallback sur la dernière position connue si aucun fix frais.
 * - Affiche le nombre de satellites verrouillés pour diagnostic.
 */
class LocationHelper(private val context: Context) {

    private val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

    /** Vrai si l'utilisateur a accordé au moins une permission de localisation. */
    fun hasPermission(): Boolean {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
    }

    /** Vrai si le GPS ou la localisation réseau est activé sur l'appareil. */
    fun isLocationEnabled(): Boolean {
        return runCatching {
            locationManager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true ||
                    locationManager?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true
        }.getOrDefault(false)
    }

    /** Vrai si le GPS haute précision est activé. */
    fun isGpsEnabled(): Boolean {
        return runCatching {
            locationManager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true
        }.getOrDefault(false)
    }

    /**
     * Récupère la dernière position connue la plus précise (synchrone, instantané).
     * Combine GPS, réseau et passif, retourne celle avec la meilleure accuracy.
     */
    fun getLastKnownLocation(): Location? {
        if (!hasPermission()) {
            Log.w("LocationHelper", "getLastKnownLocation: pas de permission")
            return null
        }
        val gps = runCatching { locationManager?.getLastKnownLocation(LocationManager.GPS_PROVIDER) }.getOrNull()
        val net = runCatching { locationManager?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull()
        val passive = runCatching { locationManager?.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
        Log.d("LocationHelper", "getLastKnown: gps=${gps?.accuracy}m/${gps?.provider}, net=${net?.accuracy}m/${net?.provider}, passive=${passive?.accuracy}m/${passive?.provider}")
        val candidates = listOfNotNull(gps, net, passive)
        return candidates.minByOrNull { it.accuracy }
    }

    /**
     * Nombre de satellites GPS actuellement verrouillés (pour diagnostic).
     * Retourne -1 si non disponible.
     */
    @Suppress("DEPRECATION")
    fun getSatelliteCount(): Int {
        if (!hasPermission()) return -1
        return runCatching {
            val gpsStatus = locationManager?.getGpsStatus(null) ?: return -1
            var count = 0
            val it = gpsStatus.satellites.iterator()
            while (it.hasNext()) {
                val sat = it.next()
                if (sat.usedInFix()) count++
            }
            count
        }.getOrDefault(-1)
    }

    /**
     * Demande une position fraîche avec timeout maximal.
     * Demande GPS + réseau simultanément, attend une précision < 10 m.
     * Retourne la position la plus précise obtenue, ou la dernière connue.
     */
    suspend fun requestFreshLocation(timeoutMs: Long = 60_000L): Location? =
        suspendCancellableCoroutine { continuation ->
            if (!hasPermission()) {
                Log.w("LocationHelper", "Permission non accordée")
                continuation.resume(null)
                return@suspendCancellableCoroutine
            }
            Log.d("LocationHelper", "requestFreshLocation: gps=${isGpsEnabled()}, locationEnabled=${isLocationEnabled()}")

            val bestLocation = java.util.concurrent.atomic.AtomicReference<Location?>(null)
            val listeners = mutableListOf<LocationListener>()

            fun cleanup() {
                listeners.forEach { l ->
                    runCatching { locationManager?.removeUpdates(l) }
                }
                listeners.clear()
            }

            val updateBest = { loc: Location ->
                val current = bestLocation.get()
                if (current == null || loc.accuracy < current.accuracy) {
                    bestLocation.set(loc)
                }
                // Si précision suffisante, on arrête tout de suite
                if (loc.accuracy < 10f) {
                    cleanup()
                    if (continuation.isActive) continuation.resume(loc)
                }
            }

            val providers = mutableListOf<String>()
            if (locationManager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true) {
                providers += LocationManager.GPS_PROVIDER
            }
            if (locationManager?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true) {
                providers += LocationManager.NETWORK_PROVIDER
            }
            if (providers.isEmpty()) {
                providers += LocationManager.PASSIVE_PROVIDER
            }

            for (provider in providers) {
                val listener = object : LocationListener {
                    override fun onLocationChanged(location: Location) {
                        updateBest(location)
                    }
                    override fun onProviderEnabled(p: String) {}
                    override fun onProviderDisabled(p: String) {}
                    override fun onStatusChanged(p: String?, status: Int, extras: Bundle?) {}
                }
                listeners += listener
                try {
                    locationManager?.requestLocationUpdates(provider, 1_000L, 0f, listener)
                } catch (e: Exception) {
                    Log.w("LocationHelper", "Provider $provider indisponible : ${e.message}")
                }
            }

            // Timeout : retourne la meilleure position disponible
            val timer = android.os.Handler(android.os.Looper.getMainLooper())
            timer.postDelayed({
                if (continuation.isActive) {
                    cleanup()
                    val fresh = bestLocation.get()
                    val fallback = getLastKnownLocation()
                    val passive = runCatching { locationManager?.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
                    Log.d("LocationHelper", "Timeout: fresh=${fresh?.accuracy}m, fallback=${fallback?.accuracy}m, passive=${passive?.accuracy}m, sat=${getSatelliteCount()}")
                    val result = fresh ?: fallback ?: passive
                    continuation.resume(result)
                }
            }, timeoutMs)

            continuation.invokeOnCancellation {
                runCatching { timer.removeCallbacksAndMessages(null) }
                cleanup()
            }
        }

    /** Formate une position en texte lisible avec précision et satellites. */
    fun formatLocation(location: Location): String {
        val sats = getSatelliteCount()
        val satInfo = if (sats >= 0) " ($sats satellites)" else ""
        return String.format(
            java.util.Locale.US,
            "%.5f, %.5f (précision %.0f m%s)",
            location.latitude,
            location.longitude,
            location.accuracy,
            satInfo,
        )
    }

    /** Formate une position en JSON pour l'envoi au serveur. */
    fun locationToJson(location: Location): org.json.JSONObject {
        return org.json.JSONObject().apply {
            put("lat", location.latitude)
            put("lon", location.longitude)
            put("accuracy", location.accuracy.toDouble())
            put("altitude", location.altitude)
            put("speed", location.speed.toDouble())
            put("bearing", location.bearing.toDouble())
            put("timestamp", location.time)
            put("provider", location.provider)
            put("satellites", getSatelliteCount())
        }
    }

    /** Indique si la précision est acceptable (< 20 m). */
    fun isPrecisionGood(location: Location): Boolean {
        return location.accuracy < 20f
    }

    /** Message d'avertissement si la précision est faible. */
    fun precisionWarning(location: Location): String? {
        return if (location.accuracy >= 20f) {
            "Précision faible (${location.accuracy.toInt()} m). Activez le GPS haute précision dans les réglages Android."
        } else null
    }
}

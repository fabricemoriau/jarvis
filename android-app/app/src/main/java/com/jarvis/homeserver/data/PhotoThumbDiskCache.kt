package com.jarvis.homeserver.data

import android.content.Context
import java.io.File
import java.security.MessageDigest

/**
 * Cache disque des vignettes photo (480 px), pour éviter de retélécharger
 * une vignette déjà vue après un redémarrage de l'application.
 *
 * Le nom de fichier combine l'identifiant de la photo et sa taille : une photo
 * remplacée côté serveur ne réutilise donc pas l'ancienne vignette.
 */
object PhotoThumbDiskCache {

    private const val DIR_NAME = "photo_thumbs"
    private const val MAX_BYTES = 200L * 1024 * 1024
    private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000

    fun read(context: Context, photoId: String, sizeBytes: Long): ByteArray? {
        return try {
            val file = fileFor(context, photoId, sizeBytes)
            if (!file.isFile) return null
            if (System.currentTimeMillis() - file.lastModified() > MAX_AGE_MS) {
                file.delete()
                return null
            }
            file.readBytes().takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    fun write(context: Context, photoId: String, sizeBytes: Long, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        try {
            val dir = dir(context)
            val file = fileFor(context, photoId, sizeBytes)
            val temp = File(dir, "${file.name}.tmp")
            temp.writeBytes(bytes)
            if (!temp.renameTo(file)) {
                file.writeBytes(bytes)
                temp.delete()
            }
            prune(dir)
        } catch (_: Exception) {
            // Un cache indisponible ne doit jamais empêcher l'affichage.
        }
    }

    fun remove(context: Context, photoId: String, sizeBytes: Long) {
        try {
            fileFor(context, photoId, sizeBytes).delete()
        } catch (_: Exception) {
            // Ignoré : le cache est un accélérateur, pas une donnée critique.
        }
    }

    private fun dir(context: Context): File {
        val dir = File(context.applicationContext.cacheDir, DIR_NAME)
        if (!dir.isDirectory) dir.mkdirs()
        return dir
    }

    private fun fileFor(context: Context, photoId: String, sizeBytes: Long): File {
        val digest = MessageDigest.getInstance("SHA-1")
            .digest("$photoId:$sizeBytes".toByteArray())
            .joinToString("") { "%02x".format(it) }
        return File(dir(context), "$digest.img")
    }

    /** Purge les fichiers trop vieux, puis les plus anciens si le cache dépasse 200 Mo. */
    private fun prune(dir: File) {
        val files = dir.listFiles()?.filter { it.isFile } ?: return
        val now = System.currentTimeMillis()
        files.filter { now - it.lastModified() > MAX_AGE_MS }.forEach { it.delete() }

        val remaining = dir.listFiles()?.filter { it.isFile } ?: return
        var total = remaining.sumOf { it.length() }
        if (total <= MAX_BYTES) return
        remaining.sortedBy { it.lastModified() }.forEach { file ->
            if (total <= MAX_BYTES) return
            total -= file.length()
            file.delete()
        }
    }
}

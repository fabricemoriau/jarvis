package com.jarvis.homeserver.data

import android.content.Context
import java.io.File
import java.security.MessageDigest

/**
 * Cache disque des vignettes vidéo (320 px), pour éviter de re-extraire une
 * frame à chaque ouverture de l'onglet Vidéos. Clé : identifiant + taille.
 */
object VideoThumbDiskCache {

    private const val DIR_NAME = "video_thumbs"
    private const val MAX_BYTES = 100L * 1024 * 1024
    private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000

    fun read(context: Context, videoId: String, sizeBytes: Long): ByteArray? {
        return try {
            val file = fileFor(context, videoId, sizeBytes)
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

    fun write(context: Context, videoId: String, sizeBytes: Long, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        try {
            val dir = dir(context)
            val file = fileFor(context, videoId, sizeBytes)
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

    private fun dir(context: Context): File {
        val dir = File(context.applicationContext.cacheDir, DIR_NAME)
        if (!dir.isDirectory) dir.mkdirs()
        return dir
    }

    private fun fileFor(context: Context, videoId: String, sizeBytes: Long): File {
        val digest = MessageDigest.getInstance("SHA-1")
            .digest("$videoId:$sizeBytes".toByteArray())
            .joinToString("") { "%02x".format(it) }
        return File(dir(context), "$digest.jpg")
    }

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

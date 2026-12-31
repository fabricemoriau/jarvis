package com.jarvis.homeserver.network

/** Résultat uniforme des appels réseau : jamais de faux succès. */
sealed class ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>()
    data class Failure(
        val message: String,
        val httpCode: Int? = null,
        /** Code d'erreur structuré renvoyé par le serveur (ex: RATE_LIMITED). */
        val errorCode: String? = null,
        /** Consigne actionnable, sans secret. */
        val suggestion: String? = null,
    ) : ApiResult<Nothing>() {

        /** Texte prêt à afficher : suggestion en priorité, puis message brut. */
        fun displayMessage(): String = suggestion?.takeIf { it.isNotBlank() } ?: message

        /** Libellé court pour un journal : CODE — message. */
        fun logLabel(): String =
            if (errorCode.isNullOrBlank()) message else "$errorCode — $message"
    }
}

/** Endpoint JARVIS résolu (LAN, ADB/USB, Tailscale ou saisie manuelle). */
data class JarvisEndpoint(val baseUrl: String, val label: String)

/** Télémétrie réelle renvoyée par GET /api/server/status. */
data class JarvisTelemetry(
    val hostname: String,
    val ip: String,
    val os: String,
    val uptime: String,
    val cpuModel: String,
    val ramTotal: String,
    val gpuModel: String,
    val cpuPercent: Int,
    val ramPercent: Int,
    val gpuPercent: Int,
    val storageUsedGb: Int,
    val storageTotalGb: Int,
    val lan: List<String>,
    val tailscale: List<String>,
)

/** Courriel tel qu'exposé par GET /api/v1/emails. */
data class JarvisEmail(
    val id: String,
    val sender: String,
    val subject: String,
    val preview: String,
    val date: String,
    val urgency: Int,
    val category: String = "info",
    val seen: Boolean = true,
    val senderEmail: String = "",
)

/** Résultat d'une sauvegarde .eml côté serveur. */
data class JarvisEmailArchiveResult(
    val saved: Int,
    val message: String,
    val removedFromServer: Int,
    val note: String = "",
    val sourceError: String = "",
)

/** Album photo exposé par GET /api/v1/photos/albums. */
data class JarvisAlbum(val name: String)

/**
 * Photo réellement indexée par le serveur (GET /api/v1/photos/search).
 * [dateSource] dit d'où vient la date : « exif », « nom » ou « fichier ».
 * [description] reste nulle tant qu'aucune IA vision ou saisie manuelle ne l'a écrite.
 */
data class JarvisPhoto(
    val id: String,
    val name: String,
    val album: String,
    val takenAt: String,
    val dateSource: String,
    val sizeBytes: Long,
    val width: Int?,
    val height: Int?,
    val camera: String?,
    val place: String?,
    val description: String?,
    val tags: List<String>,
    val describedBy: String?,
)

/** Bilan réel d'une recherche photo : aucun total n'est estimé côté téléphone. */
data class PhotoSearchResult(
    val photos: List<JarvisPhoto>,
    val total: Int,
    val returned: Int,
    val scanned: Int,
    val described: Int,
    val undescribed: Int,
    val indexBuiltAt: String,
)

/** Fichier présent dans la corbeille serveur (GET /api/v1/photos/trash). */
data class JarvisTrashItem(
    val album: String,
    val name: String,
    val sizeBytes: Long,
    val deletedAt: String,
)

/**
 * Réponse détaillée d'un ordre : texte à lire, action réelle et détails bruts.
 * Indispensable pour afficher les photos renvoyées par `photo_search`.
 */
data class CommandOutcome(
    val reply: String,
    val action: String,
    val details: org.json.JSONObject?,
    /** Moteur réellement utilisé par le serveur (pour le cache hors-ligne). */
    val modelUsed: String = "",
    /** Version parlable fournie par le serveur (sans markdown, URL ni symboles). */
    val spoken: String = "",
)

/** Notification mise en file par le serveur (GET /api/v1/mobile/notifications). */
data class JarvisNotification(
    val id: String,
    val title: String,
    val message: String,
    val priority: String,
)

/** Autorisation réellement appliquée par le serveur (GET /api/v1/permissions). */
data class JarvisPermission(
    val key: String,
    val label: String,
    val enabled: Boolean,
)

/** Connaissance persistée dans la zone d'apprentissage (GET /api/v1/learning). */
data class JarvisLearningEntry(
    val id: String,
    val kind: String,
    val text: String,
    val createdAt: String,
)

/** Fichier prêt à être déchargé vers le serveur (photo ou document). */
data class JarvisUpload(
    val filename: String,
    val contentBase64: String,
    val album: String = "Xiaomi_Camera",
    val sizeBytes: Long = 0,
)

/** Bilan réel d'un envoi par lot, tel que rapporté par le serveur. */
data class UploadOutcome(
    val saved: Int,
    val failed: Int,
    val message: String,
)

/** Document réellement présent sur le serveur (GET /api/v1/documents). */
data class JarvisDocument(
    val id: String = "",
    val name: String,
    val folder: String = "",
    val relativePath: String = "",
    val sizeBytes: Long,
    val modifiedAt: String,
)

/** Élément réellement scellé dans le coffre-fort (GET /api/v1/vault/items). */
data class JarvisVaultItem(
    val id: String,
    val name: String,
    val kind: String,
    val sizeBytes: Long,
    val sizeLabel: String,
    val addedAt: String,
    val source: String,
    /** URL absolue prête pour le lecteur Android ; vide si le serveur ne l'a pas fournie. */
    val contentUrl: String,
    /** Lecture vidéo HTML5, uniquement pour les vidéos. */
    val playUrl: String?,
)

/** État du coffre-fort (GET /api/v1/vault/summary). */
data class JarvisVaultSummary(
    val items: Int,
    val bytes: Long,
    val bytesLabel: String,
    val encryption: String,
    val readAllowed: Boolean,
    val writeAllowed: Boolean,
)

/** État consolidé téléphone → serveur (GET /api/v1/sync/status). */
data class JarvisSyncStatus(
    val photoAlbums: Int,
    val photoFiles: Int,
    val documents: Int,
    val documentBytes: Long,
    val cachedEmails: Int,
    val mailboxConfigured: Boolean,
    val lastMailSyncAt: String?,
)

/** Configuration de la messagerie côté serveur (le mot de passe n'est jamais renvoyé). */
data class JarvisEmailConfig(
    val configured: Boolean,
    val emailAddress: String,
    val imapHost: String,
    val imapPort: Int,
    val imapSecure: Boolean,
    val smtpHost: String,
    val smtpPort: Int,
    val smtpSecure: Boolean,
    val passwordSet: Boolean,
    val note: String,
    val id: String = "",
    val label: String = "",
    val mailbox: String = "INBOX",
    val maxSync: Int = 25,
    val autoSyncEnabled: Boolean = false,
    val autoSyncIntervalSec: Int = 300,
)

/** Compte IMAP/SMTP enregistré côté serveur (mot de passe jamais renvoyé). */
data class JarvisEmailAccount(
    val id: String,
    val label: String,
    val emailAddress: String,
    val imapHost: String,
    val imapPort: Int,
    val imapSecure: Boolean,
    val smtpHost: String,
    val smtpPort: Int,
    val smtpSecure: Boolean,
    val passwordSet: Boolean,
    val configured: Boolean,
    val primary: Boolean,
    val lastTestAt: String = "",
    val lastTestOk: Boolean? = null,
    val mailbox: String = "INBOX",
    val maxSync: Int = 25,
    val autoSyncEnabled: Boolean = false,
    val autoSyncIntervalSec: Int = 300,
)

/** Boîte d'un compte telle qu'exposée par GET /api/v1/emails?accountId=… */
data class JarvisInbox(
    val emails: List<JarvisEmail>,
    val accountId: String,
    val accountLabel: String,
    val accountAddress: String,
    val configured: Boolean,
    val source: String,
    val mailbox: String,
    val lastSyncAt: String?,
    val totalMessages: Int,
    val note: String,
    val totalCount: Int = 0,
    val syncError: String = "",
)

/**
 * Brouillon de configuration saisi dans l'application : adresse, mot de passe et serveurs.
 * Les ports restent des chaînes pour que la saisie partielle ne soit pas réécrite de force.
 * `id` vide = nouveau compte ; sinon mise à jour du compte identifié.
 */
data class EmailDraft(
    val address: String = "",
    val password: String = "",
    val imapHost: String = "imap.gmail.com",
    val imapPort: String = "993",
    val imapSecure: Boolean = true,
    val smtpHost: String = "smtp.gmail.com",
    val smtpPort: String = "587",
    val smtpSecure: Boolean = false,
    val id: String = "",
    val label: String = "",
    val mailbox: String = "INBOX",
    val maxSync: String = "25",
    val autoSyncEnabled: Boolean = false,
    val autoSyncIntervalSec: String = "300",
) {
    companion object {
        fun from(config: JarvisEmailConfig): EmailDraft = EmailDraft(
            address = config.emailAddress,
            password = "",
            imapHost = config.imapHost,
            imapPort = config.imapPort.toString(),
            imapSecure = config.imapSecure,
            smtpHost = config.smtpHost,
            smtpPort = config.smtpPort.toString(),
            smtpSecure = config.smtpSecure,
            id = config.id,
            label = config.label,
            mailbox = config.mailbox,
            maxSync = config.maxSync.toString(),
            autoSyncEnabled = config.autoSyncEnabled,
            autoSyncIntervalSec = config.autoSyncIntervalSec.toString(),
        )

        fun from(account: JarvisEmailAccount): EmailDraft = EmailDraft(
            address = account.emailAddress,
            password = "",
            imapHost = account.imapHost,
            imapPort = account.imapPort.toString(),
            imapSecure = account.imapSecure,
            smtpHost = account.smtpHost,
            smtpPort = account.smtpPort.toString(),
            smtpSecure = account.smtpSecure,
            id = account.id,
            label = account.label,
            mailbox = account.mailbox,
            maxSync = account.maxSync.toString(),
            autoSyncEnabled = account.autoSyncEnabled,
            autoSyncIntervalSec = account.autoSyncIntervalSec.toString(),
        )
    }
}

/** Vidéo indexée par le serveur (GET /api/v1/media/videos). */
data class JarvisVideo(
    val id: String,
    val name: String,
    val album: String,
    val sizeBytes: Long,
    val sizeLabel: String,
    val takenAt: String,
    val playUrl: String,
    val absoluteUrl: String,
    val streamUrl: String = "",
)

/** État réel de la médiathèque (GET /api/v1/media/summary). */
data class JarvisMediaSummary(
    val photoCount: Int,
    val photoLabel: String,
    val videoCount: Int,
    val videoLabel: String,
    val videosRoot: String,
    val uploadAllowed: Boolean,
)

/** Fait mémoire exporté pour le miroir mobile. Aucun secret, lecture seule. */
data class JarvisMemoryEntry(
    val id: String,
    val kind: String,
    val text: String,
    val importance: Int,
    val polarity: String,
    val createdAt: String,
    val updatedAt: String,
)

/** Une étape d'un ordre développé, avec son statut d'exécution vérifiable. */
data class JarvisPlanStep(
    val index: Int,
    val action: String,
    val reason: String,
    val status: String,
    val result: String?,
    val error: String?,
)

/** Plan multi-étapes renvoyé par POST /api/v1/plan. */
data class JarvisPlan(
    val id: String,
    val goal: String,
    val source: String,
    val executed: Boolean,
    val steps: List<JarvisPlanStep>,
    val summary: String,
    val reply: String,
)
/** Bot interne serveur (GET /api/v1/bots). */
data class JarvisBot(
    val id: String,
    val name: String,
    val role: String,
    val mission: String,
    val instructions: String,
    val tools: List<String>,
    val enabled: Boolean,
    val autonomy: String,
    val createdAt: String,
    val updatedAt: String,
    val runs: Int,
    val failures: Int,
    val lastRunAt: String?,
    val lastStatus: String?,
    val lastAutoRunAt: String?,
)

/** Lien source d'un rapport de bot : page réelle à ouvrir depuis le détail. */
data class JarvisBotReportLink(
    val title: String,
    val url: String,
    val snippet: String = "",
    val engine: String = "",
)

/** Rapport produit par un bot (GET /api/v1/bots/reports). */
data class JarvisBotReport(
    val id: String,
    val botId: String,
    val botName: String,
    val content: String,
    val at: String,
    val model: String,
    val toolsUsed: List<String>,
    val acknowledged: Boolean,
    val error: String?,
    val task: String = "",
    val query: String = "",
    val links: List<JarvisBotReportLink> = emptyList(),
    val durationMs: Long = 0L,
    val runId: String = "",
)

package com.jarvis.homeserver

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.JarvisApiManager
import com.jarvis.homeserver.network.JarvisDocument
import com.jarvis.homeserver.network.JarvisUpload
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Envoi d'une sélection système (sélecteur Android) vers le dossier serveur demandé.
 * Extrait du tableau de bord pour ne pas alourdir sa méthode Compose géante.
 * Retourne (fichiers enregistrés, échecs, message serveur).
 */
suspend fun uploadDocumentUrisCore(
    context: Context,
    uris: List<Uri>,
    folder: String,
    seal: Boolean,
    deleteSource: Boolean,
    log: (String) -> Unit,
): Triple<Int, Int, String> {
    if (uris.isEmpty()) return Triple(0, 0, "Sélection annulée.")
    val selectedUris = uris.take(40)
    log("[DOCUMENT] " + selectedUris.size + " fichier(s) sélectionné(s) - lecture locale.")
    val prepared = mutableListOf<JarvisUpload>()
    var unreadable = 0
    selectedUris.forEach { uri ->
        when (val read = readPickedDocument(context, uri)) {
            is ApiResult.Success -> prepared.add(
                JarvisUpload(
                    filename = read.value.filename,
                    contentBase64 = read.value.base64,
                    sizeBytes = read.value.sizeBytes,
                )
            )
            is ApiResult.Failure -> {
                unreadable++
                log("[ERREUR DOCUMENT] " + read.message)
            }
        }
    }
    if (prepared.isEmpty()) {
        return Triple(0, unreadable, "Aucun document lisible : $unreadable fichier(s) en erreur.")
    }
    var saved = 0
    var failed = unreadable
    var lastMessage = ""
    prepared.chunked(5).forEach { batch ->
        when (val upload = JarvisApiManager.uploadDocumentsBatch(batch, folder, seal)) {
            is ApiResult.Success -> {
                saved += upload.value.saved
                failed += upload.value.failed
                lastMessage = upload.value.message
                log("[DOCUMENT] " + upload.value.message)
            }
            is ApiResult.Failure -> {
                failed += batch.size
                log("[ERREUR DOCUMENT] " + upload.message)
            }
        }
    }
    var deletedSource = 0
    if (deleteSource && saved == prepared.size && failed == 0) {
        selectedUris.forEach { uri ->
            val deleted = runCatching {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                runCatching { context.contentResolver.takePersistableUriPermission(uri, flags) }
                android.provider.DocumentsContract.deleteDocument(context.contentResolver, uri)
            }.getOrElse {
                runCatching { context.contentResolver.delete(uri, null, null) == 1 }.getOrDefault(false)
            }
            if (deleted) deletedSource++
        }
        if (deletedSource > 0) log("[DOCUMENT] $deletedSource source(s) supprimée(s) après import.")
    }
    val message = saved.toString() + "/" + prepared.size + " document(s) écrit(s) sur le serveur" +
        (if (failed > 0) " - $failed échec(s)." else ".") +
        (if (deletedSource > 0) " $deletedSource original(aux) supprimé(s)." else "") +
        (if (lastMessage.isNotBlank()) " $lastMessage" else "")
    return Triple(saved, failed, message)
}

/**
 * Onglet DOCUMENTS complet : état, sélecteurs et actions auto-contenus.
 * Isolé du tableau de bord principal pour garder des méthodes Compose de taille raisonnable
 * (le vérificateur ART rejette les méthodes géantes : VerifyError).
 */
@Composable
fun DocumentsPanel(
    onView: (DocViewerRequest) -> Unit,
    onSealIntoVault: (List<Uri>) -> Unit,
    onDocumentsSynced: (List<JarvisDocument>) -> Unit,
    onLog: (String) -> Unit,
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    var documents by remember { mutableStateOf<List<JarvisDocument>>(emptyList()) }
    var documentFolders by remember { mutableStateOf<List<String>>(emptyList()) }
    var currentDocumentFolder by remember { mutableStateOf("") }
    var documentMessage by remember { mutableStateOf<String?>(null) }
    var documentMessageIsError by remember { mutableStateOf(false) }
    var isLoadingDocuments by remember { mutableStateOf(false) }
    var newDocumentFolderName by remember { mutableStateOf("") }
    var deleteSourceAfterImport by remember { mutableStateOf(false) }
    var sealDocumentsAfterImport by remember { mutableStateOf(false) }
    var isUploadingDocuments by remember { mutableStateOf(false) }

    // Documents du téléphone (dossier SAF choisi) : sauvegarde général / individuel,
    // suppression téléphone / serveur / les deux, lecture plein écran, coffre.
    val localDocsPrefs = remember { context.getSharedPreferences("jarvis_local_docs", Context.MODE_PRIVATE) }
    var localTreeUri by remember {
        mutableStateOf(
            localDocsPrefs.getString("tree_uri", null)?.let { saved ->
                runCatching { Uri.parse(saved) }.getOrNull()?.takeIf { parsed ->
                    runCatching {
                        context.contentResolver.persistedUriPermissions.any { it.uri == parsed && it.isReadPermission }
                    }.getOrDefault(false)
                }
            }
        )
    }
    var localTreeLabel by remember { mutableStateOf<String?>(null) }
    var localDocuments by remember { mutableStateOf<List<LocalDocEntry>>(emptyList()) }
    var selectedLocalKeys by remember { mutableStateOf<Set<String>>(emptySet()) }
    var localMessage by remember { mutableStateOf<String?>(null) }
    var localMessageIsError by remember { mutableStateOf(false) }
    var localBusy by remember { mutableStateOf(false) }
    var backupDestination by remember { mutableStateOf("general") }
    var pendingDocDeletion by remember { mutableStateOf<PendingDocDeletion?>(null) }

    fun refreshDocuments(folder: String = currentDocumentFolder) {
        coroutineScope.launch {
            isLoadingDocuments = true
            when (val result = JarvisApiManager.fetchDocuments(folder)) {
                is ApiResult.Success -> {
                    documents = result.value.documents
                    documentFolders = result.value.folders
                    currentDocumentFolder = result.value.folder
                    documentMessage = null
                    documentMessageIsError = false
                    onDocumentsSynced(result.value.documents)
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
            isLoadingDocuments = false
        }
    }

    fun uploadDocumentUris(uris: List<Uri>) {
        if (uris.isEmpty()) {
            onLog("[DOCUMENT] Sélection annulée. Aucun fichier envoyé.")
            return
        }
        coroutineScope.launch {
            isUploadingDocuments = true
            documentMessage = null
            val result = uploadDocumentUrisCore(
                context = context,
                uris = uris,
                folder = currentDocumentFolder,
                seal = sealDocumentsAfterImport,
                deleteSource = deleteSourceAfterImport,
                log = onLog,
            )
            documentMessage = result.third
            documentMessageIsError = result.first == 0
            refreshDocuments(currentDocumentFolder)
            isUploadingDocuments = false
        }
    }

    /** Recharge la liste réelle des fichiers du dossier du téléphone choisi via SAF. */
    fun refreshLocalDocuments(tree: Uri? = localTreeUri) {
        val uri = tree ?: return
        coroutineScope.launch {
            localBusy = true
            val listing = withContext(Dispatchers.IO) {
                runCatching {
                    val entries = listTreeDocuments(context, uri)
                    val label = treeDisplayName(context, uri)
                    entries to label
                }
            }
            listing.onSuccess { pair ->
                val entries = pair.first
                localTreeLabel = pair.second ?: "Téléphone"
                localDocuments = entries
                selectedLocalKeys = selectedLocalKeys.intersect(entries.map { it.key }.toSet())
                localMessage = if (entries.isEmpty()) "Aucun fichier lisible dans ce dossier du téléphone."
                    else entries.size.toString() + " fichier(s) trouvé(s) dans le dossier du téléphone."
                localMessageIsError = entries.isEmpty()
            }.onFailure { e ->
                localDocuments = emptyList()
                selectedLocalKeys = emptySet()
                localMessage = "Lecture du dossier impossible : " + (e.message ?: e.javaClass.simpleName)
                localMessageIsError = true
            }
            localBusy = false
        }
    }

    /** Dossier serveur cible d'une sauvegarde depuis le téléphone : général (racine) ou individuel. */
    fun backupTargetFolder(): Pair<String, String> = when (backupDestination) {
        "general" -> "" to "général (racine)"
        else -> {
            val folder = newDocumentFolderName.trim().ifBlank { currentDocumentFolder }.trim('/')
            if (folder.isBlank()) "" to "général (racine)" else folder to "dossier individuel /" + folder
        }
    }

    /** Sauvegarde des documents du téléphone vers le serveur, avec coffre optionnel. */
    fun uploadLocalDocs(docs: List<LocalDocEntry>, seal: Boolean) {
        if (docs.isEmpty()) {
            localMessage = "Aucun document sélectionné."
            localMessageIsError = true
            return
        }
        if (backupDestination != "general" && newDocumentFolderName.trim().ifBlank { currentDocumentFolder }.isBlank()) {
            localMessage = "Nommez le dossier individuel ci-dessus, ou activez « GÉNÉRAL (RACINE) »."
            localMessageIsError = true
            return
        }
        val selected = docs.take(40)
        val target = backupTargetFolder()
        val targetFolder = target.first
        val targetLabel = target.second
        coroutineScope.launch {
            isUploadingDocuments = true
            localMessage = "Sauvegarde de " + selected.size + " document(s) vers " + targetLabel + "…"
            localMessageIsError = false
            var saved = 0
            var failed = 0
            var lastServerMessage = ""
            selected.chunked(5).forEach { chunk ->
                val prepared = mutableListOf<JarvisUpload>()
                chunk.forEach { entry ->
                    when (val read = readPickedDocument(context, entry.uri)) {
                        is ApiResult.Success -> prepared.add(
                            JarvisUpload(
                                filename = read.value.filename,
                                contentBase64 = read.value.base64,
                                sizeBytes = read.value.sizeBytes,
                            )
                        )
                        is ApiResult.Failure -> {
                            failed++
                            onLog("[DOCUMENT] " + entry.name + " : " + read.message)
                        }
                    }
                }
                if (prepared.isNotEmpty()) {
                    when (val upload = JarvisApiManager.uploadDocumentsBatch(prepared, targetFolder, seal)) {
                        is ApiResult.Success -> {
                            saved += upload.value.saved
                            failed += upload.value.failed
                            lastServerMessage = upload.value.message
                        }
                        is ApiResult.Failure -> {
                            failed += prepared.size
                            lastServerMessage = upload.message
                            onLog("[ERREUR DOCUMENT] " + upload.message)
                        }
                    }
                }
            }
            val msg = saved.toString() + "/" + selected.size + " document(s) sauvegardé(s) vers " + targetLabel +
                (if (failed > 0) " — $failed échec(s)." else ".") +
                (if (lastServerMessage.isNotBlank()) " $lastServerMessage" else "")
            localMessage = msg
            localMessageIsError = saved == 0
            documentMessage = msg
            documentMessageIsError = saved == 0
            onLog("[DOCUMENT] " + msg)
            isUploadingDocuments = false
            refreshDocuments(currentDocumentFolder)
        }
    }

    /** Supprime un fichier du téléphone et, si demandé, son homonyme du dossier serveur courant. */
    suspend fun deleteLocalEntryNow(entry: LocalDocEntry, alsoServer: Boolean): Pair<Boolean, Boolean> {
        var serverFailed = false
        if (alsoServer) {
            val matches = documents.filter { it.name == entry.name }
            if (matches.isEmpty()) {
                onLog("[DOCUMENT] Aucun document serveur nommé « " + entry.name + " » dans ce dossier.")
            }
            matches.forEach { doc ->
                when (val r = JarvisApiManager.deleteDocument(doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } })) {
                    is ApiResult.Success -> onLog("[DOCUMENT] Serveur : " + r.value)
                    is ApiResult.Failure -> {
                        serverFailed = true
                        onLog("[ERREUR DOCUMENT] Serveur : " + r.message)
                    }
                }
            }
        }
        val localDeleted = withContext(Dispatchers.IO) {
            runCatching { android.provider.DocumentsContract.deleteDocument(context.contentResolver, entry.uri) }
                .recoverCatching { context.contentResolver.delete(entry.uri, null, null) > 0 }
                .getOrDefault(false)
        }
        if (localDeleted) {
            localDocuments = localDocuments.filterNot { it.key == entry.key }
            selectedLocalKeys = selectedLocalKeys - entry.key
        }
        return localDeleted to serverFailed
    }

    /** Confirmation explicite puis suppression téléphone, serveur ou les deux. */
    fun requestDeleteLocalDocs(docs: List<LocalDocEntry>, alsoServer: Boolean) {
        if (docs.isEmpty()) {
            localMessage = "Aucun document sélectionné."
            localMessageIsError = true
            return
        }
        val folderLabel = "/" + currentDocumentFolder.ifBlank { "racine" }
        val label = if (!alsoServer) "du téléphone uniquement"
            else "du téléphone ET du serveur (homonyme dans $folderLabel)"
        val preview = docs.take(5).joinToString(", ") { it.name } + (if (docs.size > 5) "…" else "")
        pendingDocDeletion = PendingDocDeletion(
            text = "Supprimer ${docs.size} fichier(s) $label ?\n$preview\n" +
                "Téléphone : suppression définitive. Serveur : le document part dans la corbeille."
        ) {
            coroutineScope.launch {
                localBusy = true
                var localDeleted = 0
                var serverFailed = false
                docs.forEach { entry ->
                    val pair = deleteLocalEntryNow(entry, alsoServer)
                    if (pair.first) localDeleted++
                    if (pair.second) serverFailed = true
                }
                localMessage = localDeleted.toString() + "/" + docs.size + " fichier(s) supprimé(s) du téléphone" +
                    (if (alsoServer) " ; serveur : " + (if (serverFailed) "au moins une suppression a échoué." else "homonymes déplacés dans la corbeille.") else ".") +
                    (if (localDeleted < docs.size) " Certains fichiers n'ont pas pu être supprimés (fournisseur en lecture seule ?)." else "")
                localMessageIsError = localDeleted < docs.size || serverFailed
                localBusy = false
                if (alsoServer) refreshDocuments(currentDocumentFolder)
            }
        }
    }

    fun createDocumentFolder() {
        val name = newDocumentFolderName.trim()
        if (name.isBlank()) return
        coroutineScope.launch {
            when (val result = JarvisApiManager.createDocumentFolder(name)) {
                is ApiResult.Success -> {
                    newDocumentFolderName = ""
                    documentMessage = "Dossier créé : " + result.value
                    documentMessageIsError = false
                    refreshDocuments(currentDocumentFolder)
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun deleteDocumentFromServer(doc: JarvisDocument) {
        pendingDocDeletion = PendingDocDeletion(
            text = "Supprimer « " + doc.name + " » du serveur ?\nLe fichier part dans la corbeille du serveur ; le téléphone n'est pas touché."
        ) {
            coroutineScope.launch {
                when (val result = JarvisApiManager.deleteDocument(doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } })) {
                    is ApiResult.Success -> {
                        documents = documents.filterNot { it.id == doc.id && it.name == doc.name }
                        onDocumentsSynced(documents)
                        documentMessage = result.value
                        documentMessageIsError = false
                    }
                    is ApiResult.Failure -> {
                        documentMessage = result.message
                        documentMessageIsError = true
                    }
                }
            }
        }
    }

    fun sealDocumentOnServer(doc: JarvisDocument) {
        coroutineScope.launch {
            when (val result = JarvisApiManager.sealDocument(doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } })) {
                is ApiResult.Success -> {
                    documentMessage = result.value
                    documentMessageIsError = false
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun openDocument(doc: JarvisDocument) {
        val id = doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } }
        coroutineScope.launch {
            when (val result = JarvisApiManager.documentOpenLink(id)) {
                is ApiResult.Success -> {
                    val url = JarvisApiManager.absoluteUrl(result.value)
                    try {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        )
                        documentMessage = "Ouverture demandée : ${doc.name}"
                        documentMessageIsError = false
                    } catch (e: Exception) {
                        documentMessage = "Ouverture impossible : " + (e.message ?: e.javaClass.simpleName)
                        documentMessageIsError = true
                    }
                }
                is ApiResult.Failure -> {
                    documentMessage = result.message
                    documentMessageIsError = true
                }
            }
        }
    }

    fun openLocalDocExternally(uri: Uri) {
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, context.contentResolver.getType(uri) ?: "*/*")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
        } catch (e: Exception) {
            localMessage = "Aucune application pour ouvrir ce fichier : " + (e.message ?: e.javaClass.simpleName)
            localMessageIsError = true
        }
    }

    /** Lecture plein écran intégrée d'un fichier du téléphone (image, PDF, texte). */
    fun viewLocalDoc(entry: LocalDocEntry) {
        onView(
            DocViewerRequest(
                id = "local:" + entry.key,
                title = entry.name,
                kind = viewerKindFor(entry.name, entry.mimeType),
                load = {
                    withContext(Dispatchers.IO) {
                        try {
                            val bytes = context.contentResolver.openInputStream(entry.uri)?.use { input ->
                                val out = java.io.ByteArrayOutputStream()
                                val buffer = ByteArray(64 * 1024)
                                var total = 0L
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read <= 0) break
                                    total += read
                                    if (total > 30L * 1024 * 1024) {
                                        throw IllegalStateException("Fichier supérieur à 30 Mo : aperçu intégré désactivé.")
                                    }
                                    out.write(buffer, 0, read)
                                }
                                out.toByteArray()
                            } ?: throw IllegalStateException("Flux illisible.")
                            ApiResult.Success(bytes)
                        } catch (e: Exception) {
                            ApiResult.Failure("Lecture impossible : " + (e.message ?: e.javaClass.simpleName))
                        }
                    }
                },
                onExternal = { openLocalDocExternally(entry.uri) },
            )
        )
    }

    /** Lecture plein écran intégrée d'un document du serveur (image, PDF, texte). */
    fun viewServerDoc(doc: JarvisDocument) {
        val id = doc.id.ifBlank { doc.relativePath.ifBlank { doc.name } }
        val kind = viewerKindFor(doc.name, "")
        onView(
            DocViewerRequest(
                id = "server:" + id,
                title = doc.name,
                kind = if (kind == ViewerKind.VIDEO) ViewerKind.UNSUPPORTED else kind,
                load = { JarvisApiManager.documentBytes(id) },
                onExternal = { openDocument(doc) },
            )
        )
    }

    val documentPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris: List<Uri> -> uploadDocumentUris(uris) }

    // Dossier du téléphone (SAF) : accès persistant lecture/écriture, aucune permission stockage.
    val localFolderPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree()
    ) { uri: Uri? ->
        if (uri == null) {
            localMessage = "Choix du dossier annulé."
            localMessageIsError = true
        } else {
            val readWrite = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            val persisted = runCatching {
                context.contentResolver.takePersistableUriPermission(uri, readWrite)
            }.recoverCatching {
                context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            localTreeUri = uri
            localDocsPrefs.edit().putString("tree_uri", uri.toString()).apply()
            selectedLocalKeys = emptySet()
            if (persisted.isFailure) {
                localMessage = "Accès persistant refusé par Android : le dossier reste lisible jusqu'à la fermeture de l'application."
                localMessageIsError = true
            }
            refreshLocalDocuments(uri)
        }
    }

    LaunchedEffect(Unit) {
        refreshDocuments(currentDocumentFolder)
        if (localTreeUri != null && localDocuments.isEmpty()) refreshLocalDocuments(localTreeUri)
    }

    DocumentsTabContent(
        documents = documents,
        folders = documentFolders,
        currentFolder = currentDocumentFolder,
        message = documentMessage,
        messageIsError = documentMessageIsError,
        isLoading = isLoadingDocuments,
        isUploading = isUploadingDocuments,
        newFolderName = newDocumentFolderName,
        onNewFolderNameChange = { newDocumentFolderName = it },
        deleteSourceAfterImport = deleteSourceAfterImport,
        onDeleteSourceAfterImportChange = { deleteSourceAfterImport = it },
        sealAfterImport = sealDocumentsAfterImport,
        onSealAfterImportChange = { sealDocumentsAfterImport = it },
        onRefresh = { refreshDocuments(currentDocumentFolder) },
        onOpenFolder = { refreshDocuments(it) },
        onCreateFolder = { createDocumentFolder() },
        onPickDocuments = { documentPicker.launch(arrayOf("*/*")) },
        onOpen = { viewServerDoc(it) },
        onOpenExternal = { openDocument(it) },
        onSeal = { sealDocumentOnServer(it) },
        onDelete = { deleteDocumentFromServer(it) },
        localFolderLabel = localTreeLabel,
        localDocuments = localDocuments,
        selectedLocalKeys = selectedLocalKeys,
        localMessage = localMessage,
        localMessageIsError = localMessageIsError,
        localBusy = localBusy,
        backupDestination = backupDestination,
        onBackupDestinationChange = { backupDestination = it },
        onPickLocalFolder = { localFolderPicker.launch(null) },
        onRefreshLocal = { refreshLocalDocuments() },
        onToggleLocal = { entry ->
            selectedLocalKeys = if (entry.key in selectedLocalKeys) selectedLocalKeys - entry.key else selectedLocalKeys + entry.key
        },
        onSelectAllLocal = { selectAll ->
            selectedLocalKeys = if (selectAll) localDocuments.map { it.key }.toSet() else emptySet()
        },
        onViewLocal = { viewLocalDoc(it) },
        onBackupLocal = { docs -> uploadLocalDocs(docs, sealDocumentsAfterImport) },
        onSealLocal = { docs ->
            if (docs.isNotEmpty()) {
                localMessage = "Scellement de " + docs.size + " fichier(s) dans le coffre…"
                localMessageIsError = false
                onSealIntoVault(docs.map { it.uri })
            }
        },
        onDeleteLocal = { entry, alsoServer -> requestDeleteLocalDocs(listOf(entry), alsoServer) },
        onDeleteLocalSelection = { docs, alsoServer -> requestDeleteLocalDocs(docs, alsoServer) },
    )

    // Suppression de documents : confirmation explicite obligatoire.
    pendingDocDeletion?.let { pending ->
        AlertDialog(
            onDismissRequest = { pendingDocDeletion = null },
            title = { Text("Confirmer la suppression", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold) },
            text = { Text(pending.text, color = Color(0xFFCBD5E1), fontSize = 10.sp) },
            confirmButton = {
                TextButton(onClick = {
                    pendingDocDeletion = null
                    pending.onConfirm()
                }) {
                    Text("SUPPRIMER", color = Color(0xFFF87171), fontSize = 9.sp, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDocDeletion = null }) {
                    Text("ANNULER", color = Color(0xFF94A3B8), fontSize = 9.sp)
                }
            },
            containerColor = Color(0xFF0B132B),
            shape = RoundedCornerShape(12.dp),
        )
    }
}

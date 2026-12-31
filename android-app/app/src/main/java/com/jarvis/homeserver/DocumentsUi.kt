package com.jarvis.homeserver

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.view.WindowManager
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.jarvis.homeserver.network.ApiResult
import com.jarvis.homeserver.network.JarvisDocument
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File

/* ------------------------------------------------------------------ */
/* Documents du téléphone : modèle, lecture SAF, visionneuse intégrée  */
/* ------------------------------------------------------------------ */

/** Fichier réel découvert dans le dossier du téléphone choisi via SAF (aucune permission stockage). */
data class LocalDocEntry(
    val key: String,
    val uri: Uri,
    val name: String,
    val relativePath: String,
    val sizeBytes: Long,
    val mimeType: String,
)

enum class ViewerKind { IMAGE, PDF, TEXT, VIDEO, UNSUPPORTED }

/** Demande d'ouverture plein écran : le contenu n'est chargé qu'à l'ouverture réelle. */
class DocViewerRequest(
    val id: String,
    val title: String,
    val kind: ViewerKind,
    val load: suspend () -> ApiResult<ByteArray>,
    val videoUrl: String? = null,
    val onExternal: (() -> Unit)? = null,
)

/** Suppression destructive en attente de confirmation explicite. */
class PendingDocDeletion(
    val text: String,
    val onConfirm: () -> Unit,
)

fun viewerKindFor(name: String, mime: String): ViewerKind {
    val ext = name.substringAfterLast('.', "").lowercase()
    val m = mime.lowercase()
    return when {
        m.startsWith("image/") || ext in setOf("jpg", "jpeg", "png", "gif", "webp", "bmp") -> ViewerKind.IMAGE
        m == "application/pdf" || ext == "pdf" -> ViewerKind.PDF
        m.startsWith("text/") || ext in setOf(
            "txt", "md", "csv", "json", "xml", "log", "ini", "cfg", "yml", "yaml",
            "html", "htm", "kt", "js", "ts", "py", "java", "sql", "sh", "css",
        ) -> ViewerKind.TEXT
        m.startsWith("video/") || ext in setOf("mp4", "mkv", "webm", "mov", "3gp", "m4v") -> ViewerKind.VIDEO
        else -> ViewerKind.UNSUPPORTED
    }
}

private fun formatDocSize(bytes: Long): String = when {
    bytes <= 0L -> "0 o"
    bytes < 1024L -> "$bytes o"
    bytes < 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f Ko", bytes / 1024.0)
    bytes < 1024L * 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f Mo", bytes / (1024.0 * 1024.0))
    else -> String.format(java.util.Locale.US, "%.2f Go", bytes / (1024.0 * 1024.0 * 1024.0))
}

private fun decodeDocBitmap(bytes: ByteArray, maxDimension: Int = 2560): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    while (longest / sample > maxDimension) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

/** Nombre lisible du dossier racine choisi par l'utilisateur. */
fun treeDisplayName(context: Context, treeUri: Uri): String? = runCatching {
    val rootId = DocumentsContract.getTreeDocumentId(treeUri)
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootId)
    context.contentResolver.query(
        docUri,
        arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
        null,
        null,
        null,
    )?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0)?.takeIf { it.isNotBlank() } else null
    }
}.getOrNull()

/**
 * Liste récursive (profondeur 3 max, 300 fichiers max) du dossier choisi via SAF.
 * Lecture seule sur le fournisseur de documents : aucune permission stockage Android requise.
 */
fun listTreeDocuments(context: Context, treeUri: Uri, maxItems: Int = 300): List<LocalDocEntry> {
    val resolver = context.contentResolver
    val rootId = DocumentsContract.getTreeDocumentId(treeUri)
    val out = mutableListOf<LocalDocEntry>()
    val queue = ArrayDeque<Pair<String, String>>()
    queue.add(rootId to "")
    val projection = arrayOf(
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE,
    )
    var dirsVisited = 0
    while (queue.isNotEmpty() && out.size < maxItems && dirsVisited < 40) {
        val (parentId, relDir) = queue.removeFirst()
        dirsVisited++
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId)
        val cursor = try {
            resolver.query(childrenUri, projection, null, null, null)
        } catch (_: Exception) {
            null
        }
        cursor?.use { c ->
            val idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
            val sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
            while (c.moveToNext() && out.size < maxItems) {
                if (idIdx < 0 || nameIdx < 0) continue
                val docId = c.getString(idIdx) ?: continue
                val name = c.getString(nameIdx) ?: continue
                val mime = if (mimeIdx >= 0) c.getString(mimeIdx) ?: "" else ""
                val size = if (sizeIdx >= 0 && !c.isNull(sizeIdx)) c.getLong(sizeIdx) else 0L
                if (name.startsWith(".")) continue
                if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                    if (relDir.count { it == '/' } < 2) {
                        queue.add(docId to if (relDir.isEmpty()) name else "$relDir/$name")
                    }
                } else {
                    out.add(
                        LocalDocEntry(
                            key = docId,
                            uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId),
                            name = name,
                            relativePath = if (relDir.isEmpty()) name else "$relDir/$name",
                            sizeBytes = size,
                            mimeType = mime,
                        )
                    )
                }
            }
        }
    }
    return out.sortedBy { it.relativePath.lowercase() }
}

private tailrec fun Context.findActivityOrNull(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivityOrNull()
    else -> null
}

/**
 * Plein écran réel dans une Dialog : masque les barres système, maintient l'écran allumé
 * et, pour la vidéo, bascule l'activité en paysage puis restaure l'orientation d'origine.
 * À appeler à l'intérieur du contenu de la Dialog (la vue parente porte la fenêtre de dialogue).
 */
@Composable
fun FullscreenWindowEffect(landscape: Boolean = false) {
    val view = LocalView.current
    val context = LocalContext.current
    DisposableEffect(Unit) {
        val window = (view.parent as? DialogWindowProvider)?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            controller?.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller?.hide(WindowInsetsCompat.Type.systemBars())
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        val activity = context.findActivityOrNull()
        val previousOrientation = activity?.requestedOrientation
        if (landscape && activity != null) {
            runCatching { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE }
        }
        onDispose {
            controller?.show(WindowInsetsCompat.Type.systemBars())
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            if (landscape && activity != null && previousOrientation != null) {
                runCatching { activity.requestedOrientation = previousOrientation }
            }
        }
    }
}

/** Lecteur intégré : lit le flux HTTP du serveur sans quitter l'application. */
@Composable
fun InAppVideoPlayer(
    url: String,
    onClose: () -> Unit,
    onError: (String) -> Unit,
    videoModifier: Modifier = Modifier
        .fillMaxWidth()
        .height(240.dp)
        .background(Color.Black),
    showClose: Boolean = true,
) {
    val headers = remember(url) {
        hashMapOf<String, String>().apply {
            if (BuildConfig.JARVIS_API_KEY.isNotBlank()) {
                put("X-Jarvis-Key", BuildConfig.JARVIS_API_KEY)
            }
        }
    }
    val currentOnError by rememberUpdatedState(onError)
    val videoHolder = remember { arrayOfNulls<VideoView>(1) }
    DisposableEffect(Unit) {
        onDispose {
            runCatching { videoHolder[0]?.stopPlayback() }
            videoHolder[0] = null
        }
    }
    Column(modifier = if (showClose) Modifier.fillMaxWidth() else Modifier.fillMaxSize()) {
        AndroidView(
            modifier = videoModifier,
            factory = { ctx ->
                VideoView(ctx).apply {
                    keepScreenOn = true
                    val controller = MediaController(ctx)
                    controller.setAnchorView(this)
                    setMediaController(controller)
                    setOnErrorListener { _, what, extra ->
                        currentOnError("Lecture impossible (erreur $what/$extra).")
                        true
                    }
                    setOnPreparedListener { mp ->
                        mp.isLooping = false
                        start()
                    }
                    val uri = Uri.parse(url)
                    tag = url
                    if (headers.isEmpty()) setVideoURI(uri) else setVideoURI(uri, headers)
                    videoHolder[0] = this
                }
            },
            update = { view ->
                // Ne recharge le flux que si l'URL change réellement : sinon chaque
                // recomposition recréait la lecture et cassait le plein écran.
                if (view.tag != url) {
                    view.tag = url
                    val uri = Uri.parse(url)
                    if (headers.isEmpty()) view.setVideoURI(uri) else view.setVideoURI(uri, headers)
                }
            },
        )
        if (showClose) {
            Spacer(modifier = Modifier.height(6.dp))
            Button(
                onClick = onClose,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                shape = RoundedCornerShape(8.dp),
            ) {
                Text("FERMER LE LECTEUR", fontSize = 9.sp, color = Color.White)
            }
        }
    }
}

/** Lecture vidéo plein écran : une seule instance de lecteur, en paysage, barres masquées. */
@Composable
fun FullscreenVideoDialog(
    url: String,
    title: String,
    onClose: () -> Unit,
    onError: (String) -> Unit,
) {
    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
        ),
    ) {
        FullscreenWindowEffect(landscape = true)
        Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
            InAppVideoPlayer(
                url = url,
                onClose = onClose,
                onError = onError,
                videoModifier = Modifier.fillMaxSize().background(Color.Black),
                showClose = false,
            )
            Row(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    title,
                    color = Color.White,
                    fontSize = 10.sp,
                    maxLines = 1,
                    modifier = Modifier
                        .background(Color(0x99000000), RoundedCornerShape(6.dp))
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                )
                TextButton(
                    onClick = onClose,
                    modifier = Modifier.background(Color(0x99000000), RoundedCornerShape(6.dp)),
                ) {
                    Text("FERMER", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

/** Support interne du rendu PDF : un seul objet fermé à la sortie de la visionneuse. */
private class PdfPreviewHolder {
    var renderer: PdfRenderer? = null
    var pfd: ParcelFileDescriptor? = null
    var file: File? = null

    fun close() {
        runCatching { renderer?.close() }
        runCatching { pfd?.close() }
        runCatching { file?.delete() }
        renderer = null
        pfd = null
        file = null
    }
}

/**
 * Visionneuse plein écran des documents (serveur, coffre, téléphone) :
 * images, PDF page par page, texte, sinon repli « ouvrir ailleurs ».
 */
@Composable
fun DocumentViewerDialog(
    request: DocViewerRequest,
    onDismiss: () -> Unit,
) {
    val video = request.videoUrl
    if (request.kind == ViewerKind.VIDEO && !video.isNullOrBlank()) {
        FullscreenVideoDialog(
            url = video,
            title = request.title,
            onClose = onDismiss,
            onError = { onDismiss() },
        )
        return
    }
    val context = LocalContext.current
    var loading by remember(request.id) { mutableStateOf(true) }
    var error by remember(request.id) { mutableStateOf<String?>(null) }
    var bitmap by remember(request.id) { mutableStateOf<Bitmap?>(null) }
    var text by remember(request.id) { mutableStateOf<String?>(null) }
    var pdfPages by remember(request.id) { mutableStateOf(0) }
    var pdfPage by remember(request.id) { mutableStateOf(0) }
    var pdfReady by remember(request.id) { mutableStateOf(false) }
    var pdfBitmap by remember(request.id) { mutableStateOf<Bitmap?>(null) }
    val pdfHolder = remember(request.id) { PdfPreviewHolder() }

    DisposableEffect(request.id) {
        onDispose { pdfHolder.close() }
    }

    LaunchedEffect(request.id) {
        loading = true
        error = null
        bitmap = null
        text = null
        pdfPages = 0
        pdfPage = 0
        pdfReady = false
        pdfBitmap = null
        if (request.kind == ViewerKind.UNSUPPORTED) {
            loading = false
            return@LaunchedEffect
        }
        when (val loaded = request.load()) {
            is ApiResult.Failure -> {
                error = loaded.message
                loading = false
            }
            is ApiResult.Success -> {
                val bytes = loaded.value
                when (request.kind) {
                    ViewerKind.IMAGE -> {
                        val decoded = withContext(Dispatchers.IO) { decodeDocBitmap(bytes, 2560) }
                        if (decoded == null) error = "Image illisible ou format non pris en charge." else bitmap = decoded
                    }
                    ViewerKind.TEXT -> {
                        val raw = String(bytes, Charsets.UTF_8)
                        text = if (raw.length > 200_000) raw.take(200_000) + "\n\n… (aperçu tronqué à 200 000 caractères)" else raw
                    }
                    ViewerKind.PDF -> {
                        try {
                            val file = withContext(Dispatchers.IO) {
                                File(context.cacheDir, "doc_preview_${request.id.hashCode()}.pdf").apply { writeBytes(bytes) }
                            }
                            pdfHolder.close()
                            val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                            val renderer = PdfRenderer(pfd)
                            pdfHolder.file = file
                            pdfHolder.pfd = pfd
                            pdfHolder.renderer = renderer
                            pdfPages = renderer.pageCount
                            if (pdfPages <= 0) error = "PDF sans page." else pdfReady = true
                        } catch (e: Exception) {
                            error = "PDF illisible : ${e.message ?: e.javaClass.simpleName}"
                        }
                    }
                    else -> error = "Aperçu intégré indisponible pour ce format."
                }
                loading = false
            }
        }
    }

    // Rendu de la page PDF courante uniquement : une seule page en mémoire.
    LaunchedEffect(pdfReady, pdfPage) {
        val renderer = pdfHolder.renderer ?: return@LaunchedEffect
        if (!pdfReady) return@LaunchedEffect
        pdfBitmap = null
        val rendered = runCatching {
            withContext(Dispatchers.IO) {
                val page = renderer.openPage(pdfPage)
                try {
                    val targetWidth = 1400
                    val height = maxOf(1, (targetWidth.toFloat() * page.height.toFloat() / maxOf(1, page.width)).toInt())
                    val bmp = Bitmap.createBitmap(targetWidth, height, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(android.graphics.Color.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    bmp
                } finally {
                    page.close()
                }
            }
        }
        rendered.onSuccess { pdfBitmap = it }.onFailure {
            error = "Rendu PDF impossible : ${it.message ?: it.javaClass.simpleName}"
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
        ),
    ) {
        FullscreenWindowEffect(landscape = false)
        Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
            when {
                request.kind == ViewerKind.UNSUPPORTED -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            "Aperçu intégré indisponible pour ce format.",
                            color = Color(0xFFCBD5E1),
                            fontSize = 12.sp,
                            textAlign = TextAlign.Center,
                        )
                        if (request.onExternal != null) {
                            Spacer(modifier = Modifier.height(12.dp))
                            Button(
                                onClick = { onDismiss(); request.onExternal?.invoke() },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                                shape = RoundedCornerShape(8.dp),
                            ) {
                                Text("OUVRIR AILLEURS", color = Color.White, fontSize = 10.sp)
                            }
                        }
                    }
                }
                loading -> CircularProgressIndicator(
                    color = Color(0xFF00F2FE),
                    modifier = Modifier.align(Alignment.Center),
                )
                error != null -> Column(
                    modifier = Modifier.align(Alignment.Center).padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        error.orEmpty(),
                        color = Color(0xFFF87171),
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center,
                    )
                    if (request.onExternal != null) {
                        Spacer(modifier = Modifier.height(12.dp))
                        Button(
                            onClick = { onDismiss(); request.onExternal?.invoke() },
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                            shape = RoundedCornerShape(8.dp),
                        ) {
                            Text("OUVRIR AILLEURS", color = Color.White, fontSize = 10.sp)
                        }
                    }
                }
                request.kind == ViewerKind.IMAGE && bitmap != null -> Image(
                    bitmap = bitmap!!.asImageBitmap(),
                    contentDescription = request.title,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize().padding(4.dp),
                )
                request.kind == ViewerKind.PDF -> {
                    val bmp = pdfBitmap
                    if (bmp != null) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = request.title,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize().padding(top = 48.dp, bottom = 48.dp),
                        )
                    } else {
                        CircularProgressIndicator(
                            color = Color(0xFF00F2FE),
                            modifier = Modifier.align(Alignment.Center),
                        )
                    }
                }
                request.kind == ViewerKind.TEXT && text != null -> Text(
                    text.orEmpty(),
                    color = Color(0xFFE2E8F0),
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = 52.dp, start = 12.dp, end = 12.dp, bottom = 12.dp)
                        .verticalScroll(rememberScrollState()),
                )
                else -> CircularProgressIndicator(
                    color = Color(0xFF00F2FE),
                    modifier = Modifier.align(Alignment.Center),
                )
            }
            Row(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .fillMaxWidth()
                    .background(Color(0x99000000))
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    request.title,
                    color = Color.White,
                    fontSize = 10.sp,
                    maxLines = 1,
                    modifier = Modifier.weight(1f).padding(start = 4.dp),
                )
                TextButton(onClick = onDismiss) {
                    Text("FERMER", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            }
            if (request.kind == ViewerKind.PDF && pdfPages > 1) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .background(Color(0x99000000), RoundedCornerShape(10.dp))
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    TextButton(
                        onClick = { if (pdfPage > 0) pdfPage-- },
                        enabled = pdfPage > 0,
                    ) {
                        Text(
                            "PRÉCÉDENT",
                            color = if (pdfPage > 0) Color(0xFF38BDF8) else Color(0xFF475569),
                            fontSize = 9.sp,
                        )
                    }
                    Text("${pdfPage + 1} / $pdfPages", color = Color.White, fontSize = 10.sp)
                    TextButton(
                        onClick = { if (pdfPage < pdfPages - 1) pdfPage++ },
                        enabled = pdfPage < pdfPages - 1,
                    ) {
                        Text(
                            "SUIVANT",
                            color = if (pdfPage < pdfPages - 1) Color(0xFF38BDF8) else Color(0xFF475569),
                            fontSize = 9.sp,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Onglet DOCUMENTS : documents serveur (dossier courant) + documents du téléphone
 * (dossier SAF choisi), sauvegarde vers le serveur général ou un dossier individuel,
 * suppression serveur / téléphone / les deux, lecture plein écran et coffre chiffré.
 */
@Composable
fun DocumentsTabContent(
    documents: List<JarvisDocument>,
    folders: List<String>,
    currentFolder: String,
    message: String?,
    messageIsError: Boolean,
    isLoading: Boolean,
    isUploading: Boolean,
    newFolderName: String,
    onNewFolderNameChange: (String) -> Unit,
    deleteSourceAfterImport: Boolean,
    onDeleteSourceAfterImportChange: (Boolean) -> Unit,
    sealAfterImport: Boolean,
    onSealAfterImportChange: (Boolean) -> Unit,
    onRefresh: () -> Unit,
    onOpenFolder: (String) -> Unit,
    onCreateFolder: () -> Unit,
    onPickDocuments: () -> Unit,
    onOpen: (JarvisDocument) -> Unit,
    onOpenExternal: (JarvisDocument) -> Unit,
    onSeal: (JarvisDocument) -> Unit,
    onDelete: (JarvisDocument) -> Unit,
    localFolderLabel: String?,
    localDocuments: List<LocalDocEntry>,
    selectedLocalKeys: Set<String>,
    localMessage: String?,
    localMessageIsError: Boolean,
    localBusy: Boolean,
    backupDestination: String,
    onBackupDestinationChange: (String) -> Unit,
    onPickLocalFolder: () -> Unit,
    onRefreshLocal: () -> Unit,
    onToggleLocal: (LocalDocEntry) -> Unit,
    onSelectAllLocal: (Boolean) -> Unit,
    onViewLocal: (LocalDocEntry) -> Unit,
    onBackupLocal: (List<LocalDocEntry>) -> Unit,
    onSealLocal: (List<LocalDocEntry>) -> Unit,
    onDeleteLocal: (LocalDocEntry, Boolean) -> Unit,
    onDeleteLocalSelection: (List<LocalDocEntry>, Boolean) -> Unit,
) {
    val serverNames = remember(documents) { documents.map { it.name }.toSet() }
    val selectedDocs = localDocuments.filter { it.key in selectedLocalKeys }
    val individualTarget = newFolderName.trim().ifBlank { currentFolder }
    val visibleFolders = folders.map { f ->
        if (currentFolder.isBlank()) f.substringBefore('/')
        else if (f.startsWith(currentFolder + "/")) f.removePrefix(currentFolder + "/").substringBefore('/')
        else ""
    }.filter { it.isNotBlank() }.distinct().sorted()

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        item(key = "docs_header") {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("DOCUMENTS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                    Button(
                        onClick = onRefresh,
                        enabled = !isLoading,
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                        shape = RoundedCornerShape(8.dp),
                    ) { Text("ACTUALISER", fontSize = 9.sp, color = Color.White) }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text("Dossier serveur : /" + currentFolder.ifBlank { "racine" }, color = Color(0xFF94A3B8), fontSize = 9.sp)
                Spacer(modifier = Modifier.height(4.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = newFolderName,
                        onValueChange = onNewFolderNameChange,
                        modifier = Modifier.weight(1f),
                        singleLine = true,
                        label = { Text("Dossier individuel", fontSize = 9.sp) },
                    )
                    Button(
                        onClick = onCreateFolder,
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                        shape = RoundedCornerShape(8.dp),
                    ) { Text("CRÉER", fontSize = 9.sp, color = Color.White) }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(
                        onClick = onPickDocuments,
                        enabled = !isUploading,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)),
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Text(if (isUploading) "ENVOI…" else "IMPORTER (TÉL / DRIVE)", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
                    }
                    if (currentFolder.isNotBlank()) {
                        OutlinedButton(
                            onClick = { onOpenFolder(currentFolder.substringBeforeLast('/', "")) },
                            shape = RoundedCornerShape(8.dp),
                        ) { Text("RETOUR", fontSize = 9.sp, color = Color(0xFF94A3B8)) }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Switch(checked = deleteSourceAfterImport, onCheckedChange = onDeleteSourceAfterImportChange)
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Après import réussi : supprimer l'original sélectionné (téléphone/Drive)", color = Color(0xFF94A3B8), fontSize = 8.sp)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Switch(checked = sealAfterImport, onCheckedChange = onSealAfterImportChange)
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Copier aussi dans le coffre chiffré (AES-256)", color = Color(0xFF94A3B8), fontSize = 8.sp)
                }
                if (message != null) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(message, color = if (messageIsError) Color(0xFFF87171) else Color(0xFF34D399), fontSize = 9.sp)
                }
            }
        }

        // --- Téléphone : dossier choisi via SAF, sauvegarde général / individuel, suppression ---
        item(key = "docs_local_header") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xFF0B132B))
                    .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp))
                    .padding(10.dp),
            ) {
                Text("TÉLÉPHONE → SERVEUR", color = Color(0xFF00F2FE), fontSize = 10.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    "Dossier du téléphone : " + (localFolderLabel ?: "aucun (choisissez un dossier)"),
                    color = Color(0xFF94A3B8),
                    fontSize = 8.sp,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(
                        onClick = onPickLocalFolder,
                        enabled = !localBusy,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Text(
                            if (localFolderLabel == null) "CHOISIR UN DOSSIER" else "CHANGER DE DOSSIER",
                            fontSize = 8.sp,
                            color = Color.White,
                        )
                    }
                    if (localFolderLabel != null) {
                        Button(
                            onClick = onRefreshLocal,
                            enabled = !localBusy,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                            shape = RoundedCornerShape(8.dp),
                        ) { Text(if (localBusy) "LECTURE…" else "LIRE LE DOSSIER", fontSize = 8.sp, color = Color.White) }
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text("Destination de sauvegarde", color = Color(0xFFCBD5E1), fontSize = 8.sp, fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 3.dp)) {
                    val general = backupDestination == "general"
                    Button(
                        onClick = { onBackupDestinationChange("general") },
                        colors = ButtonDefaults.buttonColors(containerColor = if (general) Color(0xFF22C55E) else Color(0xFF1E293B)),
                        shape = RoundedCornerShape(8.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text(
                            "GÉNÉRAL (RACINE)",
                            fontSize = 8.sp,
                            color = if (general) Color(0xFF03170A) else Color(0xFF94A3B8),
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    val individual = backupDestination != "general"
                    Button(
                        onClick = { onBackupDestinationChange("folder") },
                        colors = ButtonDefaults.buttonColors(containerColor = if (individual) Color(0xFF22C55E) else Color(0xFF1E293B)),
                        shape = RoundedCornerShape(8.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text(
                            "INDIVIDUEL (DOSSIER)",
                            fontSize = 8.sp,
                            color = if (individual) Color(0xFF03170A) else Color(0xFF94A3B8),
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                Text(
                    if (backupDestination == "general") "Les fichiers vont à la racine des documents du serveur."
                    else "Dossier cible individuel : " + individualTarget.ifBlank { "à nommer ci-dessus ou ouvrir un dossier" },
                    color = Color(0xFF64748B),
                    fontSize = 8.sp,
                )
                if (localMessage != null) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        localMessage,
                        color = if (localMessageIsError) Color(0xFFF87171) else Color(0xFF34D399),
                        fontSize = 9.sp,
                    )
                }
                if (localDocuments.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            "${localDocuments.size} fichier(s) · ${selectedDocs.size} coché(s)",
                            color = Color(0xFF94A3B8),
                            fontSize = 8.sp,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(
                            onClick = { onSelectAllLocal(selectedDocs.size != localDocuments.size) },
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                        ) {
                            Text(
                                if (selectedDocs.size == localDocuments.size) "TOUT DÉCOCHER" else "TOUT COCHER",
                                color = Color(0xFF38BDF8),
                                fontSize = 8.sp,
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
                        Button(
                            onClick = { onBackupLocal(selectedDocs) },
                            enabled = !localBusy && !isUploading && selectedDocs.isNotEmpty(),
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)),
                            shape = RoundedCornerShape(8.dp),
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 4.dp),
                        ) {
                            Text(
                                if (isUploading) "ENVOI…" else "SAUVEGARDER",
                                fontSize = 8.sp,
                                color = Color(0xFF030712),
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        OutlinedButton(
                            onClick = { onSealLocal(selectedDocs) },
                            enabled = !localBusy && selectedDocs.isNotEmpty(),
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(8.dp),
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 4.dp),
                        ) { Text("COFFRE", fontSize = 8.sp, color = Color(0xFFFBBF24)) }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { onDeleteLocalSelection(selectedDocs, false) },
                            enabled = !localBusy && selectedDocs.isNotEmpty(),
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(8.dp),
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 4.dp),
                        ) { Text("SUPPR. TÉLÉPHONE", fontSize = 8.sp, color = Color(0xFFF87171)) }
                        OutlinedButton(
                            onClick = { onDeleteLocalSelection(selectedDocs, true) },
                            enabled = !localBusy && selectedDocs.isNotEmpty(),
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(8.dp),
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 4.dp),
                        ) { Text("SUPPR. TÉL. + SERVEUR", fontSize = 8.sp, color = Color(0xFFF87171)) }
                    }
                }
            }
        }

        items(visibleFolders, key = { "d:" + it }) { name ->
            val target = if (currentFolder.isBlank()) name else currentFolder + "/" + name
            Card(
                modifier = Modifier.fillMaxWidth().clickable { onOpenFolder(target) },
                colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                shape = RoundedCornerShape(10.dp),
            ) {
                Text("📁 " + name, color = Color(0xFFE2E8F0), fontSize = 10.sp, modifier = Modifier.padding(12.dp))
            }
        }

        if (visibleFolders.isEmpty() && documents.isEmpty()) {
            item(key = "docs_empty") {
                Text("Aucun document dans ce dossier du serveur.", color = Color(0xFF64748B), fontSize = 10.sp)
            }
        }

        items(documents, key = { "s:" + it.id.ifBlank { it.relativePath.ifBlank { it.name } } }) { doc ->
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
                shape = RoundedCornerShape(10.dp),
            ) {
                Column(modifier = Modifier.padding(10.dp)) {
                    Text(doc.name, color = Color(0xFFE2E8F0), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                    Text((doc.relativePath.ifBlank { doc.name }) + " · " + formatDocSize(doc.sizeBytes), color = Color(0xFF64748B), fontSize = 8.sp)
                    Spacer(modifier = Modifier.height(2.dp))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    ) {
                        TextButton(
                            onClick = { onOpen(doc) },
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) { Text("PLEIN ÉCRAN", color = Color(0xFF38BDF8), fontSize = 8.sp) }
                        TextButton(
                            onClick = { onOpenExternal(doc) },
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) { Text("AILLEURS", color = Color(0xFF94A3B8), fontSize = 8.sp) }
                        TextButton(
                            onClick = { onSeal(doc) },
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) { Text("COFFRE", color = Color(0xFFFBBF24), fontSize = 8.sp) }
                        TextButton(
                            onClick = { onDelete(doc) },
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) { Text("SUPPRIMER SERVEUR", color = Color(0xFFF87171), fontSize = 8.sp) }
                    }
                }
            }
        }

        items(localDocuments, key = { "local:" + it.key }) { entry ->
            val checked = entry.key in selectedLocalKeys
            val onServer = entry.name in serverNames
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = Color(0xFF111C33)),
                shape = RoundedCornerShape(10.dp),
            ) {
                Column(modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = checked, onCheckedChange = { onToggleLocal(entry) })
                        Column(modifier = Modifier.weight(1f)) {
                            Text(entry.name, color = Color(0xFFE2E8F0), fontSize = 9.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                            Text(
                                entry.relativePath + " · " + formatDocSize(entry.sizeBytes) +
                                    if (onServer) " · présent sur le serveur" else "",
                                color = Color(0xFF64748B),
                                fontSize = 7.sp,
                                maxLines = 1,
                            )
                        }
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    ) {
                        TextButton(
                            onClick = { onViewLocal(entry) },
                            contentPadding = PaddingValues(horizontal = 5.dp, vertical = 0.dp),
                        ) { Text("PLEIN ÉCRAN", color = Color(0xFF38BDF8), fontSize = 7.sp) }
                        TextButton(
                            onClick = { onBackupLocal(listOf(entry)) },
                            enabled = !isUploading && !localBusy,
                            contentPadding = PaddingValues(horizontal = 5.dp, vertical = 0.dp),
                        ) { Text("ENVOYER", color = Color(0xFF22C55E), fontSize = 7.sp) }
                        TextButton(
                            onClick = { onSealLocal(listOf(entry)) },
                            enabled = !localBusy,
                            contentPadding = PaddingValues(horizontal = 5.dp, vertical = 0.dp),
                        ) { Text("COFFRE", color = Color(0xFFFBBF24), fontSize = 7.sp) }
                        TextButton(
                            onClick = { onDeleteLocal(entry, false) },
                            enabled = !localBusy,
                            contentPadding = PaddingValues(horizontal = 5.dp, vertical = 0.dp),
                        ) { Text("SUPPR. TÉL.", color = Color(0xFFF87171), fontSize = 7.sp) }
                        if (onServer) {
                            TextButton(
                                onClick = { onDeleteLocal(entry, true) },
                                enabled = !localBusy,
                                contentPadding = PaddingValues(horizontal = 5.dp, vertical = 0.dp),
                            ) { Text("SUPPR. LES 2", color = Color(0xFFF87171), fontSize = 7.sp) }
                        }
                    }
                }
            }
        }
    }
}

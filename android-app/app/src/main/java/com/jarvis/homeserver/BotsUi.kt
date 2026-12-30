package com.jarvis.homeserver

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.jarvis.homeserver.network.JarvisBot
import com.jarvis.homeserver.network.JarvisBotReport
import com.jarvis.homeserver.network.JarvisBotReportLink

/* ------------------------------------------------------------------ */
/* Rapports de bots : détail plein écran, liens sources ouvrables,    */
/* relance de recherche vers la demande à l'origine du rapport.       */
/* ------------------------------------------------------------------ */

/** URL http(s) exploitable, ou null si le texte n'est pas un lien sûr. */
fun sanitizeBotUrl(raw: String): String? {
    var url = raw.trim().trimEnd('.', ',', ';', ':')
    // Les URLs réelles contiennent souvent des parenthèses équilibrées (ex. Indeed) :
    // ne retirer une parenthèse finale que si elle est orpheline (ponctuation de phrase).
    while (url.endsWith(")") && url.count { it == '(' } < url.count { it == ')' }) {
        url = url.dropLast(1).trimEnd('.', ',', ';', ':')
    }
    return if (url.startsWith("https://") || url.startsWith("http://")) url else null
}

/**
 * Retrouve les URLs d'un ancien rapport texte (format « 1. Titre\nURL\nExtrait »).
 * Les rapports récents portent leurs liens structurés ; ceci couvre l'existant.
 */
fun extractBotReportLinks(content: String): List<JarvisBotReportLink> {
    val lines = content.lines()
    val seen = mutableSetOf<String>()
    val out = mutableListOf<JarvisBotReportLink>()
    lines.forEachIndexed { idx, rawLine ->
        val line = rawLine.trim()
        val match = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE).find(line) ?: return@forEachIndexed
        val url = sanitizeBotUrl(match.value) ?: return@forEachIndexed
        if (!seen.add(url)) return@forEachIndexed
        var title = ""
        val numbered = Regex("""^\d+[.)]\s*(.+)$""").find(line)
        if (numbered != null && numbered.groupValues[1].trim() != url) {
            title = numbered.groupValues[1].trim()
        }
        if (title.isBlank() && idx > 0) {
            val prev = lines[idx - 1].trim()
            if (prev.isNotBlank() && !prev.startsWith("http") && prev.length <= 160) {
                title = prev.replace(Regex("""^\d+[.)]\s*"""), "")
            }
        }
        var snippet = ""
        val next = lines.getOrNull(idx + 1)?.trim().orEmpty()
        if (next.isNotBlank() && !next.startsWith("http") && !Regex("""^\d+[.)]\s""").containsMatchIn(next) &&
            !next.startsWith("Sources") && !next.startsWith("Données") && !next.startsWith("Outils")
        ) {
            snippet = next.replace(Regex("""\s+"""), " ").take(240)
        }
        out.add(
            JarvisBotReportLink(
                title = title.ifBlank { url }.take(160),
                url = url,
                snippet = snippet,
            )
        )
    }
    return out.take(12)
}

/** Liens du serveur, complétés par extraction du texte pour les anciens rapports. */
fun effectiveBotReportLinks(report: JarvisBotReport): List<JarvisBotReportLink> {
    val fromServer = report.links.mapNotNull { link ->
        sanitizeBotUrl(link.url)?.let { url ->
            link.copy(url = url, title = link.title.ifBlank { url })
        }
    }
    val merged = (fromServer + extractBotReportLinks(report.content)).distinctBy { it.url }
    return merged.take(12)
}

/** Requête à relancer : celle du serveur, sinon celle citée dans le texte, sinon la demande. */
fun botReportSearchQuery(report: JarvisBotReport, missionHint: String = ""): String {
    val cited = Regex("""Recherche web « ([^»]+) »""").find(report.content)?.groupValues?.getOrNull(1).orEmpty()
    val fromContent = report.content.lines().map { it.trim() }
        .firstOrNull { it.length >= 20 && !it.startsWith("Rapport") }
        .orEmpty()
    return report.query.ifBlank { cited }
        .ifBlank { report.task }
        .ifBlank { missionHint }
        .ifBlank { fromContent }
        .trim()
        .take(180)
}

/** URL de recherche pré-remplie vers un moteur, pour ouvrir la page demandée. */
fun botSearchUrl(engine: String, query: String): String {
    val q = Uri.encode(query.trim())
    return when (engine) {
        "DuckDuckGo" -> "https://duckduckgo.com/?q=$q"
        "Bing" -> "https://www.bing.com/search?q=$q"
        else -> "https://www.google.com/search?q=$q"
    }
}

/** Ouvre une page dans le navigateur du téléphone. Vrai si un lecteur a répondu. */
fun openBotUrl(context: Context, url: String): Boolean {
    val safe = sanitizeBotUrl(url) ?: return false
    return try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(safe)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: Exception) {
        false
    }
}

private fun botReportDateLabel(at: String): String = at.take(19).replace('T', ' ')

private fun botReportMetaLine(report: JarvisBotReport, linkCount: Int): String {
    val tools = if (report.toolsUsed.isEmpty()) "aucun outil" else report.toolsUsed.joinToString(", ")
    val duration = if (report.durationMs > 0) " · ${report.durationMs / 1000} s" else ""
    return "Modèle : ${report.model.ifBlank { "local" }} · Outils : $tools · Liens : $linkCount$duration"
}

@Composable
private fun BotReportCard(
    report: JarvisBotReport,
    links: List<JarvisBotReportLink>,
    searchQuery: String = "",
    onDetail: () -> Unit,
) {
    val context = LocalContext.current
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 6.dp)
            .border(1.dp, if (report.acknowledged) Color(0xFF1E293B) else Color(0xFF38BDF8).copy(alpha = 0.4f), RoundedCornerShape(10.dp)),
        colors = CardDefaults.cardColors(containerColor = if (report.acknowledged) Color(0xFF0B132B) else Color(0xFF082033)),
        shape = RoundedCornerShape(10.dp),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(report.botName, color = Color(0xFF38BDF8), fontSize = 10.sp, fontWeight = FontWeight.Bold)
                if (!report.acknowledged) {
                    Text(
                        "NON LU",
                        color = Color(0xFF03170A),
                        fontSize = 7.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.background(Color(0xFFFBBF24), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 2.dp),
                    )
                }
                Text(botReportDateLabel(report.at), color = Color(0xFF64748B), fontSize = 8.sp)
            }
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                report.content.replace('\n', ' ').trim().take(300),
                color = Color(0xFFE2E8F0),
                fontSize = 9.sp,
                maxLines = 4,
            )
            Text(botReportMetaLine(report, links.size), color = Color(0xFF64748B), fontSize = 7.sp, fontFamily = FontFamily.Monospace)
            if (!report.error.isNullOrBlank()) {
                Text("Erreur : ${report.error}", color = Color(0xFFF87171), fontSize = 8.sp)
            }
            Spacer(modifier = Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = onDetail,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF38BDF8)),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text("DÉTAILLER", fontSize = 8.sp, fontWeight = FontWeight.Bold, color = Color(0xFF030712))
                }
            }
            // Ouverture directe des premières sources, sans passer par le détail.
            links.take(2).forEachIndexed { idx, link ->
                OutlinedButton(
                    onClick = { openBotUrl(context, link.url) },
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                ) {
                    Text("OUVRIR ${idx + 1} : ${link.title.take(52)}", fontSize = 8.sp, color = Color(0xFF4ADE80), maxLines = 1)
                }
            }
            // Rapport IA sans lien stocké : accès direct aux pages par la recherche.
            if (links.isEmpty() && searchQuery.isNotBlank()) {
                OutlinedButton(
                    onClick = { openBotUrl(context, botSearchUrl("Google", searchQuery)) },
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                ) {
                    Text("VOIR LES PAGES (RECHERCHE) : ${searchQuery.take(52)}", fontSize = 8.sp, color = Color(0xFF38BDF8), maxLines = 1)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (links.isNotEmpty()) {
                    Text("${links.size} page(s) à ouvrir", color = Color(0xFF4ADE80), fontSize = 8.sp)
                }
            }
        }
    }
}

@Composable
private fun BotLinkCard(
    link: JarvisBotReportLink,
    index: Int,
    onOpen: (String) -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp).border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp)),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A)),
        shape = RoundedCornerShape(10.dp),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text("${index + 1}. ${link.title}", color = Color(0xFFE2E8F0), fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
            Text(link.url, color = Color(0xFF38BDF8), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
            if (link.snippet.isNotBlank()) {
                Spacer(modifier = Modifier.height(2.dp))
                Text(link.snippet, color = Color(0xFF94A3B8), fontSize = 8.sp)
            }
            if (link.engine.isNotBlank()) {
                Text("Source : ${link.engine}", color = Color(0xFF64748B), fontSize = 7.sp, fontFamily = FontFamily.Monospace)
            }
            Spacer(modifier = Modifier.height(4.dp))
            Button(
                onClick = { onOpen(link.url) },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF22C55E)),
                shape = RoundedCornerShape(8.dp),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text("OUVRIR LA PAGE", fontSize = 8.sp, fontWeight = FontWeight.Bold, color = Color(0xFF03170A))
            }
        }
    }
}

@Composable
private fun BotDetailSectionTitle(text: String) {
    Text(text, color = Color(0xFF00F2FE), fontSize = 9.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
}

/**
 * Détail complet d'un rapport : demande, métadonnées, rapport intégral,
 * pages sources ouvrables et relance de recherche (Google, DuckDuckGo, Bing).
 */
@Composable
fun BotReportDetailDialog(
    report: JarvisBotReport,
    missionHint: String,
    onDismiss: () -> Unit,
    onMarkRead: (String) -> Unit,
) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    var linkError by remember(report.id) { mutableStateOf<String?>(null) }
    var copied by remember(report.id) { mutableStateOf(false) }
    val links = remember(report.id, report.links, report.content) { effectiveBotReportLinks(report) }
    val searchQuery = remember(report.id, report.query, report.task, report.content, missionHint) {
        botReportSearchQuery(report, missionHint)
    }
    fun openUrl(url: String) {
        linkError = if (openBotUrl(context, url)) null else "Aucun navigateur pour ouvrir cette page : $url"
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(modifier = Modifier.fillMaxSize().background(Color(0xFF030712))) {
            Column(
                modifier = Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(12.dp),
            ) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(report.botName, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        Text("Rapport du ${botReportDateLabel(report.at)}", color = Color(0xFF94A3B8), fontSize = 9.sp)
                    }
                    Button(
                        onClick = onDismiss,
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)),
                        shape = RoundedCornerShape(8.dp),
                    ) { Text("FERMER", fontSize = 9.sp, color = Color.White) }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(botReportMetaLine(report, links.size), color = Color(0xFF64748B), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
                if (report.runId.isNotBlank()) {
                    Text("Run : ${report.runId} · ${if (report.acknowledged) "lu" else "non lu"}", color = Color(0xFF64748B), fontSize = 8.sp, fontFamily = FontFamily.Monospace)
                }
                if (!report.error.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color(0xFF3F1010)), shape = RoundedCornerShape(8.dp)) {
                        Text("Erreur : ${report.error}", color = Color(0xFFFCA5A5), fontSize = 9.sp, modifier = Modifier.padding(8.dp))
                    }
                }
                if (linkError != null) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(linkError.orEmpty(), color = Color(0xFFF87171), fontSize = 9.sp)
                }
                Spacer(modifier = Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(
                        onClick = {
                            clipboard.setText(AnnotatedString(report.content))
                            copied = true
                        },
                        shape = RoundedCornerShape(8.dp),
                    ) { Text(if (copied) "COPIÉ" else "COPIER LE RAPPORT", fontSize = 8.sp, color = Color(0xFF38BDF8)) }
                    if (!report.acknowledged) {
                        OutlinedButton(
                            onClick = { onMarkRead(report.id) },
                            shape = RoundedCornerShape(8.dp),
                        ) { Text("MARQUER LU", fontSize = 8.sp, color = Color(0xFFFBBF24)) }
                    }
                }
                if (report.task.isNotBlank()) {
                    Spacer(modifier = Modifier.height(12.dp))
                    BotDetailSectionTitle("DEMANDE À L'ORIGINE")
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(report.task, color = Color(0xFFE2E8F0), fontSize = 10.sp)
                }
                Spacer(modifier = Modifier.height(12.dp))
                BotDetailSectionTitle("PAGES À OUVRIR (${links.size})")
                Spacer(modifier = Modifier.height(4.dp))
                if (links.isEmpty()) {
                    Text(
                        "Aucun lien source dans ce rapport. Relancez la recherche ci-dessous avec la demande d'origine.",
                        color = Color(0xFF94A3B8),
                        fontSize = 9.sp,
                    )
                } else {
                    links.forEachIndexed { index, link ->
                        BotLinkCard(link = link, index = index, onOpen = { openUrl(it) })
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                BotDetailSectionTitle("RELANCER LA RECHERCHE")
                Spacer(modifier = Modifier.height(4.dp))
                if (searchQuery.isBlank()) {
                    Text("Aucune demande exploitable pour construire une recherche.", color = Color(0xFF94A3B8), fontSize = 9.sp)
                } else {
                    Text("« $searchQuery »", color = Color(0xFFE2E8F0), fontSize = 9.sp)
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("Google", "DuckDuckGo", "Bing").forEach { engine ->
                            Button(
                                onClick = { openUrl(botSearchUrl(engine, searchQuery)) },
                                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)),
                                shape = RoundedCornerShape(8.dp),
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            ) { Text(engine.uppercase(), fontSize = 8.sp, color = Color.White) }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                BotDetailSectionTitle("RAPPORT COMPLET")
                Spacer(modifier = Modifier.height(4.dp))
                SelectionContainer {
                    Text(report.content, color = Color(0xFFF1F5F9), fontSize = 11.sp)
                }
                Spacer(modifier = Modifier.height(24.dp))
            }
        }
    }
}

/**
 * Onglet OBSERVATION : état des bots et rapports détaillables.
 * Chaque rapport se déplie en plein écran avec ses pages sources ouvrables
 * et un accès direct aux moteurs de recherche sur la demande d'origine.
 */
@Composable
fun BotsObservationTabContent(
    bots: List<JarvisBot>,
    reports: List<JarvisBotReport>,
    isBusy: Boolean,
    message: String?,
    isError: Boolean,
    onRefresh: () -> Unit,
    onAck: (List<String>) -> Unit,
    onRun: (JarvisBot) -> Unit,
) {
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Color(0xFF00F2FE),
        unfocusedBorderColor = Color(0xFF1E293B),
        focusedContainerColor = Color(0xFF0F172A),
        unfocusedContainerColor = Color(0xFF0F172A),
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White,
        focusedLabelColor = Color(0xFF00F2FE),
        unfocusedLabelColor = Color(0xFF94A3B8),
        cursorColor = Color(0xFF00F2FE),
    )
    var selectedReportId by remember { mutableStateOf<String?>(null) }
    var reportFilter by remember { mutableStateOf("") }
    var filterMode by remember { mutableStateOf("all") }
    val pending = reports.filter { !it.acknowledged }
    val linksByReportId = remember(reports) {
        reports.associate { it.id to effectiveBotReportLinks(it) }
    }
    val needle = reportFilter.trim().lowercase()
    val visibleReports = reports.filter { report ->
        val modeOk = when (filterMode) {
            "pending" -> !report.acknowledged
            "links" -> (linksByReportId[report.id]?.isNotEmpty() == true)
            else -> true
        }
        val textOk = needle.isEmpty() ||
            "${report.botName} ${report.content} ${report.task} ${report.query}".lowercase().contains(needle)
        modeOk && textOk
    }

    Column(modifier = Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("OBSERVATION DES BOTS", color = Color(0xFF00F2FE), fontSize = 12.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            Button(onClick = onRefresh, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0284C7)), shape = RoundedCornerShape(8.dp)) { Text("ACTUALISER", fontSize = 9.sp, color = Color.White) }
        }
        Spacer(modifier = Modifier.height(6.dp))
        if (message != null) {
            Text(message, color = if (isError) Color(0xFFF87171) else Color(0xFF38BDF8), fontSize = 10.sp)
            Spacer(modifier = Modifier.height(6.dp))
        }
        Text("ÉTAT (${bots.size})", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
        Spacer(modifier = Modifier.height(4.dp))
        bots.forEach { bot ->
            Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("${bot.name} — ${bot.mission.take(60)}", color = Color.White, fontSize = 10.sp)
                    Text("dernier : ${bot.lastRunAt?.take(19)?.replace('T', ' ') ?: "jamais"} | ${bot.lastStatus ?: "-"}", color = Color(0xFF64748B), fontSize = 8.sp)
                }
                Button(onClick = { onRun(bot) }, enabled = !isBusy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF334155)), shape = RoundedCornerShape(8.dp)) { Text("RUN", fontSize = 8.sp, color = Color.White) }
            }
        }
        Spacer(modifier = Modifier.height(10.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("RAPPORTS (${reports.size}) — ${pending.size} non lu(s)", color = Color(0xFF64748B), fontSize = 9.sp, fontFamily = FontFamily.Monospace)
            if (pending.isNotEmpty()) {
                TextButton(onClick = { onAck(pending.map { it.id }) }) { Text("Marquer lus", color = Color(0xFF38BDF8), fontSize = 9.sp) }
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        OutlinedTextField(
            value = reportFilter,
            onValueChange = { reportFilter = it },
            singleLine = true,
            label = { Text("Rechercher dans les rapports (bot, demande, lien…)", fontSize = 9.sp) },
            modifier = Modifier.fillMaxWidth(),
            colors = fieldColors,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("all" to "TOUS", "pending" to "NON LUS", "links" to "AVEC LIENS").forEach { (mode, label) ->
                val active = filterMode == mode
                Button(
                    onClick = { filterMode = mode },
                    colors = ButtonDefaults.buttonColors(containerColor = if (active) Color(0xFF22C55E) else Color(0xFF1E293B)),
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                ) {
                    Text(label, fontSize = 8.sp, fontWeight = FontWeight.Bold, color = if (active) Color(0xFF03170A) else Color(0xFF94A3B8))
                }
            }
            Spacer(modifier = Modifier.width(4.dp))
            Text("${visibleReports.size} affiché(s)", color = Color(0xFF64748B), fontSize = 8.sp, modifier = Modifier.align(Alignment.CenterVertically))
        }
        Spacer(modifier = Modifier.height(6.dp))
        if (reports.isEmpty()) {
            Text("Aucun rapport pour l'instant. Lancez un bot ou attendez son passage au repos.", color = Color(0xFF64748B), fontSize = 10.sp)
        } else if (visibleReports.isEmpty()) {
            Text("Aucun rapport ne correspond au filtre.", color = Color(0xFF64748B), fontSize = 10.sp)
        }
        visibleReports.forEach { report ->
            BotReportCard(
                report = report,
                links = linksByReportId[report.id] ?: emptyList(),
                searchQuery = botReportSearchQuery(report, bots.firstOrNull { it.id == report.botId }?.mission.orEmpty()),
                onDetail = { selectedReportId = report.id },
            )
        }
        Spacer(modifier = Modifier.height(120.dp))
    }

    val selectedReport = reports.firstOrNull { it.id == selectedReportId }
    if (selectedReport != null) {
        val missionHint = bots.firstOrNull { it.id == selectedReport.botId }?.mission.orEmpty()
        BotReportDetailDialog(
            report = selectedReport,
            missionHint = missionHint,
            onDismiss = { selectedReportId = null },
            onMarkRead = { id -> onAck(listOf(id)) },
        )
    }
}

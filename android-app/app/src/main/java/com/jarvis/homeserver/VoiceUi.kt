package com.jarvis.homeserver

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.jarvis.homeserver.voice.VoicePhase

private val JarvisCyan = Color(0xFF00F2FE)
private val JarvisDeep = Color(0xFF030712)

private fun phaseLabel(phase: VoicePhase): String = when (phase) {
    VoicePhase.IDLE -> "PRÊT"
    VoicePhase.LISTENING -> "ÉCOUTE"
    VoicePhase.THINKING -> "RÉFLEXION"
    VoicePhase.SPEAKING -> "RÉPONSE"
    VoicePhase.PAUSED -> "PAUSE"
    VoicePhase.UNAVAILABLE -> "INDISPONIBLE"
}

private fun phaseColor(phase: VoicePhase): Color = when (phase) {
    VoicePhase.IDLE -> Color(0xFF94A3B8)
    VoicePhase.LISTENING -> Color(0xFF4ADE80)
    VoicePhase.THINKING -> JarvisCyan
    VoicePhase.SPEAKING -> Color(0xFF38BDF8)
    VoicePhase.PAUSED -> Color(0xFFFACC15)
    VoicePhase.UNAVAILABLE -> Color(0xFFF87171)
}

/**
 * Panneau d'appel vocal : le texte s'écrit pendant la parole, il est interprété au silence,
 * puis l'écoute reprend après la réponse. Aucun contenu n'est inventé si le moteur se tait.
 */
@Composable
fun VoiceCallPanel(
    phase: VoicePhase,
    active: Boolean,
    micGranted: Boolean,
    partial: String,
    transcript: String,
    lastReply: String?,
    notice: String?,
    onToggle: () -> Unit,
    onRequestMic: () -> Unit,
    onOpenGuide: () -> Unit,
) {
    val accent = phaseColor(phase)
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, accent.copy(alpha = 0.45f), RoundedCornerShape(14.dp)),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF071120)),
        shape = RoundedCornerShape(14.dp),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "APPEL VOCAL",
                    color = JarvisCyan,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(accent.copy(alpha = 0.16f))
                        .border(1.dp, accent.copy(alpha = 0.5f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = phaseLabel(phase),
                        color = accent,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            // Zone de dictée : partiels en direct, puis dernière phrase, puis réponse.
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xFF020617))
                    .border(1.dp, Color(0xFF1E293B), RoundedCornerShape(10.dp))
                    .padding(horizontal = 8.dp, vertical = 7.dp),
            ) {
                when {
                    partial.isNotBlank() -> Column {
                        Text(
                            text = "VOUS — EN DIRECT",
                            color = Color(0xFF4ADE80),
                            fontSize = 8.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                        Text(
                            text = partial,
                            color = Color.White,
                            fontSize = 12.sp,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    transcript.isNotBlank() -> Column {
                        Text(
                            text = "VOUS",
                            color = Color(0xFF4ADE80),
                            fontSize = 8.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                        Text(
                            text = "« $transcript »",
                            color = Color(0xFFE2E8F0),
                            fontSize = 11.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (!lastReply.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "JARVIS",
                                color = JarvisCyan,
                                fontSize = 8.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                            Text(
                                text = lastReply,
                                color = Color(0xFFCBD5E1),
                                fontSize = 10.sp,
                                maxLines = 4,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    !lastReply.isNullOrBlank() -> Column {
                        Text(
                            text = "JARVIS",
                            color = JarvisCyan,
                            fontSize = 8.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                        Text(
                            text = lastReply,
                            color = Color(0xFFCBD5E1),
                            fontSize = 10.sp,
                            maxLines = 4,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    else -> Text(
                        text = "Touchez le micro et parlez. Le texte s'écrit pendant la phrase, " +
                            "puis JARVIS l'interprète dès que vous vous taisez.",
                        color = Color(0xFF64748B),
                        fontSize = 10.sp,
                    )
                }
            }

            if (!notice.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(5.dp))
                Text(text = notice, color = Color(0xFFFACC15), fontSize = 9.sp)
            }

            Spacer(modifier = Modifier.height(8.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                VoiceMicButton(
                    listening = phase == VoicePhase.LISTENING,
                    active = active,
                    enabled = micGranted,
                    onClick = onToggle,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = when {
                            !micGranted -> "MICROPHONE NON AUTORISÉ"
                            active -> "MODE APPEL ACTIF — touchez pour couper"
                            else -> "TOUCHEZ POUR PARLER"
                        },
                        color = if (!micGranted) Color(0xFFF87171) else Color.White,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                    Text(
                        text = when {
                            !micGranted ->
                                "Android exige l'autorisation « Microphone » pour la dictée."
                            phase == VoicePhase.THINKING ->
                                "Phrase terminée : JARVIS interprète, réponse dès qu'elle est prête."
                            phase == VoicePhase.SPEAKING ->
                                "JARVIS répond à voix haute, puis je reprends l'écoute."
                            active ->
                                "Silence détecté = phrase terminée. Dites « stop » ou touchez pour couper."
                            else ->
                                "La dictée reste locale jusqu'à l'envoi de la phrase au serveur."
                        },
                        color = Color(0xFF64748B),
                        fontSize = 8.sp,
                    )
                }
            }

            if (!micGranted) {
                Spacer(modifier = Modifier.height(6.dp))
                Button(
                    onClick = onRequestMic,
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF22C55E)),
                    shape = RoundedCornerShape(9.dp),
                ) {
                    Text(
                        "AUTORISER LE MICROPHONE",
                        color = Color(0xFF03170A),
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onOpenGuide) {
                    Text(
                        "GUIDE DE PRISE EN MAIN",
                        color = Color(0xFF38BDF8),
                        fontSize = 8.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }
        }
    }
}

/** Bouton micro avec anneaux animés pendant l'écoute réelle. */
@Composable
private fun VoiceMicButton(
    listening: Boolean,
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val transition = rememberInfiniteTransition(label = "voiceMic")
    val pulse by transition.animateFloat(
        initialValue = 0.82f,
        targetValue = 1.12f,
        animationSpec = infiniteRepeatable(
            animation = tween(900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "voicePulse",
    )
    val spin by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(2800, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "voiceSpin",
    )

    val ringColor = when {
        !enabled -> Color(0xFF475569)
        listening -> Color(0xFF4ADE80)
        active -> Color(0xFF38BDF8)
        else -> JarvisCyan
    }

    Box(
        modifier = Modifier
            .size(74.dp)
            .clickable(enabled = enabled) { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        if (listening) {
            Canvas(modifier = Modifier.size(74.dp)) {
                val radius = size.minDimension / 2f
                drawCircle(
                    color = ringColor.copy(alpha = 0.22f),
                    radius = radius * pulse,
                    style = Stroke(width = 3f),
                )
                drawCircle(
                    color = ringColor.copy(alpha = 0.12f),
                    radius = radius * 0.72f,
                    style = Stroke(width = 2f),
                )
            }
        }
        Box(
            modifier = Modifier
                .size(54.dp)
                .clip(CircleShape)
                .background(
                    Brush.radialGradient(
                        colors = if (enabled) {
                            listOf(Color(0xFFE0F2FE), ringColor, Color(0xFF0369A1))
                        } else {
                            listOf(Color(0xFF334155), Color(0xFF1E293B))
                        }
                    )
                )
                .border(2.dp, if (enabled) Color.White.copy(alpha = 0.85f) else Color(0xFF475569), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = if (listening) "■" else "MIC",
                color = if (enabled) JarvisDeep else Color(0xFF94A3B8),
                fontSize = if (listening) 18.sp else 11.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
            )
        }
    }
}

/**
 * Prise en main guidée en six étapes. Chaque étape affiche un statut réel :
 * liaison testée, micro accordé, voix active, contacts autorisés, annuaire
 * rempli, Alexa détectée. Aucun statut n'est annoncé sans preuve.
 */
@Composable
fun OnboardingDialog(
    serverUrl: String,
    onServerUrlChange: (String) -> Unit,
    probeMessage: String?,
    probeOk: Boolean,
    probing: Boolean,
    micGranted: Boolean,
    contactsGranted: Boolean,
    messengerCount: Int,
    alexaReady: Boolean,
    voicePhase: VoicePhase,
    onProbe: () -> Unit,
    onSaveServer: () -> Unit,
    onRequestMic: () -> Unit,
    onRequestContacts: () -> Unit,
    onToggleVoice: () -> Unit,
    onTestCall: () -> Unit,
    onTestAlexa: () -> Unit,
    onOpenDirectory: () -> Unit,
    onFinish: () -> Unit,
) {
    var step by remember { mutableStateOf(0) }
    val titles = listOf("LIAISON", "MICROPHONE", "VOIX", "APPEL", "MESSENGER", "ALEXA")
    val okStates = listOf(
        probeOk,
        micGranted,
        voicePhase != VoicePhase.IDLE,
        contactsGranted,
        messengerCount > 0,
        alexaReady,
    )
    val verified = okStates.count { it }

    Dialog(
        onDismissRequest = { },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = false,
            dismissOnClickOutside = false,
        ),
    ) {
        Surface(
            color = JarvisTheme.Deep.copy(alpha = 0.97f),
            modifier = Modifier.fillMaxSize(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text(
                            "J.A.R.V.I.S.",
                            color = JarvisTheme.Cyan,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace,
                        )
                        Text(
                            "PRISE EN MAIN GUIDÉE",
                            color = JarvisTheme.TextSecondary,
                            fontSize = 9.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    Badge(text = "$verified/6 VÉRIFIÉES", color = JarvisTheme.Ok)
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(JarvisTheme.Border),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(verified / 6f)
                            .height(4.dp)
                            .clip(RoundedCornerShape(2.dp))
                            .background(JarvisTheme.Ok),
                    )
                }

                Text(
                    text = "ÉTAPE ${step + 1}/6 — ${titles[step]}",
                    color = JarvisTheme.TextMuted,
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace,
                )

                StepCard(index = "${step + 1}", title = titles[step], ok = okStates[step]) {
                    when (step) {
                        0 -> OnboardingServerStep(
                            serverUrl = serverUrl,
                            onServerUrlChange = onServerUrlChange,
                            probeMessage = probeMessage,
                            probeOk = probeOk,
                            probing = probing,
                            onProbe = onProbe,
                            onSaveServer = onSaveServer,
                        )
                        1 -> OnboardingMicStep(micGranted = micGranted, onRequestMic = onRequestMic)
                        2 -> OnboardingVoiceStep(voicePhase = voicePhase, onToggleVoice = onToggleVoice)
                        3 -> OnboardingCallStep(
                            contactsGranted = contactsGranted,
                            onRequestContacts = onRequestContacts,
                            onTestCall = onTestCall,
                        )
                        4 -> OnboardingMessengerStep(
                            count = messengerCount,
                            onOpenDirectory = onOpenDirectory,
                        )
                        else -> OnboardingAlexaStep(ready = alexaReady, onTestAlexa = onTestAlexa)
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = { if (step > 0) step -= 1 },
                        enabled = step > 0,
                    ) {
                        Text(
                            "PRÉCÉDENT",
                            color = if (step > 0) JarvisTheme.TextSecondary else JarvisTheme.TextMuted,
                            fontSize = 9.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    JarvisButton(
                        text = if (step == 5) "COMMENCER" else "SUIVANT",
                        onClick = { if (step == 5) onFinish() else step += 1 },
                        accent = JarvisTheme.Cyan,
                    )
                }
                Text(
                    text = "Le serveur ne réveille pas le téléphone : les messages sont lus à la demande, jamais poussés.",
                    color = JarvisTheme.TextMuted,
                    fontSize = 8.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }
    }
}

@Composable
private fun OnboardingServerStep(
    serverUrl: String,
    onServerUrlChange: (String) -> Unit,
    probeMessage: String?,
    probeOk: Boolean,
    probing: Boolean,
    onProbe: () -> Unit,
    onSaveServer: () -> Unit,
) {
    Text(
        text = "Adresse du serveur domestique, par exemple http://192.168.1.187:3000. " +
            "USB : adb reverse, adresse http://127.0.0.1:3000.",
        color = JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    OutlinedTextField(
        value = serverUrl,
        onValueChange = onServerUrlChange,
        placeholder = {
            Text("http://192.168.1.187:3000", color = JarvisTheme.TextMuted, fontSize = 10.sp)
        },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        colors = jarvisFieldColors(JarvisTheme.Cyan),
        shape = RoundedCornerShape(10.dp),
        keyboardOptions = KeyboardOptions(
            keyboardType = KeyboardType.Uri,
            imeAction = ImeAction.Done,
        ),
    )
    Spacer(modifier = Modifier.height(6.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        JarvisButton(
            text = if (probing) "EN COURS…" else "TESTER",
            onClick = onProbe,
            accent = JarvisTheme.CyanDeep,
            enabled = !probing && serverUrl.isNotBlank(),
            compact = true,
        )
        JarvisButton(
            text = "ENREGISTRER",
            onClick = onSaveServer,
            enabled = !probing && serverUrl.isNotBlank(),
            compact = true,
        )
    }
    if (!probeMessage.isNullOrBlank()) {
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = probeMessage,
            color = if (probeOk) JarvisTheme.Ok else JarvisTheme.Danger,
            fontSize = 10.sp,
            fontFamily = FontFamily.Monospace,
        )
    }
}

@Composable
private fun OnboardingMicStep(micGranted: Boolean, onRequestMic: () -> Unit) {
    Text(
        text = if (micGranted) {
            "Autorisation accordée par Android. La dictée peut démarrer."
        } else {
            "Android doit autoriser le microphone. Le clavier reste utilisable sinon."
        },
        color = if (micGranted) JarvisTheme.Ok else JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    if (!micGranted) {
        Spacer(modifier = Modifier.height(6.dp))
        JarvisButton(
            text = "AUTORISER LE MICROPHONE",
            onClick = onRequestMic,
            accent = JarvisTheme.Ok,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun OnboardingVoiceStep(voicePhase: VoicePhase, onToggleVoice: () -> Unit) {
    val active = voicePhase == VoicePhase.LISTENING ||
        voicePhase == VoicePhase.THINKING ||
        voicePhase == VoicePhase.SPEAKING
    Text(
        text = if (active) {
            "Dictée active : parlez, JARVIS transcrit puis répond à voix haute."
        } else {
            "Touchez le micro : JARVIS transcrit pendant la parole, répond au silence, " +
                "puis réécoute."
        },
        color = if (active) JarvisTheme.Ok else JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    if (voicePhase == VoicePhase.UNAVAILABLE) {
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "Aucun service de reconnaissance vocale détecté sur cet appareil.",
            color = JarvisTheme.Danger,
            fontSize = 9.sp,
            fontFamily = FontFamily.Monospace,
        )
    }
    Spacer(modifier = Modifier.height(6.dp))
    JarvisButton(
        text = if (active) "ARRÊTER LE TEST" else "DÉMARRER LE TEST",
        onClick = onToggleVoice,
        accent = if (active) JarvisTheme.Danger else JarvisTheme.Cyan,
    )
}

@Composable
private fun OnboardingCallStep(
    contactsGranted: Boolean,
    onRequestContacts: () -> Unit,
    onTestCall: () -> Unit,
) {
    Text(
        text = "APPELER ouvre le clavier téléphonique prérempli. Aucun appel n'est passé " +
            "sans validation.",
        color = JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    if (contactsGranted) {
        Text(
            text = "Contacts autorisés : la résolution des noms est active.",
            color = JarvisTheme.Ok,
            fontSize = 10.sp,
        )
    } else {
        JarvisButton(
            text = "AUTORISER LES CONTACTS",
            onClick = onRequestContacts,
            accent = JarvisTheme.Warn,
        )
    }
    Spacer(modifier = Modifier.height(6.dp))
    JarvisButton(
        text = "TESTER LE CLAVIER",
        onClick = onTestCall,
        accent = JarvisTheme.CyanDeep,
        compact = true,
    )
}

@Composable
private fun OnboardingMessengerStep(count: Int, onOpenDirectory: () -> Unit) {
    Text(
        text = "L'annuaire conserve des liens publics messenger.com, sans compte ni mot de passe.",
        color = JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    Text(
        text = if (count == 0) {
            "Aucun contact enregistré pour l'instant."
        } else {
            "$count contact(s) enregistré(s)."
        },
        color = if (count == 0) JarvisTheme.Warn else JarvisTheme.Ok,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    JarvisButton(
        text = "OUVRIR L'ANNUAIRE",
        onClick = onOpenDirectory,
        accent = JarvisTheme.Violet,
    )
}

@Composable
private fun OnboardingAlexaStep(ready: Boolean, onTestAlexa: () -> Unit) {
    Text(
        text = "Les demandes sont transmises à l'application Alexa du téléphone, sans compte ni secret.",
        color = JarvisTheme.TextSecondary,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    Text(
        text = if (ready) {
            "Application Alexa détectée."
        } else {
            "Alexa absente ou désactivée : le repli assistant système sera utilisé."
        },
        color = if (ready) JarvisTheme.Ok else JarvisTheme.Warn,
        fontSize = 10.sp,
    )
    Spacer(modifier = Modifier.height(6.dp))
    JarvisButton(
        text = "TESTER ALEXA",
        onClick = onTestAlexa,
        accent = JarvisTheme.Warn,
    )
}

@Composable
private fun StepCard(
    index: String,
    title: String,
    ok: Boolean,
    content: @Composable () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, JarvisTheme.Border, RoundedCornerShape(12.dp)),
        colors = CardDefaults.cardColors(containerColor = JarvisTheme.Surface),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(20.dp)
                            .clip(CircleShape)
                            .background(JarvisTheme.Cyan.copy(alpha = 0.16f))
                            .border(
                                1.dp,
                                JarvisTheme.Cyan.copy(alpha = 0.5f),
                                CircleShape,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = index,
                            color = JarvisTheme.Cyan,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = title,
                        color = JarvisTheme.TextPrimary,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
                StatusPill(ok = ok)
            }
            Spacer(modifier = Modifier.height(8.dp))
            content()
        }
    }
}

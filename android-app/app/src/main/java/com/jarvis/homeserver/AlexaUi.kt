package com.jarvis.homeserver

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private const val ALEXA_PACKAGE = "com.amazon.dee.app"

/** Vrai si l'application Alexa peut recevoir une demande sur cet appareil. */
fun isAlexaAvailable(context: Context): Boolean {
    val ask = Intent(Intent.ACTION_PROCESS_TEXT).apply {
        type = "text/plain"
        component = ComponentName(
            ALEXA_PACKAGE,
            "com.amazon.alexa.voice.handsfree.features.AskAlexaShareSheetActivity",
        )
    }
    if (context.packageManager.resolveActivity(ask, 0) != null) return true
    return context.packageManager.getLaunchIntentForPackage(ALEXA_PACKAGE) != null
}

/**
 * Transmet une demande à l'application Alexa du téléphone.
 *
 * Aucun compte, aucun jeton, aucun appel réseau depuis JARVIS : on utilise
 * l'activité « Ask Alexa » exportée par l'application installée, via
 * ACTION_PROCESS_TEXT. Repli : ouverture de l'application ou de l'assistant système.
 * La demande est affichée localement, jamais envoyée au serveur JARVIS.
 */
fun askAlexa(context: Context, request: String): String {
    val text = request.trim()
    if (text.isBlank()) return "Saisissez une demande pour Alexa."

    val askActivities = listOf(
        "com.amazon.alexa.voice.handsfree.features.AskAlexaShareSheetActivity",
        "com.amazon.alexa.voice.handsfree.features.AskAlexaActivity",
    )
    for (activity in askActivities) {
        val intent = Intent(Intent.ACTION_PROCESS_TEXT).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_PROCESS_TEXT, text)
            putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
            component = ComponentName(ALEXA_PACKAGE, activity)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (context.packageManager.resolveActivity(intent, 0) != null) {
            context.startActivity(intent)
            return "Demande transmise à Alexa : « $text »"
        }
    }

    val launchIntent = context.packageManager.getLaunchIntentForPackage(ALEXA_PACKAGE)
    if (launchIntent != null) {
        context.startActivity(launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return "Alexa ouverte. Énoncez : « $text »"
    }

    val assist = Intent(Intent.ACTION_ASSIST).apply {
        putExtra(Intent.EXTRA_TEXT, text)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (context.packageManager.resolveActivity(assist, 0) != null) {
        context.startActivity(assist)
        return "Assistant ouvert avec : « $text »"
    }
    return "Aucune application Alexa détectée sur cet appareil."
}

/** Panneau domotique : une demande, transmise à l'application Alexa locale. */
@Composable
fun AlexaPanel(
    input: String,
    message: String?,
    isError: Boolean,
    onInputChange: (String) -> Unit,
    onSend: () -> Unit,
) {
    SectionCard(
        title = "DOMOTIQUE ALEXA",
        badge = "SANS COMPTE — SANS SECRET",
        accent = JarvisTheme.Warn,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = input,
                onValueChange = onInputChange,
                placeholder = {
                    Text(
                        "Ex. allume la lampe du salon",
                        color = JarvisTheme.TextMuted,
                        fontSize = 10.sp,
                    )
                },
                modifier = Modifier.weight(1f),
                colors = jarvisFieldColors(JarvisTheme.Warn),
                shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            )
            JarvisButton(
                text = "ENVOYER",
                onClick = onSend,
                accent = JarvisTheme.Warn,
                compact = true,
            )
        }

        if (message != null) {
            Spacer(modifier = Modifier.height(7.dp))
            Text(
                message,
                color = if (isError) JarvisTheme.Danger else JarvisTheme.Warn,
                fontSize = 9.sp,
                fontFamily = FontFamily.Monospace,
            )
        }
    }
}

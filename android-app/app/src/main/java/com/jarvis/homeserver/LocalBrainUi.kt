package com.jarvis.homeserver

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Panneau de pilotage du cerveau local : mémoire, fonctions, réponses et notes hors serveur. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LocalBrainTabContent(
    isConnected: Boolean,
    onExecute: (String) -> Unit,
) {
    var input by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, JarvisTheme.Border, RoundedCornerShape(12.dp))
            .background(JarvisTheme.Surface.copy(alpha = 0.9f), RoundedCornerShape(12.dp))
            .padding(14.dp),
    ) {
        Text(
            text = "CERVEAU LOCAL",
            color = JarvisTheme.Cyan,
            fontFamily = FontFamily.Monospace,
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = if (isConnected) {
                "Serveur joignable. Le cerveau local reste disponible en repli immédiat."
            } else {
                "Hors ligne. Mémoire, fonctions, réponses et ordres Android s'exécutent sur le téléphone."
            },
            color = if (isConnected) JarvisTheme.TextSecondary else JarvisTheme.Warn,
            fontSize = 11.sp,
            lineHeight = 15.sp,
        )
        Spacer(modifier = Modifier.height(10.dp))

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            listOf(
                "statut hors ligne",
                "aide hors ligne",
                "briefing local",
                "montre ta memoire",
                "memoire par attribut",
                "mini audit",
                "liste mes fonctions",
                "liste mes reponses",
                "mes notes locales",
            ).forEach { cmd ->
                Text(
                    text = cmd,
                    color = JarvisTheme.TextPrimary,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 10.sp,
                    modifier = Modifier
                        .clickable { onExecute(cmd) }
                        .border(1.dp, JarvisTheme.Border, RoundedCornerShape(8.dp))
                        .background(JarvisTheme.SurfaceAlt, RoundedCornerShape(8.dp))
                        .padding(horizontal = 9.dp, vertical = 6.dp),
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        OutlinedTextField(
            value = input,
            onValueChange = { input = it },
            label = { Text("Ordre local ou programme", fontSize = 11.sp) },
            singleLine = false,
            minLines = 2,
            maxLines = 4,
            textStyle = androidx.compose.ui.text.TextStyle(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = {
                val v = input.trim()
                if (v.isNotEmpty()) {
                    onExecute(v)
                    input = ""
                }
            }),
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Button(
                onClick = {
                    val v = input.trim()
                    if (v.isNotEmpty()) {
                        onExecute(v)
                        input = ""
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = JarvisTheme.CyanDeep),
            ) {
                Text("EXÉCUTER", color = JarvisTheme.TextPrimary, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
            }
        }

        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = "Syntaxe : « souviens-toi que ... » · « quand je dis briefing fais donne l'heure puis dis Bonjour Monsieur » · « quand je dis salue * fais dis Bonjour * » · « quand je demande ..., réponds ... ».",
            color = JarvisTheme.TextMuted,
            fontSize = 10.sp,
            lineHeight = 14.sp,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "Aucun secret (mot de passe, code, PIN, clé) n'est mémorisé. Les ordres serveur sont conservés en file jusqu'à la reconnexion, sans invention.",
            color = JarvisTheme.TextSecondary,
            fontSize = 10.sp,
            lineHeight = 14.sp,
        )
    }
}

package com.jarvis.homeserver

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Socle visuel unique de JARVIS. Toute nouvelle carte ou panneau passe par
 * `SectionCard` et `JarvisButton` : une seule hiérarchie, un seul rythme.
 */
object JarvisTheme {
    val Deep = Color(0xFF04070F)
    val Surface = Color(0xFF0B1120)
    val SurfaceAlt = Color(0xFF111B2E)
    val Border = Color(0xFF1D2A44)
    val Cyan = Color(0xFF22D3EE)
    val CyanDeep = Color(0xFF0E7490)
    val TextPrimary = Color(0xFFE8EEF7)
    val TextSecondary = Color(0xFF9FB0C7)
    val TextMuted = Color(0xFF6B7C96)
    val Ok = Color(0xFF4ADE80)
    val Warn = Color(0xFFFBBF24)
    val Danger = Color(0xFFF87171)
    val Violet = Color(0xFFA78BFA)
}

/** Carte de section : point d'accent, titre, badge, contenu. */
@Composable
fun SectionCard(
    title: String,
    badge: String? = null,
    accent: Color = JarvisTheme.Cyan,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, accent.copy(alpha = 0.26f), RoundedCornerShape(14.dp)),
        colors = CardDefaults.cardColors(containerColor = JarvisTheme.Surface.copy(alpha = 0.92f)),
        shape = RoundedCornerShape(14.dp),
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
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(accent)
                    )
                    Spacer(modifier = Modifier.width(7.dp))
                    Text(
                        title,
                        color = accent,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
                if (badge != null) Badge(text = badge, color = accent)
            }
            Spacer(modifier = Modifier.height(9.dp))
            content()
        }
    }
}

/** Petit libellé d'état dans une carte. */
@Composable
fun Badge(text: String, color: Color = JarvisTheme.TextSecondary) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(color.copy(alpha = 0.12f))
            .border(1.dp, color.copy(alpha = 0.28f), RoundedCornerShape(8.dp))
            .padding(horizontal = 7.dp, vertical = 3.dp),
    ) {
        Text(
            text,
            color = color,
            fontSize = 8.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace,
        )
    }
}

/** Bouton JARVIS : une seule forme, un accent libre. */
@Composable
fun JarvisButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    accent: Color = JarvisTheme.Cyan,
    enabled: Boolean = true,
    compact: Boolean = false,
) {
    Button(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        shape = RoundedCornerShape(9.dp),
        contentPadding = PaddingValues(
            horizontal = if (compact) 10.dp else 14.dp,
            vertical = if (compact) 7.dp else 10.dp,
        ),
        colors = ButtonDefaults.buttonColors(
            containerColor = accent,
            contentColor = JarvisTheme.Deep,
            disabledContainerColor = Color(0xFF1B2537),
            disabledContentColor = Color(0xFF5E6E87),
        ),
    ) {
        Text(
            text,
            fontSize = if (compact) 8.sp else 9.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace,
        )
    }
}

/** Pastille de statut : vérifié ou à configurer, jamais de faux succès. */
@Composable
fun StatusPill(ok: Boolean, okLabel: String = "VÉRIFIÉ", pendingLabel: String = "À CONFIGURER") {
    val color = if (ok) JarvisTheme.Ok else JarvisTheme.Warn
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(color.copy(alpha = 0.12f))
            .border(1.dp, color.copy(alpha = 0.32f), RoundedCornerShape(8.dp))
            .padding(horizontal = 7.dp, vertical = 3.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(5.dp)
                    .clip(CircleShape)
                    .background(color)
            )
            Spacer(modifier = Modifier.width(4.dp))
            Text(
                if (ok) okLabel else pendingLabel,
                color = color,
                fontSize = 8.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
            )
        }
    }
}

/** Couleurs de champ unifiées, accent libre. */
@Composable
fun jarvisFieldColors(accent: Color = JarvisTheme.Cyan) =
    OutlinedTextFieldDefaults.colors(
        focusedBorderColor = accent,
        unfocusedBorderColor = JarvisTheme.Border,
        focusedContainerColor = JarvisTheme.SurfaceAlt,
        unfocusedContainerColor = JarvisTheme.Deep,
        focusedTextColor = JarvisTheme.TextPrimary,
        unfocusedTextColor = JarvisTheme.TextPrimary,
        cursorColor = accent,
        focusedPlaceholderColor = JarvisTheme.TextMuted,
        unfocusedPlaceholderColor = JarvisTheme.TextMuted,
    )

/** Couleurs de bouton texte discrètes. */
@Composable
fun jarvisTextButtonColors(accent: Color = JarvisTheme.Cyan) =
    ButtonDefaults.textButtonColors(contentColor = accent)

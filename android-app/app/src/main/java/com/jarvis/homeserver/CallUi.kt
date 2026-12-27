package com.jarvis.homeserver

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat

/** Contact résolu, ou numéro saisi directement. */
data class ContactHit(val name: String, val number: String)

/**
 * Résout un nom ou un numéro. Un numéro de 6 chiffres minimum est utilisé tel quel.
 * La lecture des contacts n'est faite que si Android l'a accordée.
 */
fun resolveContact(context: Context, query: String): ContactHit? {
    val raw = query.trim().trim('"', '«', '»', '\'')
    if (raw.isBlank()) return null

    val digits = raw.filter { it.isDigit() }
    if (digits.length >= 6) return ContactHit(raw, raw)

    if (ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_CONTACTS,
        ) != PackageManager.PERMISSION_GRANTED
    ) return null

    val projection = arrayOf(
        ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
        ContactsContract.CommonDataKinds.Phone.NUMBER,
    )
    val selection = "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?"
    context.contentResolver.query(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        projection,
        selection,
        arrayOf("%$raw%"),
        null,
    )?.use { cursor ->
        if (cursor.moveToFirst()) {
            val name = cursor.getString(0).orEmpty()
            val number = cursor.getString(1).orEmpty()
            if (number.isNotBlank()) return ContactHit(name, number)
        }
    }
    return null
}

/** Ouvre le clavier téléphonique prérempli. ACTION_DIAL ne déclenche aucun appel. */
fun dialNumber(context: Context, number: String) {
    val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:${Uri.encode(number)}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
}

/** Panneau d'appel sobre : saisie d'un nom ou d'un numéro, puis ouverture du clavier. */
@Composable
fun CallPanel(
    input: String,
    onInputChange: (String) -> Unit,
    message: String?,
    isError: Boolean,
    onCall: () -> Unit,
    onRequestContacts: () -> Unit,
) {
    SectionCard(
        title = "APPEL TÉLÉPHONIQUE",
        badge = "CLAVIER — AUCUN APPEL AUTO",
        accent = JarvisTheme.Cyan,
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
                        "Nom du contact ou numéro",
                        color = JarvisTheme.TextMuted,
                        fontSize = 10.sp,
                    )
                },
                modifier = Modifier.weight(1f),
                colors = jarvisFieldColors(JarvisTheme.Cyan),
                shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
                singleLine = true,
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Phone,
                    imeAction = ImeAction.Done,
                ),
            )
            JarvisButton(
                text = "APPELER",
                onClick = onCall,
                accent = JarvisTheme.Ok,
                compact = true,
            )
        }

        if (message != null) {
            Spacer(modifier = Modifier.height(7.dp))
            Text(
                message,
                color = if (isError) JarvisTheme.Danger else JarvisTheme.Ok,
                fontSize = 9.sp,
                fontFamily = FontFamily.Monospace,
            )
        }

        TextButton(
            onClick = onRequestContacts,
            colors = jarvisTextButtonColors(JarvisTheme.TextSecondary),
        ) {
            Text(
                "AUTORISER LES CONTACTS",
                color = JarvisTheme.TextMuted,
                fontSize = 8.sp,
                fontFamily = FontFamily.Monospace,
            )
        }
    }
}

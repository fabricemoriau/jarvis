package com.jarvis.homeserver

import android.content.Context
import android.content.Intent
import android.net.Uri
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray

/** Contact de l'annuaire Messenger : nom lisible + lien public de conversation. */
data class MessengerContact(val name: String, val url: String)

/**
 * Annuaire local, sans compte et sans secret. Seuls des liens publics messenger.com
 * sont conservés. Aucun mot de passe, aucun jeton, aucune donnée envoyée au serveur.
 */
object MessengerDirectory {

    private const val PREFS = "jarvis_messenger"
    private const val KEY_CONTACTS = "contacts"
    private const val MAX = 50

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(context: Context): List<MessengerContact> {
        val raw = prefs(context).getString(KEY_CONTACTS, null) ?: return emptyList()
        return runCatching {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { i ->
                val item = array.optJSONArray(i) ?: return@mapNotNull null
                val name = item.optString(0).takeIf { it.isNotBlank() } ?: return@mapNotNull null
                val url = item.optString(1).takeIf { it.isNotBlank() } ?: return@mapNotNull null
                MessengerContact(name, url)
            }
        }.getOrDefault(emptyList())
    }

    fun add(context: Context, name: String, url: String): List<MessengerContact> {
        val cleanName = name.trim()
        val cleanUrl = normalizeUrl(url)
        if (cleanName.isBlank() || cleanUrl.isBlank()) return load(context)
        val current = load(context).filterNot { it.name.equals(cleanName, ignoreCase = true) }
        val updated = (current + MessengerContact(cleanName, cleanUrl)).takeLast(MAX)
        save(context, updated)
        return updated
    }

    fun remove(context: Context, name: String): List<MessengerContact> {
        val updated = load(context).filterNot { it.name.equals(name, ignoreCase = true) }
        save(context, updated)
        return updated
    }

    fun find(context: Context, query: String): MessengerContact? {
        val q = query.trim()
        return load(context).firstOrNull { it.name.equals(q, ignoreCase = true) }
            ?: load(context).firstOrNull { it.name.contains(q, ignoreCase = true) }
    }

    private fun normalizeUrl(raw: String): String {
        val value = raw.trim()
        if (value.startsWith("http://") || value.startsWith("https://")) return value
        if (value.contains("messenger.com")) return "https://$value"
        // Identifiant public Messenger : forme canonique messenger.com/t/<id>.
        return "https://www.messenger.com/t/${value.trimStart('@')}"
    }

    private fun save(context: Context, contacts: List<MessengerContact>) {
        val array = JSONArray()
        contacts.forEach { array.put(JSONArray().put(it.name).put(it.url)) }
        prefs(context).edit().putString(KEY_CONTACTS, array.toString()).commit()
    }
}

/** Ouvre la conversation dans Messenger (navigateur ou application). */
fun openMessenger(context: Context, contact: MessengerContact) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(contact.url))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
}

/** Panneau d'annuaire Messenger, sans donnée sensible. */
@Composable
fun MessengerPanel(
    contacts: List<MessengerContact>,
    nameInput: String,
    urlInput: String,
    message: String?,
    isError: Boolean,
    onNameChange: (String) -> Unit,
    onUrlChange: (String) -> Unit,
    onAdd: () -> Unit,
    onOpen: (MessengerContact) -> Unit,
    onRemove: (MessengerContact) -> Unit,
) {
    SectionCard(
        title = "ANNUAIRE MESSENGER",
        badge = "LIENS PUBLICS — SANS COMPTE",
        accent = JarvisTheme.Violet,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            OutlinedTextField(
                value = nameInput,
                onValueChange = onNameChange,
                placeholder = { Text("Nom", color = JarvisTheme.TextMuted, fontSize = 10.sp) },
                modifier = Modifier.weight(1f),
                colors = jarvisFieldColors(JarvisTheme.Violet),
                shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
                singleLine = true,
            )
            OutlinedTextField(
                value = urlInput,
                onValueChange = onUrlChange,
                placeholder = {
                    Text("Lien ou identifiant", color = JarvisTheme.TextMuted, fontSize = 10.sp)
                },
                modifier = Modifier.weight(1.4f),
                colors = jarvisFieldColors(JarvisTheme.Violet),
                shape = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            )
        }

        Spacer(modifier = Modifier.height(6.dp))
        JarvisButton(
            text = "AJOUTER AU RÉPERTOIRE",
            onClick = onAdd,
            accent = JarvisTheme.Violet,
            modifier = Modifier.fillMaxWidth(),
            compact = true,
        )

        if (message != null) {
            Spacer(modifier = Modifier.height(7.dp))
            Text(
                message,
                color = if (isError) JarvisTheme.Danger else JarvisTheme.Violet,
                fontSize = 9.sp,
                fontFamily = FontFamily.Monospace,
            )
        }

        Spacer(modifier = Modifier.height(4.dp))
        if (contacts.isEmpty()) {
            Text(
                "Répertoire vide. Ajoutez un nom et un lien messenger.com/t/… ou un identifiant public.",
                color = JarvisTheme.TextMuted,
                fontSize = 9.sp,
            )
        } else {
            contacts.forEach { contact ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(contact.name, color = JarvisTheme.TextPrimary, fontSize = 10.sp)
                        Text(
                            "Lien enregistré",
                            color = JarvisTheme.TextMuted,
                            fontSize = 8.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    TextButton(onClick = { onOpen(contact) }) {
                        Text("OUVRIR", color = JarvisTheme.Ok, fontSize = 8.sp)
                    }
                    TextButton(onClick = { onRemove(contact) }) {
                        Text("×", color = JarvisTheme.Danger, fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

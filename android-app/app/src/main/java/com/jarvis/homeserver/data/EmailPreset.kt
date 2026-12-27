package com.jarvis.homeserver.data

/**
 * Fournisseur de messagerie pré-rempli : hôtes et ports connus, plus une
 * consigne lisible quand le fournisseur refuse le mot de passe habituel.
 */
data class EmailPreset(
    val label: String,
    val imapHost: String,
    val imapPort: Int,
    val imapSecure: Boolean,
    val smtpHost: String,
    val smtpPort: Int,
    val smtpSecure: Boolean,
    val note: String = "",
    val domains: List<String> = emptyList(),
)

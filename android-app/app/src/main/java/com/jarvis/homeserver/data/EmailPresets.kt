package com.jarvis.homeserver.data

/** Annuaire local des fournisseurs de messagerie courants. */
object EmailPresets {

    val all: List<EmailPreset> = listOf(
        EmailPreset(
            label = "Gmail",
            imapHost = "imap.gmail.com",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.gmail.com",
            smtpPort = 587,
            smtpSecure = false,
            note = "Mot de passe d'application obligatoire : Compte Google > Sécurité > " +
                "validation en 2 étapes > Mots de passe des applications.",
            domains = listOf("gmail.com", "googlemail.com"),
        ),
        EmailPreset(
            label = "Outlook",
            imapHost = "outlook.office365.com",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.office365.com",
            smtpPort = 587,
            smtpSecure = false,
            note = "Compte Microsoft personnel : OAuth ou mot de passe d'application " +
                "si la validation en 2 étapes est active.",
            domains = listOf(
                "outlook.fr", "outlook.com", "hotmail.fr", "hotmail.com",
                "live.fr", "live.com", "msn.com",
            ),
        ),
        EmailPreset(
            label = "Free",
            imapHost = "imap.free.fr",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.free.fr",
            smtpPort = 465,
            smtpSecure = true,
            note = "Activer IMAP dans la console Free avant la première connexion.",
            domains = listOf("free.fr"),
        ),
        EmailPreset(
            label = "Orange",
            imapHost = "imap.orange.fr",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.orange.fr",
            smtpPort = 465,
            smtpSecure = true,
            note = "Le mot de passe est celui de la messagerie Orange, pas celui de la livebox.",
            domains = listOf("orange.fr", "wanadoo.fr"),
        ),
        EmailPreset(
            label = "La Poste",
            imapHost = "imap.laposte.net",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.laposte.net",
            smtpPort = 465,
            smtpSecure = true,
            domains = listOf("laposte.net"),
        ),
        EmailPreset(
            label = "Yahoo",
            imapHost = "imap.mail.yahoo.com",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.mail.yahoo.com",
            smtpPort = 465,
            smtpSecure = true,
            note = "Yahoo exige un mot de passe d'application dédié.",
            domains = listOf("yahoo.fr", "yahoo.com", "ymail.com"),
        ),
        EmailPreset(
            label = "iCloud",
            imapHost = "imap.mail.me.com",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "smtp.mail.me.com",
            smtpPort = 587,
            smtpSecure = false,
            note = "Mot de passe d'application Apple obligatoire (identifiant Apple > " +
                "Sécurité > Mots de passe des apps).",
            domains = listOf("icloud.com", "me.com", "mac.com"),
        ),
        EmailPreset(
            label = "OVH",
            imapHost = "ssl0.ovh.net",
            imapPort = 993,
            imapSecure = true,
            smtpHost = "ssl0.ovh.net",
            smtpPort = 465,
            smtpSecure = true,
            domains = emptyList(),
        ),
    )

    /** Fournisseur déduit du domaine de l'adresse, ou `null` si inconnu. */
    fun forAddress(address: String): EmailPreset? {
        val domain = address.substringAfter('@', "").trim().lowercase()
        if (domain.isEmpty()) return null
        return all.firstOrNull { preset -> preset.domains.any { it == domain } }
    }
}

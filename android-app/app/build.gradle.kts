import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

// Cle d'application APK (JARVIS_APP_KEY cote serveur), jamais la cle API admin.
// Sources, par priorite : -PJARVIS_API_KEY / -PJARVIS_APP_KEY, .env du depot, variable d'environnement.
// Une cle embarquee dans un APK reste extractible : elle identifie l'application, pas une personne.
val jarvisRepoEnv = Properties().apply {
    val file = rootProject.projectDir.parentFile.resolve(".env")
    if (file.exists()) file.inputStream().use { load(it) }
}
val jarvisAppKey: String = listOfNotNull(
    project.findProperty("JARVIS_API_KEY") as String?,
    project.findProperty("JARVIS_APP_KEY") as String?,
    jarvisRepoEnv.getProperty("JARVIS_APP_KEY"),
    System.getenv("JARVIS_APP_KEY"),
)
    .map { it.trim().removeSurrounding("\"").removeSurrounding("'") }
    .firstOrNull { it.isNotBlank() }
    ?: ""

android {
    namespace = "com.jarvis.homeserver"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.jarvis.homeserver"
        minSdk = 26
        targetSdk = 35
        versionCode = 642
        versionName = "5.5.68"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Renseignables dans gradle.properties ou via -P au build
        buildConfigField("int", "JARVIS_PORT", "3000")
        // Prod = serveur Debian (lien permanent). Ce PC Windows = d�veloppement uniquement.
        buildConfigField(
            "String", "JARVIS_LAN_URL",
            "\"${project.findProperty("JARVIS_LAN_URL") ?: ""}\""
        )
        buildConfigField(
            "String", "JARVIS_TAILSCALE_URL",
            "\"${project.findProperty("JARVIS_TAILSCALE_URL") ?: "http://fabrice-debian.tail72afb5.ts.net:3000"}\""
        )
        // Repli par IP Tailscale Debian (stable m�me sans MagicDNS).
        buildConfigField(
            "String", "JARVIS_TAILSCALE_IP_URL",
            "\"${project.findProperty("JARVIS_TAILSCALE_IP_URL") ?: "http://100.67.0.126:3000"}\""
        )
        buildConfigField(
            "String", "JARVIS_API_KEY",
            "\"$jarvisAppKey\""
        )
        val jarvisAppKeyStatus = if (jarvisAppKey.isNotBlank()) "oui" else "non (JARVIS_APP_KEY absente)"
        project.logger.lifecycle("Cle d'application APK embarquee : $jarvisAppKeyStatus")
        // Clé Gemini utilisée UNIQUEMENT pour répondre quand le serveur est injoignable.
        // Sources, par priorité : -PGEMINI_API_KEY=..., local.properties (ignoré par Git),
        // .env à la racine (même fichier que le serveur), puis variable d'environnement.
        // Une clé embarquée dans un APK reste extractible : utilisez une clé Gemini restreinte.
        val localProps = Properties().apply {
            val file = rootProject.file("local.properties")
            if (file.exists()) file.inputStream().use { load(it) }
        }
        val dotEnv = Properties().apply {
            val file = rootProject.file(".env")
            if (file.exists()) file.inputStream().use { load(it) }
        }
        val geminiApiKey = listOfNotNull(
            project.findProperty("GEMINI_API_KEY") as String?,
            localProps.getProperty("GEMINI_API_KEY"),
            dotEnv.getProperty("GEMINI_API_KEY"),
            System.getenv("GEMINI_API_KEY"),
        )
            .map { it.trim().removeSurrounding("\"").removeSurrounding("'") }
            .firstOrNull { it.isNotBlank() }
            ?: ""
        project.logger.lifecycle(
            "Gemini direct embarqué dans l'APK : ${if (geminiApiKey.isNotBlank()) "oui (clé présente)" else "non (GEMINI_API_KEY absente)"}"
        )
        buildConfigField("String", "GEMINI_API_KEY", "\"$geminiApiKey\"")
        buildConfigField(
            "String", "GEMINI_MODEL",
            "\"${project.findProperty("GEMINI_MODEL") ?: "gemini-2.5-flash"}\""
        )
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.work.runtime.ktx)
}

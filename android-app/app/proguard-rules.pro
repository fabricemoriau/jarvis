# Règles ProGuard/R8 du module :app
# La minification est désactivée en release pour l'instant ; ce fichier est
# présent pour que la configuration reste valide si elle est activée.

-dontwarn org.json.**
-keep class com.jarvis.homeserver.network.** { *; }
-keep class com.jarvis.homeserver.data.** { *; }

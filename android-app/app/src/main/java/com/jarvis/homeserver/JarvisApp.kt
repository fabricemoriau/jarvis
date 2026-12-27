package com.jarvis.homeserver

import android.app.Application
import com.jarvis.homeserver.network.JarvisApiManager
import com.jarvis.homeserver.service.JarvisWatchdog
import com.jarvis.homeserver.service.JarvisWorkScheduler

class JarvisApp : Application() {
    override fun onCreate() {
        super.onCreate()
        JarvisApiManager.init(this)
        JarvisWorkScheduler.schedule(this)
        JarvisWatchdog.schedule(this)
    }
}

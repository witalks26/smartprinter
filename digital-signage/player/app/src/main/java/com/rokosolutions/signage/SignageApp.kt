package com.rokosolutions.signage

import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class SignageApp : Application() {
    val engine by lazy { Engine(this) }
    @Volatile var onScreen = false

    override fun onCreate() {
        super.onCreate()
        val usual = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                Log.e(Engine.TAG, "crash", error)
                restartAfter(error)
                Process.killProcess(Process.myPid()) // without Android's "has stopped" box over the ads
            } catch (e: Throwable) {
                usual?.uncaughtException(thread, error)
            }
        }
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "watchdog", ExistingPeriodicWorkPolicy.KEEP, PeriodicWorkRequestBuilder<Watchdog>(15, TimeUnit.MINUTES).build())
    }

    private fun restartAfter(error: Throwable) {
        val settings = Settings(this)
        val now = System.currentTimeMillis()
        val recent = settings.crashTimes.count { now - it in 0..300_000 }
        settings.crashTimes += now
        settings.crash = "The app restarted after a crash: ${error.javaClass.simpleName} ${error.message ?: ""}".take(300).trim()
        reopenIn(if (recent >= 3) 60_000L else 2_000L)
    }

    private val reopen get() = PendingIntent.getActivity(this, 0, playerIntent(), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** An alarm outlives the app. The player on screen keeps moving it on, so it only goes off when the app was killed. */
    fun reopenIn(ms: Long) = getSystemService(AlarmManager::class.java)
        .setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + ms, reopen)

    fun cancelReopen() = getSystemService(AlarmManager::class.java).cancel(reopen)
}

val Context.engine get() = (applicationContext as SignageApp).engine

fun Context.playerIntent() = Intent(this, PlayerActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/** From Android 10 an app may only open itself when it is allowed to show over other apps. */
fun Context.mayStartAlone() = Build.VERSION.SDK_INT < 29 || android.provider.Settings.canDrawOverlays(this)

/** Opens the player when the box starts, and after an update of the app. */
class StartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED && Settings(context).closedByPerson) return
        context.startActivity(context.playerIntent())
    }
}

/** Every 15 minutes: gets changes, and opens the player again if Android closed it or someone left it open in the background. */
class Watchdog(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as SignageApp
        if (app.onScreen) return Result.success() // it does everything itself
        if (!app.engine.settings.closedByPerson && app.engine.state.value.screen != null) {
            runCatching { app.startActivity(app.playerIntent()) }
        }
        app.engine.syncOnce()
        return Result.success()
    }
}

package net.pyeong.doorkeybeacon

import android.app.Activity
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL

/**
 * GitHub 릴리스로 자체 업데이트.
 * CI(.github/workflows/android.yml)가 app-v<versionName> 태그로 서명된 APK(DoorKeyBeacon.apk)를 올린다.
 * 펌웨어 릴리스(v*)와 같은 레포라 releases/latest 대신 목록에서 app-v* 중 가장 높은 버전을 고른다.
 * 설치는 PackageInstaller 세션 (외부 라이브러리·FileProvider 불필요). 서명이 같아야 덮어 설치된다.
 */
object Updater {
    private const val REPO = "Leepy0/DoorKey"
    private const val TAG_PREFIX = "app-v"
    private const val APK_NAME = "DoorKeyBeacon.apk"
    private const val CH_ID = "update"
    private const val NOTI_ID = 2
    private const val BG_INTERVAL_MS = 12 * 60 * 60 * 1000L
    const val EXTRA_SHOW_UPDATE = "show_update"

    data class Release(val version: String, val apkUrl: String, val size: Long, val notes: String)

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var busy = false

    fun currentVersion(c: Context): String =
        try { c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: "?" } catch (_: Exception) { "?" }

    /** "1.10" > "1.9" 처럼 숫자 단위 비교 */
    fun newer(a: String, b: String): Boolean {
        val x = a.split('.').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }

    /** 네트워크 작업 — 백그라운드 스레드에서 호출. 실패 시 예외 */
    fun fetchLatest(): Release? {
        val conn = URL("https://api.github.com/repos/$REPO/releases?per_page=30").openConnection() as HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout = 15_000
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        conn.setRequestProperty("User-Agent", "DoorKeyBeacon")
        try {
            if (conn.responseCode != 200) throw IllegalStateException("GitHub 응답 ${conn.responseCode}")
            val arr = JSONArray(conn.inputStream.bufferedReader().use { it.readText() })
            var best: Release? = null
            for (i in 0 until arr.length()) {
                val r = arr.getJSONObject(i)
                val tag = r.optString("tag_name")
                if (!tag.startsWith(TAG_PREFIX) || r.optBoolean("draft") || r.optBoolean("prerelease")) continue
                val assets = r.optJSONArray("assets") ?: continue
                for (j in 0 until assets.length()) {
                    val a = assets.getJSONObject(j)
                    if (a.optString("name") != APK_NAME) continue
                    val rel = Release(tag.removePrefix(TAG_PREFIX), a.optString("browser_download_url"),
                        a.optLong("size", -1), r.optString("body"))
                    if (best == null || newer(rel.version, best.version)) best = rel
                }
            }
            return best
        } finally {
            conn.disconnect()
        }
    }

    // ---------------------------------------------------------------- 화면에서 확인 (팝업)

    /** quiet=true: 자동 확인 — 새 버전 없거나 실패하면 아무것도 안 띄움 */
    fun checkAndPrompt(a: Activity, quiet: Boolean) {
        if (busy) return
        Thread {
            val res = runCatching { fetchLatest() }
            Prefs.setLastUpdateCheck(a, System.currentTimeMillis())
            main.post {
                if (a.isFinishing || a.isDestroyed) return@post
                val rel = res.getOrNull()
                val cur = currentVersion(a)
                when {
                    res.isFailure -> if (!quiet) toast(a, "업데이트 확인 실패: ${res.exceptionOrNull()?.message}")
                    rel == null || !newer(rel.version, cur) -> if (!quiet) toast(a, "최신 버전입니다 ($cur)")
                    else -> prompt(a, rel, cur)
                }
            }
        }.start()
    }

    private fun prompt(a: Activity, rel: Release, cur: String) {
        val mb = if (rel.size > 0) " (%.1f MB)".format(rel.size / 1048576.0) else ""
        AlertDialog.Builder(a)
            .setTitle("새 버전 ${rel.version}")
            .setMessage("현재 $cur → ${rel.version}$mb\n\n${rel.notes.ifBlank { "" }}".trim())
            .setPositiveButton("업데이트") { _, _ -> install(a, rel) }
            .setNegativeButton("나중에", null)
            .show()
    }

    private fun install(a: Activity, rel: Release) {
        if (Build.VERSION.SDK_INT >= 26 && !a.packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(a)
                .setTitle("설치 권한 필요")
                .setMessage("다음 화면에서 '이 출처 허용'을 켠 뒤 돌아와 다시 업데이트를 누르세요.")
                .setPositiveButton("설정 열기") { _, _ ->
                    a.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${a.packageName}")))
                }
                .setNegativeButton("취소", null)
                .show()
            return
        }
        busy = true
        val app = a.applicationContext
        toast(a, "업데이트 받는 중…")
        Thread {
            val err = runCatching { downloadAndCommit(app, rel) }.exceptionOrNull()
            busy = false
            if (err != null) main.post { toast(app, "업데이트 실패: ${err.message}") }
        }.start()
    }

    private fun downloadAndCommit(c: Context, rel: Release) {
        val pi = c.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(c.packageName)
            if (rel.size > 0) setSize(rel.size)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = pi.createSession(params)
        val session = pi.openSession(id)
        try {
            val conn = URL(rel.apkUrl).openConnection() as HttpURLConnection  // github.com → objects 리다이렉트 자동 추적
            conn.connectTimeout = 15_000
            conn.readTimeout = 30_000
            conn.setRequestProperty("User-Agent", "DoorKeyBeacon")
            try {
                if (conn.responseCode != 200) throw IllegalStateException("다운로드 응답 ${conn.responseCode}")
                conn.inputStream.use { input ->
                    session.openWrite(APK_NAME, 0, rel.size).use { out ->
                        input.copyTo(out, 64 * 1024)
                        session.fsync(out)
                    }
                }
            } finally {
                conn.disconnect()
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val cb = PendingIntent.getBroadcast(c, id, Intent(c, InstallReceiver::class.java), flags)
            session.commit(cb.intentSender)
        } catch (e: Exception) {
            session.abandon()
            throw e
        } finally {
            session.close()
        }
    }

    private fun toast(c: Context, s: String) = Toast.makeText(c, s, Toast.LENGTH_LONG).show()

    // ---------------------------------------------------------------- 백그라운드 확인 (알림)

    /** BeaconService 주기 점검에서 호출. 12시간마다 확인, 새 버전이면 알림 한 번 */
    fun maybeCheckInBackground(c: Context) {
        val now = System.currentTimeMillis()
        if (busy || now - Prefs.lastUpdateCheck(c) < BG_INTERVAL_MS) return
        Prefs.setLastUpdateCheck(c, now)
        val app = c.applicationContext
        Thread {
            val rel = runCatching { fetchLatest() }.getOrNull() ?: return@Thread
            if (!newer(rel.version, currentVersion(app)) || Prefs.notifiedVersion(app) == rel.version) return@Thread
            Prefs.setNotifiedVersion(app, rel.version)
            notifyUpdate(app, rel)
        }.start()
    }

    private fun notifyUpdate(c: Context, rel: Release) {
        val nm = c.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CH_ID, "앱 업데이트", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(
            c, 1, Intent(c, MainActivity::class.java).putExtra(EXTRA_SHOW_UPDATE, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        nm.notify(NOTI_ID, Notification.Builder(c, CH_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("DoorKey 비컨 ${rel.version} 업데이트")
            .setContentText("눌러서 설치")
            .setAutoCancel(true)
            .setContentIntent(open)
            .build())
    }
}

/** PackageInstaller 결과: 확인 화면이 필요하면 띄우고, 실패면 이유 표시 */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        when (val st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = if (Build.VERSION.SDK_INT >= 33)
                    i.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                else i.getParcelableExtra(Intent.EXTRA_INTENT)
                confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let { c.startActivity(it) }
            }
            PackageInstaller.STATUS_SUCCESS -> Unit  // 새 버전이 뜨면 BootReceiver(MY_PACKAGE_REPLACED)가 비컨 재시작
            else -> {
                val msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "코드 $st"
                val hint = if (st == PackageInstaller.STATUS_FAILURE_CONFLICT || st == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE)
                    " (서명이 다름: 기존 앱과 같은 키로 빌드돼야 함)" else ""
                Toast.makeText(c, "업데이트 설치 실패: $msg$hint", Toast.LENGTH_LONG).show()
            }
        }
    }
}

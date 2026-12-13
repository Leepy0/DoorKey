package net.pyeong.doorkeybeacon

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import java.net.SocketTimeoutException
import java.net.UnknownHostException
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
            if (conn.responseCode != 200) throw GitHubStatus(conn.responseCode)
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

    // ---------------------------------------------------------------- 화면용 상태

    /** 화면이 그대로 그리는 업데이트 상태. 값은 메인 스레드에서만 바꾼다 */
    sealed interface State {
        data object Idle : State
        data object Checking : State
        data class UpToDate(val latest: String?) : State
        data class Available(val rel: Release) : State
        data class Downloading(val rel: Release, val percent: Int) : State
        data class Installing(val rel: Release) : State
        data class Failed(val what: String, val why: String, val rel: Release?) : State
    }

    var state: State by mutableStateOf(State.Idle)
        private set

    @Volatile private var cancelRequested = false

    private fun set(s: State) = main.post { state = s }

    /** 업데이트 확인. auto=true(앱 열 때 자동)도 결과를 화면에 그대로 보여준다 (팝업·토스트 없음) */
    fun check(c: Context) {
        val s = state
        if (busy || s is State.Checking || s is State.Downloading || s is State.Installing) return
        state = State.Checking
        val app = c.applicationContext
        Thread {
            val res = runCatching { fetchLatest() }
            Prefs.setLastUpdateCheck(app, System.currentTimeMillis())
            val cur = currentVersion(app)
            val rel = res.getOrNull()
            set(when {
                res.isFailure -> State.Failed("업데이트 확인 실패", friendly(res.exceptionOrNull()), null)
                rel != null && newer(rel.version, cur) -> State.Available(rel)
                else -> State.UpToDate(rel?.version)
            })
        }.start()
    }

    /** 설치 출처 허용이 필요한지 (필요하면 화면이 안내 후 설정을 연다) */
    fun needsInstallPermission(c: Context) =
        Build.VERSION.SDK_INT >= 26 && !c.packageManager.canRequestPackageInstalls()

    fun installPermissionIntent(c: Context) =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}"))

    fun install(c: Context, rel: Release) {
        if (busy) return
        busy = true
        cancelRequested = false
        state = State.Downloading(rel, 0)
        val app = c.applicationContext
        Thread {
            val err = runCatching { downloadAndCommit(app, rel) }.exceptionOrNull()
            busy = false
            when {
                err is CancelledException -> set(State.Available(rel))
                err != null -> set(State.Failed("업데이트 받기 실패", friendly(err), rel))
                else -> set(State.Installing(rel))
            }
        }.start()
    }

    fun cancel() { cancelRequested = true }

    /** 설치 결과 실패 (InstallReceiver) */
    internal fun installFailed(why: String) = set(State.Failed("업데이트 설치 실패", why, null))

    private class CancelledException : Exception("취소됨")

    private fun friendly(e: Throwable?): String = when (e) {
        is UnknownHostException -> "인터넷에 연결되어 있지 않습니다. Wi-Fi나 데이터를 켜고 다시 시도하세요."
        is SocketTimeoutException -> "GitHub 응답이 없습니다. 잠시 뒤 다시 시도하세요."
        is GitHubStatus -> if (e.code == 403 || e.code == 429)
            "GitHub 요청 한도를 넘었습니다. 1시간쯤 뒤 다시 시도하세요." else "GitHub 응답 오류 (${e.code}). 잠시 뒤 다시 시도하세요."
        null -> "알 수 없는 오류"
        else -> e.message ?: e.javaClass.simpleName
    }

    private class GitHubStatus(val code: Int) : Exception("GitHub 응답 $code")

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
                val total = if (rel.size > 0) rel.size else conn.contentLengthLong
                conn.inputStream.use { input ->
                    session.openWrite(APK_NAME, 0, rel.size).use { out ->
                        val buf = ByteArray(64 * 1024)
                        var done = 0L
                        var lastPct = -1
                        while (true) {
                            if (cancelRequested) throw CancelledException()
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            val pct = if (total > 0) (done * 100 / total).toInt().coerceIn(0, 100) else 0
                            if (pct != lastPct) {
                                lastPct = pct
                                set(State.Downloading(rel, pct))
                            }
                        }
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
                Updater.installFailed("$msg$hint")
                Toast.makeText(c, "업데이트 설치 실패: $msg$hint", Toast.LENGTH_LONG).show()
            }
        }
    }
}

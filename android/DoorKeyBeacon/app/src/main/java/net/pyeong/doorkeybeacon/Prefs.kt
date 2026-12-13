package net.pyeong.doorkeybeacon

import android.bluetooth.le.AdvertisingSetParameters
import android.content.Context
import android.content.SharedPreferences
import android.os.ParcelUuid
import android.os.UserManager

object Prefs {
    // ESP 펌웨어 config.h 의 APP_BEACON_UUID 와 같아야 한다 (진단 표시용)
    val SERVICE_UUID: ParcelUuid = ParcelUuid.fromString("6d0f5a1e-3c4b-4e8a-9b2f-7a1c0d4e5f60")

    @Volatile private var migrated = false

    // 기기 보호 저장소: 폰이 재시작된 뒤 잠금 해제 전에도 읽혀야 부팅 직후 광고를 시작할 수 있다.
    // 예전 버전이 쓰던 일반 저장소 값은 잠금이 풀려 있을 때 한 번 옮긴다
    private fun sp(c: Context): SharedPreferences {
        val dp = c.createDeviceProtectedStorageContext()
        if (!migrated && c.getSystemService(UserManager::class.java)?.isUserUnlocked == true) {
            dp.moveSharedPreferencesFrom(c, "beacon")
            migrated = true
        }
        return dp.getSharedPreferences("beacon", Context.MODE_PRIVATE)
    }

    fun enabled(c: Context) = sp(c).getBoolean("enabled", false)
    fun setEnabled(c: Context, v: Boolean) = sp(c).edit().putBoolean("enabled", v).apply()

    /** 0 = 저전력(1초), 1 = 균형(250ms), 2 = 빠름(100ms) */
    fun mode(c: Context) = sp(c).getInt("mode", 1)
    fun setMode(c: Context, v: Int) = sp(c).edit().putInt("mode", v).apply()

    /** 0 = 낮음, 1 = 중간, 2 = 높음 */
    fun tx(c: Context) = sp(c).getInt("tx", 1)
    fun setTx(c: Context, v: Int) = sp(c).edit().putInt("tx", v).apply()

    /** ESP 웹 UI › 기기 › 비컨 키 (32자리 16진수). 비우면 시간 코드를 붙이지 않는다 */
    fun beaconKey(c: Context): ByteArray? {
        val h = sp(c).getString("bkey", "") ?: ""
        return parseKey(h)
    }
    fun beaconKeyHex(c: Context) = sp(c).getString("bkey", "") ?: ""
    fun setBeaconKeyHex(c: Context, v: String) = sp(c).edit().putString("bkey", v).apply()

    fun parseKey(s: String): ByteArray? {
        val h = s.filter { !it.isWhitespace() && it != ':' && it != '-' }.lowercase()
        if (h.length != 32 || h.any { it !in "0123456789abcdef" }) return null
        return ByteArray(16) { i -> h.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    }

    fun interval(c: Context) = when (mode(c)) {
        0 -> AdvertisingSetParameters.INTERVAL_HIGH    // 약 1초
        2 -> AdvertisingSetParameters.INTERVAL_LOW     // 약 100ms
        else -> AdvertisingSetParameters.INTERVAL_MEDIUM // 약 250ms
    }

    fun txPower(c: Context) = when (tx(c)) {
        0 -> AdvertisingSetParameters.TX_POWER_LOW
        2 -> AdvertisingSetParameters.TX_POWER_HIGH
        else -> AdvertisingSetParameters.TX_POWER_MEDIUM
    }

    // 앱 업데이트 확인 (Updater)
    fun lastUpdateCheck(c: Context) = sp(c).getLong("upd_check", 0L)
    fun setLastUpdateCheck(c: Context, v: Long) = sp(c).edit().putLong("upd_check", v).apply()
    fun notifiedVersion(c: Context) = sp(c).getString("upd_notified", "") ?: ""
    fun setNotifiedVersion(c: Context, v: String) = sp(c).edit().putString("upd_notified", v).apply()

    /** 화면에서 '업데이트됨' 안내를 확인한 버전 */
    fun seenVersion(c: Context) = sp(c).getString("seen_version", "") ?: ""
    fun setSeenVersion(c: Context, v: String) = sp(c).edit().putString("seen_version", v).apply()
}

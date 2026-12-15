package net.pyeong.doorkeybeacon

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertisingSet
import android.bluetooth.le.AdvertisingSetCallback
import android.bluetooth.le.AdvertisingSetParameters
import android.bluetooth.le.BluetoothLeAdvertiser
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock

/**
 * 폰이 BLE 광고를 계속 내보내게 하는 포그라운드 서비스.
 *
 * 광고 주소는 안드로이드가 폰의 IRK로 만든 RPA(약 15분마다 바뀜)라서,
 * ESP는 등록 때 받은 IRK로 "이 폰"임을 확인한다.
 * 비컨 키를 넣으면 광고에 1분마다 바뀌는 시간 코드(BeaconTag)를 붙여, 녹음한 광고를 다시 틀어 문을 여는 것을 막는다.
 */
class BeaconService : Service() {

    companion object {
        private const val CH_ID = "beacon"
        private const val NOTI_ID = 1
        private const val ACTION_RESTART = "restart"
        private const val ACTION_TICK = "tick"
        private const val HEALTH_MS = 10 * 60 * 1000L
        private const val RETRY_MS = 30 * 1000L
        private const val RETRY_MAX_MS = 5 * 60 * 1000L
        private const val SETTLE_MS = 2 * 1000L     // 광고 중지 후 슬롯이 풀릴 때까지 기다렸다가 다시 시작
        private const val REFRESH_MS = 60 * 60 * 1000L  // 광고가 조용히 멈춘 것을 알 방법이 없어 1시간마다 다시 시작

        @Volatile var running = false; private set
        @Volatile var advertising = false; private set
        @Volatile var status = "정지"; private set
        @Volatile var since = 0L; private set
        @Volatile var txDbm = 0; private set        // 실제 송신 세기 (광고 시작 콜백 값)
        @Volatile var tagAt = 0L; private set       // 시간 코드를 마지막으로 광고에 넣은 시각 (화면 표시용)

        fun start(c: Context) {
            c.startForegroundService(Intent(c, BeaconService::class.java))
        }

        fun restart(c: Context) {
            c.startForegroundService(Intent(c, BeaconService::class.java).setAction(ACTION_RESTART))
        }

        fun stop(c: Context) {
            c.stopService(Intent(c, BeaconService::class.java))
        }

        fun hasAdvertisePermission(c: Context): Boolean =
            Build.VERSION.SDK_INT < 31 ||
                c.checkSelfPermission(Manifest.permission.BLUETOOTH_ADVERTISE) == PackageManager.PERMISSION_GRANTED
    }

    private val handler = Handler(Looper.getMainLooper())
    private var advertiser: BluetoothLeAdvertiser? = null
    private var started = false  // startAdvertisingSet 호출 후 stop 전까지
    private var advSet: AdvertisingSet? = null
    private var tagSlot = -1L      // 지금 광고 중인 시간 코드의 칸
    private var failCount = 0      // 연속 시작 실패 횟수 (재시도 간격 늘림)

    // 광고 세트마다 콜백을 새로 만든다. 콜백 하나를 돌려 쓰면, 중지 직후 늦게 도착한 시작 결과가
    // 새 광고로 착각되거나 주인 없는 광고 세트가 블루투스 슬롯을 계속 차지해(코드 2) 재시도가 영영 실패한다.
    private var current: AdvertisingSetCallback? = null
    private val owned = LinkedHashSet<AdvertisingSetCallback>()  // 시작 요청 후 아직 중지 안 한 콜백 전부

    private inner class SetCallback : AdvertisingSetCallback() {
        @SuppressLint("MissingPermission")
        override fun onAdvertisingSetStarted(set: AdvertisingSet?, txPower: Int, st: Int) {
            if (this !== current) {
                // 이미 버린 요청의 결과 → 성공했으면 바로 꺼서 슬롯 반환
                if (st == ADVERTISE_SUCCESS) {
                    try {
                        advertiser?.stopAdvertisingSet(this)
                    } catch (_: Exception) {
                    }
                }
                owned.remove(this)
                return
            }
            if (st == ADVERTISE_SUCCESS) {
                advSet = set
                advertising = true
                failCount = 0
                since = System.currentTimeMillis()
                txDbm = txPower
                if (Prefs.beaconKey(this@BeaconService) != null) tagAt = since
                setStatus("광고 중 (송신 ${txPower}dBm)")
            } else {
                onStartFailed(st)
            }
        }

        override fun onAdvertisingDataSet(set: AdvertisingSet?, st: Int) {
            // 매분 시간 코드 갱신이 실패 = 광고 세트가 죽음 → 다시 시작
            if (this === current && st != ADVERTISE_SUCCESS) {
                advertising = false
                setStatus("광고 갱신 실패 (코드 $st) — 다시 시작")
                restartAdvertising()
            }
        }

        override fun onAdvertisingSetStopped(set: AdvertisingSet?) {
            owned.remove(this)
            if (this === current) {
                advertising = false
                advSet = null
            }
        }
    }

    private fun failReason(st: Int): String = when (st) {
        AdvertisingSetCallback.ADVERTISE_FAILED_DATA_TOO_LARGE -> "데이터 너무 큼"
        AdvertisingSetCallback.ADVERTISE_FAILED_TOO_MANY_ADVERTISERS -> "광고 자리 부족"
        AdvertisingSetCallback.ADVERTISE_FAILED_ALREADY_STARTED -> "이미 시작됨"
        AdvertisingSetCallback.ADVERTISE_FAILED_INTERNAL_ERROR -> "내부 오류"
        AdvertisingSetCallback.ADVERTISE_FAILED_FEATURE_UNSUPPORTED -> "미지원"
        else -> "코드 $st"
    }

    private fun onStartFailed(st: Int) {
        // 남아 있을 수 있는 광고 세트를 전부 정리하고, 실패가 이어지면 간격을 늘려 재시도 (30초 → 최대 5분)
        stopAdvertising()
        failCount++
        val wait = (RETRY_MS shl (failCount - 1).coerceAtMost(4)).coerceAtMost(RETRY_MAX_MS)
        val hint = if (st == AdvertisingSetCallback.ADVERTISE_FAILED_TOO_MANY_ADVERTISERS && failCount >= 3)
            " · 계속되면 블루투스를 껐다 켜세요" else ""
        setStatus("광고 시작 실패 (${failReason(st)}, 코드 $st) — ${wait / 1000}초 뒤 재시도$hint")
        handler.postDelayed(retry, wait)
    }

    // 중지 → 잠깐 기다린 뒤 시작 (중지 직후 바로 시작하면 슬롯이 아직 안 풀려 코드 2가 날 수 있음)
    private fun restartAdvertising() {
        stopAdvertising()
        handler.removeCallbacks(retry)
        handler.postDelayed(retry, SETTLE_MS)
    }

    // 1분마다 시간 코드 갱신. 화면이 꺼져 CPU가 잠들면 Handler가 늦어지므로 알람으로도 깨운다 (ESP는 ±10분 인정)
    private val tagTick = object : Runnable {
        override fun run() {
            updateTag()
            scheduleTick()
        }
    }

    private fun tickIntent(): PendingIntent = PendingIntent.getService(
        this, 1, Intent(this, BeaconService::class.java).setAction(ACTION_TICK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    private fun scheduleTick() {
        handler.removeCallbacks(tagTick)
        if (Prefs.beaconKey(this) == null) return
        val wait = BeaconTag.SLOT_MS - System.currentTimeMillis() % BeaconTag.SLOT_MS + 300
        handler.postDelayed(tagTick, wait)
        val am = getSystemService(AlarmManager::class.java) ?: return
        val pi = tickIntent()
        try {
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + wait, pi)
        } catch (_: Exception) {
        }
    }

    @SuppressLint("MissingPermission")
    private fun updateTag() {
        val set = advSet ?: return
        if (Prefs.beaconKey(this) == null) return
        val slot = BeaconTag.slotNow()
        if (slot == tagSlot) return
        try {
            set.setAdvertisingData(buildData())
            tagSlot = slot
            tagAt = System.currentTimeMillis()
        } catch (_: Exception) {
        }
    }

    private fun buildData(): AdvertiseData {
        val b = AdvertiseData.Builder()
            .addServiceUuid(Prefs.SERVICE_UUID)
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
        val key = Prefs.beaconKey(this)
        if (key != null) {
            val slot = BeaconTag.slotNow()
            b.addManufacturerData(BeaconTag.COMPANY_ID, BeaconTag.tag(key, slot))
            tagSlot = slot
        }
        return b.build()
    }

    private val retry = Runnable { startAdvertising() }

    // 주기 점검: 광고가 조용히 멈춰 있으면 다시 시작
    private val health = object : Runnable {
        override fun run() {
            val stale = advertising && since > 0 && System.currentTimeMillis() - since > REFRESH_MS
            if (stale) {
                restartAdvertising()
            } else if (!advertising && !handler.hasCallbacks(retry)) {
                restartAdvertising()  // 재시도가 이미 예약돼 있으면 그대로 둠 (실패 간격 유지)
            }
            Updater.maybeCheckInBackground(this@BeaconService)  // 12시간마다 새 앱 버전 확인 → 알림
            handler.postDelayed(this, HEALTH_MS)
        }
    }

    private val btReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            when (i.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1)) {
                BluetoothAdapter.STATE_ON -> {
                    failCount = 0
                    restartAdvertising()
                }
                BluetoothAdapter.STATE_TURNING_OFF, BluetoothAdapter.STATE_OFF -> {
                    // 블루투스가 꺼지면 광고 세트도 모두 사라짐
                    handler.removeCallbacks(retry)
                    owned.clear()
                    current = null
                    advSet = null
                    advertising = false
                    started = false
                    setStatus("블루투스 꺼짐")
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(btReceiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            registerReceiver(btReceiver, filter)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(NOTI_ID, buildNotification(status), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } catch (e: Exception) {
            // 블루투스 광고 권한이 회수된 경우 등 → 조용히 종료 (앱을 열어 다시 허용)
            status = "시작 실패: ${e.message}"
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        if (intent?.action == ACTION_TICK) {
            updateTag()
            scheduleTick()
            return START_STICKY
        }
        if (intent?.action == ACTION_RESTART) {
            failCount = 0
            restartAdvertising()
        } else if (!started && !handler.hasCallbacks(retry)) {
            startAdvertising()
        }
        handler.removeCallbacks(health)
        handler.postDelayed(health, HEALTH_MS)
        return START_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun startAdvertising() {
        handler.removeCallbacks(retry)
        if (started) return
        val adapter = getSystemService(BluetoothManager::class.java)?.adapter
        if (adapter == null) {
            setStatus("블루투스 없음")
            return
        }
        if (!adapter.isEnabled) {
            setStatus("블루투스 꺼짐")
            return
        }
        if (!hasAdvertisePermission(this)) {
            setStatus("권한 없음 — 앱에서 권한을 허용하세요")
            return
        }
        val adv = adapter.bluetoothLeAdvertiser
        if (adv == null) {
            setStatus("BLE 광고 미지원")
            return
        }
        advertiser = adv

        // 레거시 + 연결 가능 광고: 안드로이드가 IRK 기반 RPA를 쓰도록 (비연결 광고는 기기에 따라 NRPA를 쓸 수 있음)
        val params = AdvertisingSetParameters.Builder()
            .setLegacyMode(true)
            .setConnectable(true)
            .setScannable(true)
            .setInterval(Prefs.interval(this))
            .setTxPowerLevel(Prefs.txPower(this))
            .build()
        // 플래그 3 + 서비스 UUID 18 + 시간 코드 10 = 31바이트 (레거시 광고 최대치)
        val data = buildData()
        val cb = SetCallback()
        current = cb
        owned.add(cb)
        try {
            adv.startAdvertisingSet(params, data, null, null, null, cb)
            started = true
            scheduleTick()
            setStatus("광고 시작 중")
        } catch (e: Exception) {
            owned.remove(cb)
            current = null
            failCount++
            setStatus("광고 시작 오류: ${e.message}")
            handler.postDelayed(retry, RETRY_MS)
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopAdvertising() {
        // 지금 것뿐 아니라 결과가 아직 안 온 예전 요청까지 모두 중지 (주인 없는 광고 세트가 슬롯을 잡고 있지 않게)
        for (cb in owned.toList()) {
            try {
                advertiser?.stopAdvertisingSet(cb)
            } catch (_: Exception) {
            }
        }
        owned.clear()
        current = null
        started = false
        advertising = false
        advSet = null
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        try {
            getSystemService(AlarmManager::class.java)?.cancel(tickIntent())
        } catch (_: Exception) {
        }
        stopAdvertising()
        try {
            unregisterReceiver(btReceiver)
        } catch (_: Exception) {
        }
        running = false
        status = "정지"
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 알림

    private fun setStatus(s: String) {
        status = s
        getSystemService(NotificationManager::class.java)?.notify(NOTI_ID, buildNotification(s))
    }

    private fun createChannel() {
        val ch = NotificationChannel(CH_ID, "비컨 동작", NotificationManager.IMPORTANCE_LOW).apply {
            setShowBadge(false)
            description = "DoorKey 비컨이 동작 중임을 표시합니다"
        }
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return Notification.Builder(this, CH_ID)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("DoorKey 비컨")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }
}

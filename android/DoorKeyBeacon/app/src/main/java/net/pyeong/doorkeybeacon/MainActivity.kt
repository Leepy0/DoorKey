@file:OptIn(ExperimentalMaterial3Api::class)

package net.pyeong.doorkeybeacon

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.bluetooth.BluetoothManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 이번 버전에서 바뀐 점 (업데이트 직후 화면 맨 위에 한 번 보여줌) */
private const val WHATS_NEW = "새 화면: 비컨 상태·점검 항목·업데이트 상태를 한눈에 보여줍니다."

/**
 * 한 화면 구성 (위 → 아래):
 *  업데이트 안내 → 비컨 상태 → 점검 → 설정 → 앱 정보 → 처음 설정 방법
 * 주요 행동(비컨 켜기/끄기)은 엄지가 닿는 하단 고정 버튼 하나.
 */
class MainActivity : ComponentActivity() {

    private val resumeTick = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { DoorKeyTheme { MainScreen(resumeTick.intValue) } }
        if (savedInstanceState == null) autoCheck(intent)
    }

    // 앱을 열 때 업데이트 확인: 알림을 눌러 들어왔거나 마지막 확인 후 10분 지났으면
    private fun autoCheck(i: Intent?) {
        val fromNoti = i?.getBooleanExtra(Updater.EXTRA_SHOW_UPDATE, false) == true
        if (fromNoti || System.currentTimeMillis() - Prefs.lastUpdateCheck(this) > 10 * 60 * 1000L) Updater.check(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(Updater.EXTRA_SHOW_UPDATE, false)) Updater.check(this)
    }

    override fun onResume() {
        super.onResume()
        // 켜져 있어야 하는데 서비스가 죽어 있으면 다시 시작
        if (Prefs.enabled(this) && BeaconService.hasAdvertisePermission(this) && !BeaconService.running) {
            BeaconService.start(this)
        }
        resumeTick.intValue++
    }
}

// ==================================================================== 상태 읽기

private data class Snap(
    val enabled: Boolean,
    val running: Boolean,
    val advertising: Boolean,
    val status: String,
    val since: Long,
    val txDbm: Int,
    val tagAt: Long,
    val keyHex: String,
    val hasKey: Boolean,
    val btOn: Boolean,
    val advPerm: Boolean,
    val notiPerm: Boolean,
    val battery: Boolean,
    val autoTime: Boolean,
    val mode: Int,
    val tx: Int,
)

private fun readSnap(c: Context): Snap = Snap(
    enabled = Prefs.enabled(c),
    running = BeaconService.running,
    advertising = BeaconService.running && BeaconService.advertising,
    status = if (BeaconService.running) BeaconService.status else "정지",
    since = BeaconService.since,
    txDbm = BeaconService.txDbm,
    tagAt = BeaconService.tagAt,
    keyHex = Prefs.beaconKeyHex(c),
    hasKey = Prefs.beaconKey(c) != null,
    btOn = c.getSystemService(BluetoothManager::class.java)?.adapter?.isEnabled == true,
    advPerm = BeaconService.hasAdvertisePermission(c),
    notiPerm = Build.VERSION.SDK_INT < 33 ||
        c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED,
    battery = c.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(c.packageName) == true,
    autoTime = Settings.Global.getInt(c.contentResolver, Settings.Global.AUTO_TIME, 1) == 1,
    mode = Prefs.mode(c),
    tx = Prefs.tx(c),
)

private fun runtimePerms(): List<String> = buildList {
    if (Build.VERSION.SDK_INT >= 31) add(Manifest.permission.BLUETOOTH_ADVERTISE)
    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
}

private val MODE_LABELS = listOf("저전력", "균형", "빠름")
private val MODE_DETAIL = listOf("1초", "250ms", "100ms")
private val TX_LABELS = listOf("낮음", "중간", "높음")
private const val TAG_STALE_MS = 3 * 60 * 1000L

private class Check(
    val ok: Boolean,
    val title: String,
    val okText: String,
    val failText: String,
    val action: String,
    val critical: Boolean,
    val onFix: () -> Unit,
)

private enum class Level { OK, WARN, OFF }

// ==================================================================== 화면

@Composable
private fun MainScreen(resumeTick: Int) {
    val ctx = LocalContext.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var bump by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            now = System.currentTimeMillis()
        }
    }
    val snap = remember(now, resumeTick, bump) { readSnap(ctx) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    val cur = remember { Updater.currentVersion(ctx) }
    val pkg = remember { ctx.packageManager.getPackageInfo(ctx.packageName, 0) }
    var showUpdated by remember {
        mutableStateOf(pkg.lastUpdateTime > pkg.firstInstallTime + 1000 && Prefs.seenVersion(ctx) != cur)
    }
    LaunchedEffect(Unit) { if (!showUpdated) Prefs.setSeenVersion(ctx, cur) }

    var showKeyDialog by remember { mutableStateOf(false) }
    var installPermFor by remember { mutableStateOf<Updater.Release?>(null) }
    var pendingInstall by remember { mutableStateOf<Updater.Release?>(null) }

    // 권한 요청. 결과가 바로 오면(다시 묻지 않음 상태) 앱 설정 화면을 연다
    var askedAt by remember { mutableLongStateOf(0L) }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        if (res.values.any { !it } && System.currentTimeMillis() - askedAt < 400) {
            ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")))
        }
        if (Prefs.enabled(ctx) && BeaconService.hasAdvertisePermission(ctx)) BeaconService.start(ctx)
        bump++
    }

    fun requestPerms() {
        val missing = runtimePerms().filter { ctx.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) {
            bump++
            return
        }
        askedAt = System.currentTimeMillis()
        permLauncher.launch(missing.toTypedArray())
    }

    fun restartIfOn() {
        if (Prefs.enabled(ctx) && BeaconService.running) BeaconService.restart(ctx)
        bump++
    }

    fun setBeacon(on: Boolean) {
        Prefs.setEnabled(ctx, on)
        if (on) {
            if (BeaconService.hasAdvertisePermission(ctx)) BeaconService.start(ctx) else requestPerms()
        } else {
            BeaconService.stop(ctx)
            // 되돌릴 수 있는 동작 → 확인창 없이 실행하고 '다시 켜기' 제공
            scope.launch {
                snackbar.currentSnackbarData?.dismiss()
                val r = snackbar.showSnackbar(
                    "비컨을 껐습니다. 이 폰으로는 문이 열리지 않습니다.",
                    actionLabel = "다시 켜기",
                    duration = SnackbarDuration.Long,
                )
                if (r == SnackbarResult.ActionPerformed) setBeacon(true)
            }
        }
        bump++
    }

    fun openBtSettings() = ctx.startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))

    val onInstall: (Updater.Release) -> Unit = { rel ->
        if (Updater.needsInstallPermission(ctx)) installPermFor = rel else Updater.install(ctx, rel)
    }
    // 설치 권한 화면에서 돌아오면 바로 받기 시작
    LaunchedEffect(resumeTick) {
        val rel = pendingInstall ?: return@LaunchedEffect
        if (!Updater.needsInstallPermission(ctx)) {
            pendingInstall = null
            Updater.install(ctx, rel)
        }
    }

    val checks = listOfNotNull(
        Check(snap.btOn, "블루투스", "켜짐", "꺼져 있어 광고할 수 없습니다", "켜기", true) { openBtSettings() },
        Check(snap.advPerm, "블루투스 광고 권한", "허용됨", "없으면 광고를 시작할 수 없습니다", "허용", true) { requestPerms() },
        Check(snap.battery, "배터리 최적화 제외", "제외됨", "화면이 꺼지면 광고가 멈출 수 있습니다", "제외", false) {
            requestBatteryExemption(ctx)
        },
        Check(snap.notiPerm, "알림", "허용됨", "상단 '비컨 동작' 알림과 업데이트 알림이 안 뜹니다", "허용", false) { requestPerms() },
        Check(snap.hasKey, "비컨 키", "설정됨 · 1분마다 바뀌는 코드 첨부", "없음 · 녹음한 신호로 문을 여는 것을 못 막습니다", "입력", false) {
            showKeyDialog = true
        },
        if (snap.hasKey) Check(snap.autoTime, "자동 날짜 및 시간", "켜짐", "폰 시계가 틀리면 문이 안 열릴 수 있습니다", "설정", false) {
            ctx.startActivity(Intent(Settings.ACTION_DATE_SETTINGS))
        } else null,
    )
    val failing = checks.count { !it.ok }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("DoorKey 비컨") },
                actions = {
                    Text(
                        "v$cur",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(end = Space.l),
                    )
                },
            )
        },
        bottomBar = { BottomAction(snap.enabled) { setBeacon(it) } },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { inner ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(inner)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Space.l, vertical = Space.s),
            verticalArrangement = Arrangement.spacedBy(Space.xl),
        ) {
            if (showUpdated) {
                UpdatedBanner(cur, pkg.lastUpdateTime) {
                    Prefs.setSeenVersion(ctx, cur)
                    showUpdated = false
                }
            }
            UpdateBanner(Updater.state, cur, onInstall) { Updater.cancel() }
            StatusCard(
                snap, now, failing,
                onFixBt = { openBtSettings() },
                onFixPerm = { requestPerms() },
                onRestart = {
                    if (BeaconService.running) BeaconService.restart(ctx) else BeaconService.start(ctx)
                    bump++
                },
            )
            ChecksSection(checks, failing)
            SettingsSection(
                snap,
                onKey = { showKeyDialog = true },
                onMode = { Prefs.setMode(ctx, it); restartIfOn() },
                onTx = { Prefs.setTx(ctx, it); restartIfOn() },
            )
            AppInfoSection(cur, pkg.lastUpdateTime, Updater.state, Prefs.lastUpdateCheck(ctx), now) { Updater.check(ctx) }
            SetupGuide { openBtSettings() }
            Spacer(Modifier.height(Space.l))
        }
    }

    if (showKeyDialog) {
        KeyDialog(
            initial = snap.keyHex,
            onDismiss = { showKeyDialog = false },
            onSave = { t ->
                Prefs.setBeaconKeyHex(ctx, t.filter { !it.isWhitespace() }.lowercase())
                showKeyDialog = false
                restartIfOn()
                scope.launch { snackbar.showSnackbar(if (t.isEmpty()) "비컨 키를 지웠습니다" else "비컨 키를 저장했습니다") }
            },
        )
    }

    installPermFor?.let { rel ->
        AlertDialog(
            onDismissRequest = { installPermFor = null },
            title = { Text("설치 권한 필요") },
            text = {
                Text("다음 화면에서 'DoorKey 비컨'의 '이 출처 허용'을 켜고 돌아오세요. 돌아오면 바로 받기 시작합니다.")
            },
            confirmButton = {
                TextButton(onClick = {
                    installPermFor = null
                    pendingInstall = rel
                    ctx.startActivity(Updater.installPermissionIntent(ctx))
                }) { Text("설정 열기") }
            },
            dismissButton = { TextButton(onClick = { installPermFor = null }) { Text("취소") } },
        )
    }
}

@SuppressLint("BatteryLife")
private fun requestBatteryExemption(c: Context) {
    val pm = c.getSystemService(PowerManager::class.java)
    if (pm != null && pm.isIgnoringBatteryOptimizations(c.packageName)) {
        c.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    } else {
        c.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${c.packageName}")))
    }
}

// ==================================================================== 조각

@Composable
private fun BottomAction(enabled: Boolean, onSet: (Boolean) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Box(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = Space.l, vertical = Space.m),
        ) {
            val m = Modifier.fillMaxWidth().height(Space.mainButton)
            if (enabled) {
                OutlinedButton(onClick = { onSet(false) }, modifier = m) {
                    Text("비컨 끄기", style = MaterialTheme.typography.titleMedium)
                }
            } else {
                Button(onClick = { onSet(true) }, modifier = m) {
                    Text("비컨 켜기", style = MaterialTheme.typography.titleMedium)
                }
            }
        }
    }
}

/** 배경색으로 묶은 섹션 (테두리 없음) */
@Composable
private fun Section(
    title: String,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            trailing?.invoke()
        }
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            shape = MaterialTheme.shapes.large,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(Space.l), verticalArrangement = Arrangement.spacedBy(Space.m), content = content)
        }
    }
}

@Composable
private fun Caption(t: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) =
    Text(t, style = MaterialTheme.typography.bodySmall, color = color)

@Composable
private fun StatusCard(
    s: Snap,
    now: Long,
    failing: Int,
    onFixBt: () -> Unit,
    onFixPerm: () -> Unit,
    onRestart: () -> Unit,
) {
    val sc = LocalStatusColors.current
    val cs = MaterialTheme.colorScheme
    val level = when {
        !s.enabled -> Level.OFF
        s.advertising -> Level.OK
        else -> Level.WARN
    }
    val bg = when (level) {
        Level.OK -> cs.surfaceContainerHigh
        Level.OFF -> cs.surfaceContainer
        Level.WARN -> sc.warningContainer
    }
    val fg = if (level == Level.WARN) sc.onWarningContainer else cs.onSurface
    val sub = if (level == Level.WARN) sc.onWarningContainer else cs.onSurfaceVariant
    val (icon, tint) = when (level) {
        Level.OK -> Icons.Filled.CheckCircle to cs.primary
        Level.OFF -> Icons.Filled.Info to cs.onSurfaceVariant
        Level.WARN -> Icons.Filled.Warning to sc.warning
    }
    val title = when (level) {
        Level.OK -> "광고 중"
        Level.OFF -> "비컨 꺼짐"
        Level.WARN -> "광고 안 됨"
    }
    val desc = when (level) {
        Level.OK -> "현관 ESP32가 이 폰을 알아볼 수 있습니다."
        Level.OFF -> "이 폰으로는 문이 열리지 않습니다. 아래 '비컨 켜기'를 누르세요."
        Level.WARN -> when {
            !s.btOn -> "블루투스가 꺼져 있습니다."
            !s.advPerm -> "블루투스 광고 권한이 없습니다."
            !s.running -> "비컨 서비스가 멈춰 있습니다."
            else -> s.status
        }
    }

    Surface(color = bg, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(Space.l), verticalArrangement = Arrangement.spacedBy(Space.m)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(Space.heroIcon))
                Spacer(Modifier.width(Space.l))
                Column {
                    Text(title, style = MaterialTheme.typography.headlineSmall, color = fg)
                    Text(desc, style = MaterialTheme.typography.bodyMedium, color = sub)
                }
            }

            if (s.enabled) {
                Column(verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                    DetailRow("광고", if (s.advertising && s.since > 0) "${duration(now - s.since)}째" else "-", fg, sub)
                    val tagStale = s.hasKey && s.advertising && s.tagAt > 0 && now - s.tagAt > TAG_STALE_MS
                    DetailRow(
                        "시간 코드",
                        when {
                            !s.hasKey -> "꺼짐 (비컨 키 없음)"
                            s.tagAt > 0 -> "매분 갱신 · 마지막 ${ago(now, s.tagAt)}"
                            else -> "대기 중"
                        },
                        if (tagStale) sc.warning else fg, sub,
                    )
                    val tx = TX_LABELS[s.tx.coerceIn(0, 2)] + if (s.advertising) " (${s.txDbm}dBm)" else ""
                    DetailRow("간격 · 세기", "${MODE_LABELS[s.mode.coerceIn(0, 2)]} ${MODE_DETAIL[s.mode.coerceIn(0, 2)]} · $tx", fg, sub)
                }
            }

            if (level == Level.OK && failing > 0) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.Warning, null, tint = sc.warning, modifier = Modifier.size(Space.rowIcon))
                    Spacer(Modifier.width(Space.s))
                    Text("아래 점검 항목 ${failing}개 확인 필요", style = MaterialTheme.typography.bodyMedium, color = fg)
                }
            }

            if (level == Level.WARN) {
                when {
                    !s.btOn -> FilledTonalButton(onClick = onFixBt) { Text("블루투스 켜기") }
                    !s.advPerm -> FilledTonalButton(onClick = onFixPerm) { Text("권한 허용") }
                    else -> FilledTonalButton(onClick = onRestart) { Text("다시 시작") }
                }
            }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String, fg: Color, sub: Color) {
    Row {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = sub, modifier = Modifier.weight(0.35f))
        Text(
            value, style = MaterialTheme.typography.bodyMedium, color = fg, fontWeight = FontWeight.SemiBold,
            modifier = Modifier.weight(0.65f),
        )
    }
}

@Composable
private fun ChecksSection(checks: List<Check>, failing: Int) {
    val sc = LocalStatusColors.current
    Section("점검", trailing = {
        if (failing == 0) {
            Caption("모두 정상")
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Warning, null, tint = sc.warning, modifier = Modifier.size(Space.l))
                Spacer(Modifier.width(Space.xs))
                Text("${failing}개 확인 필요", style = MaterialTheme.typography.labelLarge, color = sc.warning)
            }
        }
    }) {
        checks.forEach { CheckRow(it) }
    }
}

@Composable
private fun CheckRow(c: Check) {
    val cs = MaterialTheme.colorScheme
    val sc = LocalStatusColors.current
    Row(Modifier.fillMaxWidth().heightIn(min = Space.touch), verticalAlignment = Alignment.CenterVertically) {
        Icon(
            if (c.ok) Icons.Filled.CheckCircle else Icons.Filled.Warning,
            contentDescription = if (c.ok) "정상" else "확인 필요",
            tint = when {
                c.ok -> cs.onSurfaceVariant
                c.critical -> cs.error
                else -> sc.warning
            },
            modifier = Modifier.size(Space.rowIcon),
        )
        Spacer(Modifier.width(Space.m))
        Column(Modifier.weight(1f)) {
            Text(c.title, style = MaterialTheme.typography.bodyLarge)
            Caption(if (c.ok) c.okText else c.failText)
        }
        if (!c.ok) {
            Spacer(Modifier.width(Space.s))
            FilledTonalButton(onClick = c.onFix) { Text(c.action) }
        }
    }
}

@Composable
private fun SettingsSection(s: Snap, onKey: () -> Unit, onMode: (Int) -> Unit, onTx: (Int) -> Unit) {
    Section("설정") {
        Row(Modifier.fillMaxWidth().heightIn(min = Space.touch), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("비컨 키", style = MaterialTheme.typography.bodyLarge)
                Caption(if (s.hasKey) "설정됨 · …${s.keyHex.takeLast(4)}" else "없음 · ESP 웹 UI › 기기 › 비컨 키")
            }
            TextButton(onClick = onKey) { Text(if (s.hasKey) "변경" else "입력") }
        }

        Text("광고 간격", style = MaterialTheme.typography.bodyLarge)
        Choice(MODE_LABELS, s.mode, onMode)
        Caption("1초 · 250ms(권장) · 100ms. 짧을수록 문 앞에서 빨리 잡히지만 배터리를 더 씁니다.")

        Text("송신 세기", style = MaterialTheme.typography.bodyLarge)
        Choice(TX_LABELS, s.tx, onTx)
        Caption("ESP 웹 UI에서 엘리베이터 앞 RSSI가 충분하면 중간(권장)이면 됩니다.")
    }
}

@Composable
private fun Choice(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        labels.forEachIndexed { i, label ->
            SegmentedButton(
                selected = i == selected,
                onClick = { if (i != selected) onSelect(i) },
                shape = SegmentedButtonDefaults.itemShape(i, labels.size),
            ) { Text(label) }
        }
    }
}

/** 업데이트 직후 한 번: 새 버전이 깔렸다는 것을 분명히 보여준다 */
@Composable
private fun UpdatedBanner(version: String, at: Long, onDismiss: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(color = cs.secondaryContainer, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(Space.l), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.CheckCircle, null, tint = cs.onSecondaryContainer, modifier = Modifier.size(Space.rowIcon))
            Spacer(Modifier.width(Space.m))
            Column(Modifier.weight(1f)) {
                Text("버전 $version 으로 업데이트됨", style = MaterialTheme.typography.titleMedium, color = cs.onSecondaryContainer)
                Text(
                    "${fmt(at)} 설치 · $WHATS_NEW",
                    style = MaterialTheme.typography.bodySmall, color = cs.onSecondaryContainer,
                )
            }
            TextButton(onClick = onDismiss) { Text("확인") }
        }
    }
}

/** 새 버전이 있거나 받는 중일 때만 맨 위에 뜨는 카드 */
@Composable
private fun UpdateBanner(
    st: Updater.State,
    cur: String,
    onInstall: (Updater.Release) -> Unit,
    onCancel: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val (bg, fg) = when (st) {
        is Updater.State.Failed -> cs.errorContainer to cs.onErrorContainer
        else -> cs.primaryContainer to cs.onPrimaryContainer
    }
    if (st !is Updater.State.Available && st !is Updater.State.Downloading &&
        st !is Updater.State.Installing && !(st is Updater.State.Failed && st.rel != null)
    ) return

    Surface(color = bg, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(Space.l), verticalArrangement = Arrangement.spacedBy(Space.m)) {
            when (st) {
                is Updater.State.Available -> {
                    val r = st.rel
                    Text("새 버전 ${r.version} 있음", style = MaterialTheme.typography.titleMedium, color = fg)
                    Text("지금 $cur${mb(r.size)}", style = MaterialTheme.typography.bodyMedium, color = fg)
                    if (r.notes.isNotBlank()) {
                        Text(r.notes.trim(), style = MaterialTheme.typography.bodySmall, color = fg, maxLines = 4, overflow = TextOverflow.Ellipsis)
                    }
                    Button(onClick = { onInstall(r) }, modifier = Modifier.fillMaxWidth().heightIn(min = Space.touch)) {
                        Text("지금 업데이트")
                    }
                }
                is Updater.State.Downloading -> {
                    Text("${st.rel.version} 받는 중 ${st.percent}%", style = MaterialTheme.typography.titleMedium, color = fg)
                    LinearProgressIndicator(progress = { st.percent / 100f }, modifier = Modifier.fillMaxWidth())
                    TextButton(onClick = onCancel) { Text("받기 취소") }
                }
                is Updater.State.Installing -> {
                    Text("${st.rel.version} 설치 중", style = MaterialTheme.typography.titleMedium, color = fg)
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    Text(
                        "확인 창이 뜨면 '업데이트'를 누르세요. 설치가 끝나면 앱이 닫히니 다시 열면 됩니다 (비컨은 자동으로 다시 켜짐).",
                        style = MaterialTheme.typography.bodySmall, color = fg,
                    )
                }
                is Updater.State.Failed -> {
                    Text(st.what, style = MaterialTheme.typography.titleMedium, color = fg)
                    Text(st.why, style = MaterialTheme.typography.bodyMedium, color = fg)
                    st.rel?.let { r -> Button(onClick = { onInstall(r) }) { Text("다시 시도") } }
                }
                else -> Unit
            }
        }
    }
}

@Composable
private fun AppInfoSection(cur: String, installedAt: Long, st: Updater.State, lastCheck: Long, now: Long, onCheck: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val sc = LocalStatusColors.current
    Section("앱 정보") {
        Row(verticalAlignment = Alignment.Bottom) {
            Text("버전 $cur", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            Caption("${fmt(installedAt)} 설치")
        }

        Row(Modifier.heightIn(min = Space.touch), verticalAlignment = Alignment.CenterVertically) {
            val checked = if (lastCheck > 0) " · ${ago(now, lastCheck)} 확인" else ""
            when (st) {
                Updater.State.Checking -> {
                    CircularProgressIndicator(Modifier.size(Space.rowIcon), strokeWidth = Space.xs / 2)
                    Spacer(Modifier.width(Space.m))
                    Text("새 버전 확인 중…", style = MaterialTheme.typography.bodyMedium)
                }
                is Updater.State.UpToDate -> {
                    Icon(Icons.Filled.CheckCircle, null, tint = cs.onSurfaceVariant, modifier = Modifier.size(Space.rowIcon))
                    Spacer(Modifier.width(Space.m))
                    Text("최신 버전입니다$checked", style = MaterialTheme.typography.bodyMedium)
                }
                is Updater.State.Available, is Updater.State.Downloading, is Updater.State.Installing -> {
                    Icon(Icons.Filled.Info, null, tint = cs.primary, modifier = Modifier.size(Space.rowIcon))
                    Spacer(Modifier.width(Space.m))
                    Text("새 버전이 있습니다 (맨 위 카드)", style = MaterialTheme.typography.bodyMedium)
                }
                is Updater.State.Failed -> {
                    Icon(Icons.Filled.Warning, null, tint = sc.warning, modifier = Modifier.size(Space.rowIcon))
                    Spacer(Modifier.width(Space.m))
                    Column {
                        Text(st.what, style = MaterialTheme.typography.bodyMedium)
                        Caption(st.why)
                    }
                }
                Updater.State.Idle -> {
                    Text(
                        if (lastCheck > 0) "마지막 확인: ${ago(now, lastCheck)}" else "아직 확인하지 않았습니다",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }

        val busy = st is Updater.State.Checking || st is Updater.State.Downloading || st is Updater.State.Installing
        OutlinedButton(onClick = onCheck, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = Space.touch)) {
            Text(if (st is Updater.State.Failed && st.rel == null) "다시 확인" else "업데이트 확인")
        }
        Caption("GitHub 릴리스에서 새 버전을 확인합니다. 앱을 열 때와 12시간마다 자동으로 확인하고, 새 버전이면 알림을 보냅니다.")
    }
}

@Composable
private fun SetupGuide(onOpenBt: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s)) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = Space.touch)
                .clickable { open = !open },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("처음 설정 방법", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Icon(
                if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                contentDescription = if (open) "접기" else "펼치기",
            )
        }
        if (open) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                shape = MaterialTheme.shapes.large,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(Space.l), verticalArrangement = Arrangement.spacedBy(Space.s)) {
                    listOf(
                        "ESP 웹 UI › 기기 › 새 폰 등록 › 등록 시작",
                        "아래 '블루투스 설정 열기' › 스캔 › DoorKey 등록",
                        "등록이 끝나면 블루투스 목록에서 DoorKey를 삭제해도 됩니다",
                        "이 앱에서 '비컨 켜기'",
                        "ESP 웹 UI › 기기 › '갤럭시 앱 비컨'이 '해석됨'인지 확인",
                        "ESP 웹 UI › 기기 › 비컨 키를 이 앱 설정에 입력",
                        "삼성 설정 › 배터리 › 백그라운드 사용 제한 › '절전 예외 앱'에 이 앱 추가 (One UI 버전에 따라 메뉴 이름이 조금 다름)",
                    ).forEachIndexed { i, t ->
                        Row {
                            Text("${i + 1}.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.width(Space.xl))
                            Text(t, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                        }
                    }
                    OutlinedButton(onClick = onOpenBt, modifier = Modifier.fillMaxWidth().heightIn(min = Space.touch)) {
                        Text("블루투스 설정 열기")
                    }
                }
            }
        }
    }
}

@Composable
private fun KeyDialog(initial: String, onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var text by remember { mutableStateOf(initial) }
    val cleaned = text.trim()
    val digits = cleaned.count { it.lowercaseChar() in "0123456789abcdef" }
    val valid = cleaned.isEmpty() || Prefs.parseKey(cleaned) != null
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("비컨 키") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Space.m)) {
                Text(
                    "ESP 웹 UI › 기기 › 비컨 키의 32자리를 붙여 넣으세요. 비우고 저장하면 시간 코드 없이 광고합니다.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    singleLine = true,
                    isError = !valid,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                    supportingText = {
                        Text(if (valid) "$digits/32자리" else "32자리 16진수가 아닙니다 (지금 ${digits}자리)")
                    },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = { TextButton(onClick = { onSave(cleaned) }, enabled = valid) { Text("저장") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("취소") } },
    )
}

// ==================================================================== 형식

private fun ago(now: Long, t: Long): String {
    val s = ((now - t) / 1000).coerceAtLeast(0)
    return when {
        s < 5 -> "방금"
        s < 60 -> "${s}초 전"
        s < 3600 -> "${s / 60}분 전"
        s < 86400 -> "${s / 3600}시간 ${s / 60 % 60}분 전"
        else -> fmt(t)
    }
}

private fun duration(ms: Long): String {
    val m = (ms / 60000).coerceAtLeast(0)
    return when {
        m < 1 -> "1분 미만"
        m < 60 -> "${m}분"
        else -> "${m / 60}시간 ${m % 60}분"
    }
}

private fun fmt(t: Long): String = SimpleDateFormat("M월 d일 HH:mm", Locale.KOREA).format(Date(t))

private fun mb(size: Long) = if (size > 0) " · %.1f MB".format(size / 1048576.0) else ""

package net.pyeong.doorkeybeacon

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * 재생 방지용 시간 코드. ESP 펌웨어 Ble.cpp 의 beaconTag() 와 같아야 한다.
 *   HMAC-SHA256(비컨 키, "DK1" || floor(epoch초/60) 빅엔디언 4바이트) 앞 6바이트
 * 광고의 제조사 데이터(회사 ID 0xFFFF)에 실어 1분마다 바꾼다.
 * 밖에서 녹음한 광고는 10분이 지나면 ESP가 받아들이지 않는다.
 */
object BeaconTag {
    const val SLOT_MS = 60_000L
    const val COMPANY_ID = 0xFFFF

    fun slotNow(): Long = System.currentTimeMillis() / SLOT_MS

    fun tag(key: ByteArray, slot: Long): ByteArray {
        val s = slot.toInt()
        val msg = byteArrayOf(
            'D'.code.toByte(), 'K'.code.toByte(), '1'.code.toByte(),
            (s ushr 24).toByte(), (s ushr 16).toByte(), (s ushr 8).toByte(), s.toByte()
        )
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(msg).copyOf(6)
    }
}

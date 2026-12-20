// 알림 중요도: 문 열기가 막히거나 보안 문제인 것만 소리로 알리고, 나머지는 무음으로 보낸다.
// 펌웨어 문구(Net.cpp·Presence.cpp·Ota.cpp·DoorKey.ino)에 맞춘 목록. 목록에 없는 새 문구는 안전하게 소리로 보낸다
const URGENT: RegExp[] = [
  /문 열기 실패/, // 귀가 감지했는데 문 열기 HTTP 실패
  /HTTP 402|호출 한도 초과/, // SmartThings 한도 초과 → 문 열기 불가
  /인증이 만료/, // SmartThings 다시 인증 필요
  /인증서 확인 실패/, // 가로채기 의심, 문 열기 막음
  /앱 시간 코드/, // 시간 코드 안 맞아 안 엶 (재생 공격 또는 설정 문제)
  /업데이트 실패 — 이전 버전/, // OTA 롤백
];
const QUIET: RegExp[] = [
  /네트워크 연결 —/, // 부팅·재접속 IP
  /비컨이 .*안 잡힘|비컨이 .*안 잡혔/, // 비컨 미감지
  /외출 확인 불가/, // 위치 조회 실패
  /기록 저장소를 새로/, // FATFS 재포맷
  /^DoorKey \S+ · .*가동/, // status 답
  /최신 버전|새 버전 v|설치 시작|설치 실패|업데이트 확인 실패|재부팅|알림 테스트/, // 명령 답
];
export function isQuiet(msg: string): boolean {
  if (URGENT.some((r) => r.test(msg))) return false;
  return QUIET.some((r) => r.test(msg));
}

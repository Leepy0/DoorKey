/**
 * DoorKey 귀가 기록 수신 (Google Apps Script 웹 앱)
 *
 * ESP가 POST ...?d=YYYYMMDD&off=바이트위치[&k=비밀값] 으로 JSON Lines 조각을 보낸다.
 * 날짜별로 Drive의 "DoorKey 기록/doorkey-YYYY-MM-DD.jsonl" 끝에 이어 붙인다.
 *
 * 중복·누락 방지: 파일 크기(바이트)가 곧 "받은 위치"다.
 *   off == 크기          → 이어 붙이고 "ok 새크기"
 *   off + 길이 <= 크기   → 이미 받은 조각, "ok 크기" (재전송)
 *   그 외                → "need 크기" (ESP가 그 위치부터 다시 보냄)
 *
 * 설치: README의 '11. 귀가 기록' 참고.
 * 프로젝트 설정 › 스크립트 속성에 KEY를 넣으면 URL의 k 값이 같아야 받는다.
 */
const FOLDER_NAME = 'DoorKey 기록';

function doPost(e) {
  const p = e.parameter || {};
  const key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (key && p.k !== key) return out('err key');
  const d = String(p.d || '');
  if (!/^\d{8}$/.test(d)) return out('err d');
  const off = parseInt(p.off || '0', 10);
  const body = (e.postData && e.postData.contents) || '';
  const len = Utilities.newBlob(body).getBytes().length;

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const file = dayFile(d);
    const cur = file.getBlob().getBytes();
    const size = cur.length;
    if (off + len <= size) return out('ok ' + size);
    if (off !== size) return out('need ' + size);
    // 바이트 그대로 이어 붙인다 (문자열로 바꾸면 크기가 어긋날 수 있음)
    const all = cur.concat(Utilities.newBlob(body).getBytes());
    file.setContent(Utilities.newBlob(all).getDataAsString('UTF-8'));
    return out('ok ' + (size + len));
  } finally {
    lock.releaseLock();
  }
}

// 브라우저로 URL을 열었을 때 동작 확인용
function doGet() {
  return out('DoorKey 기록 수신 준비됨');
}

function dayFile(d) {
  const folder = getFolder();
  const name = 'doorkey-' + d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + '.jsonl';
  const it = folder.getFilesByName(name);
  if (it.hasNext()) return it.next();
  return folder.createFile(name, '', 'application/x-ndjson');
}

function getFolder() {
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function out(s) {
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT);
}

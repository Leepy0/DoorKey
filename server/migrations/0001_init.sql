-- 이벤트 (ESP 귀가 기록 + Worker 자체 기록). (boot, n)으로 중복 제거
CREATE TABLE IF NOT EXISTS events (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts    INTEGER NOT NULL,      -- epoch 초 (ESP 시각 미동기면 0)
  ev    TEXT NOT NULL,
  who   TEXT,
  boot  TEXT,
  n     INTEGER,
  data  TEXT NOT NULL          -- 원본 JSON (곡선 등 큰 필드는 뺌)
);
CREATE UNIQUE INDEX IF NOT EXISTS events_boot_n ON events (boot, n);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_ev_ts ON events (ev, ts);

-- Apps Script 없이 받을 때 날짜별 받은 바이트 수
CREATE TABLE IF NOT EXISTS trace_off (
  day  TEXT PRIMARY KEY,
  size INTEGER NOT NULL
);

-- 작은 상태값 (확인 버튼 1회용 값, 설정 등)
CREATE TABLE IF NOT EXISTS kv (
  k   TEXT PRIMARY KEY,
  v   TEXT NOT NULL,
  exp INTEGER               -- epoch 초, NULL = 만료 없음
);

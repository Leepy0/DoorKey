-- 예약·타이머 명령 (봇이 정해진 시각에 SmartThings 명령 실행)
CREATE TABLE IF NOT EXISTS sched (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  next_ts INTEGER NOT NULL,     -- 다음 실행 epoch 초
  rpt     TEXT NOT NULL,        -- once | daily | weekdays | weekends
  hm      TEXT,                 -- 반복이면 KST "HH:MM"
  job     TEXT NOT NULL,        -- {names, capability, command, arguments}
  label   TEXT NOT NULL,        -- 사람이 읽는 설명
  chat    TEXT,                 -- 만든 채팅 (결과 알림)
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sched_next ON sched (next_ts);

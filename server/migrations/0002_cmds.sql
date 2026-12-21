-- ESP 명령 대기열 (ntfy 명령 토픽 대신 Worker가 직접 전달). ESP는 ntfy poll 형식으로 읽는다
CREATE TABLE IF NOT EXISTS cmds (
  id  INTEGER PRIMARY KEY AUTOINCREMENT,
  ts  INTEGER NOT NULL,        -- epoch 초
  msg TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cmds_ts ON cmds (ts);

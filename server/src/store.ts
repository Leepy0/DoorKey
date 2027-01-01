// D1 접근은 여기에만 둔다 (집 서버로 옮길 때 이 파일만 SQLite용으로 바꾸면 된다)
import { now } from "./env";

export interface EventRow {
  ts: number;
  ev: string;
  who: string | null;
  boot: string | null;
  n: number | null;
  data: string;
}

export interface StoredEvent {
  ts: number;
  ev: string;
  who: string | null;
  data: any;
}

export async function addEvents(db: D1Database, rows: EventRow[]): Promise<number> {
  if (!rows.length) return 0;
  const st = db.prepare("INSERT OR IGNORE INTO events (ts, ev, who, boot, n, data) VALUES (?, ?, ?, ?, ?, ?)");
  const res = await db.batch(rows.map((r) => st.bind(r.ts, r.ev, r.who, r.boot, r.n, r.data)));
  return res.reduce((s, r) => s + (r.meta?.changes ?? 0), 0);
}

// Worker 자체 기록 (텔레그램 버튼 등). boot/n 없이 저장
export async function addEvent(db: D1Database, ev: string, data: object, who: string | null = null): Promise<void> {
  await db
    .prepare("INSERT INTO events (ts, ev, who, boot, n, data) VALUES (?, ?, ?, NULL, NULL, ?)")
    .bind(now(), ev, who, JSON.stringify(data))
    .run();
}

export async function eventsSince(db: D1Database, from: number, evs: string[]): Promise<StoredEvent[]> {
  const q = `SELECT ts, ev, who, data FROM events WHERE ts >= ? AND ev IN (${evs.map(() => "?").join(",")}) ORDER BY ts`;
  const { results } = await db
    .prepare(q)
    .bind(from, ...evs)
    .all<{ ts: number; ev: string; who: string | null; data: string }>();
  return results.map((r) => ({ ...r, data: safeParse(r.data) }));
}

export async function lastEvents(db: D1Database, evs: string[], limit: number): Promise<StoredEvent[]> {
  const q = `SELECT ts, ev, who, data FROM events WHERE ev IN (${evs.map(() => "?").join(",")}) ORDER BY ts DESC, id DESC LIMIT ?`;
  const { results } = await db
    .prepare(q)
    .bind(...evs, limit)
    .all<{ ts: number; ev: string; who: string | null; data: string }>();
  return results.map((r) => ({ ...r, data: safeParse(r.data) }));
}

export async function traceSize(db: D1Database, day: string): Promise<number> {
  const r = await db.prepare("SELECT size FROM trace_off WHERE day = ?").bind(day).first<{ size: number }>();
  return r?.size ?? 0;
}

export async function setTraceSize(db: D1Database, day: string, size: number): Promise<void> {
  await db
    .prepare("INSERT INTO trace_off (day, size) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET size = excluded.size")
    .bind(day, size)
    .run();
}

export async function kvGet(db: D1Database, k: string): Promise<string | null> {
  const r = await db.prepare("SELECT v, exp FROM kv WHERE k = ?").bind(k).first<{ v: string; exp: number | null }>();
  if (!r) return null;
  if (r.exp && r.exp < now()) {
    await kvDel(db, k);
    return null;
  }
  return r.v;
}

export async function kvPut(db: D1Database, k: string, v: string, ttlSec?: number): Promise<void> {
  await db
    .prepare("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp")
    .bind(k, v, ttlSec ? now() + ttlSec : null)
    .run();
}

export async function kvDel(db: D1Database, k: string): Promise<void> {
  await db.prepare("DELETE FROM kv WHERE k = ?").bind(k).run();
}

// 한 번만 쓸 수 있는 값: 읽으면서 지운다 (확인 버튼 두 번 누르기 방지)
export async function kvTake(db: D1Database, k: string): Promise<string | null> {
  const r = await db
    .prepare("DELETE FROM kv WHERE k = ? RETURNING v, exp")
    .bind(k)
    .first<{ v: string; exp: number | null }>();
  if (!r || (r.exp && r.exp < now())) return null;
  return r.v;
}

export async function cleanup(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM kv WHERE exp IS NOT NULL AND exp < ?").bind(now()).run();
  await db.prepare("DELETE FROM cmds WHERE ts < ?").bind(now() - 86400).run();
}

function safeParse(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

// 잠깐 쓰는 잠금 (D1 한 줄로 원자적). 얻으면 true
export async function tryLock(db: D1Database, k: string, ttlSec: number): Promise<boolean> {
  await db.prepare("DELETE FROM kv WHERE k = ? AND exp IS NOT NULL AND exp < ?").bind(k, now()).run();
  const r = await db.prepare("INSERT INTO kv (k, v, exp) VALUES (?, '1', ?) ON CONFLICT(k) DO NOTHING").bind(k, now() + ttlSec).run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function unlock(db: D1Database, k: string): Promise<void> {
  await db.prepare("DELETE FROM kv WHERE k = ?").bind(k).run();
}

// 이 id보다 뒤에 생긴 봇 이벤트 (Drive 기록용)
export async function eventsAfterId(db: D1Database, id: number, evs: string[], limit = 50): Promise<(StoredEvent & { id: number })[]> {
  const q = `SELECT id, ts, ev, who, data FROM events WHERE id > ? AND ev IN (${evs.map(() => "?").join(",")}) ORDER BY id LIMIT ?`;
  const { results } = await db
    .prepare(q)
    .bind(id, ...evs, limit)
    .all<{ id: number; ts: number; ev: string; who: string | null; data: string }>();
  return results.map((r) => ({ ...r, data: safeParse(r.data) }));
}

export async function maxEventId(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT MAX(id) AS m FROM events").first<{ m: number | null }>();
  return r?.m ?? 0;
}

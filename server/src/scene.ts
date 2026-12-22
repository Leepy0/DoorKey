// SmartThings 장면(수동 루틴) 실행. 장면 안에 어떤 동작이 있는지는 API가 안 알려 주므로
//   - 이름에 도어락·현관·잠금·귀가가 들어간 장면은 막고
//   - 나머지도 확인 버튼을 눌러야 실행 (장면에 도어락이 섞여 있을 수 있어서)
import type { Env } from "./env";
import { addEvent } from "./store";
import { stGet } from "./st";

const BLOCK = /도어락|현관|잠금|잠그|열림|문\s*열|lock|unlock|귀가|우리집/i;
export type SceneJob = { id: string; name: string };

export async function prepareScene(env: Env, name: string): Promise<SceneJob | string> {
  const r = await stGet(env, "/v1/scenes");
  if (!r.ok) return `장면 목록 실패 — ${r.err}`;
  const items: any[] = r.json?.items ?? [];
  if (!items.length) return "SmartThings 앱에 만든 장면(수동 루틴)이 없어요";
  const norm = (x: string) => x.replace(/\s/g, "").toLowerCase();
  const q = norm(name);
  const exact = items.filter((x) => norm(x.sceneName ?? "") === q);
  const hits = exact.length ? exact : items.filter((x) => norm(x.sceneName ?? "").includes(q) || q.includes(norm(x.sceneName ?? "")));
  if (!hits.length) return `'${name}' 장면 없음. 있는 장면: ${items.map((x) => x.sceneName).join(", ")}`;
  if (hits.length > 1) return `'${name}'에 맞는 장면이 여러 개: ${hits.map((x) => x.sceneName).join(", ")} — 어느 것인지 물어볼 것`;
  const s = hits[0];
  if (BLOCK.test(s.sceneName ?? "")) return `'${s.sceneName}' 장면은 도어락이 들어 있을 수 있어 봇으로 실행하지 않아요 (SmartThings 앱 사용)`;
  return { id: s.sceneId, name: s.sceneName };
}

export async function runScene(env: Env, s: SceneJob): Promise<string> {
  const r = await stGet(env, `/v1/scenes/${s.id}/execute`, {});
  await addEvent(env.DB, "scene_run", { name: s.name, ok: r.ok });
  return r.ok ? `장면 '${s.name}' 실행함` : `장면 '${s.name}' 실행 실패 — ${r.err}${r.status === 403 ? " (x:scenes:* 권한으로 /st/login 다시)" : ""}`;
}

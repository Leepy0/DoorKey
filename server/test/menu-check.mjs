// 배포 전 검사: bot.ts의 모든 '/명령'이 텔레그램 메뉴(MENU)에 있는지
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/bot.ts", import.meta.url), "utf8");
const cases = [...src.matchAll(/case "\/(\w+)"/g)].map((m) => m[1]).filter((c) => c !== "start");
const menu = [...src.slice(src.indexOf("export const MENU"), src.indexOf("];", src.indexOf("export const MENU"))).matchAll(/command: "(\w+)"/g)].map((m) => m[1]);
const missing = cases.filter((c) => !menu.includes(c));
if (missing.length) {
  console.error(`텔레그램 메뉴(MENU)에 빠진 명령: ${missing.map((c) => "/" + c).join(", ")}`);
  process.exit(1);
}
console.log(`메뉴 검사 통과 (${menu.length}개)`);

# DoorKey 텔레그램 집사 봇 (Cloudflare Worker)

ESP는 그대로 두고, 알림·귀가 기록을 이 Worker가 받아 텔레그램으로 보낸다. 지금 들어간 것:

- ESP 알림(ntfy 형식) → 텔레그램. 귀가 평가 버튼은 텔레그램 버튼으로, 누르면 ntfy 명령 토픽에 `label …`
- ESP 귀가 기록(Apps Script 형식) → D1 저장 + 기존 Apps Script로 그대로 전달(Drive 유지)
- 가족 여러 명: TG_CHAT_ID에 쉼표로 (알림은 모두에게, 평가 버튼은 먼저 누른 사람 것만, 확인 버튼은 요청한 사람만)
- 명령: `/status` `/report [일수]` `/esp status|check|update|reboot` (update·reboot는 확인 버튼)
- 매주 월요일 09:00 KST 귀가 리포트

다음 단계: SmartThings 연결, 세탁·건조 알림, Claude 자연어.

## 처음 설정

1. GitHub 레포 비밀값 `CLOUDFLARE_API_TOKEN`(템플릿 "Edit Cloudflare Workers" + Account › D1 › Edit), `CLOUDFLARE_ACCOUNT_ID`
2. main에 들어가면 `.github/workflows/worker.yml`이 D1을 만들고 배포한다 → `https://doorkey-bot.<계정>.workers.dev`
3. Cloudflare 대시보드 › Workers › doorkey-bot › Settings › Variables and Secrets 에 비밀값(`wrangler.toml` 주석 목록) 입력
4. 브라우저로 `https://doorkey-bot.<계정>.workers.dev/setup?k=<TG_SECRET>` 한 번 열기 → webhook 등록
5. ESP 웹 UI › 연결 › 텔레그램 봇 › 봇 주소
   - 알림 URL: `https://doorkey-bot.<계정>.workers.dev/ntfy/<NTFY_PATH>`
   - 귀가 기록 URL: `https://doorkey-bot.<계정>.workers.dev/trace?k=<TRACE_KEY>`
   - 명령 토픽 URL: `https://doorkey-bot.<계정>.workers.dev/cmd/<NTFY_PATH>` (ntfy.sh 하루 메시지 한도를 안 씀. 예전 ntfy 토픽이어도 동작은 하지만 한도에 걸리면 명령이 안 감)
   - ntfy 토큰은 그대로 (Worker가 `NTFY_TOKEN`과 비교)

## 로컬 테스트

```
cd server && npm ci
cp .dev.vars.example .dev.vars        # TG_API를 mock으로
npx wrangler d1 migrations apply doorkey-bot --local
npm run mock &                        # 가짜 텔레그램·ntfy·Apps Script (포트 9999)
npm run dev                           # http://localhost:8787
```

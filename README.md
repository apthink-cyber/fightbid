# FIGHTBID 플랫폼 (입찰 · 결제 · 에스크로 상태관리 · 알림톡)

## 라이브 주소
- 소개 홈페이지(GitHub Pages): https://apthink-cyber.github.io/fightbid/ — 배포 소스 `docs/` (브랜치 `main` / 폴더 `docs`)
- 경매 입찰 페이지: https://apthink-cyber.github.io/fightbid/auction.html — `docs/auction.html`(위 `public/auction.html`과 동일), 상단 `var API_BASE`가 서버 주소
- 서버(API·관리자): https://fightbid-api.onrender.com — 관리자 https://fightbid-api.onrender.com/admin.html
- `docs/app.html`은 서버 연결 전 만든 "준비 중" 안내 페이지입니다(지금은 내비에서 링크하지 않음).

## 서버 배포 (Render · 무료 플랜)
- 서비스: `fightbid-api` (Singapore, Node 22.14.0, Free 인스턴스 512MB, 저장소 `apthink-cyber/fightbid`의 `main`을 Public Git Repository로 연결)
- Build `npm install` / Start `node --no-warnings server.js`
- 환경변수: `ALLOWED_ORIGIN=https://apthink-cyber.github.io`, `FRONT_URL=https://apthink-cyber.github.io/fightbid/auction.html`, `BASE_URL=https://fightbid-api.onrender.com`, `NODE_VERSION=22.14.0`, `TZ=Asia/Seoul`(관리자 화면의 `datetime-local` 마감 시각이 KST로 해석되도록), `ADMIN_TOKEN`(vault에 보관)
- **무료 플랜 제약**: 15분 미접속 시 슬립(첫 요청 약 1분), 파일시스템이 휘발성이라 **재배포/재시작/슬립마다 `fightbid.db`(입찰·결제 기록)가 초기화**됩니다. 실제 운영은 유료 인스턴스($7/월~) + Persistent Disk($0.25/GB/월)를 붙이고, 디스크 마운트 경로(예: `/var/data`)에 `DB_FILE=/var/data/fightbid.db`를 지정해야 기록이 남습니다.
- Public Git Repository 연결이라 **push 후 자동 배포되지 않습니다**. 대시보드에서 Manual Deploy → Deploy latest commit을 실행하거나, Render에 GitHub 앱을 설치해 Auto-Deploy를 켜세요.
- 문의 폼 실접수는 `docs/index.html`의 `CONFIG.formEndpoint`(POST 주소)·`CONFIG.email`을 채우면 동작합니다.

## 실행
1. Node.js 22.5 이상 설치
2. `.env.example`을 참고해 환경변수 설정 후 `npm start`
   (예: `ADMIN_TOKEN=... npm start`) → http://localhost:3000
3. 키를 비워 두면 **모의 결제·모의 알림톡** 모드로 동작합니다(전체 흐름 테스트용).

## 화면
- `/` 소개 홈페이지 · `/auction.html` 입찰 참여(목록·입찰·증액·결제 복귀 화면) · `/admin.html` 관리자(경매 개설/마감/정산확정/무산)
- 서버가 내려주는 `/api/*`는 입찰가를 업체별로 공개하지 않고, 본인 토큰으로 조회한 순위만 돌려줍니다.

## 운영 흐름
경매 개설 → 업체 입찰·결제(보관) → 순위 실시간 안내(타사 금액 비공개) → 20위 밖으로 밀리면 알림톡
→ 마감(자동/수동): 상위 20 낙찰, 나머지 전액 환불 → 계체량 통과 확인 후 '정산확정' → 선수 지급

## 실서비스 전 반드시 할 일
- 토스페이먼츠 계약 후 `TOSS_CLIENT_KEY`/`TOSS_SECRET_KEY` 설정. **'에스크로' 결제는 PG사에 에스크로 서비스 신청이 별도로 필요**합니다.
  이 코드는 결제 후 대금을 내부 상태(held→won→settled)로 관리하며, 법적 에스크로 보호가 필요하면 PG의 에스크로 상품 적용을 확인하세요.
- 선수에게 돈을 보내는 지급(정산 이체)은 코드에 포함되어 있지 않습니다(PG 지급대행 또는 은행 이체). 통신판매중개업·전자금융 관련 요건은 법무/세무 전문가 확인이 필요합니다.
- 카카오 알림톡: 카카오 비즈채널 개설, 솔라피 가입, 템플릿 4종(RANK_DROP, WON, LOST, CANCELED) 심사 승인 후 `.env`에 ID 입력.
  템플릿 변수: RANK_DROP(#{fighter},#{rank},#{url}) WON(#{fighter},#{rank},#{tier}) LOST(#{fighter}) CANCELED(#{fighter},#{action})
- HTTPS 적용(Nginx/Caddy 등), 관리자 토큰은 길게, DB 파일(fightbid.db)은 정기 백업.
- 세금계산서 발행, 제작 발주, 선수 정산서는 별도 업무/시스템이 필요합니다.

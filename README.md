# FIGHTBID 플랫폼 (입찰 · 결제 · 에스크로 상태관리 · 알림톡)

## 라이브 주소
- 소개 홈페이지(GitHub Pages): https://apthink-cyber.github.io/fightbid/ — 배포 소스 `docs/` (브랜치 `main` / 폴더 `docs`)
- 경매 입찰 페이지: https://apthink-cyber.github.io/fightbid/auction.html — `docs/auction.html`(위 `public/auction.html`과 동일), 상단 `var API_BASE`가 서버 주소
- 로그인·회원가입: https://apthink-cyber.github.io/fightbid/login.html — 스폰서 / 체육관·선수 탭으로 가입·로그인
- 선수·체육관 페이지: https://apthink-cyber.github.io/fightbid/fighter.html — 내 경매 등록 신청, 스폰서 입찰·낙찰 순위 확인
- 서버(API·관리자): https://fightbid-api.onrender.com — 관리자 https://fightbid-api.onrender.com/admin.html
- `docs/`와 `public/`은 같은 파일(index·auction·login·fighter)을 두 곳에 둡니다. 수정할 때는 `docs/`를 고친 뒤 `public/`에 복사하세요(`admin.html`은 `public/`에만).
- `docs/app.html`은 서버 연결 전 만든 "준비 중" 안내 페이지입니다(지금은 내비에서 링크하지 않음).

## 서버 배포 (Render · 무료 플랜)
- 서비스: `fightbid-api` (Singapore, Node 22.14.0, Free 인스턴스 512MB, 저장소 `apthink-cyber/fightbid`의 `main`을 Public Git Repository로 연결)
- Build `npm install` / Start `node --no-warnings server.js`
- 환경변수: `ALLOWED_ORIGIN=https://apthink-cyber.github.io`, `FRONT_URL=https://apthink-cyber.github.io/fightbid/auction.html`, `BASE_URL=https://fightbid-api.onrender.com`, `NODE_VERSION=22.14.0`, `TZ=Asia/Seoul`(관리자 화면의 `datetime-local` 마감 시각이 KST로 해석되도록), `ADMIN_TOKEN`(vault에 보관). 선택: `SESSION_SECRET`(없으면 `ADMIN_TOKEN`을 서명 키로 사용), `FTR_AUCTION_AUTO_OPEN=1`(선수 신청 즉시 공개).
- **무료 플랜 제약**: 15분 미접속 시 슬립(첫 요청 약 1분), 파일시스템이 휘발성이라 **재배포/재시작/슬립마다 `fightbid.db`(입찰·결제 기록)가 초기화**됩니다. 실제 운영은 유료 인스턴스($7/월~) + Persistent Disk($0.25/GB/월)를 붙이고, 디스크 마운트 경로(예: `/var/data`)에 `DB_FILE=/var/data/fightbid.db`를 지정해야 기록이 남습니다.
- Public Git Repository 연결이라 **push 후 자동 배포되지 않습니다**(autoDeploy 표시가 yes여도 배포 이벤트가 생기지 않았습니다). 대시보드에서 Manual Deploy → Deploy latest commit을 실행하거나, Render의 **Deploy Hook URL**(Settings → Deploy Hook)로 트리거하세요: `curl -X POST '<deploy-hook-url>'`. vault의 `RENDER_API_KEY`는 env-vars 읽기/쓰기만 가능해 배포 API(`deploys.run`)를 호출할 수 없습니다.
- 문의 폼 실접수는 `docs/index.html`의 `CONFIG.formEndpoint`(POST 주소)·`CONFIG.email`을 채우면 동작합니다.

## 실행
1. Node.js 22.5 이상 설치
2. `.env.example`을 참고해 환경변수 설정 후 `npm start`
   (예: `ADMIN_TOKEN=... npm start`) → http://localhost:3000
3. 키를 비워 두면 **모의 결제·모의 알림톡** 모드로 동작합니다(전체 흐름 테스트용).

## 화면
- `/` 소개 홈페이지 · `/auction.html` 입찰 참여(목록·입찰·증액·결제 복귀·내 입찰 현황) · `/admin.html` 관리자(경매 개설/승인/마감/정산확정/무산)
- `/login.html` 로그인·회원가입(스폰서 / 체육관·선수 탭, `?role=fighter&mode=register&next=fighter.html` 링크 지원)
- `/fighter.html` 체육관·선수 전용: 경매 등록 신청, 내 경매의 참여 업체 수·최고 입찰가·낙찰 순위 표
- 서버가 내려주는 `/api/*`는 입찰가를 업체별로 공개하지 않고, 본인 토큰으로 조회한 순위만 돌려줍니다.

## 회원 계정 (스폰서 · 체육관/선수)
- 테이블 `users(id, username, password_hash, role('sponsor'|'fighter'), name, gym_name, contact, email, created_at)`.
- 비밀번호는 Node 내장 `crypto.scryptSync`(salt 16바이트, 64바이트 해시)로 `s1$<salt>$<hash>` 형식 저장. 평문은 저장하지 않습니다.
- 로그인 세션은 쿠키 대신 **`Authorization: Bearer <token>`** 헤더입니다(GitHub Pages ↔ Render 크로스 오리진에서 서드파티 쿠키 차단 영향 없음).
  토큰은 `base64url(payload).base64url(HMAC-SHA256)` 서명 형식이고 payload는 `{uid, role, exp}`(30일)입니다. 서명 키는 `SESSION_SECRET`, 없으면 `ADMIN_TOKEN`을 사용하고 둘 다 없으면 서버 기동 시 임의 생성(재시작 시 세션 만료)입니다.
- 브라우저는 토큰과 사용자 정보를 `localStorage['fb_auth']`에 저장합니다. 관리자 토큰과는 별개이며 관리자 API에는 통하지 않습니다.

### 입찰 권한 (스폰서 계정 전용)
- **입찰은 로그인한 스폰서 계정만** 할 수 있습니다. 비회원(게스트) 입찰은 `POST /api/auctions/:id/bids`가 `401`("스폰서 로그인 후 입찰할 수 있습니다.")로, 체육관·선수 계정은 `403`("스폰서 계정으로만 입찰할 수 있습니다.")로 막습니다.
- 증액(`POST /api/bids/:id/raise`)도 `bids.user_id`가 내 계정인 입찰만 가능합니다(비회원 401, 다른 계정·선수 계정 403).
- 비회원 입찰 화면은 `auction.html`에서 입찰 폼 대신 "스폰서 로그인 후 입찰할 수 있습니다" 안내와 `login.html` 링크를 보여 줍니다. 경매 상세(대회·마감·참여 업체 수·낙찰 인원)는 로그인 없이 볼 수 있습니다.
- 계정으로 접수한 입찰은 `bids.user_id`로 소유자가 정해지고, `/api/bids/:id`(내 입찰 현황)는 **그 계정의 Bearer 토큰**이 있어야만 열립니다. 예전에 남은 비회원 입찰 기록이 있다면 발급된 `token`으로만 열립니다(증액은 불가).
- 브라우저의 비회원 입찰 토큰 저장소(`fb_bids_guest`)는 더 이상 쓰지 않으므로 첫 방문에 지웁니다.
- 브라우저의 비회원 입찰 토큰은 `localStorage['fb_bids_guest']`(키: 경매 id)에만 저장하고, **로그인 중에는 읽지 않습니다**. 로그인 스폰서의 입찰 현황은 항상 서버 `GET /api/my/bids`(`user_id` 기준)로만 그립니다. 그래서 같은 브라우저·폰에서 다른 스폰서 계정으로 로그인해도 이전 계정의 입찰이 '내 입찰'로 보이거나 그 입찰로 증액되지 않습니다.
- 로그인 토큰이 만료된 채 입찰/증액하면 서버가 401로 막고(비회원 입찰로 조용히 저장되지 않음), 화면은 만료된 로그인을 지우고 비회원으로 다시 시도합니다.
- 예전 버전이 계정 구분 없이 쓰던 `localStorage['fb_bids']`는 첫 방문 때 `fb_bids_guest`로 옮기고 지웁니다.

### 인증·계정 API
| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/api/auth/register` | `{role:'sponsor'|'fighter', username, password, name, gym_name, contact, email}` 가입(아이디 중복 409) |
| POST | `/api/auth/login` | `{username, password}` → `{token, user}` |
| GET | `/api/auth/me` | Bearer 토큰의 내 정보 |
| GET | `/api/my/bids` | (스폰서) 내 입찰 내역 + 현재 순위·구간·커트라인 여부 |
| GET | `/api/my/auctions` | (체육관·선수) 내 경매 현황 + 참여 업체 수·최고 입찰가·낙찰 순위표 |
| POST | `/api/fighter/auctions` | (체육관·선수) 경매 등록 신청 → `status='pending'`(관리자 승인 후 `open`) |
| POST | `/api/auctions/:id/bids` | (스폰서) 입찰. 로그인한 스폰서 계정만 가능(비회원 401, 체육관·선수 계정 403), `bids.user_id` 연결(같은 경매 중복 참여 409). |
| POST | `/api/bids/:id/raise` | (스폰서) 차액 결제 증액. 본인 계정의 `held` 입찰만 가능. |
| GET | `/api/admin/auctions` | (관리자) 전체 경매 + 신청자 계정·참여 수·최고 입찰가 |
| POST | `/api/admin/auctions/:id/approve` \| `/reject` | (관리자) 선수 등록 신청 승인 / 반려 |
| GET | `/api/admin/users` | (관리자) 가입 회원 목록 |

- `FTR_AUCTION_AUTO_OPEN=1`이면 선수 등록 신청이 승인 없이 바로 `open`으로 열립니다(테스트용). 기본값은 승인 대기.
- 공개 목록(`GET /api/auctions`)과 공개 상세는 `open/closed/settled`만 노출하고 `pending/rejected`는 숨깁니다.
- `admin.html`에서 승인 대기 신청을 확인하고 승인·반려할 수 있습니다.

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

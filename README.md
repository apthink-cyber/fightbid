# FIGHTBID 플랫폼 (입찰 · 결제 · 에스크로 상태관리 · 알림톡)

## 소개 홈페이지 (GitHub Pages)
- 라이브: https://apthink-cyber.github.io/fightbid/
- 배포 소스: `docs/` (브랜치 `main` / 폴더 `docs`) — 정적 소개 홈페이지 `docs/index.html`, 입찰 참여 준비중 안내 `docs/app.html`, 공유 이미지 `docs/og.png`
- 입찰·결제 화면(`public/app.html`, `/api/...`)은 서버가 필요하므로 GitHub Pages에서는 열리지 않습니다. 정식 오픈 시 별도 서버(또는 관리형 호스팅)에 올리고, `docs/index.html`의 `CONFIG.formEndpoint`(문의 접수 주소)·`CONFIG.email`을 실제 값으로 설정하세요.

## 실행
1. Node.js 22.5 이상 설치
2. `.env.example`을 참고해 환경변수 설정 후 `npm start`
   (예: `ADMIN_TOKEN=... npm start`) → http://localhost:3000
3. 키를 비워 두면 **모의 결제·모의 알림톡** 모드로 동작합니다(전체 흐름 테스트용).

## 화면
- `/` 소개 홈페이지 · `/app.html` 입찰 참여 · `/admin.html` 관리자(경매 개설/마감/정산확정/무산)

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

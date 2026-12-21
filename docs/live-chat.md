# RTMP 실시간 채팅창 (chat.html) — 2026-12-22

PRISM을 유튜브 연동이 아닌 **Custom RTMP**로 송출할 때 PRISM 화면에 유튜브 채팅이 안 보이는 문제를 해결하기 위한
**고정 주소 실시간 채팅창**입니다. 방송마다 주소를 바꿀 필요가 없습니다.

## 주소
- `https://allpoone.github.io/cards/chat.html` (로그인 없음 · 공개 읽기 전용)
- 스마트폰(안드로이드) 세로/가로 모두 사용 가능. 방송 중 폰이나 서브 화면에 띄워 둔다.

## 화면 기능 (2026-12-22 개편: 글자만 · 배경 투명)
- 상단 헤더·글자 크기 버튼·연결 상태·게이지 요약·자동 스크롤 토글·시각·구분선·박스 모두 없음. **채팅 글자만** 표시.
- 배경 완전 투명(`rgba(0,0,0,0)`) — PRISM/OBS 브라우저 소스나 방송 화면 위에 그대로 올려도 방송을 거의 가리지 않는다.
- 채팅: 작성자 이름(이름 해시 → 16색, 16px bold) + 본문(흰색 17px, 줄바꿈 유지·긴 글 자연 줄바꿈) 한 줄 흐름. 줄 사이 간격 3px.
- 글자 가독성을 위해 얇은 1px 검정 외곽선(`text-shadow` 4방향 1px)만 넣는다.
- 최근 200건 표시. 자동 스크롤 기본 ON — 위로 스크롤해 과거 채팅을 보면 멈추고, 다시 맨 아래로 내리면 재개.
- 채팅이 0건이면 완전히 빈 투명 화면(안내 문구 없음).
- 게이지 요약(`get_live_chat_summary`)은 쓰지 않는다.

## 데이터 흐름
```
유튜브 라이브 채팅
   │  4~8초마다 chat-event-poll Edge Function (v25)
   ▼
public.live_chat_messages  (yt_message_id unique · 최근 500건만 유지)
   │  anon 키로 REST 조회(2초 폴링) + Supabase Realtime INSERT 구독
   ▼
chat.html (고정 주소)
```
- `chat-event-poll` v25: 시청자 채팅(주인 @allpoone·소유자 배지·봇·`!` 명령어·빈 본문 제외)을 `live_chat_messages`에 저장.
  기존 채팅 이벤트 집계(`chat_event_chat` RPC → 정시 룰렛 표·게이지 점수)와 텔레그램 알림은 그대로며, 저장 실패는 삼켜서 영향 없음.
- `chat.html`은 열려 있는 동안 4초마다 `chat_event_poll` 공개 RPC를 불러 수집기(4초 제한은 DB가 건다)를 깨운다.
- DB 패치: `supabase-patch-live-chat-20261222.sql` (테이블·RLS select 정책·500건 트림 트리거·Realtime publication 등록·요약 RPC).

## 보안
- `live_chat_messages`는 anon/authenticated **SELECT만** 허용(RLS SELECT 정책 true). INSERT/UPDATE/DELETE 권한 없음.
- 쓰기는 service_role을 쓰는 Edge Function만. 채팅 원문(공개 유튜브 표시 이름·본문)만 있으며 회원 이메일·연락처 같은 민감 정보는 없다.
- `chat.html`은 `robots: noindex, nofollow`.

## 트러블슈팅
- 화면이 비어 보이면: 방송에 시청자 채팅이 아직 없거나, 오래 전 방송의 과거 채팅(원문 미저장)일 수 있다.
  `select last_poll_at,last_ok_at,last_error,last_count from public.chat_event_live;` 로 수집기 상태, `select count(*) from public.live_chat_messages;` 로 저장 건수 확인.
- 실시간 표시가 안 되면 2초 폴링이 백업하므로 최대 2초 지연으로 뜬다. (화면에 연결 상태 표시는 없다.)

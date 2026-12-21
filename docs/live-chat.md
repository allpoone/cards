# RTMP 실시간 채팅창 (chat.html) — 2026-12-22

PRISM을 유튜브 연동이 아닌 **Custom RTMP**로 송출할 때 PRISM 화면에 유튜브 채팅이 안 보이는 문제를 해결하기 위한
**고정 주소 실시간 채팅창**입니다. 방송마다 주소를 바꿀 필요가 없습니다.

## 주소
- `https://allpoone.github.io/cards/chat.html` (로그인 없음 · 공개 읽기 전용)
- 스마트폰(안드로이드) 세로/가로 모두 사용 가능. 방송 중 폰이나 서브 화면에 띄워 둔다.

## 화면 기능
- 다크 배경 · 큰 글씨(기본 본문 22px) · 상단 **작게(17px) / 보통(22px) / 크게(29px)** (localStorage `apoChatSize`에 기억)
- 상단: 연결 상태 점 + 문구(실시간 연결 중 / 자동 갱신 중 / 연결 재시도 중…), 최근 수신 시각(HH:MM:SS KST), 작은 게이지 요약(`🎁 게이지 7/30 · 23%`), **⬇ 자동 스크롤** 토글
- 채팅: 작성자 이름(이름 해시 → 16색) + 시각(HH:MM KST) + 본문(줄바꿈 유지). 최근 200건 표시.
- 자동 스크롤 중에 위로 올려 읽으면 자동 스크롤이 잠시 꺼지고 `⬇ 새 메시지 N개` 버튼이 뜬다(누르면 다시 켜짐).
- 채팅이 없을 때는 “아직 표시할 채팅이 없어요” 안내.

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
- 게이지 요약은 10초마다 초경량 RPC `get_live_chat_summary()` (오버레이 `get_chat_event_state()`와 같은 계산식, gauge만 반환).
- DB 패치: `supabase-patch-live-chat-20261222.sql` (테이블·RLS select 정책·500건 트림 트리거·Realtime publication 등록·요약 RPC).

## 보안
- `live_chat_messages`는 anon/authenticated **SELECT만** 허용(RLS SELECT 정책 true). INSERT/UPDATE/DELETE 권한 없음.
- 쓰기는 service_role을 쓰는 Edge Function만. 채팅 원문(공개 유튜브 표시 이름·본문)만 있으며 회원 이메일·연락처 같은 민감 정보는 없다.
- `chat.html`은 `robots: noindex, nofollow`.

## 트러블슈팅
- 화면이 비어 보이면: 방송에 시청자 채팅이 아직 없거나, 오래 전 방송의 과거 채팅(원문 미저장)일 수 있다.
  `select last_poll_at,last_ok_at,last_error,last_count from public.chat_event_live;` 로 수집기 상태, `select count(*) from public.live_chat_messages;` 로 저장 건수 확인.
- 실시간 표시가 안 되면 2초 폴링이 백업하므로 최대 2초 지연으로 뜬다. 연결 상태가 “자동 갱신 중”이면 Realtime 미연결(정상 동작).

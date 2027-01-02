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
- **자동 비움 (2027-01-02)**: `live_chat_messages`가 비워지면(방종 정리 등) 새로고침(F5) 없이 화면이 저절로 비워진다.
  - Realtime `DELETE` 구독: 지워진 행은 즉시 DOM에서 빠지고, 몰려오는 삭제(방종 때 일괄 `delete`)는 250ms 묶어 초경량 확인 1회(`select=id&limit=1`) 후 DB가 비었으면 `clearChat()`.
  - 폴백(Realtime 끊김 대비): 화면에 메시지가 있을 때만 17초마다 DB 최신·최초 id 1건씩(각 ~15B) 확인 → 비었거나 id가 되돌아갔거나(재시작) 화면의 가장 오래된 행이 DB에서 사라졌으면 `clearChat()` → `fetchInitial()`. 화면이 0건이면 이 확인 요청 자체를 하지 않는다(유휴 egress 0).
  - `BACKUP_POLL_MS`(5초)·`apo_chat_event_poll`(job 13)·Realtime INSERT 구독·표시 스타일은 변경 없음.
  - 배포 전에 PRISM에 이미 떠 있던 `chat.html`은 페이지가 캐시돼 있으므로 한 번 새로고침해야 새 코드가 적용된다.

## 데이터 흐름 (2026-12-22 v27 초저지연 개편)
```
유튜브 라이브 채팅
   │  chat.html 이 Edge Function `chat-event-poll?public=1` 을 직접 호출
   │  (이전 응답 끝나면 300ms 뒤 즉시 다음 호출 · 오류 시에만 1.5초 백오프)
   │  서버는 DB chat_event_claim_poll 로 0.5초 최소 간격 + 동시 실행 방지(lease)를 건다
   ▼
chat-event-poll Edge Function (v27)
   ├─ HTTP JSON 응답의 live_messages([{id, yt_message_id, author, author_key, message, yt_at}]) 로 즉시 반환
   └─ public.live_chat_messages 에도 저장 (yt_message_id unique · 최근 500건만 유지)
   ▼
chat.html : 응답 live_messages 를 즉시 DOM 에 추가 (DB/Realtime 안 기다림)
            + Supabase Realtime INSERT 구독 + 백업 REST 폴링(3초) — yt_message_id Set 으로 중복 차단
```
- `chat-event-poll` v27: 시청자·방송 주인(@allpoone) 채팅을 `live_chat_messages`에 저장하고, 이번에 새로 저장된 행을 응답 `live_messages` 로 돌려준다.
  기존 채팅 이벤트 집계(`chat_event_chat` RPC → 정시 룰렛 표·게이지 점수)와 텔레그램 알림은 그대로며, 저장 실패는 삼켜서 영향 없음.
  텔레그램 새 채팅 알림(`sendMessage`)은 새 채팅을 받자마자 집계 RPC 를 기다리지 않고 병렬로 즉시 발송한다.
- `chat.html` 은 비밀 키 없이 `chat-event-poll?public=1` 만 호출한다(CORS 허용 · debug/force 등 확인 경로는 비밀 키 전용).
  방송 오버레이 `overlay-event.html`(v22, 2026-12-22)도 같은 `chat-event-poll?public=1` 를 브라우저에서 직접 연속 호출한다
  (응답 후 300ms · 오류 시 1.5초 백오프 · in-flight 가드 · 12초 abort · skipped `next_in_ms` 300~1000ms 존중).
  기존 `rpc/chat_event_poll` 호출은 제거됐으며, 크론만 `public.chat_event_poll` RPC로 pg_net 을 통해 같은 수집기를 깨운다.
- DB 패치: `supabase-patch-live-chat-20261222.sql` (테이블·RLS select 정책·500건 트림 트리거·Realtime publication 등록·요약 RPC),
  `supabase-patch-chat-poll-live-20261222.sql` (0.5초 쿨다운 · `chat_event_claim_poll`/`chat_event_release_poll` 잠금 · `lease_until`/`last_claim_at` 컬럼).

## 보안
- `live_chat_messages`는 anon/authenticated **SELECT만** 허용(RLS SELECT 정책 true). INSERT/UPDATE/DELETE 권한 없음.
- 쓰기는 service_role을 쓰는 Edge Function만. 채팅 원문(공개 유튜브 표시 이름·본문)만 있으며 회원 이메일·연락처 같은 민감 정보는 없다.
- `chat.html`은 `robots: noindex, nofollow`.

## 트러블슈팅
- 화면이 비어 보이면: 방송에 시청자 채팅이 아직 없거나, 오래 전 방송의 과거 채팅(원문 미저장)일 수 있다.
  `select last_poll_at,last_ok_at,last_error,last_count from public.chat_event_live;` 로 수집기 상태, `select count(*) from public.live_chat_messages;` 로 저장 건수 확인.
- 실시간 표시가 안 되면 3초 백업 폴링이 잡으므로 최대 3초 지연으로 뜬다. (화면에 연결 상태 표시는 없다.)

-- ============================================================================
-- ALL PO ONE — RTMP 실시간 채팅창(chat.html)용 라이브 채팅 원문 테이블
-- 2026-12-22 · 운영 DB 적용용 (여러 번 실행해도 안전)
--
--  · chat-event-poll Edge Function 이 유튜브 라이브 채팅에서 새 메시지를 받을 때마다
--    (중복 yt_message_id 무시) public.live_chat_messages 에 작성자·본문·시각을 저장한다.
--  · chat.html 은 이 테이블을 anon 키로 읽기 전용(RLS select) 조회 + Realtime INSERT 구독.
--  · 최근 500건만 유지(insert 트리거가 오래된 것부터 자동 삭제) → 가볍게 유지.
--  · 기존 채팅 이벤트(게이지·정시 룰렛·chat_event_*) 로직은 전혀 건드리지 않는다.
-- ============================================================================

create table if not exists public.live_chat_messages (
  id            bigserial primary key,
  yt_message_id text        not null unique,          -- 유튜브 채팅 message id (중복 방지)
  author        text        not null default '시청자', -- 유튜브 표시 이름
  author_key    text,                                 -- 유튜브 채널 id (표시용 색상 구분에는 이름 사용)
  message       text        not null,                 -- 채팅 본문
  yt_at         timestamptz,                          -- 유튜브가 준 채팅 시각(timestampUsec)
  created_at    timestamptz not null default now()    -- 서버가 저장한 시각
);

comment on table public.live_chat_messages is
  'RTMP 실시간 채팅창(chat.html)용 라이브 채팅 원문. chat-event-poll Edge Function 이 새 메시지만 저장하고 최근 500건만 유지한다.';

create index if not exists live_chat_messages_created_at_idx
  on public.live_chat_messages (created_at desc);

-- ── 권한: 읽기만 공개(anon/authenticated select), 쓰기는 service_role 만 ─────────
alter table public.live_chat_messages enable row level security;

drop policy if exists live_chat_messages_open_read on public.live_chat_messages;
create policy live_chat_messages_open_read
  on public.live_chat_messages
  for select
  to anon, authenticated
  using (true);

revoke all on table public.live_chat_messages from anon, authenticated;
grant select on table public.live_chat_messages to anon, authenticated;
grant all on table public.live_chat_messages to service_role;
grant usage, select on sequence public.live_chat_messages_id_seq to service_role;

-- ── 최근 500건 자동 정리(insert 문 단위 트리거) ───────────────────────────────
create or replace function private.live_chat_messages_trim()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  delete from public.live_chat_messages
   where id <= (
     select id
       from public.live_chat_messages
      order by id desc
      offset 500 limit 1
   );
  return null;
end;
$function$;

drop trigger if exists trg_live_chat_messages_trim on public.live_chat_messages;
create trigger trg_live_chat_messages_trim
  after insert on public.live_chat_messages
  for each statement
  execute function private.live_chat_messages_trim();

-- ── Realtime 구독: supabase_realtime publication 에 추가 ──────────────────────
do $pub$
begin
  alter publication supabase_realtime add table public.live_chat_messages;
exception
  when duplicate_object then null;
end;
$pub$;

-- ── chat.html 상단용 초경량 게이지 요약 RPC (읽기 전용) ────────────────────────
--    오버레이가 쓰는 get_chat_event_state() 와 같은 계산식을 쓰지만,
--    참여자 목록·오늘 회차 등 무거운 필드 없이 gauge 한 덩어리만 돌려준다.
create or replace function public.get_live_chat_summary()
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  select jsonb_build_object(
    'gauge', jsonb_build_object(
      'goal',        private.chat_event_gauge_goal(),
      'score',       least(coalesce(g.score, 0), private.chat_event_gauge_goal()),
      'percent',     least(100, round(
                       100.0 * least(coalesce(g.score, 0), private.chat_event_gauge_goal())
                       / greatest(private.chat_event_gauge_goal(), 1)
                     ))::int,
      'remaining',   greatest(0, private.chat_event_gauge_goal() - coalesce(g.score, 0)),
      'keyword',     private.chat_event_gauge_keyword(),
      'multiplier',  private.chat_event_gauge_multiplier()
    ),
    'now', now()
  )
  from (select 1 as k) x
  left join public.chat_event_gauge g on g.id = 1;
$function$;

revoke all on function public.get_live_chat_summary() from public;
grant execute on function public.get_live_chat_summary() to anon, authenticated, service_role;

notify pgrst, 'reload schema';

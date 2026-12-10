-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 — 오늘 룰렛 내역에 회차별 지급 여부(paid / paid_at) 추가 (2026-12-10)
--
--  목적: 관리자 [채팅 이벤트] 탭의 '오늘 룰렛 내역'에서 회차마다
--        ✅ 지급완료 / ⏳ 미지급 을 표시할 수 있게 한다.
--
--  바뀌는 것: public.admin_chat_event_state() 의 today_rounds[] 각 항목에
--    · 'paid'    : 그 회차 당첨 건의 지급 여부
--                  true = 지급완료 / false = 미지급 / null = 당첨 기록 없음(삭제됨)
--    · 'paid_at' : 지급 시각(없으면 null)
--  그 외 응답 구조·동작은 그대로다(추가만 함). 앱(admin.js)은 이 값이 없으면
--  '기록 없음'으로 안전하게 표시하므로, SQL 을 먼저 실행하지 않아도 화면은 깨지지 않는다.
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.admin_chat_event_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_auto    jsonb;
  v_round   public.chat_event_rounds;
  v_entries jsonb;
  v_count   int;
  v_cand    int := 0;
  v_winners jsonb;
  v_today   date := (now() at time zone 'Asia/Seoul')::date;
  v_left    int := 0;
  v_last    public.chat_event_rounds;
  v_last_cnt int := 0;
  v_rounds  jsonb;
  v_min     int := 30;
  v_ppl     int := 1;
begin
  perform private.assert_admin(null);

  v_min := private.chat_event_minutes();
  v_ppl := private.chat_event_min_participants();

  -- 00:00 도달 · 추첨 가능 인원이 최소 인원 미만이면 응모자를 그대로 두고 자동 연장
  v_auto := private.chat_event_auto_extend();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    v_left := greatest(0, floor(extract(epoch from (v_round.ends_at - now())))::int);

    select coalesce(jsonb_agg(jsonb_build_object(
             'no', t.rn, 'name', t.display_name, 'wins_today', t.wins) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               row_number() over (order by e.created_at, e.id) as rn,
               (select count(*) from public.chat_event_winners w
                 where w.user_key = e.user_key and w.won_date_kst = v_today) as wins
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.created_at, e.id
         limit 300
      ) t;

    select count(*) into v_count
      from public.chat_event_entries
     where round_id = v_round.id;

    select count(*) into v_cand
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;
  else
    v_entries := '[]'::jsonb;
    v_count := 0;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',            t.id,
           'user_key',      t.user_key,
           'user_name',     t.name,
           'name',          t.name,
           'total_wins',    (select count(*) from public.chat_event_winners x
                              where x.user_key = t.user_key),
           'wins',          (select count(*) from public.chat_event_winners x
                              where x.user_key = t.user_key and x.won_date_kst = v_today),
           'time',          t.time,
           'points',        t.pts,
           'reward_points', t.pts,
           'won_at',        t.last_at,
           'points_granted', (select bool_and(coalesce(x.points_granted, false))
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today),
           'unpaid_count',   (select count(*)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)),
           'unpaid_points',  (select coalesce(sum(x.reward_points), 0)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)),
           'pay_winner_id',  (select x.id
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)
                               order by x.won_at desc
                               limit 1),
           'granted_at',    (select max(x.granted_at)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today),
           'member_user_id', t.member_user_id,
           'member_name',   t.member_name,
           'member_phone',  t.member_phone
         ) order by t.last_at desc), '[]'::jsonb)
    into v_winners
    from (
      select distinct on (w.user_key)
             w.id,
             w.user_key,
             w.display_name as name,
             w.reward_points as pts,
             w.won_at as last_at,
             to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI') as time,
             l.user_id   as member_user_id,
             l.member_name,
             l.phone     as member_phone
        from public.chat_event_winners w
        left join public.chat_event_user_links l on l.platform_user_id = w.user_key
       where w.won_date_kst = v_today
       order by w.user_key, w.won_at desc
       limit 20
    ) t;

  /* ── 오늘(KST) 돌아간 회차 전체 — 당첨·꽝 모두, 최신 회차부터 최대 50건 ── */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  t.id,
           'round_no',            t.round_no,
           'drawn_at',            t.at,
           'time',                to_char(t.at at time zone 'Asia/Seoul', 'HH24:MI'),
           'winner_youtube_name', t.winner_name,
           'winner_name',         t.winner_name,
           'winner_user_key',     t.winner_user_key,
           'winner_user_id',      t.member_user_id,
           'is_miss',             t.is_miss,
           'entry_count',         t.entry_count,
           'entries',             t.entries,
           'prize_points',        t.prize_points,
           'paid',                t.paid,
           'paid_at',             t.paid_at
         ) order by t.round_no desc), '[]'::jsonb)
    into v_rounds
    from (
      select r.id,
             r.round_no,
             coalesce(r.drawn_at, r.ends_at) as at,
             case when coalesce(r.is_miss, false) or r.winner_name = '꽝'
                  then null else r.winner_name end as winner_name,
             r.winner_user_key,
             coalesce(coalesce(r.is_miss, false) or r.winner_name = '꽝', false) as is_miss,
             r.reward_points as prize_points,
             (select bool_and(coalesce(w.points_granted, false))
                from public.chat_event_winners w
               where w.round_id = r.id) as paid,
             (select max(w.granted_at)
                from public.chat_event_winners w
               where w.round_id = r.id) as paid_at,
             l.user_id as member_user_id,
             (select count(*) from public.chat_event_entries e where e.round_id = r.id) as entry_count,
             (select coalesce(jsonb_agg(coalesce(nullif(btrim(x.display_name), ''), '시청자')
                                        order by x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries
        from public.chat_event_rounds r
        left join public.chat_event_user_links l
               on l.platform_user_id = r.winner_user_key
       where r.status = 'drawn'
         and (coalesce(r.drawn_at, r.ends_at) at time zone 'Asia/Seoul')::date = v_today
       order by r.round_no desc
       limit 50
    ) t;

  select * into v_last
    from public.chat_event_rounds
   order by round_no desc
   limit 1;

  if v_last.id is not null then
    select count(*) into v_last_cnt
      from public.chat_event_entries
     where round_id = v_last.id;
  end if;

  return jsonb_build_object(
    'round', case when v_round.id is null then null else jsonb_build_object(
      'id', v_round.id,
      'round_no', v_round.round_no,
      'status', v_round.status,
      'reward_points', v_round.reward_points,
      'duration_minutes', v_round.duration_minutes,
      'started_at', v_round.started_at,
      'ends_at', v_round.ends_at,
      'seconds_left', v_left
    ) end,
    'timer_running', v_left > 0,
    'duration_minutes', coalesce(v_round.duration_minutes, v_min),
    'default_minutes', v_min,
    'default_reward_points', private.chat_event_reward_points(),
    'min_participants', v_ppl,
    'default_min_participants', v_ppl,
    'auto_extend', coalesce(v_auto, '{}'::jsonb),
    'entry_count', coalesce(v_count, 0),
    'candidates', coalesce(v_cand, 0),
    'last_round', case when v_last.id is null then null else jsonb_build_object(
      'id', v_last.id,
      'round_no', v_last.round_no,
      'status', v_last.status,
      'duration_minutes', v_last.duration_minutes,
      'started_at', v_last.started_at,
      'ends_at', v_last.ends_at,
      'winner_name', v_last.winner_name,
      'is_miss', coalesce(v_last.is_miss, false),
      'drawn_at', v_last.drawn_at,
      'entry_count', coalesce(v_last_cnt, 0)
    ) end,
    'entries', coalesce(v_entries, '[]'::jsonb),
    'winners_today', coalesce(v_winners, '[]'::jsonb),
    'draws_today', (select count(*) from public.chat_event_winners where won_date_kst = v_today),
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$

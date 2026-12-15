-- ═══════════════════════════════════════════════════════════════════════
-- 2026-12-15 · 채팅 이벤트 관리자 화면 2건 수정
--
--  ① 회원 검색에 '유령 회원'이 매번 같이 뜨던 버그
--     증상: 채팅 이벤트 [회원 연결] 검색창에 '동동' 처럼 한글을 넣으면
--           '이동근 (동동)' 과 함께 '회원 / 아이디 없음 / 번호없음' 미완성 카카오 계정
--           (예: 6a1f062e-6738-4cdf-aed6-955ce14b37cd)이 매번 나왔다.
--     원인: admin_list_member_points 의 WHERE 마지막 조건
--             or regexp_replace(coalesce(p.phone,''), '\D','','g') = v_digits
--           한글만 넣으면 v_digits = '' 이 되고, 번호가 null/빈 유령 회원도 '' = '' 로 매칭됐다.
--     수정: v_digits <> '' 일 때만 번호 완전일치를 보고, 검색어가 있을 때는
--           이름·닉네임·아이디·번호·이메일이 모두 빈 미완성 계정을 결과에서 뺀다.
--           (회원 관리 전체 목록 v_q is null 은 그대로)
--
--  ② 당첨자 배지의 전화번호 → 닉네임
--     '✅ 지급 완료 · 이동근 (010-2112-5020)'  →  '✅ 지급 완료 · 이동근 (동동)'
--     · chat_event_user_links 에 member_nickname 컬럼 추가(연결할 때 함께 저장)
--     · 이미 연결된 건은 아래 backfill 로 닉네임을 채운다 → 지난 당첨 카드도 바로 닉네임으로 보인다.
--     · admin_chat_event_state 가 member_nickname 을 함께 내려주고,
--       admin_link_chat_event_member 응답에도 member_nickname 을 넣는다.
--     · 화면(admin.js)은 이름 (닉네임) 으로 찍고, 닉네임이 없거나 이름과 같으면 이름만 찍는다.
--
--  적용: Supabase SQL Editor 에서 이 파일 전체 [Run] 1회. (함수 3개 replace + 컬럼 1개 추가)
--  ※ 이미 있는 데이터는 그대로 두고 컬럼·함수만 바꾼다.
-- ═══════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────
-- ① 연결표에 닉네임 컬럼 + 기존 연결 backfill
-- ───────────────────────────────────────────────────────────────────────
alter table public.chat_event_user_links
  add column if not exists member_nickname text;

comment on column public.chat_event_user_links.member_nickname is
  '회원 연결할 때 저장한 닉네임 — 관리자 당첨자 배지에 이름 (닉네임) 으로 보여 준다.';

/* 이미 연결돼 있는 건 닉네임 채우기.
   연결표에 저장된 이름과 지금 회원 이름이 다르면(옛 오연결) 건드리지 않는다. */
update public.chat_event_user_links l
   set member_nickname = nullif(btrim(p.nickname), '')
  from public.profiles p
 where p.id = l.user_id
   and coalesce(btrim(l.member_nickname), '') = ''
   and coalesce(btrim(p.nickname), '') <> ''
   and (coalesce(btrim(l.member_name), '') = ''
        or btrim(coalesce(p.name, '')) = btrim(l.member_name));

-- ───────────────────────────────────────────────────────────────────────
-- ② admin_link_chat_event_member — 연결할 때 닉네임도 저장하고 함께 돌려준다
-- ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_link_chat_event_member(p_winner_id uuid, p_user_id uuid DEFAULT NULL::uuid, p_phone text DEFAULT NULL::text, p_grant_now boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'auth', 'pg_temp'
AS $function$
declare
  v_win    public.chat_event_winners;
  v_uid    uuid := p_user_id;
  v_digits text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_name   text;
  v_nick   text;
  v_phone  text;
  v_n      int;
  v_grant  jsonb;
  v_win2   public.chat_event_winners;
  v_rows   int := 0;
begin
  perform private.assert_admin(null);

  if p_winner_id is null then
    raise exception '연결할 당첨자를 골라 주세요.' using errcode = '22023';
  end if;

  select * into v_win
    from public.chat_event_winners
   where id = p_winner_id
     for update;

  if v_win.id is null then
    raise exception '당첨 기록을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  -- 회원을 직접 고르지 않았으면 전화번호로 찾는다.
  if v_uid is null then
    if v_digits = '' then
      raise exception '연결할 회원을 골라 주세요.' using errcode = '22023';
    end if;

    select count(*) into v_n
      from public.profiles p
     where regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits;

    if v_n = 1 then
      select p.id into v_uid
        from public.profiles p
       where regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits;
    else
      select count(*) into v_n
        from auth.users u
       where regexp_replace(coalesce(u.raw_user_meta_data ->> 'phone', ''), '\D', '', 'g') = v_digits;

      if v_n = 1 then
        select u.id into v_uid
          from auth.users u
         where regexp_replace(coalesce(u.raw_user_meta_data ->> 'phone', ''), '\D', '', 'g') = v_digits;
      elsif v_n = 0 then
        raise exception '전화번호 % 인 회원을 찾을 수 없습니다.', v_digits using errcode = '22023';
      else
        raise exception '같은 번호의 회원이 여러 명입니다. 목록에서 골라 주세요.' using errcode = '22023';
      end if;
    end if;
  end if;

  if not exists (select 1 from auth.users u where u.id = v_uid) then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(coalesce(p.name, '')), ''),
                  nullif(btrim(coalesce(u.raw_user_meta_data ->> 'name', '')), '')),
         coalesce(nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
                  nullif(regexp_replace(coalesce(u.raw_user_meta_data ->> 'phone', ''), '\D', '', 'g'), '')),
         coalesce(nullif(btrim(coalesce(p.nickname, '')), ''),
                  nullif(btrim(coalesce(u.raw_user_meta_data ->> 'apo_nickname', '')), ''))
    into v_name, v_phone, v_nick
    from auth.users u
    left join public.profiles p on p.id = u.id
   where u.id = v_uid;

  insert into public.chat_event_user_links
         (platform_user_id, user_name, user_id, member_name, member_nickname, phone, updated_at)
  values (v_win.user_key, v_win.display_name, v_uid, v_name, v_nick, v_phone, now())
  on conflict (platform_user_id) do update
     set user_name       = excluded.user_name,
         user_id         = excluded.user_id,
         member_name     = excluded.member_name,
         member_nickname = excluded.member_nickname,
         phone           = excluded.phone,
         updated_at      = now();

  /* 같은 유튜브 계정의 당첨 건은 전부 연결한다.
     (한 건만 연결하면 먼저 당첨된 건이 비어 [지급]이 실패했다.) */
  update public.chat_event_winners
     set user_id = v_uid
   where user_key = v_win.user_key;
  get diagnostics v_rows = row_count;

  /* 회원 연결만 한다. 적립금은 [지급] 버튼(admin_grant_chat_event_winner)으로만 지급.
     (p_grant_now 는 옛 화면 호환용 — 관리자 화면은 항상 false 로 부른다.) */
  if coalesce(p_grant_now, false) then
    v_grant := private.chat_event_grant(v_win.id);
  end if;

  select * into v_win2 from public.chat_event_winners where id = v_win.id;

  return jsonb_build_object(
    'ok', true,
    'winner_id', v_win.id,
    'platform_user_id', v_win.user_key,
    'user_key', v_win.user_key,
    'user_id', v_uid,
    'member_name', v_name,
    'member_nickname', v_nick,
    'phone', v_phone,
    'linked_wins', v_rows,
    'points', v_win2.reward_points,
    'points_granted', coalesce(v_win2.points_granted, false),
    'granted_at', v_win2.granted_at,
    'grant', coalesce(v_grant, '{}'::jsonb),
    'state', public.admin_chat_event_state()
  );
end;
$function$;

-- ───────────────────────────────────────────────────────────────────────
-- ③ admin_chat_event_state — 오늘 당첨자에 member_nickname 추가
-- ───────────────────────────────────────────────────────────────────────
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

    /* v20 — 표(tickets) 수 포함, 표 많은 순 */
    select coalesce(jsonb_agg(jsonb_build_object(
             'no', t.rn, 'name', t.display_name, 'tickets', t.tickets,
             'wins_today', t.wins) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               e.tickets,
               row_number() over (order by e.tickets desc, e.created_at, e.id) as rn,
               (select count(*) from public.chat_event_winners w
                 where w.user_key = e.user_key and w.won_date_kst = v_today) as wins
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.tickets desc, e.created_at, e.id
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

  /* ── 오늘 당첨자 — 당첨 '건'마다 1행 (같은 사람 2회면 카드 2개) ──
     · 각 행이 자기 winner_id(pay_winner_id)를 갖고 있어 건별로 [지급]할 수 있다.
     · member_user_id 는 당첨 건의 user_id → 없으면 연결표 값(연결돼 있으면 지급 가능). */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             t.id,
           'winner_id',      t.id,
           'user_key',       t.user_key,
           'user_name',      t.name,
           'name',           t.name,
           'round_no',       t.round_no,
           'total_wins',     t.total_wins,
           'wins',           t.wins,
           'time',           t.time,
           'points',         t.pts,
           'reward_points',  t.pts,
           'won_at',         t.won_at,
           'points_granted', t.granted,
           'granted_at',     t.granted_at,
           'unpaid_count',   t.unpaid_count,
           'unpaid_points',  t.unpaid_points,
           'pay_winner_id',  case when t.granted then null else t.id end,
           'member_user_id', coalesce(t.winner_user_id, t.member_user_id),
           'member_name',    t.member_name,
           'member_nickname', t.member_nickname,
           'member_phone',   t.member_phone
         ) order by t.person_last_at desc, t.won_at desc), '[]'::jsonb)
    into v_winners
    from (
      select w.id,
             w.user_key,
             coalesce(nullif(btrim(w.display_name), ''), '시청자') as name,
             coalesce(w.reward_points, 0) as pts,
             w.won_at,
             coalesce(r.round_no, 0) as round_no,
             to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI') as time,
             coalesce(w.points_granted, false) as granted,
             w.granted_at,
             w.user_id as winner_user_id,
             l.user_id as member_user_id,
             l.member_name,
             /* 닉네임 — 연결할 때 저장한 값. 비어 있으면 지금 profiles 닉네임을 쓰되,
                연결표에 저장된 이름과 실제 회원 이름이 다르면(옛 오연결) 쓰지 않는다. */
             coalesce(nullif(btrim(l.member_nickname), ''),
                      (select nullif(btrim(mp.nickname), '')
                         from public.profiles mp
                        where mp.id = coalesce(w.user_id, l.user_id)
                          and (nullif(btrim(coalesce(l.member_name, '')), '') is null
                               or btrim(coalesce(mp.name, '')) = btrim(coalesce(l.member_name, '')))
                      )) as member_nickname,
             l.phone as member_phone,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key) as total_wins,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today) as wins,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and not coalesce(x.points_granted, false)) as unpaid_count,
             (select coalesce(sum(x.reward_points), 0) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and not coalesce(x.points_granted, false)) as unpaid_points,
             (select max(x.won_at) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today) as person_last_at
        from public.chat_event_winners w
        left join public.chat_event_user_links l on l.platform_user_id = w.user_key
        left join public.chat_event_rounds r on r.id = w.round_id
       where w.won_date_kst = v_today
       order by w.won_at desc
       limit 40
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
           'entries_detail',      t.entries_detail,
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
               where x.round_id = r.id) as entries,
             (select coalesce(jsonb_agg(jsonb_build_object(
                       'name', coalesce(nullif(btrim(x.display_name), ''), '시청자'),
                       'tickets', x.tickets) order by x.tickets desc, x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries_detail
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
    /* v20 — 유튜브 일반 채팅 수집 폴러 상태(관리자 화면 한 줄 표시) */
    'live', (select jsonb_build_object(
                'video_id', l.video_id,
                'last_poll_at', l.last_poll_at,
                'last_ok_at', l.last_ok_at,
                'last_error', l.last_error,
                'last_count', l.last_count)
               from public.chat_event_live l where l.id = 1),
    'now', now()
  );
end;
$function$;

-- ───────────────────────────────────────────────────────────────────────
-- ④ admin_list_member_points — 유령 회원 매칭 차단
-- ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_list_member_points(
  p_query text DEFAULT NULL::text,
  p_limit integer DEFAULT 100,
  p_pin text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_list jsonb;
begin
  perform private.assert_admin(p_pin);
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', x.id, 'username', x.username, 'name', x.name, 'nickname', x.nickname,
    'phone', x.phone, 'balance', x.balance, 'joined_at', x.created_at,
    'member_grade', x.member_grade, 'card_point_rate', x.card_point_rate,
    'total_spent', x.total_spent
  ) order by x.created_at desc), '[]'::jsonb)
  into v_list
  from (
    select u.id,
      coalesce(nullif(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), ''),
        split_part(coalesce(u.email, ''), '@', 1)) as username,
      coalesce(nullif(btrim(coalesce(p.name, '')), ''),
        jsonb_extract_path_text(u.raw_user_meta_data, 'name')) as name,
      coalesce(nullif(btrim(coalesce(p.nickname, '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')) as nickname,
      coalesce(nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
        nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')) as phone,
      coalesce(w.balance, 0) as balance,
      u.created_at,
      coalesce(p.member_grade, 'bronze') as member_grade,
      p.card_point_rate as card_point_rate,
      coalesce((select sum(o.total_amount) from public.orders o
        where o.user_id = u.id
        and o.status in ('paid', 'opened', 'preparing', 'shipped')), 0)::bigint as total_spent
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.point_wallets w on w.user_id = u.id
    where (v_q is null
      or coalesce(u.email, '') ilike '%' || v_q || '%'
      or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), '') ilike '%' || v_q || '%'
      or coalesce(p.name, '') ilike '%' || v_q || '%'
      or coalesce(p.nickname, '') ilike '%' || v_q || '%'
      or (length(v_digits) not between 0 and 2
        and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
      /* 한글만 입력하면 v_digits 가 '' 가 된다 — 그때 번호 빈 회원이 전부 걸리지 않도록 v_digits <> '' 를 함께 본다 */
      or (v_digits <> ''
        and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits))
    /* 검색어가 있을 때는 이름·닉네임·아이디·번호·이메일이 전부 빈 미완성(유령) 계정을 빼고 보여 준다.
       전체 목록(v_q is null)에서는 지금처럼 그대로 보여 준다. */
    and (v_q is null
      or coalesce(btrim(coalesce(p.name, '')), '') <> ''
      or coalesce(btrim(coalesce(p.nickname, '')), '') <> ''
      or coalesce(btrim(coalesce(u.raw_user_meta_data ->> 'username', '')), '') <> ''
      or coalesce(btrim(coalesce(u.email, '')), '') <> ''
      or coalesce(btrim(coalesce(p.phone, '')), '') <> '')
    order by u.created_at desc
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) x;
  return coalesce(v_list, '[]'::jsonb);
end;
$function$;

notify pgrst, 'reload schema';

-- ═══════════════════════════════════════════════════════════════════════
-- [검증] 적용 뒤 SQL Editor 에서 확인
--   1) 유령 회원 제외 — '이동근 (동동)' 1건만 나와야 한다.
--      select jsonb_array_length(public.admin_list_member_points('동동', 100, null));
--      select jsonb_array_length(public.admin_list_member_points('01021125020', 100, null));
--   2) 닉네임 저장 확인
--      select platform_user_id, member_name, member_nickname, phone
--        from public.chat_event_user_links order by updated_at desc limit 10;
--   3) 오늘 당첨자 응답에 member_nickname 이 있는지
--      select w->>'user_name', w->>'member_name', w->>'member_nickname'
--        from jsonb_array_elements(public.admin_chat_event_state()->'winners_today') w;
--   ※ 1)·3) 은 관리자 JWT 또는 PIN 이 필요하다(SQL Editor 는 postgres 라 통과).
-- ═══════════════════════════════════════════════════════════════════════
-- [롤백] 화면을 전화번호 표시로 되돌리려면 admin.js 의 ceMemberLabel 부분을 되돌리고,
--        DB 는 아래만 실행하면 된다(컬럼은 남아도 무해).
--   -- alter table public.chat_event_user_links drop column if exists member_nickname;
--   -- 이후 이전 정의(supabase-patch-chat-event-weighted.sql · supabase-patch-admin-member-total-spent.sql)로
--   --   admin_chat_event_state · admin_link_chat_event_member · admin_list_member_points 재적용
-- ═══════════════════════════════════════════════════════════════════════

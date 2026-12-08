-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 v12 — 자동 적립 OFF · 사장님 [지급] 버튼으로만 지급 (2026-12-07)
--
--  목적: 이벤트에 !손 만 치고 나가는 사람에게 적립금이 자동으로 들어가지 않게 한다.
--        사장님이 오픈톡에서 당첨자를 확인한 뒤 admin.html [지급] 버튼을 눌러야 지급.
--
--  1) private.chat_event_grant : 지급 헬퍼 — 포인트 내역에 회차 번호를 남긴다(중복 지급 방지).
--  2) private.chat_event_draw_locked : 추첨(자동 00:00 · 수동)은 당첨 기록만 만든다.
--       · 이미 회원과 연결된 유튜브 계정이면 user_id 만 자동 연결(지급 대기 상태).
--       · 적립금은 절대 자동 지급하지 않는다(자동 적립 코드 제거).
--  3) public.admin_grant_chat_event_winner(winner_id) : [지급] 버튼 RPC.
--  4) public.admin_link_chat_event_member : 회원 연결만 (p_grant_now 기본 false).
--  5) public.admin_chat_event_state : 당첨자별 미지급 winner_id 를 함께 내려준다.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 지급 헬퍼 — 내역에 회차 번호 --------------------------------------
create or replace function private.chat_event_grant(p_winner_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_win      public.chat_event_winners;
  v_amt      int;
  v_bal      int;
  v_round_no int;
begin
  select * into v_win
    from public.chat_event_winners
   where id = p_winner_id
     for update;

  if v_win.id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_winner');
  end if;

  if coalesce(v_win.points_granted, false) then
    select balance into v_bal from public.point_wallets where user_id = v_win.user_id;
    return jsonb_build_object(
      'granted', false, 'already', true, 'amount', v_win.reward_points,
      'balance', coalesce(v_bal, 0), 'user_id', v_win.user_id
    );
  end if;

  if v_win.user_id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_member');
  end if;

  v_amt := greatest(coalesce(v_win.reward_points, 5000), 0);
  if v_amt = 0 then
    return jsonb_build_object('granted', false, 'reason', 'zero');
  end if;

  select round_no into v_round_no
    from public.chat_event_rounds
   where id = v_win.round_id;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (v_win.user_id, 0, now())
  on conflict (user_id) do nothing;

  update public.point_wallets
     set balance    = balance + v_amt,
         updated_at = now()
   where user_id = v_win.user_id
  returning balance into v_bal;

  insert into public.point_transactions (user_id, amount, kind, memo)
  values (v_win.user_id, v_amt, 'earn',
          case when v_round_no is null then '채팅 이벤트 당첨 적립 '
               else '채팅 이벤트 ' || v_round_no || '회차 당첨 적립 ' end
          || to_char(v_amt, 'FM999,999') || 'P');

  update public.chat_event_winners
     set points_granted = true,
         granted_at     = now()
   where id = v_win.id;

  return jsonb_build_object(
    'granted', true, 'amount', v_amt, 'balance', coalesce(v_bal, 0),
    'user_id', v_win.user_id
  );
end;
$$;

revoke all on function private.chat_event_grant(uuid) from public;

-- 2) 추첨 코어 — 자동 적립 제거 -----------------------------------------
create or replace function private.chat_event_draw_locked()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_round public.chat_event_rounds;
  v_next  public.chat_event_rounds;
  v_pick  public.chat_event_entries;
  v_list  public.chat_event_entries[];
  v_slot  int;
  v_cand  int;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_win   public.chat_event_winners;
  v_wins  int;
  v_link  public.chat_event_user_links;
  v_miss  boolean := false;
begin
  /* 잠금은 호출자(chat_event_auto_extend / admin_draw_chat_event_winner)가 잡는다.
     회차 행에도 FOR UPDATE 를 걸어 동시 폴링이 같은 회차를 두 번 마감하지 못하게 한다. */
  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1
   for update;

  if v_round.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_round');
  end if;

  /* 추첨 가능 인원 = 이 회차 응모자 중 오늘 2회 당첨되지 않은 사람 */
  select count(*) into v_cand
    from public.chat_event_entries e
   where e.round_id = v_round.id
     and (select count(*) from public.chat_event_winners w
           where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

  if v_cand < 1 then
    /* 0명: [꽝, 꽝, 꽝] — 당첨자·적립금 없이 회차만 마감 */
    v_miss := true;
  elsif v_cand >= 3 then
    /* 3명 이상: 꽝 없이 후보 중 랜덤 1명 */
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2
     order by random()
     limit 1;
  else
    /* 1명: [참여자, 꽝, 꽝] · 2명: [참여자1, 참여자2, 꽝] — 3칸 중 하나 */
    select array_agg(e order by e.created_at, e.id) into v_list
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

    v_slot := floor(random() * 3)::int;   -- 0, 1, 2
    if v_slot < v_cand then
      v_pick := v_list[v_slot + 1];
    else
      v_miss := true;                     -- 꽝 칸
    end if;
  end if;

  /* ── 꽝: 회차만 마감하고 오늘 당첨자 목록·적립금은 건드리지 않는다 ── */
  if v_miss then
    update public.chat_event_rounds
       set status = 'drawn',
           winner_user_key = null,
           winner_name = '꽝',
           is_miss = true,
           drawn_at = now()
     where id = v_round.id
       and status = 'active';

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'already_drawn');
    end if;

    /* 다음 30분 회차를 곧바로 연다 */
    insert into public.chat_event_rounds (duration_minutes, reward_points, started_at, ends_at, status)
    values (30, v_round.reward_points, now(), now() + interval '30 minutes', 'active')
    returning * into v_next;

    return jsonb_build_object(
      'ok', true,
      'miss', true,
      'is_miss', true,
      'winner_id', null,
      'round_id', v_round.id,
      'round_no', v_round.round_no,
      'name', '꽝',
      'user_key', null,
      'points', 0,
      'wins_today', 0,
      'candidates', v_cand,
      'won_at', now(),
      'auto_granted', false,
      'points_granted', false,
      'linked_phone', null,
      'linked_member', null,
      'balance', null,
      'next_round_id', v_next.id,
      'next_round_no', v_next.round_no,
      'next_started_at', v_next.started_at,
      'next_ends_at', v_next.ends_at
    );
  end if;

  /* ── 당첨: 회차를 먼저 조건부로 마감(중복 방지)한 뒤 당첨 기록 ── */
  update public.chat_event_rounds
     set status = 'drawn',
         winner_user_key = v_pick.user_key,
         winner_name = v_pick.display_name,
         is_miss = false,
         drawn_at = now()
   where id = v_round.id
     and status = 'active';

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_drawn');
  end if;

  insert into public.chat_event_winners (round_id, user_key, display_name, reward_points, won_date_kst)
  values (v_round.id, v_pick.user_key, v_pick.display_name, v_round.reward_points, v_today)
  returning * into v_win;

  /* 이미 회원과 연결된 유튜브 계정이면 user_id 만 자동으로 연결한다.
     적립금은 절대 자동 지급하지 않는다 — 사장님이 오픈톡에서 확인한 뒤
     admin.html [지급] 버튼(admin_grant_chat_event_winner)으로 직접 지급한다. */
  select * into v_link
    from public.chat_event_user_links l
   where l.platform_user_id = v_pick.user_key;

  if v_link.user_id is not null then
    update public.chat_event_winners
       set user_id = v_link.user_id
     where id = v_win.id;

    select * into v_win from public.chat_event_winners where id = v_win.id;
  end if;

  select count(*) into v_wins
    from public.chat_event_winners
   where user_key = v_pick.user_key and won_date_kst = v_today;

  /* 다음 30분 회차를 곧바로 연다 — 룰렛이 끝나면 새 타이머가 이미 돌고 있다 */
  insert into public.chat_event_rounds (duration_minutes, reward_points, started_at, ends_at, status)
  values (30, v_round.reward_points, now(), now() + interval '30 minutes', 'active')
  returning * into v_next;

  return jsonb_build_object(
    'ok', true,
    'miss', false,
    'is_miss', false,
    'winner_id', v_win.id,
    'round_id', v_round.id,
    'round_no', v_round.round_no,
    'name', v_pick.display_name,
    'user_key', v_pick.user_key,
    'points', v_round.reward_points,
    'wins_today', v_wins,
    'candidates', v_cand,
    'won_at', v_win.won_at,
    'auto_granted', false,
    'points_granted', coalesce(v_win.points_granted, false),
    'linked_phone', v_link.phone,
    'linked_member', v_link.member_name,
    'balance', null,
    'next_round_id', v_next.id,
    'next_round_no', v_next.round_no,
    'next_started_at', v_next.started_at,
    'next_ends_at', v_next.ends_at
  );
end;
$function$;

-- 3) 관리자 [지급] 버튼 — 당첨 1건 적립금 지급 --------------------------
create or replace function public.admin_grant_chat_event_winner(p_winner_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_win    public.chat_event_winners;
  v_grant  jsonb;
  v_name   text;
  v_phone  text;
begin
  perform private.assert_admin(null);

  if p_winner_id is null then
    raise exception '지급할 당첨자를 골라 주세요.' using errcode = '22023';
  end if;

  select * into v_win
    from public.chat_event_winners
   where id = p_winner_id
     for update;

  if v_win.id is null then
    raise exception '당첨 기록을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  if v_win.user_id is null then
    raise exception '회원이 연결되지 않았습니다. 먼저 회원을 검색해 연결한 뒤 [지급]을 눌러 주세요.'
      using errcode = '22023';
  end if;

  v_grant := private.chat_event_grant(v_win.id);

  select member_name, phone
    into v_name, v_phone
    from public.chat_event_user_links
   where platform_user_id = v_win.user_key;

  select * into v_win from public.chat_event_winners where id = v_win.id;

  return jsonb_build_object(
    'ok', true,
    'winner_id', v_win.id,
    'user_key', v_win.user_key,
    'user_id', v_win.user_id,
    'member_name', v_name,
    'phone', v_phone,
    'granted', coalesce((v_grant ->> 'granted')::boolean, false),
    'already', coalesce((v_grant ->> 'already')::boolean, false),
    'amount', coalesce((v_grant ->> 'amount')::int, v_win.reward_points),
    'balance', (v_grant ->> 'balance')::int,
    'points_granted', coalesce(v_win.points_granted, false),
    'granted_at', v_win.granted_at,
    'grant', coalesce(v_grant, '{}'::jsonb),
    'state', public.admin_chat_event_state()
  );
end;
$$;

comment on function public.admin_grant_chat_event_winner(uuid) is
  '관리자용 — 오늘 당첨자 1명에게 당첨 적립금을 지급한다(중복 지급 방지).';

grant execute on function public.admin_grant_chat_event_winner(uuid) to anon, authenticated;

-- 4) 회원 연결 — 지급은 하지 않는다(기본값 false) ------------------------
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
  v_phone  text;
  v_n      int;
  v_grant  jsonb;
  v_win2   public.chat_event_winners;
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
                  nullif(regexp_replace(coalesce(u.raw_user_meta_data ->> 'phone', ''), '\D', '', 'g'), ''))
    into v_name, v_phone
    from auth.users u
    left join public.profiles p on p.id = u.id
   where u.id = v_uid;

  insert into public.chat_event_user_links
         (platform_user_id, user_name, user_id, member_name, phone, updated_at)
  values (v_win.user_key, v_win.display_name, v_uid, v_name, v_phone, now())
  on conflict (platform_user_id) do update
     set user_name   = excluded.user_name,
         user_id     = excluded.user_id,
         member_name = excluded.member_name,
         phone       = excluded.phone,
         updated_at  = now();

  update public.chat_event_winners
     set user_id = v_uid
   where id = v_win.id;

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
    'phone', v_phone,
    'points', v_win2.reward_points,
    'points_granted', coalesce(v_win2.points_granted, false),
    'granted_at', v_win2.granted_at,
    'grant', coalesce(v_grant, '{}'::jsonb),
    'state', public.admin_chat_event_state()
  );
end;
$function$;

-- 5) 관리자 상태 — 당첨자별 미지급 winner_id(pay_winner_id) 포함 ----------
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
begin
  perform private.assert_admin(null);

  -- 00:00 도달 · 추첨 가능 인원이 0명이면 응모자를 그대로 두고 30분 자동 연장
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
           'prize_points',        t.prize_points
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
    'auto_extend', coalesce(v_auto, '{}'::jsonb),
    'entry_count', coalesce(v_count, 0),
    'candidates', coalesce(v_cand, 0),
    'last_round', case when v_last.id is null then null else jsonb_build_object(
      'id', v_last.id,
      'round_no', v_last.round_no,
      'status', v_last.status,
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
$function$;
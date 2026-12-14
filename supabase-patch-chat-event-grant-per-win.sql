-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 적립금 [지급] 실패 수정 — 당첨 건별 지급 (2026-12-14)
--
--  증상: @ngg0407 님이 오늘 2회 당첨(#417 19:08 · #421 19:19)했는데
--        관리자 [지급] → "적립금을 지급하지 못했습니다."
--
--  원인
--   1) admin_chat_event_state 가 같은 유튜브 계정의 당첨을 '카드 1개'로 묶어서
--      내려주고, [지급] 대상(pay_winner_id)은 그중 '가장 최근 미지급 1건'만 준다.
--      → 두 번 당첨돼도 한 번밖에 지급할 수 없다.
--   2) 회원 연결(admin_link_chat_event_member)이 '누른 그 당첨 1건'의 user_id 만 채운다.
--      → 나중에 연결하면 먼저 당첨된 건은 user_id 가 비어 있고,
--        그 건이 pay_winner_id 로 잡히면 RPC 가
--        '회원이 연결되지 않았습니다' 로 실패한다(화면엔 "적립금을 지급하지 못했습니다.").
--      · #421(19:19:01 추첨) 시점엔 아직 회원 연결 전(user_id NULL),
--        19:19:58 에 #417 건으로 연결 → #421 은 계속 NULL → 지급 실패.
--
--  수정
--   1) public.admin_chat_event_state() : winners_today 를 **당첨 건별 1행**으로 내려준다.
--        · 같은 사람 2회 당첨 → 카드 2개(회차·시각 각각) · 각 카드에 [지급]
--        · member_user_id = coalesce(winner.user_id, 연결표.user_id)  (연결돼 있으면 바로 지급 가능)
--        · pay_winner_id  = 그 건의 winner id (미지급일 때)
--        · 같은 사람 카드는 붙여서 정렬(그 사람의 최신 당첨 → 그 다음 당첨)
--   2) public.admin_link_chat_event_member() : 같은 유튜브 계정의 **모든 당첨 건**을 연결.
--   3) private.chat_event_grant() / public.admin_grant_chat_event_winner() :
--        user_id 가 비어 있으면 연결표에서 찾아 스스로 채운 뒤 지급(자동 복구).
--   4) 기존 데이터 백필: 연결표에 회원이 있는데 당첨 건 user_id 가 비어 있으면 채운다.
--
--  · 지급 금액·당일 소멸(lot)·중복 지급 방지 로직은 그대로 둔다(손대지 않음).
--  · 다른 작업 영역(chat_event_chat · overlay-event.html)은 건드리지 않는다.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 지급 헬퍼 — user_id 가 비어 있으면 연결표에서 찾아 복구 -----------------
CREATE OR REPLACE FUNCTION private.chat_event_grant(p_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_win      public.chat_event_winners;
  v_amt      int;
  v_bal      int;
  v_round_no int;
  v_linked   uuid;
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

  /* 이 당첨 건에 회원이 안 붙어 있으면, 같은 유튜브 계정의 회원 연결표에서 찾아 채운다.
     (나중에 회원을 연결한 경우 먼저 당첨된 건이 비어 있는 문제를 스스로 고친다.) */
  if v_win.user_id is null then
    select l.user_id into v_linked
      from public.chat_event_user_links l
     where l.platform_user_id = v_win.user_key
       and l.user_id is not null;

    if v_linked is not null then
      update public.chat_event_winners
         set user_id = v_linked
       where id = v_win.id;
      v_win.user_id := v_linked;
    end if;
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

  /* 채팅 이벤트 적립금은 지급한 날(한국시간) 24:00에 소멸한다.
     지갑 잔액과 별도로 '묶음(lot)'을 남겨, 주문에서 적립금을 쓸 때
     소멸 예정 묶음부터 차감되게 한다(다 쓴 뒤 자정에 또 깎이지 않게). */
  insert into public.chat_event_point_lots (user_id, winner_id, amount, remaining, expires_on)
  values (v_win.user_id, v_win.id, v_amt, v_amt, (now() at time zone 'Asia/Seoul')::date);

  update public.chat_event_winners
     set points_granted = true,
         granted_at     = now()
   where id = v_win.id;

  return jsonb_build_object(
    'granted', true, 'amount', v_amt, 'balance', coalesce(v_bal, 0),
    'user_id', v_win.user_id,
    'expires_on', to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD')
  );
end;
$function$;

revoke all on function private.chat_event_grant(uuid) from public;

-- 2) 관리자 [지급] — user_id 가 비어도 연결표에서 찾아 지급 --------------------
CREATE OR REPLACE FUNCTION public.admin_grant_chat_event_winner(p_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_win    public.chat_event_winners;
  v_grant  jsonb;
  v_name   text;
  v_phone  text;
  v_linked uuid;
  v_round  int;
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

  /* 회원이 안 붙은 당첨 건은 같은 유튜브 계정의 연결표에서 찾아 채운다.
     (먼저 당첨된 건이 비어 있어 [지급]이 실패하던 문제의 직접 수정.) */
  if v_win.user_id is null then
    select l.user_id into v_linked
      from public.chat_event_user_links l
     where l.platform_user_id = v_win.user_key
       and l.user_id is not null;

    if v_linked is not null then
      update public.chat_event_winners
         set user_id = v_linked
       where id = v_win.id;
      v_win.user_id := v_linked;
    end if;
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

  select round_no into v_round
    from public.chat_event_rounds
   where id = v_win.round_id;

  select * into v_win from public.chat_event_winners where id = v_win.id;

  return jsonb_build_object(
    'ok', true,
    'winner_id', v_win.id,
    'user_key', v_win.user_key,
    'user_id', v_win.user_id,
    'round_no', v_round,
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
$function$;

comment on function public.admin_grant_chat_event_winner(uuid) is
  '관리자용 — 채팅 이벤트 당첨 1건에 적립금을 지급한다(중복 지급 방지 · 회원 연결 자동 복구).';

grant execute on function public.admin_grant_chat_event_winner(uuid) to anon, authenticated;

-- 3) 회원 연결 — 같은 유튜브 계정의 당첨 건을 모두 연결 ------------------------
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

-- 4) 기존 데이터 백필 — 연결표에 회원이 있는데 당첨 건이 비어 있으면 채운다 ------
update public.chat_event_winners w
   set user_id = l.user_id
  from public.chat_event_user_links l
 where l.platform_user_id = w.user_key
   and l.user_id is not null
   and w.user_id is null;

-- 5) 관리자 상태 — 오늘 당첨자를 '당첨 건별 1행'으로 -----------------------------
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

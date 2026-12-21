-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 4man 현황판 닉네임 통일 + 회원관리 카카오(소셜) 계정 아이디 표시 (2026-12-22)
--   1) private.member_login_id      — 카카오 등 소셜 회원의 아이디 표시값 (이메일 → kakao · 식별자)
--   2) private.member_nickname_by_login — 저장된 값(예전 사이트 아이디/닉네임)으로 회원 닉네임 찾기
--   3) private.order_display_name   — 주문 표시 이름: 닉네임 우선 → 아이디 → 주문자 이름 → 고객
--   4) private.member_row_info      — 회원 수정 폼 아이디 칸에 소셜 계정 표시
--   5) public.admin_list_member_points — 회원관리/검색 결과 아이디 칸에 카카오 계정 표시 + provider
--   6) public.admin_save_oripa_top_hits — 상위 힛 3 당첨자 닉네임 우선 저장
--   7) public.get_oripa_board       — 상위 힛 3 당첨자 닉네임 우선 표시 (예전 아이디도 닉네임으로 변환)
--   8) public.get_oripa_live_queue(_one) — 실시간 주문 대기열 이름 닉네임 우선
--   9) 기존 products.top_hits 의 사이트 아이디 → 닉네임으로 이전 (여러 번 실행해도 안전)
-- 여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- 1) 소셜 회원 아이디 표시 헬퍼 ─────────────────────────────────────────
--    아이디 가입: raw_user_meta_data.username (예: wlstjr21z)
--    카카오 등 소셜: meta email (예: mape1256@naver.com) → 없으면 'kakao · 5230459049'
--    관리자 등 일반 이메일 계정: 이메일 @ 앞부분 (예: allpoone1)
create or replace function private.member_login_id(
  p_username text,
  p_meta_email text,
  p_auth_email text,
  p_provider text,
  p_provider_id text
)
returns text
language sql
immutable
as $function$
  select coalesce(
    nullif(btrim(coalesce(p_username, '')), ''),
    case when lower(coalesce(p_meta_email, '')) not like '%@member.allpoone.local'
         then nullif(btrim(coalesce(p_meta_email, '')), '') end,
    case when lower(coalesce(p_provider, '')) not in ('', 'email')
         then lower(p_provider) || ' · ' || coalesce(nullif(btrim(coalesce(p_provider_id, '')), ''), '소셜') end,
    nullif(split_part(coalesce(p_auth_email, ''), '@', 1), ''),
    ''
  );
$function$;

-- 2) 저장된 아이디/닉네임으로 회원 닉네임 찾기 ─────────────────────────────
create or replace function private.member_nickname_by_login(p_login text)
returns text
language sql
stable
security definer
set search_path to 'public', 'auth'
as $function$
  select nullif(btrim(coalesce(pf.nickname, '')), '')
    from auth.users u
    left join public.profiles pf on pf.id = u.id
   where btrim(coalesce(p_login, '')) <> ''
     and (
          lower(btrim(coalesce(pf.nickname, ''))) = lower(btrim(p_login))
       or lower(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), ''))) = lower(btrim(p_login))
       or lower(split_part(coalesce(u.email, ''), '@', 1)) = lower(btrim(p_login))
       or lower(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'email'), ''))) = lower(btrim(p_login))
     )
   order by (nullif(btrim(coalesce(pf.nickname, '')), '') is not null) desc
   limit 1;
$function$;

-- 3) 주문 표시 이름 — 닉네임 우선 → 아이디 → 주문자 이름 → 고객 ────────────
create or replace function private.order_display_name(p_user_id uuid, p_customer_name text)
returns text
language sql
stable
security definer
set search_path to 'public', 'auth'
as $function$
  select coalesce(
    nullif(btrim(coalesce((select pf.nickname from public.profiles pf where pf.id = p_user_id), '')), ''),
    nullif(btrim(coalesce((select jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname') from auth.users u where u.id = p_user_id), '')), ''),
    nullif(btrim(coalesce((select jsonb_extract_path_text(u.raw_user_meta_data, 'username') from auth.users u where u.id = p_user_id), '')), ''),
    nullif(btrim(coalesce(p_customer_name, '')), ''),
    '고객'
  );
$function$;

grant execute on function private.member_login_id(text, text, text, text, text) to anon, authenticated;
grant execute on function private.member_nickname_by_login(text) to anon, authenticated;
grant execute on function private.order_display_name(uuid, text) to anon, authenticated;

-- 4) 회원 수정 폼 정보 — 아이디 칸에 소셜(카카오) 계정도 표시 ──────────────
create or replace function private.member_row_info(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'auth'
as $function$
  select jsonb_build_object(
      'user_id', u.id,
      'email', coalesce(u.email, ''),
      'login_type', case when coalesce(u.email, '') ilike '%@member.allpoone.local' then 'id' else 'email' end,
      'provider', coalesce(u.raw_app_meta_data ->> 'provider', 'email'),
      'name', coalesce(
        nullif(btrim(coalesce(pr.name, '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'name'), '')), ''), ''),
      'nickname', coalesce(
        nullif(btrim(coalesce(pr.nickname, '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), ''), ''),
      'username', private.member_login_id(
        jsonb_extract_path_text(u.raw_user_meta_data, 'username'),
        jsonb_extract_path_text(u.raw_user_meta_data, 'email'),
        u.email,
        coalesce(u.raw_app_meta_data ->> 'provider', ''),
        coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'provider_id'),
                 jsonb_extract_path_text(u.raw_user_meta_data, 'sub'))
      ),
      'phone', coalesce(
        nullif(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), ''),
        nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), ''), ''),
      'member_grade', coalesce(pr.member_grade, 'bronze')
    )
    from auth.users u
    left join public.profiles pr on pr.id = u.id
   where u.id = p_user_id;
$function$;

-- 5) 회원 목록/검색 — 아이디 칸 카카오 계정 표시 + provider + 소셜 이메일 검색 ──
create or replace function public.admin_list_member_points(p_query text default null, p_limit integer default 100, p_pin text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'auth', 'pg_temp'
as $function$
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
    'total_spent', x.total_spent, 'provider', x.provider
  ) order by x.created_at desc), '[]'::jsonb)
  into v_list
  from (
    select u.id,
      private.member_login_id(
        jsonb_extract_path_text(u.raw_user_meta_data, 'username'),
        jsonb_extract_path_text(u.raw_user_meta_data, 'email'),
        u.email,
        coalesce(u.raw_app_meta_data ->> 'provider', ''),
        coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'provider_id'),
                 jsonb_extract_path_text(u.raw_user_meta_data, 'sub'))
      ) as username,
      coalesce(u.raw_app_meta_data ->> 'provider', 'email') as provider,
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
      or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'email'), '') ilike '%' || v_q || '%'
      or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'provider_id'), '') ilike '%' || v_q || '%'
      or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'sub'), '') ilike '%' || v_q || '%'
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
      or coalesce(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'email'), '')), '') <> ''
      or coalesce(btrim(coalesce(u.email, '')), '') <> ''
      or coalesce(btrim(coalesce(p.phone, '')), '') <> '')
    order by u.created_at desc
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) x;
  return coalesce(v_list, '[]'::jsonb);
end;
$function$;

-- 6) 상위 힛 3 저장 — 당첨자 닉네임 우선 (nickname 이 오면 그걸, 아니면 username) ──
create or replace function public.admin_save_oripa_top_hits(
  p_product_id text,
  p_items jsonb default null,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id text := btrim(coalesce(p_product_id, ''));
  v_items jsonb := '[]'::jsonb;
  v_updated int := 0;
begin
  perform private.assert_admin(p_pin);

  if v_id = '' then
    raise exception '상품 ID가 없습니다.' using errcode = '22023';
  end if;

  if p_items is not null and jsonb_typeof(p_items) = 'array' then
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'name', left(btrim(coalesce(elem->>'name', '')), 60),
               'username', left(btrim(coalesce(nullif(elem->>'nickname', ''), elem->>'username', '')), 40)
             ) order by ord
           ), '[]'::jsonb)
      into v_items
      from jsonb_array_elements(p_items) with ordinality as t(elem, ord)
     where ord <= 3;
  end if;

  update public.products
     set top_hits = v_items,
         updated_at = now()
   where id = v_id;
  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception '상품을 찾지 못했습니다.' using errcode = 'P0002';
  end if;

  return jsonb_build_object('ok', true, 'product_id', v_id, 'items', v_items);
end;
$function$;

grant execute on function public.admin_save_oripa_top_hits(text, jsonb, text) to authenticated;

comment on column public.products.top_hits is
  '오리파 현황판 상위 힛 3 — [{"name":"카드/상품 이름","username":"당첨자 닉네임(없으면 아이디·이름)"}] (최대 3개, username 없으면 미출현)';

-- 7) 번호판 조회 — 상위 힛 3 당첨자 닉네임 우선
CREATE OR REPLACE FUNCTION public.get_oripa_board(p_product_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id      text := btrim(coalesce(p_product_id, ''));
  v_total   int := 0;
  v_start   int := 1;
  v_end     int := 0;
  v_round   int := 1;
  v_reset   timestamptz;
  v_cnt     int := 0;
  v_min     int := 0;
  v_max     int := 0;
  v_avail   int := 0;
  v_held    int := 0;
  v_sold    int := 0;
  v_seats   jsonb := '[]'::jsonb;
  v_lineup  jsonb := '[]'::jsonb;
  v_bonus   jsonb := null;
  v_hit_reward jsonb := null;
  v_top_hits   jsonb := '[]'::jsonb;
begin
  perform public.expire_unpaid_orders();

  select coalesce(total_slots, 0), coalesce(oripa_start_no, 1),
         coalesce(oripa_round_no, 1), oripa_round_reset_at
    into v_total, v_start, v_round, v_reset
    from public.products where id = v_id;
  v_total := coalesce(v_total, 0);
  v_start := greatest(1, coalesce(v_start, 1));
  v_round := coalesce(v_round, 1);

  /* 이번 회차 번호만 셉니다 (회차 초기화 이전 주문이 물고 있던 번호는 제외) */
  with live as (
    select t.seat_no, t.status
      from public.oripa_tickets t
     where t.product_id = v_id
       and (v_reset is null
            or t.order_id is null
            or exists (select 1 from public.orders o
                        where o.id = t.order_id and o.created_at >= v_reset))
  )
  select count(*)::int,
         coalesce(min(seat_no), 0)::int,
         coalesce(max(seat_no), 0)::int,
         count(*) filter (where status = 'available')::int,
         count(*) filter (where status = 'held')::int,
         count(*) filter (where status = 'sold')::int
    into v_cnt, v_min, v_max, v_avail, v_held, v_sold
    from live;

  /* 실제 번호판이 있으면 그 번호를 기준으로 (시작 번호를 바꾸기 전 데이터도 그대로 보임) */
  if v_cnt > 0 then
    if v_min > 0 then v_start := v_min; end if;
    if v_total <= 0 then
      v_total := v_cnt;
    elsif v_max > v_start + v_total - 1 then
      v_total := v_max - v_start + 1;
    end if;
  end if;
  v_end := case when v_total > 0 then v_start + v_total - 1 else 0 end;

  with live as (
    select t.seat_no, t.status
      from public.oripa_tickets t
     where t.product_id = v_id
       and (v_reset is null
            or t.order_id is null
            or exists (select 1 from public.orders o
                        where o.id = t.order_id and o.created_at >= v_reset))
  )
  select coalesce(jsonb_agg(jsonb_build_object('n', seat_no, 's', status) order by seat_no), '[]'::jsonb)
    into v_seats
    from live;

  select coalesce(jsonb_agg(jsonb_build_object('tier', l.tier, 'name', l.name, 'qty', l.qty)
                            order by case l.tier
                                       when 'dia' then 1 when 'gold' then 2 when 'silver' then 3
                                       when 'bronze' then 4 else 5 end), '[]'::jsonb)
    into v_lineup
    from public.oripa_lineup l
   where l.product_id = v_id;

  select jsonb_build_object(
           'active', b.is_active,
           'total_slots', b.total_slots,
           'points_per_slot', b.points_per_slot,
           'awarded_slots', greatest(0, least(b.awarded_slots, b.total_slots)),
           'remaining', greatest(0, b.total_slots - b.awarded_slots),
           'started_at', b.started_at
         )
    into v_bonus
    from public.oripa_bonus_programs b
   where b.product_id = v_id;

  select jsonb_build_object(
           'enabled', coalesce(p.oripa_hit_reward_enabled, false),
           'nth', coalesce(p.oripa_hit_reward_nth, 3),
           'amount', coalesce(p.oripa_hit_reward_amount, 10000),
           'text', coalesce(p.oripa_hit_reward_text, ''),
           'items', coalesce(p.oripa_hit_reward_items, '[]'::jsonb)
         )
    into v_hit_reward
    from public.products p
   where p.id = v_id;

  /* 상위 힛 3 당첨자는 닉네임 우선 — 저장값이 예전 사이트 아이디여도 회원 닉네임으로 바꿔 내려 준다 */
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'name', coalesce(elem->>'name', ''),
             'nickname', coalesce(
               nullif(btrim(coalesce(elem->>'nickname', '')), ''),
               private.member_nickname_by_login(elem->>'username'),
               ''
             ),
             'username', coalesce(
               nullif(btrim(coalesce(elem->>'nickname', '')), ''),
               private.member_nickname_by_login(elem->>'username'),
               nullif(btrim(coalesce(elem->>'username', '')), ''),
               ''
             )
           ) order by ord
         ), '[]'::jsonb)
    into v_top_hits
    from jsonb_array_elements(coalesce(
           (select p.top_hits from public.products p where p.id = v_id), '[]'::jsonb
         )) with ordinality as t(elem, ord)
   where ord <= 3;
  v_top_hits := coalesce(v_top_hits, '[]'::jsonb);

  return jsonb_build_object(
    'product_id', v_id,
    'total_slots', v_total,
    'start_no', v_start,
    'end_no', v_end,
    'round_no', v_round,
    'round_reset_at', v_reset,
    'seats', v_seats,
    'lineup', v_lineup,
    'available', coalesce(v_avail, 0),
    'held', coalesce(v_held, 0),
    'sold', coalesce(v_sold, 0),
    'bonus', v_bonus,
    'hit_reward', v_hit_reward,
    'top_hits', v_top_hits
  );
end;
$function$;


grant execute on function public.get_oripa_board(text) to anon, authenticated;

-- 8) 실시간 주문 대기열 이름 닉네임 우선 — get_oripa_live_queue(p_limit integer)
CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 10);
  v_out   jsonb := '[]'::jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', coalesce(nullif(btrim(r.name), ''), '고객'),
               'qty', r.qty,
               'seats', to_jsonb(r.seats),
               'status', 'paid',
               'created_at', r.created_at,
               'paid_at', r.paid_at
             )
             order by r.paid_at asc, r.created_at asc
           ),
           '[]'::jsonb
         )
    into v_out
    from (
      select private.order_display_name(o.user_id, o.customer_name) as name,
             o.created_at,
             coalesce(o.paid_at, o.created_at) as paid_at,
             greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
             coalesce(tk.seats, '{}'::int[]) as seats
        from public.orders o
        left join (
              select order_id,
                     count(*)::int as qty,
                     array_agg(seat_no order by seat_no) as seats
                from public.oripa_tickets
               where order_id is not null
               group by order_id
            ) tk on tk.order_id = o.id
       where o.status = 'paid'
         and coalesce(o.oripa_opened, false) = false
         and coalesce(o.admin_hidden, false) = false
         and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       order by coalesce(o.paid_at, o.created_at) asc
       limit v_limit
    ) r;

  return v_out;
end;
$function$;


-- 8) 실시간 주문 대기열 이름 닉네임 우선 — get_oripa_live_queue(p_limit integer, p_v2 boolean)
CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := 5;
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_out           jsonb;
begin
  perform public.expire_unpaid_orders();

  select greatest(0, 14 - coalesce(sum(greatest(coalesce(o.hit_count, 0), 0)), 0))
    into v_hits
    from public.orders o
   where o.status in ('preparing', 'shipped')
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t where t.order_id = o.id));

  with tickets as (
    select order_id,
           count(*)::int                      as qty,
           array_agg(seat_no order by seat_no) as seats
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  onums as (
    select oi.order_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     group by oi.order_id
  ),
  paid as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           private.order_display_name(o.user_id, o.customer_name) as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           coalesce(no.nums, tk.seats, '{}'::int[]) as numbers
      from public.orders o
      left join tickets tk on tk.order_id = o.id
      left join onums no on no.order_id = o.id
     where o.status = 'paid'
       and coalesce(o.oripa_opened, false) = false
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  ),
  pend as (
    select o.id,
           o.created_at,
           private.order_display_name(o.user_id, o.customer_name) as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           coalesce(no.nums, tk.seats, '{}'::int[]) as numbers
      from public.orders o
      left join tickets tk on tk.order_id = o.id
      left join onums no on no.order_id = o.id
     where o.status = 'pending_payment'
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
           'paid_total', (select count(*) from paid),
           'paid', coalesce((
             select jsonb_agg(
                      jsonb_build_object(
                        'name', p.name,
                        'qty', p.qty,
                        'seats', to_jsonb(p.seats),
                        'numbers', to_jsonb(p.numbers),
                        'status', 'paid',
                        'created_at', p.created_at,
                        'paid_at', p.paid_at
                      )
                      order by p.paid_at asc, p.created_at asc, p.id
                    )
               from (select * from paid
                      order by paid_at asc, created_at asc
                      limit v_paid_limit) p
           ), '[]'::jsonb),
           'pending_total', (select count(*) from pend),
           'pending', coalesce((
             select jsonb_agg(
                      jsonb_build_object(
                        'name', p.name,
                        'qty', p.qty,
                        'seats', to_jsonb(p.seats),
                        'numbers', to_jsonb(p.numbers),
                        'status', 'pending',
                        'created_at', p.created_at
                      )
                      order by p.created_at asc, p.id
                    )
               from (select * from pend
                      order by created_at asc
                      limit v_pending_limit) p
           ), '[]'::jsonb)
         )
    into v_out;

  return v_out;
end;
$function$;


-- 8) 실시간 주문 대기열 이름 닉네임 우선 — get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text)
CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_left_id       text;
  v_left_price    int;
  v_right_id      text := nullif(btrim(coalesce(p_right_product_id, '')), '');
  v_right_price   int;
  v_out           jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  -- 오른쪽 상품을 넘기지 않았으면 공개된 3만원 오리파 상품을 자동으로 찾는다.
  if v_right_id is null then
    select p.id into v_right_id
      from public.products p
     where p.type = 'oripa'
       and p.price = 30000
       and coalesce(p.is_hidden, false) = false
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_right_id is not null then
    select p.price into v_right_price from public.products p where p.id = v_right_id;
  end if;

  -- 왼쪽 상품 = 공개된 5만원 오리파 상품. 이 상품(티켓 product_id / 단가)에
  -- 걸리지 않는 오리파 주문은 예전 판(2만원 등)으로 보고 대기열에서 뺀다.
  select p.id, p.price into v_left_id, v_left_price
    from public.products p
   where p.type = 'oripa'
     and p.price = 50000
     and coalesce(p.is_hidden, false) = false
   order by p.sort_order asc nulls last
   limit 1;

  -- 남은 힛: 기본 14개 − 발송준비중/발송완료 오리파 주문의 hit_count 합
  select greatest(0, 14 - coalesce(sum(greatest(coalesce(o.hit_count, 0), 0)), 0))
    into v_hits
    from public.orders o
   where o.status in ('preparing', 'shipped')
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t where t.order_id = o.id));

  with tickets as (
    select order_id,
           count(*)::int                        as qty,
           array_agg(seat_no order by seat_no)  as seats,
           array_agg(distinct product_id)       as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  base as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           o.status,
           private.order_display_name(o.user_id, o.customer_name) as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where coalesce(o.admin_hidden, false) = false
       and (o.status = 'paid' or o.status = 'pending_payment')
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       and (o.status <> 'paid' or coalesce(o.oripa_opened, false) = false)
  ),
  flagged as (
    select b.*,
           (v_right_id is not null and (
              (b.pids is not null and v_right_id = any(b.pids))
              or (b.unit_price is not null and v_right_price is not null and b.unit_price = v_right_price)
           )) as is_right,
           (v_left_id is not null and (
              (b.pids is not null and v_left_id = any(b.pids))
              or (b.unit_price is not null and v_left_price is not null and b.unit_price = v_left_price)
           )) as is_left_raw
      from base b
  ),
  scoped as (
    -- 오른쪽이 우선(두 상품이 섞인 주문은 오른쪽 한 번만). 어느 쪽에도 걸리지
    -- 않는 주문(예전 2만원 오리파 등)은 in_split = false 로 버린다.
    select f.*,
           (f.is_left_raw and not f.is_right) as is_left,
           (f.is_right or f.is_left_raw)      as in_split
      from flagged f
  ),
  items as (
    select f.id,
           f.kind,
           f.is_right,
           f.is_left,
           f.paid_at,
           f.created_at,
           jsonb_build_object(
             'name',       f.name,
             'qty',        f.qty,
             'seats',      to_jsonb(f.seats),
             'status',     case when f.kind = 'paid' then 'paid' else 'pending' end,
             'created_at', f.created_at,
             'paid_at',    f.paid_at,
             'product_id', case when f.is_right then v_right_id else v_left_id end,
             'unit_price', f.unit_price
           ) as item
      from (
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right, is_left,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from scoped
         where in_split
      ) f
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
           'paid_total',    (select count(*) from items where kind = 'paid'),
           'pending_total', (select count(*) from items where kind = 'pending'),
           'paid', coalesce((
             select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
               from (select * from items where kind = 'paid'
                      order by paid_at asc, created_at asc, id
                      limit v_paid_limit) s
           ), '[]'::jsonb),
           'pending', coalesce((
             select jsonb_agg(s.item order by s.created_at asc, s.id)
               from (select * from items where kind = 'pending'
                      order by created_at asc, id
                      limit v_pending_limit) s
           ), '[]'::jsonb),
           'left', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_left),
             'pending_total', (select count(*) from items where kind = 'pending' and is_left),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_left
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_left
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           ),
           'right', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_right),
             'pending_total', (select count(*) from items where kind = 'pending' and is_right),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_right
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_right
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           )
         )
    into v_out;

  return v_out;
end;
$function$;


-- 8) 실시간 주문 대기열 이름 닉네임 우선 — get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text, p_left_product_id text)
CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text, p_left_product_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_left_id       text := nullif(btrim(coalesce(p_left_product_id, '')), '');
  v_left_price    int;
  v_left_reset    timestamptz;
  v_right_id      text := nullif(btrim(coalesce(p_right_product_id, '')), '');
  v_right_price   int;
  v_right_reset   timestamptz;
  v_out           jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  -- 오른쪽 상품을 넘기지 않았으면 왼쪽이 아닌 공개 오리파 상품을 자동으로 찾는다.
  if v_right_id is null then
    select p.id into v_right_id
      from public.products p
     where p.type = 'oripa'
       and coalesce(p.is_hidden, false) = false
       and (v_left_id is null or p.id <> v_left_id)
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_right_id is not null then
    select p.price, p.oripa_round_reset_at into v_right_price, v_right_reset
      from public.products p where p.id = v_right_id;
  end if;

  -- 왼쪽 상품을 넘기지 않았으면 공개된 오리파 중 오른쪽이 아닌 첫 상품을 쓴다.
  if v_left_id is null then
    select p.id into v_left_id
      from public.products p
     where p.type = 'oripa'
       and coalesce(p.is_hidden, false) = false
       and (v_right_id is null or p.id <> v_right_id)
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_left_id is not null then
    select p.price, p.oripa_round_reset_at into v_left_price, v_left_reset
      from public.products p where p.id = v_left_id;
  end if;

  -- 남은 힛: 기본 14개 − 발송준비중/발송완료 오리파 주문의 hit_count 합
  select greatest(0, 14 - coalesce(sum(greatest(coalesce(o.hit_count, 0), 0)), 0))
    into v_hits
    from public.orders o
   where o.status in ('preparing', 'shipped')
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t where t.order_id = o.id));

  with tickets as (
    select order_id,
           count(*)::int                        as qty,
           array_agg(seat_no order by seat_no)  as seats,
           array_agg(distinct product_id)       as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  item_numbers as (
    -- 주문서에 저장된 선택 번호 (상품별 · 오름차순)
    select oi.order_id,
           oi.product_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     where oi.product_id is not null
     group by oi.order_id, oi.product_id
  ),
  base as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           o.status,
           private.order_display_name(o.user_id, o.customer_name) as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where coalesce(o.admin_hidden, false) = false
       and (o.status = 'paid' or o.status = 'pending_payment')
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       and (o.status <> 'paid' or coalesce(o.oripa_opened, false) = false)
  ),
  flagged as (
    select b.*,
           (v_right_id is not null and (
              (b.pids is not null and v_right_id = any(b.pids))
              or (b.unit_price is not null and v_right_price is not null and b.unit_price = v_right_price)
           )) as is_right,
           (v_left_id is not null and (
              (b.pids is not null and v_left_id = any(b.pids))
              or (b.unit_price is not null and v_left_price is not null and b.unit_price = v_left_price)
           )) as is_left_raw,
           -- 새 회차 초기화 이전에 들어온 주문 표시 (번호판·대기열에서 빼기)
           (v_right_reset is not null and b.created_at < v_right_reset) as old_right,
           (v_left_reset  is not null and b.created_at < v_left_reset)  as old_left
      from base b
  ),
  scoped as (
    -- 두 상품이 섞인 주문은 오른쪽으로 한 번만 센다.
    select f.*,
           case when v_left_id is not null
                then (f.is_left_raw and not f.is_right)
                else (not f.is_right) end as is_left,
           case when v_left_id is not null
                then (f.is_right or f.is_left_raw)
                else true end            as in_split
      from flagged f
  ),
  items as (
    select f.id,
           f.kind,
           f.is_right,
           f.is_left,
           f.paid_at,
           f.created_at,
           jsonb_build_object(
             'name',       f.name,
             'qty',        f.qty,
             'seats',      to_jsonb(f.seats),
             'numbers',    coalesce(
                             (select n.nums from item_numbers n
                               where n.order_id = f.id
                                 and n.product_id = case when f.is_right then v_right_id else v_left_id end),
                             (select array_agg(t.seat_no order by t.seat_no)
                                from public.oripa_tickets t
                               where t.order_id = f.id
                                 and t.product_id = case when f.is_right then v_right_id else v_left_id end),
                             f.seats
                           ),
             'status',     case when f.kind = 'paid' then 'paid' else 'pending' end,
             'created_at', f.created_at,
             'paid_at',    f.paid_at,
             'product_id', case when f.is_right then v_right_id else v_left_id end,
             'unit_price', f.unit_price
           ) as item
      from (
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right, is_left, old_left, old_right,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from scoped
         where in_split
           and not (case when is_right then old_right else old_left end)
      ) f
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
           'left_product_id', v_left_id,
           'right_product_id', v_right_id,
           'paid_total', (select count(*) from items where kind = 'paid'),
           'pending_total', (select count(*) from items where kind = 'pending'),
           'paid', coalesce((
             select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
               from (select * from items where kind = 'paid'
                      order by paid_at asc, created_at asc, id
                      limit v_paid_limit) s
           ), '[]'::jsonb),
           'pending', coalesce((
             select jsonb_agg(s.item order by s.created_at asc, s.id)
               from (select * from items where kind = 'pending'
                      order by created_at asc, id
                      limit v_pending_limit) s
           ), '[]'::jsonb),
           'left', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_left),
             'pending_total', (select count(*) from items where kind = 'pending' and is_left),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_left
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_left
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           ),
           'right', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_right),
             'pending_total', (select count(*) from items where kind = 'pending' and is_right),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_right
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_right
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           )
         )
    into v_out;

  return v_out;
end;
$function$;


-- 8) 실시간 주문 대기열 이름 닉네임 우선 — get_oripa_live_queue_one(p_product_id text, p_limit integer)
CREATE OR REPLACE FUNCTION public.get_oripa_live_queue_one(p_product_id text, p_limit integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id            text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_paid_limit    int  := least(greatest(coalesce(p_limit, 6), 1), 40);
  v_pending_limit int  := least(greatest(coalesce(p_limit, 6), 1), 40);
  v_price         int;
  v_reset         timestamptz;
  v_out           jsonb;
begin
  if v_id is null then
    return jsonb_build_object('product_id', null, 'paid_total', 0, 'pending_total', 0,
                              'paid', '[]'::jsonb, 'pending', '[]'::jsonb);
  end if;

  perform public.expire_unpaid_orders();

  select p.price, p.oripa_round_reset_at into v_price, v_reset
    from public.products p where p.id = v_id;

  with tickets as (
    select order_id,
           count(*)::int                        as qty,
           array_agg(seat_no order by seat_no)  as seats,
           array_agg(distinct product_id)       as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  item_numbers as (
    select oi.order_id,
           oi.product_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     where oi.product_id is not null
     group by oi.order_id, oi.product_id
  ),
  base as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           o.status,
           private.order_display_name(o.user_id, o.customer_name) as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where coalesce(o.admin_hidden, false) = false
       and (o.status = 'paid' or o.status = 'pending_payment')
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       and (o.status <> 'paid' or coalesce(o.oripa_opened, false) = false)
  ),
  mine as (
    -- ① 이 상품의 번호(티켓/주문항목)를 고른 주문 — 새 회차 이전 주문은 빼고
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where b.pids is not null and v_id = any(b.pids)
       and (v_reset is null or b.created_at >= v_reset)
    union
    -- ② 상품 ID가 아예 없는 옛 주문만 단가로 붙인다 (같은 가격의 공개 오리파가 이 상품 하나일 때만)
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where (b.pids is null or cardinality(b.pids) = 0)
       and b.unit_price is not null and v_price is not null and b.unit_price = v_price
       and (v_reset is null or b.created_at >= v_reset)
       and (select count(*) from public.products p
             where p.type = 'oripa' and coalesce(p.is_hidden, false) = false
               and p.price = v_price) = 1
  ),
  items as (
    select m.id, m.created_at, m.paid_at,
           case when m.status = 'paid' then 'paid' else 'pending' end as kind,
           jsonb_build_object(
             'name',       m.name,
             'qty',        m.qty,
             'seats',      to_jsonb(m.seats),
             'numbers',    coalesce(
                             (select n.nums from item_numbers n
                               where n.order_id = m.id and n.product_id = v_id),
                             (select array_agg(t.seat_no order by t.seat_no)
                                from public.oripa_tickets t
                               where t.order_id = m.id and t.product_id = v_id),
                             m.seats
                           ),
             'status',     case when m.status = 'paid' then 'paid' else 'pending' end,
             'created_at', m.created_at,
             'paid_at',    m.paid_at,
             'product_id', v_id,
             'unit_price', m.unit_price
           ) as item
      from mine m
  )
  select jsonb_build_object(
           'product_id',    v_id,
           'paid_total',    (select count(*) from items where kind = 'paid'),
           'pending_total', (select count(*) from items where kind = 'pending'),
           'paid', coalesce((
             select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
               from (select * from items where kind = 'paid'
                      order by paid_at asc, created_at asc, id
                      limit v_paid_limit) s
           ), '[]'::jsonb),
           'pending', coalesce((
             select jsonb_agg(s.item order by s.created_at asc, s.id)
               from (select * from items where kind = 'pending'
                      order by created_at asc, id
                      limit v_pending_limit) s
           ), '[]'::jsonb)
         )
    into v_out;

  return v_out;
end;
$function$;


grant execute on function public.get_oripa_live_queue_one(text, integer) to anon, authenticated;

-- 9) 기존 상위 힛 3 저장값(사이트 아이디) → 회원 닉네임으로 이전 (멱등)
update public.products p
   set top_hits = (
     select coalesce(jsonb_agg(
              jsonb_build_object(
                'name', coalesce(elem->>'name', ''),
                'username', coalesce(
                  nullif(btrim(coalesce(elem->>'nickname', '')), ''),
                  private.member_nickname_by_login(elem->>'username'),
                  nullif(btrim(coalesce(elem->>'username', '')), ''),
                  ''
                )
              ) order by ord
            ), '[]'::jsonb)
       from jsonb_array_elements(coalesce(p.top_hits, '[]'::jsonb)) with ordinality as t(elem, ord)
      where ord <= 3
   )
 where jsonb_typeof(coalesce(p.top_hits, '[]'::jsonb)) = 'array'
   and exists (
     select 1
       from jsonb_array_elements(coalesce(p.top_hits, '[]'::jsonb)) e
      where coalesce(nullif(btrim(coalesce(e->>'nickname', '')), ''), '') = ''
        and coalesce(e->>'username', '') <> ''
        and private.member_nickname_by_login(e->>'username') is not null
        and private.member_nickname_by_login(e->>'username') <> (e->>'username')
   );

notify pgrst, 'reload schema';

commit;

-- ============================================================
-- 오리파 시작 번호 (start_no)
-- ------------------------------------------------------------
-- 지금까지 오리파 번호판은 항상 1번부터 만들었습니다.
-- 이 패치부터 상품마다 '시작 번호'를 정할 수 있습니다.
--   예) 재고(총 구수) 100 · 시작 번호 101 → 101 ~ 200번
--       재고(총 구수) 30  · 시작 번호 15  → 15  ~ 44번
-- 기존 상품은 모두 시작 번호 1 로 남아 지금과 똑같이 동작합니다.
--
-- 1) products.oripa_start_no 칸 추가
-- 2) sync_oripa_tickets(상품, 총 구수, 시작 번호) — 시작 번호부터 번호판 생성
-- 3) admin_upsert_product(..., 시작 번호) — 상품 저장 때 시작 번호도 저장
-- 4) get_oripa_board — start_no / end_no 반환
-- ============================================================

begin;

-- 1) 칸 추가 -------------------------------------------------
alter table public.products
  add column if not exists oripa_start_no integer not null default 1;

alter table public.products drop constraint if exists products_oripa_start_no_check;
alter table public.products add constraint products_oripa_start_no_check
  check (oripa_start_no >= 1);

comment on column public.products.oripa_start_no is
  '오리파 번호판 시작 번호. 총 구수가 N이면 start_no ~ start_no+N-1 번이 만들어진다. (기존 상품은 1)';

-- 2) 번호판 생성·동기화 --------------------------------------
-- 예전 2칸 함수는 지웁니다(3칸 함수와 이름이 겹쳐 호출이 모호해지지 않게).
drop function if exists public.sync_oripa_tickets(text, integer);

create or replace function public.sync_oripa_tickets(
  p_product_id  text,
  p_total_slots integer,
  p_start_no    integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id     text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_total  int := greatest(0, coalesce(p_total_slots, 0));
  v_type   text;
  v_saved  int := 1;
  v_start  int;
  v_end    int;
  v_busy_n int := 0;
  v_busy   text;
  v_avail  int := 0;
  v_held   int := 0;
  v_sold   int := 0;
  v_min    int := 0;
  v_max    int := 0;
begin
  perform private.assert_admin(null);

  select type, coalesce(oripa_start_no, 1)
    into v_type, v_saved
    from public.products
   where id = v_id;

  if v_type is null then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id using errcode = '22023';
  end if;
  if v_type != 'oripa' then
    raise exception '오리파 상품에만 번호판을 만들 수 있습니다.' using errcode = '22023';
  end if;
  if v_total > 500 then
    raise exception '총 구수는 500까지 입력할 수 있습니다.' using errcode = '22023';
  end if;

  v_start := greatest(1, coalesce(p_start_no, v_saved));
  if v_start > 99999 then
    raise exception '시작 번호는 99,999 이하로 입력해 주세요.' using errcode = '22023';
  end if;
  v_end := case when v_total > 0 then v_start + v_total - 1 else v_start - 1 end;

  /* 이미 팔렸거나 입금대기 중인 번호가 새 범위 밖에 있으면 번호판을 옮길 수 없습니다.
     (그 번호를 지우면 손님이 고른 번호가 사라지므로, 주문을 먼저 정리하게 안내) */
  select count(*)::int, string_agg('#' || seat_no, ', ' order by seat_no)
    into v_busy_n, v_busy
    from public.oripa_tickets
   where product_id = v_id
     and status <> 'available'
     and (seat_no < v_start or seat_no > v_end);

  if v_busy_n > 0 then
    raise exception '이미 팔렸거나 입금대기 중인 번호(%)가 있어 %~%번으로 바꿀 수 없습니다. 해당 주문을 먼저 취소해 주세요.',
      v_busy, v_start, v_end
      using errcode = '22023';
  end if;

  /* 새 범위 밖의 '판매 가능' 번호만 지웁니다. 팔린·입금대기 번호는 건드리지 않습니다. */
  delete from public.oripa_tickets
   where product_id = v_id
     and status = 'available'
     and (seat_no < v_start or seat_no > v_end);

  if v_total > 0 then
    insert into public.oripa_tickets (product_id, seat_no)
    select v_id, g from generate_series(v_start, v_end) g
    on conflict (product_id, seat_no) do nothing;
  end if;

  update public.products
     set total_slots    = v_total,
         oripa_start_no = v_start,
         updated_at     = now()
   where id = v_id;

  perform private.sync_oripa_stock(v_id);

  select count(*) filter (where status = 'available')::int,
         count(*) filter (where status = 'held')::int,
         count(*) filter (where status = 'sold')::int,
         coalesce(min(seat_no), 0)::int,
         coalesce(max(seat_no), 0)::int
    into v_avail, v_held, v_sold, v_min, v_max
    from public.oripa_tickets where product_id = v_id;

  return jsonb_build_object(
    'product_id',  v_id,
    'total_slots', v_total,
    'start_no',    case when v_total > 0 then coalesce(nullif(v_min, 0), v_start) else v_start end,
    'end_no',      case when v_total > 0 then coalesce(nullif(v_max, 0), v_end) else 0 end,
    'seats',       coalesce(v_max, 0),
    'available',   coalesce(v_avail, 0),
    'held',        coalesce(v_held, 0),
    'sold',        coalesce(v_sold, 0)
  );
end;
$$;

grant execute on function public.sync_oripa_tickets(text, integer, integer) to authenticated;

-- 3) 상품 저장에 시작 번호 추가 ------------------------------
-- 예전 15칸 함수는 지웁니다(16칸 함수와 이름이 겹쳐 호출이 모호해지지 않게).
drop function if exists public.admin_upsert_product(
  text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean, boolean, integer
);

create or replace function public.admin_upsert_product(
  p_id text,
  p_name text,
  p_type text,
  p_game text,
  p_price integer,
  p_stock integer,
  p_edition text default null,
  p_subtitle text default null,
  p_image_url text default null,
  p_earn_points boolean default true,
  p_pin text default null,
  p_point_rate numeric default null,
  p_is_hidden boolean default null,
  p_oripa_miss_reward_enabled boolean default null,
  p_oripa_miss_reward_amount integer default null,
  p_oripa_start_no integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id      text := nullif(btrim(coalesce(p_id, '')), '');
  v_row     public.products;
  v_sort    integer;
  v_new     boolean := false;
  v_edition text;
  v_earn    boolean := coalesce(p_earn_points, true);
  v_rate    numeric(5,2);
  v_miss_on boolean;
  v_miss_pt integer;
  v_start   integer;
begin
  perform private.assert_admin(p_pin);

  if p_name is null or btrim(p_name) = '' then
    raise exception '상품명을 입력해 주세요.' using errcode = '22023';
  end if;
  if p_type is null or p_type not in ('box', 'oripa', 'etc') then
    raise exception '상품 유형은 box / oripa / etc 중 하나여야 합니다.' using errcode = '22023';
  end if;
  if p_game is null or p_game not in ('pokemon', 'onepiece', 'other') then
    raise exception '종목은 pokemon / onepiece / other 중 하나여야 합니다.' using errcode = '22023';
  end if;
  if p_edition is not null and btrim(p_edition) != ''
     and btrim(p_edition) not in ('KR', 'JP', 'EN') then
    raise exception '판본은 KR / JP / EN 중 하나이거나 비워 두어야 합니다.' using errcode = '22023';
  end if;

  v_edition := nullif(upper(btrim(coalesce(p_edition, ''))), '');
  if p_price is null or greatest(p_price, 0) != p_price then
    raise exception '가격은 0원 이상이어야 합니다.' using errcode = '22023';
  end if;
  if p_price > 100000000 then
    raise exception '가격이 너무 큽니다. (1억 원 이하로 입력해 주세요)' using errcode = '22023';
  end if;
  if p_stock is null or greatest(p_stock, 0) != p_stock then
    raise exception '재고는 0 이상이어야 합니다.' using errcode = '22023';
  end if;
  if p_stock > 99999 then
    raise exception '재고는 99,999개 이하로 입력해 주세요.' using errcode = '22023';
  end if;

  if p_point_rate is null then
    v_rate := null;
  elsif p_point_rate not between 0 and 50 then
    raise exception '상품 적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
  else
    v_rate := round(p_point_rate::numeric, 2);
  end if;

  if p_oripa_miss_reward_amount is not null
     and (p_oripa_miss_reward_amount < 0 or p_oripa_miss_reward_amount > 1000000) then
    raise exception '구당 꽝 적립금은 0 ~ 1,000,000P 사이로 입력해 주세요.' using errcode = '22023';
  end if;

  /* 오리파 시작 번호 — 새 상품은 1, 기존 상품은 저장된 값을 그대로 씁니다. */
  if p_oripa_start_no is not null
     and (p_oripa_start_no < 1 or p_oripa_start_no > 99999) then
    raise exception '시작 번호는 1 ~ 99,999 사이로 입력해 주세요.' using errcode = '22023';
  end if;
  v_start := p_oripa_start_no;

  if v_id is null then
    v_id := 'db-' || lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  end if;

  if v_id !~ '^[a-z0-9][a-z0-9-]{1,60}$' then
    raise exception '상품 ID는 영문 소문자·숫자·-(붙임표)로 2~61자여야 합니다: %', v_id
      using errcode = '22023';
  end if;

  select * into v_row
    from public.products
   where id = v_id
     for update;

  if not found then
    select coalesce(max(sort_order), 0) + 10 into v_sort from public.products;

    v_miss_on := coalesce(p_oripa_miss_reward_enabled, true);
    v_miss_pt := coalesce(p_oripa_miss_reward_amount, 1000);

    insert into public.products (
      id, name, type, game, edition, price, stock, status, sort_order,
      subtitle, image_url, earn_points, point_rate, is_hidden,
      oripa_miss_reward_enabled, oripa_miss_reward_amount, oripa_start_no, updated_at
    ) values (
      v_id, btrim(p_name), p_type, p_game, v_edition, p_price, p_stock,
      case when p_stock = 0 then 'sold' else 'available' end,
      v_sort,
      nullif(btrim(coalesce(p_subtitle, '')), ''),
      nullif(btrim(coalesce(p_image_url, '')), ''),
      v_earn,
      v_rate,
      coalesce(p_is_hidden, false),
      v_miss_on,
      v_miss_pt,
      coalesce(v_start, 1),
      now()
    )
    returning * into v_row;

    v_new := true;
  else
    v_miss_on := coalesce(p_oripa_miss_reward_enabled, v_row.oripa_miss_reward_enabled);
    v_miss_pt := coalesce(p_oripa_miss_reward_amount, v_row.oripa_miss_reward_amount);

    update public.products
       set name      = btrim(p_name),
           type      = p_type,
           game      = p_game,
           edition   = v_edition,
           price     = p_price,
           stock     = p_stock,
           status    = case
                         when p_stock = 0 then 'sold'
                         when status in ('sold', 'soldout') then 'available'
                         else status
                       end,
           subtitle  = nullif(btrim(coalesce(p_subtitle, '')), ''),
           image_url = nullif(btrim(coalesce(p_image_url, '')), ''),
           earn_points = v_earn,
           point_rate  = coalesce(v_rate, point_rate),
           is_hidden   = coalesce(p_is_hidden, is_hidden),
           oripa_miss_reward_enabled = v_miss_on,
           oripa_miss_reward_amount  = v_miss_pt,
           oripa_start_no            = coalesce(v_start, oripa_start_no),
           updated_at = now()
     where id = v_id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id',       v_row.id,
    'name',     v_row.name,
    'type',     v_row.type,
    'game',     v_row.game,
    'price',    v_row.price,
    'stock',    v_row.stock,
    'status',   v_row.status,
    'edition',  v_row.edition,
    'subtitle', v_row.subtitle,
    'image_url', v_row.image_url,
    'earn_points', v_row.earn_points,
    'point_rate', v_row.point_rate,
    'is_hidden', v_row.is_hidden,
    'oripa_miss_reward_enabled', v_row.oripa_miss_reward_enabled,
    'oripa_miss_reward_amount', v_row.oripa_miss_reward_amount,
    'oripa_start_no', v_row.oripa_start_no,
    'created',  v_new
  );
end;
$$;

grant execute on function public.admin_upsert_product(
  text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean, boolean, integer, integer
) to authenticated;

-- 4) 번호판 조회에 시작·끝 번호 ------------------------------
create or replace function public.get_oripa_board(p_product_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id      text := btrim(coalesce(p_product_id, ''));
  v_total   int := 0;
  v_start   int := 1;
  v_end     int := 0;
  v_cnt     int := 0;
  v_min     int := 0;
  v_max     int := 0;
  v_avail   int := 0;
  v_held    int := 0;
  v_sold    int := 0;
  v_seats   jsonb := '[]'::jsonb;
  v_lineup  jsonb := '[]'::jsonb;
  v_bonus   jsonb := null;
begin
  perform public.expire_unpaid_orders();

  select coalesce(total_slots, 0), coalesce(oripa_start_no, 1)
    into v_total, v_start
    from public.products where id = v_id;
  v_total := coalesce(v_total, 0);
  v_start := greatest(1, coalesce(v_start, 1));

  select count(*)::int, coalesce(min(seat_no), 0)::int, coalesce(max(seat_no), 0)::int
    into v_cnt, v_min, v_max
    from public.oripa_tickets where product_id = v_id;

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

  select coalesce(jsonb_agg(jsonb_build_object('n', t.seat_no, 's', t.status) order by t.seat_no), '[]'::jsonb)
    into v_seats
    from public.oripa_tickets t
   where t.product_id = v_id;

  select coalesce(jsonb_agg(jsonb_build_object('tier', l.tier, 'name', l.name, 'qty', l.qty)
                            order by case l.tier
                                       when 'dia' then 1 when 'gold' then 2 when 'silver' then 3
                                       when 'bronze' then 4 else 5 end), '[]'::jsonb)
    into v_lineup
    from public.oripa_lineup l
   where l.product_id = v_id;

  select count(*) filter (where status = 'available')::int,
         count(*) filter (where status = 'held')::int,
         count(*) filter (where status = 'sold')::int
    into v_avail, v_held, v_sold
    from public.oripa_tickets where product_id = v_id;

  select jsonb_build_object(
           'active', b.is_active,
           'total_slots', b.total_slots,
           'points_per_slot', b.points_per_slot,
           'awarded_slots', greatest(0, least(b.awarded_slots, b.total_slots)),
           'remaining', greatest(0, b.total_slots - b.awarded_slots)
         )
    into v_bonus
    from public.oripa_bonus_programs b
   where b.product_id = v_id;

  return jsonb_build_object(
    'product_id', v_id,
    'total_slots', v_total,
    'start_no', v_start,
    'end_no', v_end,
    'seats', v_seats,
    'lineup', v_lineup,
    'available', coalesce(v_avail, 0),
    'held', coalesce(v_held, 0),
    'sold', coalesce(v_sold, 0),
    'bonus', v_bonus
  );
end;
$$;

grant execute on function public.get_oripa_board(text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;

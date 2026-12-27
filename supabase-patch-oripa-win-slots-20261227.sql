-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 오리파 '당첨 구수' (2026-12-27)
--   · 상품 상세·주문서의 [구성 및 당첨 확률] 표에서 개별 당첨 카드 이름을 모두 빼고
--     '당첨 N구 (X%) · 꽝 M구 (Y%)' 만 보여 줍니다.
--   · 사장님이 상품관리에서 오리파 상품마다 당첨 구수를 직접 정합니다.
--   · products.oripa_win_slots integer not null default 1 칸 추가
--   · admin_upsert_product(..., p_oripa_win_slots) — 저장 때 당첨 구수도 저장
--   · 기존 오리파 상품 초기값 설정
--   여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- 1) 칸 추가 -------------------------------------------------
alter table public.products
  add column if not exists oripa_win_slots integer not null default 1;

alter table public.products drop constraint if exists products_oripa_win_slots_check;
alter table public.products add constraint products_oripa_win_slots_check
  check (oripa_win_slots >= 0 and oripa_win_slots <= 500);

comment on column public.products.oripa_win_slots is
  '오리파 당첨(힛·라스트원 포함) 구수. 확률 = oripa_win_slots / total_slots * 100. 꽝 구수 = total_slots - oripa_win_slots.';

-- 2) 기존 오리파 상품 초기값 -------------------------------
update public.products set oripa_win_slots = 11 where id = 'db-b921a371c2';  -- 2.5만원 150구 오리파! (라스트원 1 + 힛 10)
update public.products set oripa_win_slots = 11 where id = 'db-d115e5adf7';  -- 2.5만원 100구 이브이 오리파!! (라스트원 1 + 힛 10)
update public.products set oripa_win_slots = 1  where id = 'db-7a297a82ad';  -- 숨겨진 왕관을 찾아라!
update public.products set oripa_win_slots = 1  where id = 'db-8e0801329f';
update public.products set oripa_win_slots = 1  where id = 'db-ea3af51341';
update public.products set oripa_win_slots = 1  where id = 'db-90ae636179';

-- 3) 상품 저장 RPC에 당첨 구수 추가 ------------------------
-- 예전 16칸 함수는 지웁니다(17칸 함수와 이름이 겹쳐 호출이 모호해지지 않게).
drop function if exists public.admin_upsert_product(
  text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean, boolean, integer, integer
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
  p_oripa_start_no integer default null,
  p_oripa_win_slots integer default null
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
  v_win     integer;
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

  /* 오리파 당첨 구수 — 0 ~ 500. 비워 보내면 기존 값을 그대로 둡니다. */
  if p_oripa_win_slots is not null
     and (p_oripa_win_slots < 0 or p_oripa_win_slots > 500) then
    raise exception '당첨 구수는 0 ~ 500 사이로 입력해 주세요.' using errcode = '22023';
  end if;
  v_win := p_oripa_win_slots;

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
      oripa_miss_reward_enabled, oripa_miss_reward_amount, oripa_start_no,
      oripa_win_slots, updated_at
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
      coalesce(v_win, 1),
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
           oripa_win_slots           = coalesce(v_win, oripa_win_slots),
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
    'oripa_win_slots', v_row.oripa_win_slots,
    'created',  v_new
  );
end;
$$;

grant execute on function public.admin_upsert_product(
  text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean, boolean, integer, integer, integer
) to authenticated;

notify pgrst, 'reload schema';

commit;

-- ============================================================
-- 당첨 상품 / 발송 메모 (orders.prize_note) — 2026-12-10
--
-- 관리자 [발송준비중] 모달(이번 주문에서 나온 힛 개수)에서 사장님이
-- "이 주문에서 어떤 상품(카드)이 나왔는지" 를 텍스트로 적고,
-- 그 값이 관리자 주문 카드에 남아 택배 포장할 때 바로 보이게 합니다.
-- (손님 화면에는 나가지 않는 관리자 전용 메모입니다.)
--
-- 1) public.orders.prize_note  text (nullable)
-- 2) public.update_order_status(..., p_prize_note text default null)
--    · 상태를 바꾸는 같은 UPDATE 안에서 prize_note 도 함께 저장합니다.
--    · p_prize_note 를 넘기지 않으면(null) 기존 값을 그대로 두고,
--      빈 문자열('')을 넘기면 지웁니다.
-- 3) public.set_order_prize_note(p_order_no, p_prize_note)
--    · 주문 카드에서 나중에 메모만 고칠 때 씁니다. (빈 값 = 지움)
-- 4) public.admin_list_orders(...) — 주문 목록 응답에 prize_note 포함
--    · public.order_json 은 손님 응답(my_orders·lookup_orders)에도 쓰이므로
--      건드리지 않고, 관리자 목록에서만 prize_note 를 덧붙입니다.
--
-- 여러 번 실행해도 안전합니다.
-- ============================================================

alter table public.orders
  add column if not exists prize_note text;

comment on column public.orders.prize_note is
  '관리자 전용 — 이 주문에서 나온 당첨 상품 / 발송(포장) 메모. 관리자 [발송준비중] 모달에서 입력. 손님 응답에는 나가지 않습니다.';

-- ── 2) update_order_status + p_prize_note ────────────────────
--    인자가 늘어나므로 기존 6개 인자 함수를 지우고 다시 만듭니다.
--    (기존 호출은 default 로 그대로 동작합니다)
drop function if exists public.update_order_status(text, text, text, text, text, integer);

create or replace function public.update_order_status(
  p_order_no text,
  p_status text,
  p_pin text default null,
  p_shipping_company text default null,
  p_tracking_no text default null,
  p_hit_count integer default null,
  p_prize_note text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order    public.orders;
  v_company  text := nullif(btrim(coalesce(p_shipping_company, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking_no, '')), '');
  v_hit      integer := p_hit_count;
  v_note_set boolean := p_prize_note is not null;
  v_note     text := nullif(btrim(coalesce(p_prize_note, '')), '');
begin
  perform private.assert_admin(p_pin);

  if p_status not in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped', 'cancelled') then
    raise exception '알 수 없는 주문 상태입니다: %', p_status using errcode = '22023';
  end if;

  if v_hit is not null then
    if p_status not in ('opened', 'preparing', 'shipped') then
      raise exception '힛 개수는 [개봉완료]·[발송준비중]·[발송완료]로 바꿀 때만 저장할 수 있습니다.' using errcode = '22023';
    end if;
    if v_hit < 0 or v_hit > 200 then
      raise exception '힛 개수는 0~200 사이로 넣어 주세요. (입력: %)', v_hit using errcode = '22023';
    end if;
  end if;

  if v_note is not null and char_length(v_note) > 200 then
    raise exception '당첨 상품 메모는 200자까지 쓸 수 있습니다. (입력: %자)', char_length(v_note) using errcode = '22023';
  end if;

  if p_status = 'cancelled' then
    perform set_config('apo.admin_cancel', 'on', true);
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  if v_order.status = 'cancelled' and p_status <> 'cancelled' then
    raise exception '취소된 주문은 되돌릴 수 없습니다. 재고를 확인 후 새 주문으로 받아 주세요.'
      using errcode = '22023';
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.restore_order_stock(v_order.id);
  end if;

  update public.orders
     set status = p_status,
         shipping_company = case when v_company is null then shipping_company else v_company end,
         tracking_no = case when v_tracking is null then tracking_no else v_tracking end,
         hit_count = case when v_hit is null then coalesce(hit_count, 0) else v_hit end,
         prize_note = case when v_note_set then v_note else prize_note end,
         paid_at = case
                     when p_status in ('paid', 'opened', 'preparing', 'shipped') then coalesce(paid_at, now())
                     else paid_at
                   end,
         shipped_at = case
                        when p_status = 'shipped' then coalesce(shipped_at, now())
                        else shipped_at
                      end,
         cancelled_at = case
                          when p_status = 'cancelled' then coalesce(cancelled_at, now())
                          else cancelled_at
                        end,
         oripa_opened = case
                          when p_status in ('opened', 'preparing', 'shipped')
                           and coalesce(oripa_qty, 0) > 0 then true
                          else oripa_opened
                        end,
         oripa_opened_at = case
                             when p_status in ('opened', 'preparing', 'shipped')
                              and coalesce(oripa_qty, 0) > 0 then coalesce(oripa_opened_at, now())
                             else oripa_opened_at
                           end,
         updated_at = now()
   where id = v_order.id;

  if p_status in ('paid', 'shipped') then
    perform private.award_order_points(v_order.id);
    perform private.refund_shipping_for_bundle(v_order.user_id);
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.refund_order_points(v_order.id);
    perform private.revoke_order_points(v_order.id);
  end if;

  return public.order_json(v_order.id)
    || jsonb_build_object(
         'prize_note',
         case when v_note_set then coalesce(v_note, '') else coalesce(v_order.prize_note, '') end
       );
end;
$function$;

comment on function public.update_order_status(text, text, text, text, text, integer, text) is
  '관리자 주문 상태 변경. p_hit_count(힛 개수, 0~200) · p_prize_note(당첨 상품/발송 메모)는 넘길 때만 저장합니다.';

grant execute on function public.update_order_status(text, text, text, text, text, integer, text)
  to anon, authenticated;

-- ── 3) 관리자: 당첨 상품 메모만 저장 ─────────────────────────
create or replace function public.set_order_prize_note(
  p_order_no text,
  p_prize_note text,
  p_pin text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_note  text := nullif(btrim(coalesce(p_prize_note, '')), '');
begin
  perform private.assert_admin(p_pin);

  if v_note is not null and char_length(v_note) > 200 then
    raise exception '당첨 상품 메모는 200자까지 쓸 수 있습니다. (입력: %자)', char_length(v_note) using errcode = '22023';
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  update public.orders
     set prize_note = v_note,
         updated_at = now()
   where id = v_order.id;

  return public.order_json(v_order.id)
    || jsonb_build_object('prize_note', coalesce(v_note, ''));
end;
$function$;

comment on function public.set_order_prize_note(text, text, text) is
  '관리자 전용 — 주문의 당첨 상품/발송 메모만 저장합니다. 빈 값이면 지웁니다.';

grant execute on function public.set_order_prize_note(text, text, text) to anon, authenticated;

-- ── 4) 관리자 주문 목록에 prize_note 포함 ────────────────────
create or replace function public.admin_list_orders(
  p_pin text default null,
  p_status text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_result jsonb;
begin
  perform private.assert_admin(p_pin);

  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             public.order_json(o.id) || jsonb_build_object('prize_note', coalesce(o.prize_note, ''))
             order by o.created_at desc
           ),
           '[]'::jsonb
         )
    into v_result
    from (
      select o.id, o.created_at, coalesce(o.prize_note, '') as prize_note
        from public.orders o
       where (p_status is null or p_status = '' or o.status = p_status)
       order by o.created_at desc
       limit 300
    ) o;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

grant execute on function public.admin_list_orders(text, text) to anon, authenticated;

drop function if exists public.auto_confirm_deposit(text, text);

create or replace function public.auto_confirm_deposit(p_notification_text text, p_secret text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_secret     text;
  v_text       text := btrim(coalesce(p_notification_text, ''));
  v_amount     int;
  v_norm_text  text;
  v_seg_keys   text[] := '{}';
  v_ids        uuid[];
  v_count      int;
  v_candidates jsonb;
  v_order      public.orders;
  v_earned     int := 0;
begin
  select deposit_secret into v_secret from private.shop_settings where id = 1;

  if v_secret is null
     or p_secret is null
     or btrim(p_secret) = ''
     or btrim(p_secret) != v_secret then
    raise exception '자동 입금 확인 시크릿이 올바르지 않습니다.'
      using errcode = '28000';
  end if;

  if v_text = '' then
    insert into public.deposit_events (raw_text, status, reason)
    values (v_text, 'unmatched', 'empty_text');
    return jsonb_build_object('status', 'unmatched', 'reason', 'empty_text',
                              'message', '알림 내용이 비어 있습니다.');
  end if;

  -- 1순위: KB스타기업뱅킹 · 입출금통지 형식 (2026-12-21)
  --   알림이 "... {거래구분}입금 {금액} 잔액{잔액}" 으로 끝난다.
  --   ^.* (탐욕 최장 매치) + 맨 끝 $ 앵커라서, 입금자명에 "입금 50000 잔액10" 같은
  --   글자를 넣어도 맨 끝의 실제 "입금 {금액} … 잔액{잔액}$" 만 읽는다.
  --   예) "입출금통지 이＊모(올포원)님 12/21 00:50 234937-**-***459 권지헌 전자금융입금 100 잔액46,600" → 100
  select replace(m[1], ',', '')::int
    into v_amount
    from regexp_matches(
           v_text,
           '^.*입금[[:space:]:]*([0-9][0-9,]{0,12})[[:space:]]*원?[[:space:]]*(잔액|잔고)[[:space:]:]*[0-9][0-9,]*[[:space:]]*원?[[:space:]]*$',
           'g'
         ) as m
   limit 1;

  -- 2순위(기존 호환): '원'이 붙은 금액 (케이뱅크 "케이뱅크 입금 20,000원 … 잔액 20,000원" 등)
  --   '입금'이 있는 줄을 먼저 읽고, 그런 줄이 없으면 알림 전체에서 첫 번째 금액을 읽는다.
  --   '잔액 20,000원' 처럼 잔액/잔고 뒤 숫자는 건너뛰고,
  --   출금 통지("...출금 100 잔액46,500")는 입금이 아니므로 처리하지 않는다.
  if v_amount is null then
    if v_text !~ '출금[[:space:]:]*[0-9][0-9,]*[[:space:]]*원?[[:space:]]*(잔액|잔고)[[:space:]:]*[0-9][0-9,]*[[:space:]]*원?[[:space:]]*$' then
      select replace(mm.m[2], ',', '')::int
        into v_amount
        from regexp_split_to_table(v_text, E'\r?\n') with ordinality as t(line, ord)
       cross join lateral (
               select m
                 from regexp_matches(
                        t.line,
                        '(잔액|잔고)?[[:space:]:]*([0-9][0-9,]{0,12})[[:space:]]*원',
                        'g'
                      ) as m
                where m[1] is null
                limit 1
             ) as mm
       where t.line ~ '입금'
       order by t.ord
       limit 1;

      if v_amount is null then
        select replace(m[2], ',', '')::int
          into v_amount
          from regexp_matches(
                 v_text,
                 '(잔액|잔고)?[[:space:]:]*([0-9][0-9,]{0,12})[[:space:]]*원',
                 'g'
               ) as m
         where m[1] is null
         limit 1;
      end if;
    end if;
  end if;

  if v_amount is null or v_amount not between 1 and 2000000000 then
    insert into public.deposit_events (raw_text, status, reason)
    values (v_text, 'unmatched', 'no_amount');
    return jsonb_build_object('status', 'unmatched', 'reason', 'no_amount',
                              'message', '알림에서 입금 금액을 찾지 못했습니다.');
  end if;

  -- 입금자명 매칭 보조값 (2026-12-29): 띄어쓰기·성/이름 어순이 달라도 매칭
  --   v_norm_text = 알림 본문에서 공백만 모두 제거한 문자열
  --   v_seg_keys  = 알림을 공백으로 나눈 토큰의 연속 묶음(2~20자)을 글자 순서 없이 정렬한 키 목록
  --                 예) '... 마로 정 FBS입금 ...' → 묶음 '마로정' → 키 '로마정' (= '정마로'의 키)
  v_norm_text := regexp_replace(v_text, '[[:space:]]+', '', 'g');

  with tk as (
    select array_agg(t.tok order by t.ord) as toks
      from regexp_split_to_table(v_text, '[[:space:]]+') with ordinality as t(tok, ord)
     where t.tok <> ''
  )
  select coalesce(array_agg(
           (select string_agg(ch, '' order by ch)
              from unnest(string_to_array(lower(array_to_string(tk.toks[i:j], '')), null)) as ch)
         ), '{}'::text[])
    into v_seg_keys
    from tk,
         generate_subscripts(tk.toks, 1) as i,
         generate_subscripts(tk.toks, 1) as j
   where j >= i
     and char_length(array_to_string(tk.toks[i:j], '')) between 2 and 20;

  select array_agg(o.id order by o.created_at)
    into v_ids
    from public.orders o
   cross join lateral (
     select btrim(coalesce(o.depositor_name, o.customer_name, '')) as nm
   ) n
   where o.status = 'pending_payment'
     and o.total_amount = v_amount
     and length(n.nm) between 1 and 200
     and (
          -- 1) 기존: 알림 원문에 입금자명이 그대로 포함
          v_text ilike '%' || n.nm || '%'
          -- 2) 띄어쓰기만 다른 경우: 공백을 모두 뺀 문자열로 포함 비교 (예: '마로 정' ↔ '마로정')
       or ( length(regexp_replace(n.nm, '[[:space:]]+', '', 'g')) between 1 and 20
            and v_norm_text ilike '%' || regexp_replace(n.nm, '[[:space:]]+', '', 'g') || '%' )
          -- 3) 성·이름 어순이 다른 경우: 공백을 뺀 주문자명의 글자 집합이
          --    알림의 연속 토큰 묶음(2~20자)과 정확히 일치할 때만 허용 (예: '마로 정' ↔ '정마로')
          --    1글자 토막이 다른 단어 안에 우연히 겹치는 오매칭을 막기 위해
          --    토막 매칭이 아니라 '연속 토큰 묶음 전체의 글자 다중집합'과 비교한다.
       or ( length(regexp_replace(n.nm, '[[:space:]]+', '', 'g')) >= 2
            and (select string_agg(ch, '' order by ch)
                   from unnest(string_to_array(lower(regexp_replace(n.nm, '[[:space:]]+', '', 'g')), null)) as ch
                ) = any(v_seg_keys) )
     );

  v_count := coalesce(array_length(v_ids, 1), 0);

  if v_count = 0 then
    insert into public.deposit_events (raw_text, amount, status, reason)
    values (v_text, v_amount, 'unmatched', 'no_candidate');
    return jsonb_build_object(
      'status', 'unmatched',
      'reason', 'no_candidate',
      'amount', v_amount,
      'message', '입금액과 입금자명이 맞는 입금대기 주문이 없습니다.'
    );
  end if;

  if v_count between 2 and 1000 then
    select jsonb_agg(o.order_no order by o.created_at)
      into v_candidates
      from public.orders o
     where o.id = any(v_ids);

    insert into public.deposit_events (raw_text, amount, status, reason, candidates)
    values (v_text, v_amount, 'ambiguous', 'multiple_candidates', coalesce(v_candidates, '[]'::jsonb));

    return jsonb_build_object(
      'status', 'ambiguous',
      'reason', 'multiple_candidates',
      'amount', v_amount,
      'candidates', coalesce(v_candidates, '[]'::jsonb),
      'message', '같은 금액·입금자명의 입금대기 주문이 2건 이상이라 자동 확정하지 않았습니다. 관리자 페이지에서 확인해 주세요.'
    );
  end if;

  select * into v_order
    from public.orders
   where id = v_ids[1]
     for update;

  if not found then
    insert into public.deposit_events (raw_text, amount, status, reason)
    values (v_text, v_amount, 'unmatched', 'order_missing');
    return jsonb_build_object(
      'status', 'unmatched',
      'reason', 'order_missing',
      'amount', v_amount,
      'message', '주문을 찾지 못했습니다.'
    );
  end if;

  if v_order.status != 'pending_payment' then
    insert into public.deposit_events (raw_text, amount, status, reason, order_no)
    values (v_text, v_amount, 'unmatched', 'already_processed', v_order.order_no);
    return jsonb_build_object(
      'status', 'unmatched',
      'reason', 'already_processed',
      'amount', v_amount,
      'order_no', v_order.order_no,
      'message', '이미 처리된 주문입니다. (' || v_order.status || ')'
    );
  end if;

  update public.orders
     set status = 'paid',
         paid_at = coalesce(paid_at, now()),
         updated_at = now()
   where id = v_order.id;

  v_earned := private.award_order_points(v_order.id);
  perform private.refund_shipping_for_bundle(v_order.user_id);

  insert into public.deposit_events (raw_text, amount, status, reason, order_no)
  values (v_text, v_amount, 'matched', 'auto', v_order.order_no);

  return jsonb_build_object(
    'status', 'matched',
    'amount', v_amount,
    'order_no', v_order.order_no,
    'total_amount', v_order.total_amount,
    'customer_name', v_order.customer_name,
    'depositor_name', v_order.depositor_name,
    'earned_points', v_earned,
    'paid_at', now()
  );
end;
$$;

comment on function public.auto_confirm_deposit(text, text) is
  '은행 입금 알림 텍스트로 입금대기 주문을 자동 [입금완료] 처리하고 적립금을 지급. 합배송 배송비 환급도 함께 확인. 애매하면 ambiguous 로 남기고 확정하지 않음.';

grant execute on function public.auto_confirm_deposit(text, text) to anon, authenticated;

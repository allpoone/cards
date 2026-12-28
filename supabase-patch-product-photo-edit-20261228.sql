-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 대표 사진 편집(X 표시 · SOLD OUT 도장) 저장 후 재편집 (2026-12-28)
--
--   [적용 후 저장]으로 도장을 구운 합성 사진(image_url)을 만든 뒤에도, 편집 창을
--   다시 열면 도장 하나하나를 선택 → 이동·크기·색·도구·복사·삭제할 수 있게,
--   상품마다 "편집 전 깨끗한 원본 사진 주소 + 도장 배열"을 함께 저장합니다.
--
--   1) public.products.photo_edit jsonb
--        · null                : 예전처럼 합쳐진 사진만 있음(손님 화면·기존 상품 그대로)
--        · { "v": 1,
--            "base": "<깨끗한 원본 사진 URL>",
--            "out" : "<도장을 구운 최종 사진 URL = image_url>",
--            "marks": [{ "t": "x"|"so", "x":0~1, "y":0~1, "w":비율, "h":비율,
--                        "c":"#rrggbb", "r":라디안 }],
--            "at"  : "<ISO 시각>" }
--        · x·y 는 원본 사진 가로·세로 대비 비율, w·h 는 사진 짧은 변 대비 비율.
--   2) public.admin_set_product_photo_edit(p_product_id, p_photo_edit, p_pin)
--        · 관리자만 저장(다른 상품 설명 저장 RPC 와 같은 private.assert_admin 사용).
--        · p_photo_edit 가 null 이면 칸을 비웁니다.
--
--   · 손님 화면(index.html / app.js / overlay-*.html)은 지금처럼 image_url 만 보므로
--     이 칸을 읽지 않아도 화면 변화가 없습니다.
--   · 여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) 칸 추가 ───────────────────────────────────────────────
alter table public.products
  add column if not exists photo_edit jsonb;

comment on column public.products.photo_edit is
  '대표 사진 편집(X 표시·SOLD OUT 도장) 재편집용 메타 — {v:1, base:깨끗한 원본 URL, out:합성 사진 URL(image_url), marks:[{t,x,y,w,h,c,r}], at}. null 이면 예전 합성 사진만 있음.';

alter table public.products drop constraint if exists products_photo_edit_check;
alter table public.products
  add constraint products_photo_edit_check
  check (photo_edit is null or (jsonb_typeof(photo_edit) = 'object' and pg_column_size(photo_edit) < 100000));

-- ── 2) 관리자 저장 RPC ───────────────────────────────────────
create or replace function public.admin_set_product_photo_edit(
  p_product_id  text,
  p_photo_edit  jsonb default null,
  p_pin         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.products;
  v_meta jsonb;
begin
  perform private.assert_admin(p_pin);

  if p_photo_edit is null or jsonb_typeof(p_photo_edit) = 'null' then
    v_meta := null;
  else
    v_meta := p_photo_edit;
  end if;

  update public.products
     set photo_edit  = v_meta,
         updated_at  = now()
   where id = btrim(coalesce(p_product_id, ''))
  returning * into v_row;

  if not found then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id
      using errcode = '22023';
  end if;

  return jsonb_build_object('id', v_row.id, 'photo_edit', v_row.photo_edit);
end;
$$;

grant execute on function public.admin_set_product_photo_edit(text, jsonb, text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;

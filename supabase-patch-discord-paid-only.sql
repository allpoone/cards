-- 디스코드 [새 주문] 알림 차단 — 새 주문이 들어와도 디스코드로 보내지 않습니다.
-- 남는 알림: 입금완료 · 적립금 전액결제(0원) · 사장님 직접 취소([주문취소])
--
-- 방식
--  · 새 주문 · 입금완료 · 주문취소 알림은 모두 private.oripa_notify 하나를 거칩니다.
--  · 그 함수가 [새 주문] 메시지를 받으면 디스코드로 넘기지 않고 그냥 끝냅니다.
--  · [주문취소]는 사장님이 관리자 페이지에서 취소했을 때(apo.admin_cancel=on)만 보냅니다.
--    (손님 직접 취소 · 10분 미입금 자동 취소는 그대로 조용히 넘어갑니다)
--  · 입금완료 · 적립금 전액결제 알림과 메시지 문구는 바뀌지 않습니다.
--  · 여러 번 실행해도 안전합니다 (create or replace).

create or replace function private.oripa_notify(p_message text)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  if position('**[새 주문]**' in p_message) > 0 then
    return;
  end if;
  if position('**[주문취소]**' in p_message) > 0
     and coalesce(current_setting('apo.admin_cancel', true), '') != 'on' then
    return;
  end if;
  perform private.notify_discord(p_message);
exception when others then
  null;
end;
$$;

revoke all on function private.oripa_notify(text) from public;

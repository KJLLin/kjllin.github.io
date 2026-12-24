-- 51 · 游戏成绩可见性跟随「公开榜单」设置
--
-- 问题：game_scores 的 RLS 策略 gs_select 是 USING(true)（anon / 登录都可读全表），
--       但用户可以在设置里关闭「公开榜单」(users.game_public=false)。
--       game_leaderboard / game_board_stats 两个 RPC 都过滤了 game_public，
--       业务代码却仍有对 game_scores 的直接 SELECT（破纪录后的「云端最高分」刷新），
--       导致关闭公开的用户成绩仍能被别人从表里读到。
-- 处理：新增 SECURITY DEFINER 辅助函数判断是否公开，gs_select 收紧为「自己的成绩 或 公开用户」。
--       anon 没有 users 表的 SELECT 权限，所以必须通过 definer 函数间接查询。

create or replace function public.game_user_is_public(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $fn$
  select coalesce((select u.game_public from public.users u where u.id = p_uid), true);
$fn$;

revoke all on function public.game_user_is_public(uuid) from public;
grant execute on function public.game_user_is_public(uuid) to anon, authenticated;

drop policy if exists gs_select on public.game_scores;
create policy gs_select on public.game_scores
  for select
  using (user_id = auth.uid() or public.game_user_is_public(user_id));

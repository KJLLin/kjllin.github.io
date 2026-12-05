-- ============================================================================
-- 48-profile-cover.sql
-- 个人主页封面支持自定义颜色
--
-- 设计
--   1. 只存一个 #rrggbb，不存图片：封面本来就是一层渐变 + 点点纹理，
--      从纯色推导「上浅下深」两档就够，切深浅主题也不会留下半张旧图。
--   2. 格式交给 check 约束：客户端传什么都只能落成合法的六位色值，
--      顺带挡掉 javascript: / url() 这类注入样式。
--   3. 列级授权，与 avatar_url 一致：authenticated 只能读改自己的颜色；
--      看别人的封面仍走 get_profiles()，只多带一列，无法枚举。
--   4. get_profiles 的返回列变了，PG 不允许 create or replace 改返回类型，
--      只能先 drop 再建，授权也要重给一次。
-- ============================================================================

alter table public.users add column if not exists cover_color text;

alter table public.users drop constraint if exists users_cover_color_shape;
alter table public.users add constraint users_cover_color_shape
  check (cover_color is null or cover_color ~ '^#[0-9a-fA-F]{6}$');

comment on column public.users.cover_color is
  '个人主页封面色（#rrggbb）；null 表示使用默认淡蓝灰';

-- 读自己的（编辑资料页要回显）、改自己的
grant select (cover_color) on public.users to authenticated;
grant update (cover_color) on public.users to authenticated;

-- ---------------------------------------------------------------- 公开资料
drop function if exists public.get_profiles(uuid[]);

create function public.get_profiles(p_ids uuid[])
returns table (
  id uuid, nick text, avatar_url text, is_admin boolean, created_at timestamptz,
  cover_color text
)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id,
         coalesce(u.nick, '') as nick,
         coalesce(u.avatar_url, '') as avatar_url,
         coalesce(u.is_admin, false) as is_admin,
         u.created_at,
         coalesce(u.cover_color, '') as cover_color
  from public.users u
  where p_ids is not null
    and u.id = any(p_ids[1:60]);
$$;

comment on function public.get_profiles(uuid[]) is
  '按已知 id 批量取公开资料（含封面色），最多 60 个，无法枚举';

revoke all on function public.get_profiles(uuid[]) from public;
grant execute on function public.get_profiles(uuid[]) to anon, authenticated;

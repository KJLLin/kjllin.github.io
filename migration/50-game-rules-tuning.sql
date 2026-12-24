-- 50 · 游戏规则参数校准（修复正常成绩被判「异常/作弊」）
--
-- 背景：
--   dino（恐龙快跑升级版）每帧 +1 分（约 60 分/秒，另有金币每枚 +100），
--   coil 每帧按倍率 +1 分（60~240 分/秒，另有击杀加分）。
--   47 号迁移里 dino 的 rate_cap=30、coil 的 rate_cap=90 低于正常玩法产出速度，
--   导致正常结束的一局几乎必然被「成绩与对局时长不符」拦下；即使调高上限，
--   原来的 soft_floor（3000 / 4000）与 3 倍阈值也容易把正常高分送进人工核验。
--
-- 处理：
--   1) 把 rate_cap 调到各游戏物理产出上限之上（留出帧率抖动与网络延迟余量）
--   2) 上调人工核验阈值，减少误报；仍保留人工复核兜底
--   3) dino 最短时长 3 → 2 秒：开局 1.5 秒出首个障碍，新手首败常落在 3 秒边缘，
--      再加上领票 RPC 的网络耗时，容易被「本局时长过短」误伤
-- 影响文件：public.submit_game_score(text, integer, uuid) 直接读取本表

update private.game_rules
   set rate_cap = 150, soft_floor = 12000, soft_ratio = 4.0, min_seconds = 2
 where game = 'dino';

update private.game_rules
   set rate_cap = 360, soft_floor = 20000, soft_ratio = 4.0
 where game = 'coil';

update private.game_rules
   set rate_cap = 120, soft_floor = 15000, soft_ratio = 4.0
 where game = 'tfe';

update private.game_rules
   set rate_cap = 3
 where game = 'snake';

-- 校验：dino / coil 正常成绩应直接入榜（返回 true），不再抛错或转人工核验
select game, max_seconds, min_seconds, rate_cap, soft_floor, soft_ratio from private.game_rules order by game;

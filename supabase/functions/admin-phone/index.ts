// admin-phone：管理员手机号账号管理（注册 / 绑定 / 改邮箱 / 改密码）
// 仅限管理员调用：函数内自行校验调用者 users.is_admin，非管理员一律拒绝
// 部署：POST /v1/projects/{ref}/functions/deploy?slug=admin-phone (metadata: verify_jwt=true)
// 环境变量：SUPABASE_SERVICE_ROLE_KEY
// 依赖：public.users（is_admin, status, phone, email）
//
// 修复记录（v8）：
//   A. isAdmin() 原查 public.profiles.role —— 该表不存在，导致所有管理员被误拒。
//      改为查 public.users.is_admin（boolean）。
//   B. register 原用 `${phone}@phone.local` 合成邮箱建号，auth.users.phone 为空，
//      导致账号无法用手机号登录。改用原生 phone + phone_confirm。
//   C. 移除对不存在的 public.phone_accounts 表的写入。
//   D. 统一错误文案，不再向客户端透传 GoTrue 原始报文。
//
// 手机号格式约定：
//   auth.users.phone  -> "8613800138000"（无 +，GoTrue 规范化，不可改）
//   public.users.phone -> "+8613800138000"（带 +，前端展示用）
//   转换责任在本函数。

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const PROJECT_URL = "https://vzqspcuxnwpakofwumat.supabase.co";
const SERVICE_ROLE_KEY = (() => { try { return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""; } catch { return ""; } })();

// 仅允许网站前端调用（SEC-004：替代 Access-Control-Allow-Origin: *）
const ALLOWED_ORIGINS = [
  "https://kjllin.github.io",   // 原 GitHub Pages 域名
  "https://kjllin.dpdns.org",   // 自定义域名（CNAME）
];

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization",
    Vary: "Origin",
  };
  if (ALLOWED_ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
}

function getUserIdFromJwt(token: string): string {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part));
    return payload.sub || "";
  } catch {
    return "";
  }
}

async function sb(path: string, init: RequestInit = {}) {
  return await fetch(`${PROJECT_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      ...(init.headers || {}),
    },
  });
}

// ===== 手机号工具 =====

/** 用户输入 -> E.164 带 +（本项目只服务中国大陆号）。非法返回 null */
function toE164(input: unknown): string | null {
  let p = String(input || "").replace(/[\s\-()]/g, "");
  if (!p) return null;
  if (p.startsWith("+")) p = p.slice(1);
  if (/^1[3-9]\d{9}$/.test(p)) p = "86" + p;
  if (!/^86\d{11}$/.test(p)) return null;
  return "+" + p;
}

/** 给 Auth Admin API 的形态："8613..."（不带 +） */
const authPhone = (e164: string) => e164.slice(1);
/** 给 public.users 的形态："+8613..."（带 +） */
const dbPhone = (e164: string) => e164;

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

// ===== 错误文案 =====

function pickMsg(d: unknown, status: number): string {
  const o = (d ?? {}) as Record<string, unknown>;
  return String(o.msg || o.error_description || o.error || `HTTP ${status}`);
}

/** 把内部错误映射为用户可读文案；绝不透传原始报文 */
function friendlyError(raw: string, kind: "phone" | "email" = "phone"): string {
  if (/already|exists|duplicate|registered|unique/i.test(raw)) {
    return kind === "email" ? "该邮箱已被使用" : "该手机号已被使用";
  }
  if (/password/i.test(raw)) return "密码至少 8 位，且需满足强度要求";
  if (/rate|429|too many/i.test(raw)) return "操作过于频繁，请稍后重试";
  if (/phone|invalid.*format|format.*invalid/i.test(raw)) return "手机号格式不正确";
  return "操作失败，请稍后重试";
}

// ===== 权限判定 =====

type UserRow = { is_admin: boolean | null; status: string | null };

/**
 * 校验调用者是否为可用管理员。
 * 查真实存在的 public.users.is_admin（boolean）。fail-closed：任何异常都视为无权限。
 */
async function isAdmin(userId: string): Promise<boolean> {
  if (!userId) return false;
  const r = await sb(`/rest/v1/users?id=eq.${encodeURIComponent(userId)}&select=is_admin,status&limit=1`);
  if (!r.ok) return false;                              // 查询失败一律拒绝
  const rows = await r.json().catch(() => null);
  if (!Array.isArray(rows) || rows.length !== 1) return false;
  const row = rows[0] as UserRow;
  if (row.is_admin !== true) return false;              // 严格布尔比较
  if (row.status && row.status !== "active") return false;   // 纵深：被禁用账号不得操作
  return true;
}

/** 目标账号是否存在；返回其 phone（用于回滚） */
async function findUser(userId: string): Promise<{ ok: boolean; phone: string | null } | null> {
  if (!isUuid(userId)) return null;
  const r = await sb(`/rest/v1/users?id=eq.${encodeURIComponent(userId)}&select=id,phone&limit=1`);
  if (!r.ok) return null;
  const rows = await r.json().catch(() => null);
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  return { ok: true, phone: (rows[0].phone as string) || null };
}

serve(async (req: Request) => {
  const h = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ success: false, error: "仅支持 POST" }), { headers: h });
  }

  const out = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: h });

  try {
    if (!SERVICE_ROLE_KEY) {
      console.error("SUPABASE_SERVICE_ROLE_KEY 未配置");
      return out({ success: false, error: "服务未正确配置" });
    }

    // ===== 鉴权：先判定调用者身份，再做任何业务操作 =====
    const callerId = getUserIdFromJwt(req.headers.get("Authorization")?.replace("Bearer ", "") || "");
    if (!callerId) return out({ success: false, error: "请先登录" });
    if (!(await isAdmin(callerId))) return out({ success: false, error: "无权操作：仅限管理员" });

    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const action = String(body.action || "");
    console.log(JSON.stringify({ ts: new Date().toISOString(), admin: callerId, action }));

    // ===== register：用原生手机号创建账号 =====
    if (action === "register") {
      const e164 = toE164(body.phone);
      const password = String(body.password || "");
      const nick = String(body.nick || "").trim();

      if (!e164) return out({ success: false, error: "请输入正确的 11 位手机号" });
      if (password.length < 8) return out({ success: false, error: "密码至少 8 位" });
      if (nick.length > 20) return out({ success: false, error: "昵称最长 20 个字符" });

      // 前置查重：给出友好提示，避免撞 public.users.phone 的 UNIQUE 约束
      const dup = await sb(`/rest/v1/users?phone=eq.${encodeURIComponent(dbPhone(e164))}&select=id&limit=1`);
      if (dup.ok) {
        const rows = await dup.json().catch(() => []);
        if (Array.isArray(rows) && rows.length > 0) {
          return out({ success: false, error: "该手机号已被使用" });
        }
      }

      // 关键修复：原生 phone 建号。
      // phone_confirm 必需 —— 本项目 sms_autoconfirm=false 且 Twilio 凭据未配置，
      // 不设置此项 GoTrue 会尝试发送短信验证，注册必然失败。
      const r = await sb("/auth/v1/admin/users", {
        method: "POST",
        body: JSON.stringify({
          phone: authPhone(e164),
          password,
          phone_confirm: true,
          user_metadata: { nick: nick || `用户${e164.slice(-4)}`, phone: dbPhone(e164) },
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        console.error("register failed:", r.status, pickMsg(d, r.status));
        return out({ success: false, error: friendlyError(pickMsg(d, r.status)) });
      }

      // 以 Auth 实际存储值为准回写业务表（handle_new_user 触发器多半已写入，此处兜底）
      const uid = String((d as Record<string, unknown>)?.id || "");
      const stored = "+" + String((d as Record<string, unknown>)?.phone || authPhone(e164)).replace(/^\+/, "");
      if (uid) {
        await sb(`/rest/v1/users?id=eq.${encodeURIComponent(uid)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ phone: stored }),
        }).catch((e) => console.error("write public.users.phone failed:", e));
      }

      return out({ success: true, user_id: uid, phone: stored, message: "账号已创建" });
    }

    // ===== bind：为已有账号绑定/更换手机号 =====
    if (action === "bind") {
      const e164 = toE164(body.phone);
      const userId = String(body.user_id || "");

      if (!e164) return out({ success: false, error: "请输入正确的 11 位手机号" });
      const target = await findUser(userId);
      if (!target) return out({ success: false, error: "目标账号不存在" });

      // 占用冲突预检（排除自己）
      const or = await sb(
        `/rest/v1/users?phone=eq.${encodeURIComponent(dbPhone(e164))}&id=neq.${encodeURIComponent(userId)}&select=id&limit=1`,
      );
      const oRows = or.ok ? await or.json().catch(() => []) : [];
      if (Array.isArray(oRows) && oRows.length > 0) {
        return out({ success: false, error: "该手机号已绑定其他账号" });
      }

      // ① 先改 Auth 侧（决定能否用手机号登录 —— 登录权威）
      const ar = await sb(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ phone: authPhone(e164), phone_confirm: true }),
      });
      if (!ar.ok) {
        const d = await ar.json().catch(() => null);
        const raw = pickMsg(d, ar.status);
        console.error("bind auth failed:", ar.status, raw);
        if (/already|exists|duplicate|unique/i.test(raw)) {
          return out({ success: false, error: "该手机号已被占用" });
        }
        return out({ success: false, error: friendlyError(raw) });
      }
      const aData = await ar.json().catch(() => null);
      const stored = "+" + String((aData as Record<string, unknown>)?.phone || authPhone(e164)).replace(/^\+/, "");

      // ② 再改业务表；失败则回滚 Auth 侧，保持两表一致
      const pr = await sb(`/rest/v1/users?id=eq.${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ phone: stored }),
      });
      if (!pr.ok) {
        const rb = await pr.text().catch(() => "");
        console.error("bind public.users failed:", pr.status, rb);
        // 回滚：把 Auth 侧手机号还原为原值（无原值则清空）
        await sb(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
          method: "PUT",
          body: JSON.stringify({
            phone: target.phone ? target.phone.replace(/^\+/, "") : null,
            phone_confirm: true,
          }),
        }).catch((e) => console.error("rollback auth phone failed:", e));
        return out({ success: false, error: "绑定失败，已回滚，请重试" });
      }

      return out({ success: true, user_id: userId, phone: stored, message: "绑定成功" });
    }

    // ===== set-email：修改账号邮箱 =====
    if (action === "set-email") {
      const userId = String(body.user_id || "");
      const email = String(body.email || "").trim().toLowerCase();

      if (!isUuid(userId)) return out({ success: false, error: "目标账号无效" });
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return out({ success: false, error: "邮箱格式不正确" });
      }
      const target = await findUser(userId);
      if (!target) return out({ success: false, error: "目标账号不存在" });

      const r = await sb(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ email, email_confirm: true }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) {
        console.error("set-email failed:", r.status, pickMsg(d, r.status));
        return out({ success: false, error: friendlyError(pickMsg(d, r.status), "email") });
      }

      // 同步业务表（Auth 已成功，此处失败不算致命，但要如实告知）
      const pr = await sb(`/rest/v1/users?id=eq.${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ email }),
      });
      if (!pr.ok) {
        console.error("set-email sync failed:", pr.status);
        return out({ success: true, user_id: userId, email, message: "邮箱已更新（列表同步稍后生效）" });
      }
      return out({ success: true, user_id: userId, email, message: "邮箱已更新" });
    }

    // ===== set-password：重置账号密码 =====
    if (action === "set-password") {
      const userId = String(body.user_id || "");
      const password = String(body.password || "");

      if (!isUuid(userId)) return out({ success: false, error: "目标账号无效" });
      if (password.length < 8) return out({ success: false, error: "密码至少 8 位" });
      const target = await findUser(userId);
      if (!target) return out({ success: false, error: "目标账号不存在" });

      const r = await sb(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ password }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        console.error("set-password failed:", r.status, pickMsg(d, r.status));
        return out({ success: false, error: friendlyError(pickMsg(d, r.status)) });
      }
      return out({ success: true, user_id: userId, message: "密码已重置" });
    }

    return out({ success: false, error: "无效的操作" });
  } catch (e) {
    // 原始错误只进日志，不进响应体
    console.error("admin-phone unhandled error:", e);
    return out({ success: false, error: "服务内部错误，请稍后重试" });
  }
});

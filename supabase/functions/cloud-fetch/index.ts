// cloud-fetch：云盘「从链接转存」的远程直链下载代理
// 浏览器直接 fetch 第三方链接常被 CORS 拦下，这里在服务端取回内容再交给前端；
// 前端拿到文件后仍走原有的上传流程（类型白名单、私有空间配额、大文件人机验证、RLS 全部照旧）。
// 部署：POST /v1/projects/{ref}/functions/deploy?slug=cloud-fetch (verify_jwt=true)
// 环境变量：SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY（平台内置）

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const ALLOWED_ORIGINS = [
  "https://kjllin.github.io",   // 原 GitHub Pages 域名
  "https://kjllin.dpdns.org",   // 自定义域名（CNAME）
];

const MAX_BYTES = 50 * 1024 * 1024;   // 与存储端单文件上限一致
const TIMEOUT_MS = 30000;              // 整个下载（含响应体）最长 30 秒
const MAX_REDIRECTS = 3;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;                   // 同一用户每分钟最多 30 次

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization",
    "Access-Control-Expose-Headers": "X-File-Name, X-File-Size, Content-Type",
    "Vary": "Origin",
  };
  if (ALLOWED_ORIGINS.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json" },
  });
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- 简单的按用户限流（isolate 内存，防滥用）----
const hits = new Map<string, number[]>();
function rateOk(uid: string): boolean {
  const now = Date.now();
  const arr = (hits.get(uid) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) {
    hits.set(uid, arr);
    return false;
  }
  arr.push(now);
  hits.set(uid, arr);
  if (hits.size > 2000) {
    for (const k of hits.keys()) {
      if (k !== uid) { hits.delete(k); break; }
    }
  }
  return true;
}

// ---- SSRF 防护：禁止本机 / 内网地址 ----
function isPrivateIPv4(ip: string): boolean {
  const p = ip.split(".").map((x) => Number(x));
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function isPrivateIPv6(ip: string): boolean {
  const s = ip.toLowerCase();
  if (s === "::1" || s === "::") return true;
  if (s.startsWith("fe80:") || s.startsWith("fe80")) return true;
  const first = s.split(":")[0];
  if (/^f[cd][0-9a-f]{0,2}$/.test(first)) return true; // fc00::/7
  if (s.startsWith("::ffff:")) return isPrivateIPv4(s.slice(7));
  return false;
}

async function assertPublicHost(u: URL): Promise<void> {
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HttpError(400, "只支持 http / https 链接");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) throw new HttpError(400, "链接缺少主机名");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".lan")) {
    throw new HttpError(400, "不支持访问本机或内网地址");
  }
  const isV4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isV6 = host.includes(":");
  if (isV4 && isPrivateIPv4(host)) throw new HttpError(400, "不支持访问本机或内网地址");
  if (isV6 && isPrivateIPv6(host)) throw new HttpError(400, "不支持访问本机或内网地址");

  // 域名可能解析到内网：解析不到就交给 fetch 报错
  const resolver = (Deno as unknown as { resolveDns?: (h: string, t: string) => Promise<string[]> }).resolveDns;
  if (typeof resolver === "function" && !isV4 && !isV6) {
    const ips: string[] = [];
    for (const type of ["A", "AAAA"]) {
      try {
        const got = await resolver(host, type);
        if (Array.isArray(got)) ips.push(...got);
      } catch (_) { /* 无记录或无权限时跳过 */ }
    }
    if (ips.some((ip) => isPrivateIPv4(ip) || isPrivateIPv6(ip))) {
      throw new HttpError(400, "不支持访问本机或内网地址");
    }
  }
}

function pickFileName(resp: Response, finalUrl: URL): string {
  const cd = resp.headers.get("content-disposition") || "";
  let name = "";
  let m = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(cd);
  if (m) {
    const raw = m[1].trim().replace(/^"|"$/g, "");
    try { name = decodeURIComponent(raw); } catch (_) { name = raw; }
  }
  if (!name) {
    m = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
    if (m) name = m[1].trim();
  }
  if (!name) {
    try {
      const seg = finalUrl.pathname.split("/").filter(Boolean).pop() || "";
      name = decodeURIComponent(seg);
    } catch (_) { /* ignore */ }
  }
  if (!name) name = "download";
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120);
  return name || "download";
}

async function readWithLimit(resp: Response, limit: number): Promise<Uint8Array> {
  const tooBig = "文件超过 50MB，请先下载到本机再手动上传";
  const declared = Number(resp.headers.get("content-length") || "0");
  if (declared > limit) {
    try { await resp.body?.cancel(); } catch (_) { /* ignore */ }
    throw new HttpError(413, tooBig);
  }
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > limit) throw new HttpError(413, tooBig);
    return new Uint8Array(ab);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
      throw new HttpError(413, tooBig);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
  if (req.method !== "POST") return json(req, { success: false, error: "仅支持 POST" }, 405);

  try {
    const auth = req.headers.get("Authorization") || "";
    if (!auth.toLowerCase().startsWith("bearer ")) {
      return json(req, { success: false, error: "请先登录" }, 401);
    }

    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const svc = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    const { data: authData, error: authErr } = await userClient.auth.getUser();
    if (authErr || !authData?.user) {
      return json(req, { success: false, error: "请先登录" }, 401);
    }
    const uid = authData.user.id;

    // 被封禁云盘功能的账号不能转存
    try {
      const admin = createClient(url, svc, { auth: { persistSession: false } });
      const { data: row } = await admin
        .from("users")
        .select("banned_features")
        .eq("id", uid)
        .maybeSingle();
      if (row && Array.isArray(row.banned_features) && row.banned_features.includes("cloud")) {
        return json(req, { success: false, error: "你的云盘功能已被禁用" }, 403);
      }
    } catch (_) { /* 查询失败不阻断，上传端还有触发器把关 */ }

    if (!rateOk(uid)) {
      return json(req, { success: false, error: "操作过于频繁，请稍后再试" }, 429);
    }

    const payload = await req.json().catch(() => null);
    const raw = payload && typeof payload.url === "string" ? payload.url.trim() : "";
    if (!raw) return json(req, { success: false, error: "缺少链接" }, 400);
    if (raw.length > 2048) return json(req, { success: false, error: "链接过长" }, 400);

    let target: URL;
    try {
      target = new URL(raw);
    } catch (_) {
      return json(req, { success: false, error: "链接格式不正确" }, 400);
    }

    // 手动处理跳转：每一跳都重新检查目标地址，避免被 302 到内网
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
        await assertPublicHost(target);
        const resp = await fetch(target.toString(), {
          method: "GET",
          redirect: "manual",
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; KJLLinCloudFetch/1.0)",
            "Accept": "*/*",
          },
          signal: ctrl.signal,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get("location");
          try { await resp.body?.cancel(); } catch (_) { /* ignore */ }
          clearTimeout(timer);
          if (hop === MAX_REDIRECTS) {
            return json(req, { success: false, error: "链接跳转次数过多" }, 502);
          }
          if (!loc) {
            return json(req, { success: false, error: "链接返回了无效的跳转" }, 502);
          }
          try {
            target = new URL(loc, target);
          } catch (_) {
            return json(req, { success: false, error: "链接返回了无效的跳转" }, 502);
          }
          continue;
        }

        if (!resp.ok) {
          try { await resp.body?.cancel(); } catch (_) { /* ignore */ }
          clearTimeout(timer);
          return json(req, { success: false, error: `链接返回 HTTP ${resp.status}` }, 502);
        }

        const bytes = await readWithLimit(resp, MAX_BYTES);
        clearTimeout(timer);

        const type = (resp.headers.get("content-type") || "application/octet-stream")
          .split(";")[0].trim() || "application/octet-stream";
        const name = pickFileName(resp, target);

        return new Response(bytes, {
          status: 200,
          headers: {
            ...cors(req),
            "Content-Type": type,
            "Content-Length": String(bytes.byteLength),
            "X-File-Name": encodeURIComponent(name),
            "X-File-Size": String(bytes.byteLength),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      } catch (e) {
        clearTimeout(timer);
        if (e instanceof HttpError) {
          return json(req, { success: false, error: e.message }, e.status);
        }
        if ((e as { name?: string })?.name === "AbortError") {
          return json(req, { success: false, error: "链接响应超时" }, 504);
        }
        return json(req, {
          success: false,
          error: "链接无法访问：" + ((e as Error)?.message || "网络错误"),
        }, 502);
      }
    }
    return json(req, { success: false, error: "链接跳转次数过多" }, 502);
  } catch (e) {
    return json(req, { success: false, error: "服务异常，请稍后重试" }, 500);
  }
});

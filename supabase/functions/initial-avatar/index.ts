// 服务端生成首字头像：没有上传头像的账号，注册后由这里生成 SVG 并写入 Storage
// 调用方：登录用户的 JWT；函数内用 service_role 上传与写库（路径限定在自己的目录）
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function escapeXml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' } as Record<string, string>)[c]!
  )
}

/** 与前端 avatarHue 完全一致，保证同一用户前后颜色相同 */
function hueOf(seed: string) {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360
  return 196 + (h % 20)
}

function initialOf(nick: string) {
  const s = String(nick || '').trim()
  if (!s) return '?'
  return Array.from(s)[0].toUpperCase()
}

function buildSvg(nick: string, hue: number) {
  const ch = escapeXml(initialOf(nick))
  const h2 = (hue + 14) % 360
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320" role="img" aria-label="${ch}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="hsl(${hue},86%,62%)"/><stop offset="1" stop-color="hsl(${h2},80%,50%)"/>
</linearGradient></defs>
<rect width="320" height="320" fill="url(#g)"/>
<text x="160" y="160" fill="#ffffff" text-anchor="middle" dominant-baseline="central"
 font-family="-apple-system,'SF Pro Display','PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif"
 font-size="128" font-weight="700">${ch}</text>
</svg>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)

  const auth = req.headers.get('Authorization') || ''
  if (!auth.toLowerCase().startsWith('bearer ')) return json({ error: 'unauthorized' }, 401)

  const url = Deno.env.get('SUPABASE_URL')!
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!
  const svc = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  })
  const { data: authData, error: authErr } = await userClient.auth.getUser()
  if (authErr || !authData?.user) return json({ error: 'unauthorized' }, 401)
  const uid = authData.user.id

  const admin = createClient(url, svc, { auth: { persistSession: false } })

  const { data: row, error: rowErr } = await admin
    .from('users')
    .select('id,nick,avatar_url')
    .eq('id', uid)
    .maybeSingle()
  if (rowErr) return json({ error: rowErr.message }, 500)
  if (row?.avatar_url) return json({ skipped: true, avatar_url: row.avatar_url })

  const nick = (row?.nick || authData.user.email?.split('@')[0] || '用户').slice(0, 40)
  const svg = buildSvg(nick, hueOf(uid))
  const path = `${uid}/a-initial.svg`

  const up = await admin.storage
    .from('avatars')
    .upload(path, new Blob([svg], { type: 'image/svg+xml' }), {
      upsert: true,
      contentType: 'image/svg+xml',
      cacheControl: '604800',
    })
  if (up.error) return json({ error: 'upload failed: ' + up.error.message }, 500)

  const { error: updErr } = await admin
    .from('users')
    .update({ avatar_url: path })
    .eq('id', uid)
  if (updErr) return json({ error: 'update failed: ' + updErr.message }, 500)

  return json({ ok: true, avatar_url: path, hue: hueOf(uid) })
})

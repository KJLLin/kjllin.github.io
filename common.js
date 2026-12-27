/**
 * KJLLin 共享工具模块 — common.js
 * Apple Design Language · 弹簧物理 · 材质深度 · 交互反馈
 * 依赖：Font Awesome 6.5.1、Supabase JS SDK（页面自行加载）
 */
(function(global) {
  'use strict';

  const SUPABASE_URL = 'https://vzqspcuxnwpakofwumat.supabase.co';
  const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ6cXNwY3V4bndwYWtvZnd1bWF0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4ODI4MTUsImV4cCI6MjA5OTQ1ODgxNX0.AlV_3gWTWTrFBO-_nYD_8RaKoC-m5p-7VpZwbnPp-Pg';

  // ====================== 防 Safari/Edge Tracking Prevention ======================
  const safeStorage = {
    getItem: function(k) { try { return localStorage.getItem(k); } catch(e) { return null; } },
    setItem: function(k, v) {
      try { localStorage.setItem(k, v); } catch(e) {}
      onPrefKeyWritten(k);          // 偏好改动 → 登录时同步到云端 / 未登录时打标记
    },
    removeItem: function(k) {
      try { localStorage.removeItem(k); } catch(e) {}
      onPrefKeyWritten(k);
    }
  };

  const safeSession = {
    getItem: function(k) { try { return sessionStorage.getItem(k); } catch(e) { return null; } },
    setItem: function(k, v) { try { sessionStorage.setItem(k, v); } catch(e) {} },
    removeItem: function(k) { try { sessionStorage.removeItem(k); } catch(e) {} }
  };

  // ====================== 登录状态（默认保持 90 天） ======================
  // 说明：Supabase 的 access token 只有 1 小时，但 refresh token 会持续续期。
  // 这里额外维护一个「记住到哪天」的时间戳：
  //   · 勾选「保持登录」→ token 写入 localStorage，并滚动延长到 90 天后
  //   · 不勾选        → token 只写 sessionStorage，关掉浏览器即退出
  // 多设备：服务端 sessions_single_per_user = false，同一账号可在多台设备同时在线，
  //        本模块不做任何「挤下线」处理。
  var AUTH_KEEP_DAYS = 90;
  var AUTH_PERSIST_KEY = 'kj_auth_persist';
  var AUTH_UNTIL_KEY = 'kj_auth_until';

  function authPersist() { return safeStorage.getItem(AUTH_PERSIST_KEY) !== '0'; }

  /** 本机是否存着登录凭证（决定要不要写续期时间戳） */
  function hasStoredAuth() {
    try {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      for (var j = 0; j < sessionStorage.length; j++) keys.push(sessionStorage.key(j));
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        if (key && key.indexOf('sb-') === 0 && key.indexOf('-auth-token') > 0) return true;
      }
    } catch (e) {}
    return false;
  }

  function extendAuthUntil() {
    if (!authPersist()) return;
    if (!hasStoredAuth()) return;      // 访客不写，避免留下无意义的 90 天标记
    try { safeStorage.setItem(AUTH_UNTIL_KEY, String(Date.now() + AUTH_KEEP_DAYS * 86400000)); } catch (e) {}
  }

  /** 把已存在的凭证在 localStorage / sessionStorage 之间搬运，切换立即生效 */
  function migrateAuthStorage(toLocal) {
    try {
      var from = toLocal ? sessionStorage : localStorage;
      var to = toLocal ? localStorage : sessionStorage;
      var key = null;
      for (var i = 0; i < from.length; i++) {
        var k = from.key(i);
        if (k && k.indexOf('sb-') === 0 && k.indexOf('-auth-token') > 0) { key = k; break; }
      }
      if (!key) return;
      var val = from.getItem(key);
      if (val == null) return;
      to.setItem(key, val);
      from.removeItem(key);
    } catch (e) {}
  }

  function setAuthPersist(on) {
    try {
      safeStorage.setItem(AUTH_PERSIST_KEY, on ? '1' : '0');
      migrateAuthStorage(on);
      if (on) extendAuthUntil();
      else safeStorage.removeItem(AUTH_UNTIL_KEY);
    } catch (e) {}
  }

  /** 距离需要重新登录还剩几天；未开启保持登录返回 null */
  function authRemainingDays() {
    if (!authPersist()) return null;
    var raw = Number(safeStorage.getItem(AUTH_UNTIL_KEY) || 0);
    if (!raw) {
      // 旧版本可能没写过时间戳：这里补写一次，避免显示"90 天"但实际没有任何记录
      extendAuthUntil();
      raw = Number(safeStorage.getItem(AUTH_UNTIL_KEY) || 0);
      if (!raw) return null;
    }
    return Math.max(0, Math.ceil((raw - Date.now()) / 86400000));
  }

  /** 清除本机登录状态（不动服务端其他设备） */
  function clearAuthLocal() {
    try { safeStorage.removeItem(AUTH_UNTIL_KEY); } catch (e) {}
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && k.indexOf('sb-') === 0 && k.indexOf('-auth-token') > 0) localStorage.removeItem(k);
      }
      for (var j = sessionStorage.length - 1; j >= 0; j--) {
        var k2 = sessionStorage.key(j);
        if (k2 && k2.indexOf('sb-') === 0 && k2.indexOf('-auth-token') > 0) sessionStorage.removeItem(k2);
      }
    } catch (e) {}
    // 退出＝清空本地偏好：换个人用这台机器，不该看到上一个人的主题/字号
    try { detachPrefs(); clearLocalPrefs(); } catch (e) {}
    try { clearAvatarCache(); } catch (e) {}
  }

  // 按「是否保持登录」把 token 分发到 localStorage 或 sessionStorage
  var authStorage = {
    getItem: function(k) {
      // 保持登录时以 localStorage 为准：sessionStorage 里可能残留切换前的旧 token，
      // 若优先读它，刷新后会拿旧 refresh token 去换新，触发轮换复用检测 → 被迫登出
      if (authPersist()) {
        var local = safeStorage.getItem(k);
        if (local != null) return local;
        return safeSession.getItem(k);
      }
      var v = safeSession.getItem(k);
      return v != null ? v : safeStorage.getItem(k);
    },
    setItem: function(k, v) {
      if (authPersist()) { safeStorage.setItem(k, v); safeSession.removeItem(k); }
      else { safeSession.setItem(k, v); safeStorage.removeItem(k); }
    },
    removeItem: function(k) { safeStorage.removeItem(k); safeSession.removeItem(k); }
  };

  // ====================== Supabase 客户端 ======================
  // 全站共享的主客户端实例：createSupabase 创建后登记，
  // initNav 未显式传入 sb 时复用它，避免双客户端并发刷新 refresh token
  // （双实例会用同一个 refresh token 竞争轮换，导致会话被误判登出）
  var _primaryClient = null;

  var _sdkMissing = false;
  var _sdkWarned = false;

  /** SDK 是否加载失败（页面可据此给出更准确的提示） */
  function sdkMissing() { return _sdkMissing; }

  /**
   * 创建 Supabase 客户端（安全存储）
   * @returns {object|null} Supabase client 或 null
   */
  function createSupabase() {
    try {
      if (!global.supabase) {
        _sdkMissing = true;
        if (!_sdkWarned) {
          _sdkWarned = true;
          try { console.warn('[KJ] supabase-js 尚未就绪（/vendor/supabase.min.js 加载中或不可访问）'); } catch (e) {}
        }
        return null;
      }
      if (_primaryClient) return _primaryClient;
      var client = global.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          persistSession: true,
          detectSessionInUrl: true,
          storage: authStorage
        }
      });
      // 登录状态到期（超过 90 天没来过）→ 清本机凭证，回到访客态
      try {
        var until = Number(safeStorage.getItem(AUTH_UNTIL_KEY) || 0);
        if (authPersist() && until && Date.now() > until) {
          clearAuthLocal();
          client.auth.signOut().catch(function() {});
        } else if (authPersist()) {
          extendAuthUntil();   // 滚动续期
        }
      } catch (e) {}

      // 自动记录登录设备（SIGNED_IN 时触发一次）
      var _recorded = false;
      client.auth.onAuthStateChange(function(event) {
        if (event === 'SIGNED_IN' && !_recorded) {
          _recorded = true;
          recordLoginDevice(client);
        }
        if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') extendAuthUntil();
        if (event === 'SIGNED_OUT') { _recorded = false; }
      });
      _primaryClient = client;
      return client;
    } catch(e) {
      console.warn('Supabase init failed:', e);
      return null;
    }
  }

  // ====================== HTML 安全转义 ======================
  /**
   * 防止 XSS
   * @param {*} s
   * @returns {string}
   */
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, function(c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  // ====================== 用户头像 ======================
  var AVATAR_BUCKET = 'avatars';

  /**
   * 头像图片地址
   *  - 本系统 Storage 存的是相对路径 {uid}/a-xxx.webp → 拼成公网 URL
   *  - 外部 https URL（如 GitHub 头像）原样使用
   * @param {string} raw
   * @returns {string}
   */
  function avatarSrc(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^https:\/\//i.test(s)) return s;
    if (s.indexOf('/') < 0) return '';
    return SUPABASE_URL + '/storage/v1/object/public/' + AVATAR_BUCKET + '/' +
      s.split('/').map(encodeURIComponent).join('/');
  }

  // ====================== 头像本地缓存 ======================
  // Storage 的头像响应是 cache-control: private, no-cache，浏览器每次刷新都会回源。
  // 这里把头像落成 dataURL 存在本机，下次渲染直接命中，弱网下也不会先白一下。
  var AV_CACHE_KEY = 'kj_av_cache_v1';
  var AV_CACHE_MAX = 16;              // 最多 16 张
  var AV_CACHE_BYTES = 90 * 1024;     // 单张上限（160px webp 一般 10–30KB）
  var AV_CACHE_TTL = 30 * 86400000;   // 30 天过期
  var _avCache = null;

  function avCacheAll() {
    if (_avCache) return _avCache;
    var out = {};
    try {
      var raw = localStorage.getItem(AV_CACHE_KEY);
      if (raw) {
        var o = JSON.parse(raw) || {};
        var now = Date.now();
        for (var k in o) {
          if (o[k] && typeof o[k].d === 'string' && now - (o[k].t || 0) < AV_CACHE_TTL) out[k] = o[k];
        }
      }
    } catch (e) {}
    _avCache = out;
    return out;
  }

  function avCacheGet(url) {
    var c = avCacheAll();
    return c[url] ? c[url].d : '';
  }

  function avCachePut(url, dataUrl) {
    var c = avCacheAll();
    c[url] = { d: dataUrl, t: Date.now() };
    var keys = Object.keys(c);
    if (keys.length > AV_CACHE_MAX) {
      keys.sort(function (a, b) { return (c[a].t || 0) - (c[b].t || 0); });  // 旧的先淘汰
      keys.slice(0, keys.length - AV_CACHE_MAX).forEach(function (k) { delete c[k]; });
    }
    try { localStorage.setItem(AV_CACHE_KEY, JSON.stringify(c)); } catch (e) {}
  }

  /**
   * 没有缓存时后台取一次并落盘；失败静默，不打扰页面。
   * 同一张头像在页面里可能同时出现多次（导航、卡片、列表），用 in-flight 标记去重。
   */
  var _avInflight = {};
  function avCacheFetch(url) {
    if (!url || !global.fetch || avCacheGet(url) || _avInflight[url]) return;
    _avInflight[url] = true;
    var done = function () { delete _avInflight[url]; };
    fetch(url, { mode: 'cors', credentials: 'omit' })
      .then(function (r) { return r.ok ? r.blob() : null; })
      .then(function (b) {
        if (!b || !b.size || b.size > AV_CACHE_BYTES) return;
        var fr = new FileReader();
        fr.onload = function () { if (typeof fr.result === 'string') avCachePut(url, fr.result); };
        fr.readAsDataURL(b);
      })
      .catch(function () {})
      .then(done, done);
  }

  /** 清掉本机头像缓存（退出登录时跟随偏好一起清） */
  function clearAvatarCache() {
    _avCache = {};
    try { localStorage.removeItem(AV_CACHE_KEY); } catch (e) {}
  }

  // ====================== 首字头像（图片化） ======================
  // 没上传头像的用户，用 canvas 把首字画成渐变图，和真实头像走同一套 <img> 渲染：
  // 既能在列表里被缓存命中，也避免每帧重绘文字。生成结果按「色相|字」存本机。
  var AV_INIT_KEY = 'kj_av_init_v1';
  var AV_INIT_MAX = 32;
  var _avInit = null;

  function avInitAll() {
    if (_avInit) return _avInit;
    try { _avInit = JSON.parse(localStorage.getItem(AV_INIT_KEY) || '{}') || {}; }
    catch (e) { _avInit = {}; }
    return _avInit;
  }

  function avInitSave() {
    try { localStorage.setItem(AV_INIT_KEY, JSON.stringify(avInitAll())); } catch (e) {}
  }

  /**
   * 生成首字头像（webp dataURL），失败返回空串由调用方降级成文字
   * @param {string} nick
   * @param {number} hue 0–360
   * @returns {string}
   */
  function avatarInitialImage(nick, hue) {
    var ch = avatarInitial(nick);
    var h = Math.round(Number(hue));
    if (!ch || isNaN(h)) return '';
    var key = h + '|' + ch;
    var cache = avInitAll();
    if (cache[key]) return cache[key];

    var size = 320;
    var url = '';
    try {
      var c = document.createElement('canvas');
      c.width = c.height = size;
      var g = c.getContext('2d');
      if (g) {
        var grad = g.createLinearGradient(0, 0, size, size);
        grad.addColorStop(0, 'hsl(' + h + ', 86%, 62%)');
        grad.addColorStop(1, 'hsl(' + ((h + 14) % 360) + ', 80%, 50%)');
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);
        g.fillStyle = '#ffffff';
        g.font = '700 ' + Math.round(size * 0.4) + 'px -apple-system, "SF Pro Display", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(ch, size / 2, size / 2 + size * 0.015);
        url = c.toDataURL('image/webp', 0.92);
        if (url.indexOf('data:image') !== 0) url = '';
      }
    } catch (e) { url = ''; }
    if (!url) return '';

    cache[key] = url;
    var keys = Object.keys(cache);
    if (keys.length > AV_INIT_MAX) {
      keys.slice(0, keys.length - AV_INIT_MAX).forEach(function (k) { delete cache[k]; });
    }
    avInitSave();
    return url;
  }

  /**
   * 昵称首字（按码点取，emoji 不会被截断成半个）
   * @param {string} nick
   * @returns {string}
   */
  function avatarInitial(nick) {
    var s = String(nick == null ? '' : nick).trim();
    if (!s) return '?';
    return Array.from(s)[0].toUpperCase();
  }

  /**
   * 由 id / 昵称得到稳定色相，同一个人永远是同一个配色。
   * 默认头像统一走蓝色系（196~215，青蓝到正蓝），只做细微变化，
   * 这样列表里一排头像看起来是一套的，又不会完全是同一个蓝。
   */
  function avatarHue(seed) {
    var s = String(seed == null ? '' : seed);
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return 196 + (h % 20);
  }

  /** 注入头像基础样式（只注入一次） */
  function injectAvatarStyle() {
    if (document.getElementById('kj-avatar-style')) return;
    var st = document.createElement('style');
    st.id = 'kj-avatar-style';
    st.textContent = [
      '.kj-av{position:relative;display:inline-grid;place-items:center;flex:0 0 auto;',
      'width:var(--av-size,40px);height:var(--av-size,40px);border-radius:50%;overflow:hidden;',
      'background:linear-gradient(135deg,hsl(var(--av-hue,212) 86% 62%),hsl(calc(var(--av-hue,212) + 14) 80% 50%));',
      'color:#fff;font-weight:700;font-size:var(--av-fs,16px);line-height:1;letter-spacing:.02em;',
      'user-select:none;-webkit-user-select:none;vertical-align:middle}',
      '.kj-av__txt{display:block}',
      '.kj-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit}',
      '.kj-av--ring{box-shadow:0 0 0 2px rgba(255,255,255,.92),0 0 0 3px rgba(0,0,0,.05),0 4px 14px rgba(0,0,0,.14)}',
      'html[data-theme="dark"] .kj-av--ring{box-shadow:0 0 0 2px rgba(30,30,32,.9),0 4px 14px rgba(0,0,0,.45)}',
      '.kj-av--nav{--av-size:18px;--av-fs:9px;margin-right:6px;vertical-align:-2px}',
      '.kj-av-host{position:relative;overflow:hidden}',
      '.kj-av-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block}'
    ].join('');
    document.head.appendChild(st);
  }

  // ====================== 服务端首字头像 ======================
  // 注册后没有上传头像的账号，由 Edge Function 生成 SVG 存进 Storage 并写回 users.avatar_url。
  // 同一账号一个会话只尝试一次，失败不重试（下次打开页面再说）。
  var _avatarEnsuring = {};

  function refreshInitialAvatars(newSrc) {
    if (!newSrc) return;
    var imgs = document.querySelectorAll('.kj-av img, img.kj-av-img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var cur = img.getAttribute('src') || '';
      if (img.getAttribute('data-init') === '1' || !cur || cur.indexOf('data:image/') === 0) {
        img.removeAttribute('data-init');
        img.src = newSrc;
      }
    }
  }

  /**
   * 请求服务端生成首字头像
   * @returns {Promise<string>} 成功返回 avatar_url，否则空串
   */
  function ensureInitialAvatar(client, uid) {
    if (!client || !uid || !client.functions) return Promise.resolve('');
    if (_avatarEnsuring[uid]) return _avatarEnsuring[uid];
    var flag = 'kj_avatar_try_' + uid;
    try {
      if (sessionStorage.getItem(flag)) return Promise.resolve('');
      sessionStorage.setItem(flag, '1');
    } catch (e) {}

    _avatarEnsuring[uid] = client.functions.invoke('initial-avatar', { body: {} })
      .then(function (res) {
        var d = res && res.data;
        if (d && d.ok && d.avatar_url) {
          refreshInitialAvatars(avatarSrc(d.avatar_url));
          return d.avatar_url;
        }
        return '';
      })
      .catch(function () { return ''; });
    return _avatarEnsuring[uid];
  }

  // ====================== 主页封面 ======================
  /**
   * 封面色只存一个 #rrggbb，上浅下深两档、点阵深浅都从它推出来 ——
   * 比存一整张渐变图省事，切主题也不会留下半张旧图。
   *
   * 存之前先把饱和度、亮度收一收：荧光绿、纯白、纯黑这类颜色会把主页顶部
   * 变成一块告示牌，收完仍保留原来的色相，看起来还是用户挑的那个颜色。
   */
  var COVER_MAX_S = 0.58;
  var COVER_MIN_L = 0.17;
  var COVER_MAX_L = 0.93;

  var COVER_PRESETS = [
    { hex: '#d5e1f2', name: '晨雾蓝' },
    { hex: '#e2dcf4', name: '藕荷' },
    { hex: '#d6e9e2', name: '松绿' },
    { hex: '#f0e3d3', name: '暖沙' },
    { hex: '#f2dadd', name: '胭脂' },
    { hex: '#e1e5ea', name: '云灰' },
    { hex: '#2b4a6f', name: '深海' },
    { hex: '#3a4a86', name: '靛青' },
    { hex: '#2f4a3f', name: '墨绿' },
    { hex: '#6b463c', name: '赭石' },
    { hex: '#4b3f5e', name: '紫檀' },
    { hex: '#2f3033', name: '石墨' }
  ];

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex == null ? '' : hex).trim());
    if (!m) return null;
    var s = m[1];
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16)
    };
  }

  function rgbToHex(c) {
    function part(v) {
      var h = Math.round(Math.max(0, Math.min(255, v))).toString(16);
      return h.length < 2 ? '0' + h : h;
    }
    return '#' + part(c.r) + part(c.g) + part(c.b);
  }

  function rgbToHsl(c) {
    var r = c.r / 255, g = c.g / 255, b = c.b / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s, l: l };
  }

  function hslToRgb(o) {
    var h = (((o.h % 360) + 360) % 360) / 360, s = o.s, l = o.l;
    if (s === 0) { var v = Math.round(l * 255); return { r: v, g: v, b: v }; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return {
      r: Math.round(hue(h + 1 / 3) * 255),
      g: Math.round(hue(h) * 255),
      b: Math.round(hue(h - 1 / 3) * 255)
    };
  }

  function coverMix(hex, target, amount) {
    var c = hexToRgb(hex), t = hexToRgb(target);
    if (!c || !t) return hex;
    return rgbToHex({
      r: c.r + (t.r - c.r) * amount,
      g: c.g + (t.g - c.g) * amount,
      b: c.b + (t.b - c.b) * amount
    });
  }

  /**
   * 把任意色值收进「能当封面」的范围：保留色相，压低饱和度与极端亮度。
   * @returns {string} 小写 #rrggbb；非法输入返回空串
   */
  function normalizeCover(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return '';
    var hsl = rgbToHsl(rgb);
    var s = Math.min(hsl.s, COVER_MAX_S);
    var l = Math.min(COVER_MAX_L, Math.max(COVER_MIN_L, hsl.l));
    return rgbToHex(hslToRgb({ h: hsl.h, s: s, l: l }));
  }

  /**
   * 由封面色推出一组绘制参数（渐变两端、点阵颜色）
   * @returns {{hex:string,from:string,to:string,dot:string,dark:boolean}|null}
   */
  function coverPaint(hex) {
    var base = normalizeCover(hex);
    if (!base) return null;
    var rgb = hexToRgb(base);
    var lum = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
    var dark = lum < 0.46;
    return {
      hex: base,
      from: coverMix(base, '#ffffff', dark ? 0.12 : 0.16),
      to: coverMix(base, '#000000', dark ? 0.10 : 0.05),
      dot: dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.10)',
      dark: dark
    };
  }

  /**
   * 把封面色画到元素上（元素需要有 --cv-a / --cv-b 的样式）
   * @param {Element} el
   * @param {string} hex 空值 = 恢复默认
   * @returns {string} 实际生效的色值
   */
  function paintCover(el, hex) {
    if (!el) return '';
    var p = coverPaint(hex);
    if (!p) {
      ['--cv-a', '--cv-b', '--cv-a-d', '--cv-b-d', '--cv-dot'].forEach(function (k) {
        el.style.removeProperty(k);
      });
      return '';
    }
    el.style.setProperty('--cv-a', p.from);
    el.style.setProperty('--cv-b', p.to);
    el.style.setProperty('--cv-a-d', p.from);
    el.style.setProperty('--cv-b-d', p.to);
    el.style.setProperty('--cv-dot', p.dot);
    return p.hex;
  }

  /** 封面配色面板样式（只注入一次） */
  function injectCoverStyle() {
    if (document.getElementById('kj-cover-style')) return;
    var st = document.createElement('style');
    st.id = 'kj-cover-style';
    st.textContent = [
      '.kj-cv-overlay{position:fixed;inset:0;z-index:9000;display:grid;place-items:center;padding:20px;',
      'background:rgba(0,0,0,.34);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);',
      'opacity:0;transition:opacity .18s ease}',
      '.kj-cv-overlay.is-in{opacity:1}',
      '.kj-cv-sheet{width:min(394px,100%);padding:18px 18px 16px;border-radius:22px;',
      'background:var(--color-bg-glass-solid,rgba(255,255,255,.94));',
      '-webkit-backdrop-filter:blur(24px) saturate(180%);backdrop-filter:blur(24px) saturate(180%);',
      'border:1px solid var(--color-border,rgba(0,0,0,.08));',
      'box-shadow:0 24px 64px rgba(0,0,0,.26),0 2px 8px rgba(0,0,0,.08);',
      'transform:translateY(12px) scale(.98);opacity:0;',
      'transition:transform .32s var(--ease-out-strong,cubic-bezier(.23,1,.32,1)),opacity .2s ease}',
      '.kj-cv-overlay.is-in .kj-cv-sheet{transform:none;opacity:1}',
      '.kj-cv-head{display:flex;align-items:center;gap:8px;margin-bottom:14px}',
      '.kj-cv-head h3{flex:1;font-size:16px;font-weight:600;letter-spacing:-.01em;color:var(--color-text-primary)}',
      '.kj-cv-x{position:relative;width:30px;height:30px;border:none;border-radius:50%;background:rgba(120,120,128,.14);',
      'color:var(--color-text-secondary);cursor:pointer;display:grid;place-items:center;font-size:13px;',
      'transition:background .18s ease,transform .18s var(--ease-out-strong,ease)}',
      '.kj-cv-x:hover{background:rgba(120,120,128,.24)}',
      '.kj-cv-x:active{transform:scale(.9)}',
      '.kj-cv-preview{position:relative;height:98px;border-radius:16px;overflow:hidden;',
      'background:linear-gradient(180deg,var(--cv-a,#eef2f9) 0%,var(--cv-b,#dde3ee) 100%);',
      'box-shadow:inset 0 0 0 1px rgba(0,0,0,.05)}',
      'html[data-theme="dark"] .kj-cv-preview{background:linear-gradient(180deg,var(--cv-a-d,#2c2c2e) 0%,var(--cv-b-d,#1c1c1e) 100%)}',
      '.kj-cv-preview::before{content:"";position:absolute;inset:0;',
      'background:radial-gradient(60% 120% at 15% 0%,rgba(255,255,255,.16),transparent 62%)}',
      '.kj-cv-preview::after{content:"";position:absolute;inset:0;',
      'background-image:radial-gradient(var(--cv-dot,rgba(0,0,0,.10)) 1px,transparent 1px);background-size:15px 15px;opacity:.55;',
      '-webkit-mask-image:linear-gradient(to bottom,rgba(0,0,0,.85),transparent);',
      'mask-image:linear-gradient(to bottom,rgba(0,0,0,.85),transparent)}',
      '.kj-cv-av{position:absolute;left:14px;bottom:12px;width:40px;height:40px;border-radius:50%;',
      'display:grid;place-items:center;font-size:17px;font-weight:700;color:#fff;z-index:1;',
      'background:linear-gradient(135deg,hsl(var(--kj-cv-hue,212) 86% 62%),hsl(calc(var(--kj-cv-hue,212) + 14) 80% 50%));',
      'box-shadow:0 4px 12px rgba(0,0,0,.18);border:2px solid rgba(255,255,255,.9)}',
      '.kj-cv-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin:16px 2px 14px}',
      '.kj-cv-dot{position:relative;width:100%;aspect-ratio:1/1;padding:0;border:none;border-radius:50%;cursor:pointer;',
      'box-shadow:inset 0 0 0 1px rgba(0,0,0,.12);',
      'transition:transform .2s var(--ease-out-strong,cubic-bezier(.23,1,.32,1))}',
      '.kj-cv-dot:hover{transform:scale(1.07)}',
      '.kj-cv-dot:active{transform:scale(.93)}',
      '.kj-cv-dot.is-on::after{content:"";position:absolute;inset:-4px;border-radius:50%;',
      'border:2px solid var(--color-accent,#0a84ff)}',
      '.kj-cv-custom{display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:12px;',
      'background:var(--color-bg-input,rgba(120,120,128,.10));border:1px solid var(--color-border,rgba(0,0,0,.06))}',
      '.kj-cv-wheel{position:relative;flex:0 0 auto;width:28px;height:28px;border-radius:50%;cursor:pointer;',
      'background:conic-gradient(from 210deg,#ff5f57,#ffbd2e,#28c840,#26c6da,#5b8def,#af52de,#ff5f57);',
      'box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}',
      '.kj-cv-wheel input{position:absolute;inset:-8px;width:calc(100% + 16px);height:calc(100% + 16px);',
      'opacity:0;border:none;padding:0;cursor:pointer}',
      '.kj-cv-hex{flex:1;min-width:0;border:none;background:transparent;outline:none;',
      'font-family:var(--font-mono,monospace);font-size:14px;letter-spacing:.05em;',
      'color:var(--color-text-primary);text-transform:uppercase}',
      '.kj-cv-hint{font-size:11px;color:var(--color-text-tertiary);letter-spacing:.04em}',
      '.kj-cv-foot{display:flex;align-items:center;gap:8px;margin-top:16px}',
      '.kj-cv-reset{margin-right:auto;border:none;background:transparent;padding:8px 4px;border-radius:8px;',
      'font-family:inherit;font-size:13px;color:var(--color-text-secondary);cursor:pointer}',
      '.kj-cv-reset:hover{color:var(--color-text-primary)}',
      '.kj-cv-btn{min-height:36px;padding:0 16px;border-radius:999px;border:1px solid var(--color-border,rgba(0,0,0,.1));',
      'background:rgba(120,120,128,.12);color:var(--color-text-primary);font-family:inherit;',
      'font-size:13px;font-weight:500;cursor:pointer;transition:background .18s,transform .18s var(--ease-out-strong,ease)}',
      '.kj-cv-btn:active{transform:scale(.96)}',
      '.kj-cv-btn.primary{border-color:transparent;background:var(--color-accent-fill);color:#fff;font-weight:600}',
      '.kj-cv-btn:disabled{opacity:.55;cursor:default}',
      '@media (pointer:coarse){',
      '.kj-cv-btn{min-height:44px;padding:0 18px}',
      '.kj-cv-reset{min-height:44px}',
      '.kj-cv-x{width:32px;height:32px}',
      '.kj-cv-x::before{content:"";position:absolute;inset:-6px;border-radius:50%}',
      '}',
      '@media (max-width:520px){',
      '.kj-cv-overlay{place-items:end center;padding:0}',
      '.kj-cv-sheet{width:100%;border-radius:22px 22px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));',
      'transform:translateY(26px)}',
      '}',
      '@media (prefers-reduced-motion:reduce){',
      '.kj-cv-overlay,.kj-cv-sheet,.kj-cv-dot,.kj-cv-btn{transition:none}',
      '.kj-cv-sheet{transform:none;opacity:1}',
      '}'
    ].join('');
    document.head.appendChild(st);
  }

  var _coverPicker = null;

  /**
   * 打开「封面颜色」面板
   * @param {object} opts
   * @param {object} opts.sb       Supabase 客户端
   * @param {string} opts.userId   当前用户 id
   * @param {string} [opts.value]  当前封面色
   * @param {string} [opts.nick]   预览里那个小头像用的昵称
   * @param {function} [opts.onSaved] 保存成功回调，参数为色值（空串 = 默认）
   * @returns {Element|null}
   */
  function openCoverPicker(opts) {
    opts = opts || {};
    if (_coverPicker || !opts.sb || !opts.userId) return _coverPicker;
    injectCoverStyle();

    var value = normalizeCover(opts.value) || '';
    var saving = false;
    var prevOverflow = '';

    var root = document.createElement('div');
    root.className = 'kj-cv-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '封面颜色');
    root.innerHTML =
      '<div class="kj-cv-sheet">' +
        '<div class="kj-cv-head">' +
          '<h3>封面颜色</h3>' +
          '<button type="button" class="kj-cv-x" data-act="close" aria-label="关闭"><i class="fas fa-xmark"></i></button>' +
        '</div>' +
        '<div class="kj-cv-preview" data-preview style="--kj-cv-hue:' + avatarHue(opts.userId) + '">' +
          '<span class="kj-cv-av">' + escapeHtml(avatarInitial(opts.nick || '')) + '</span>' +
        '</div>' +
        '<div class="kj-cv-grid" data-grid></div>' +
        '<div class="kj-cv-custom">' +
          '<label class="kj-cv-wheel" title="打开取色器">' +
            '<input type="color" data-color value="#d5e1f2" aria-label="自定义颜色">' +
          '</label>' +
          '<input type="text" class="kj-cv-hex" data-hex maxlength="7" spellcheck="false" autocomplete="off" aria-label="色值" placeholder="默认">' +
          '<span class="kj-cv-hint">HEX</span>' +
        '</div>' +
        '<div class="kj-cv-foot">' +
          '<button type="button" class="kj-cv-reset" data-act="reset">使用默认</button>' +
          '<button type="button" class="kj-cv-btn" data-act="close">取消</button>' +
          '<button type="button" class="kj-cv-btn primary" data-act="save">保存</button>' +
        '</div>' +
      '</div>';

    var grid = root.querySelector('[data-grid]');
    var previewEl = root.querySelector('[data-preview]');
    var hexInput = root.querySelector('[data-hex]');
    var colorInput = root.querySelector('[data-color]');
    var saveBtn = root.querySelector('[data-act="save"]');

    COVER_PRESETS.forEach(function (p) {
      var norm = normalizeCover(p.hex) || p.hex;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'kj-cv-dot';
      b.style.background = p.hex;
      b.title = p.name;
      b.setAttribute('aria-label', p.name);
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('data-hex', norm);
      b.addEventListener('click', function () { apply(norm); });
      grid.appendChild(b);
    });

    function syncDots() {
      var dots = grid.querySelectorAll('.kj-cv-dot');
      for (var i = 0; i < dots.length; i++) {
        var on = !!value && dots[i].getAttribute('data-hex') === value;
        dots[i].classList.toggle('is-on', on);
        dots[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }

    function paintPreview() {
      paintCover(previewEl, value);
      previewEl.style.setProperty('--kj-cv-hue', avatarHue(opts.userId));
    }

    function apply(hex) {
      value = normalizeCover(hex) || '';
      colorInput.value = value || '#d5e1f2';
      hexInput.value = value ? value.toUpperCase() : '';
      syncDots();
      paintPreview();
    }

    // 手输色值：合法才跟手，不打断输入框里的光标
    hexInput.addEventListener('input', function () {
      var v = hexInput.value.trim();
      if (!/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return;
      var norm = normalizeCover(v);
      if (!norm) return;
      value = norm;
      colorInput.value = norm;
      syncDots();
      paintPreview();
    });
    hexInput.addEventListener('blur', function () {
      hexInput.value = value ? value.toUpperCase() : '';
    });
    hexInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); hexInput.blur(); }
    });
    colorInput.addEventListener('input', function () { apply(colorInput.value); });

    function save() {
      if (saving) return;
      saving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中';
      var next = value || null;
      opts.sb.from('users').update({ cover_color: next }).eq('id', opts.userId).then(function (r) {
        saving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = '保存';
        if (r && r.error) {
          toast('保存失败：' + (r.error.message || '请稍后重试'));
          return;
        }
        // 先让页面上的封面变过来，再关面板
        if (opts.onSaved) { try { opts.onSaved(value); } catch (e) {} }
        toast(value ? '封面颜色已更新' : '已恢复默认封面');
        close();
      }, function () {
        saving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = '保存';
        toast('保存失败，请检查网络');
      });
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    }

    function close() {
      document.removeEventListener('keydown', onKey);
      if (root.parentNode) root.parentNode.removeChild(root);
      _coverPicker = null;
      try { document.body.style.overflow = prevOverflow; } catch (e) {}
    }

    root.addEventListener('click', function (e) {
      var act = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (act && root.contains(act)) {
        var a = act.getAttribute('data-act');
        if (a === 'close') close();
        else if (a === 'reset') apply('');
        else if (a === 'save') save();
        return;
      }
      if (e.target === root) close();
    });

    document.body.appendChild(root);
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    apply(value);
    _coverPicker = root;
    requestAnimationFrame(function () { root.classList.add('is-in'); });
    setTimeout(function () {
      var x = root.querySelector('[data-act="close"]');
      if (x) { try { x.focus({ preventScroll: true }); } catch (e) { x.focus(); } }
    }, 60);
    return root;
  }

  // ====================== 公开资料（服务端白名单） ======================
  /**
   * 批量取公开资料，返回 { id: {id, nick, avatar_url, is_admin, created_at, cover_color} }
   *
   * 走 get_profiles RPC：只能按已知 id 查，无法枚举；
   * 自动按 50 个分块（服务端上限 60），并做 60 秒内存缓存，减少重复请求。
   */
  var _profileCache = Object.create(null);
  var _profileCacheAt = 0;
  var PROFILE_TTL = 60000;

  async function fetchProfiles(sb, ids) {
    var out = Object.create(null);
    if (!sb || !ids || !ids.length) return out;

    var now = Date.now();
    if (now - _profileCacheAt > PROFILE_TTL) {
      _profileCache = Object.create(null);
      _profileCacheAt = now;
    }

    var need = [];
    var seen = Object.create(null);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      if (!id || seen[id]) continue;
      seen[id] = true;
      if (_profileCache[id]) out[id] = _profileCache[id];
      else need.push(id);
    }

    for (var s = 0; s < need.length; s += 50) {
      var chunk = need.slice(s, s + 50);
      try {
        var r = await sb.rpc('get_profiles', { p_ids: chunk });
        if (r.error || !r.data) continue;
        for (var k = 0; k < r.data.length; k++) {
          var row = r.data[k];
          _profileCache[row.id] = row;
          out[row.id] = row;
        }
      } catch (e) {
        console.warn('get_profiles failed:', e);
      }
    }
    return out;
  }

  /**
   * 生成头像 HTML：有图用 img，无图用昵称首字 + 稳定渐变
   * @param {object} user  { id, nick, avatar_url }
   * @param {object} [opts] { size, ring, className, nick, url }
   * @returns {string}
   */
  function avatarHtml(user, opts) {
    opts = opts || {};
    injectAvatarStyle();
    var size = Math.max(16, Math.min(240, Number(opts.size) || 40));
    var nick = (user && (user.nick || user.nickname)) || opts.nick || '';
    var raw = (user && (user.avatar_url || user.avatarUrl)) || opts.url || '';
    var src = avatarSrc(raw);
    var hue = avatarHue((user && user.id) || nick || 'kj');
    var cls = 'kj-av' + (opts.ring ? ' kj-av--ring' : '') + (opts.className ? ' ' + opts.className : '');
    var style = '--av-size:' + size + 'px;--av-fs:' + Math.round(size * 0.42) + 'px;--av-hue:' + hue;
    var avCached = src ? avCacheGet(src) : '';
    if (src && !avCached) avCacheFetch(src);
    var initialImg = (!src) ? avatarInitialImage(nick, hue) : '';
    var imgSrc = src ? (avCached || src) : initialImg;
    return '<span class="' + cls + '" style="' + style + '" aria-hidden="true">' +
      '<span class="kj-av__txt">' + escapeHtml(avatarInitial(nick)) + '</span>' +
      (imgSrc ? '<img src="' + escapeHtml(imgSrc) + '" alt=""' + (src ? ' loading="lazy" decoding="async"' : ' data-init="1"') + ' onerror="this.remove()">' : '') +
      '</span>';
  }

  /**
   * 给页面上已有的圆形头像元素填充内容（保留该元素原有尺寸与阴影）
   * 无自定义头像时回落为昵称首字
   * @param {Element} el
   * @param {object} user
   */
  function paintAvatar(el, user) {
    if (!el) return;
    injectAvatarStyle();
    var src = avatarSrc(user && (user.avatar_url || user.avatarUrl));
    var nick = (user && (user.nick || user.nickname)) || '';
    if (src) {
      el.classList.add('kj-av-host');
      var hit = avCacheGet(src);
      if (!hit) avCacheFetch(src);
      el.innerHTML = '<img class="kj-av-img" src="' + escapeHtml(hit || src) +
        '" alt="" loading="lazy" decoding="async" onerror="this.remove()">';
      if (nick) el.setAttribute('title', nick);
    } else {
      el.classList.remove('kj-av-host');
      var seed = (user && user.id) || nick || 'kj';
      var iniImg = avatarInitialImage(nick, avatarHue(seed));
      if (iniImg) {
        el.innerHTML = '<img class="kj-av-img" src="' + escapeHtml(iniImg) + '" alt="" data-init="1">';
      } else {
        el.textContent = avatarInitial(nick);
      }
      el.removeAttribute('title');
    }
  }

  // ====================== Toast 通知 ======================
  /**
   * 显示 Toast（自动移除旧 Toast）
   * @param {string} msg
   * @param {number} [duration=2500]
   */
  function toast(msg, duration) {
    var existing = document.querySelector('.kj-toast');
    if (existing) existing.remove();
    var t = document.createElement('div');
    t.className = 'kj-toast';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
    t.setAttribute('aria-atomic', 'true');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function() { t.remove(); }, duration || 2500);
  }

  /**
   * 注入 Toast 默认样式（页面 CSS 可覆盖 .kj-toast）
   */
  function injectToastStyle() {
    if (document.getElementById('kj-common-style')) return;
    var style = document.createElement('style');
    style.id = 'kj-common-style';
    // Apple spring entry animation — 使用 spring-bounce 曲线
    style.textContent = '.kj-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);padding:10px 24px;border-radius:20px;font-size:14px;z-index:9999;box-shadow:0 4px 16px rgba(0,0,0,0.15);animation:kjToastIn .35s cubic-bezier(.25,1.1,.35,1.15);background:var(--color-bg-glass-solid,var(--text-primary,#1d1d1f));color:var(--color-text-primary,var(--bg-body,#f5f5f7));border:1px solid var(--color-border,rgba(0,0,0,0.06))}@keyframes kjToastIn{from{opacity:0;transform:translateX(-50%) translateY(12px) scale(0.96)}}'
      + '.kj-netbar{position:fixed;top:0;left:0;right:0;z-index:10000;padding:9px 16px;text-align:center;font-size:13px;line-height:1.4;color:#fff;background:#c9302c;box-shadow:0 2px 10px rgba(0,0,0,.18);animation:kjNetIn .3s cubic-bezier(.25,1.1,.35,1.15) forwards}'
      + '.kj-netbar--online{background:#1f8f4e}'
      + '@keyframes kjNetIn{from{transform:translateY(-100%)}to{transform:translateY(0)}}'
      + '@media (prefers-reduced-motion:reduce){.kj-netbar{animation:none}}';
    document.head.appendChild(style);
  }

  // ====================== 网络状态提示 ======================
  /**
   * 断网时在页面顶部给出明确提示（否则保存 / 发送等操作会静默失败），
   * 网络恢复后提示自动消失。全站生效，不影响页面原有布局。
   */
  function initNetworkStatus() {
    if (typeof navigator === 'undefined' || !('onLine' in navigator)) return;
    var bar = null;
    var OFFLINE_MSG = '网络已断开，部分功能暂时不可用';
    // 顶部有固定导航时，把横幅放到导航下方，避免把菜单盖住
    function placeBar() {
      if (!bar) return;
      var top = 0;
      try {
        var nav = document.querySelector('.top-menu');
        if (nav) {
          var cs = getComputedStyle(nav);
          if (cs.position === 'fixed' || cs.position === 'sticky') {
            var r = nav.getBoundingClientRect();
            if (r.bottom > 0 && r.bottom < window.innerHeight) top = Math.round(r.bottom);
          }
        }
      } catch (e) {}
      bar.style.top = top + 'px';
    }
    function show(msg, online) {
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'kj-netbar';
        bar.setAttribute('role', 'status');
        bar.setAttribute('aria-live', 'polite');
        document.body.appendChild(bar);
        window.addEventListener('resize', placeBar);
      }
      bar.textContent = msg;
      bar.className = 'kj-netbar' + (online ? ' kj-netbar--online' : '');
      placeBar();
    }
    function hide() {
      if (!bar) return;
      window.removeEventListener('resize', placeBar);
      bar.remove();
      bar = null;
    }
    window.addEventListener('offline', function () { show(OFFLINE_MSG, false); });
    window.addEventListener('online', function () {
      show('网络已恢复', true);
      setTimeout(hide, 2200);
    });
    if (navigator.onLine === false) show(OFFLINE_MSG, false);
  }

  // ====================== Apple Smooth Scroll ======================
  /**
   * 使用 Apple 风格减速平滑滚动到目标元素
   * 模拟 UIScrollView deceleration: behavior: 'smooth' + 弹簧补充
   * @param {string|Element} target - 目标选择器或元素
   * @param {object} [opts]
   * @param {number} [opts.offset=0] - 偏移量（如固定 header 高度）
   * @param {string} [opts.behavior='smooth'] - 滚动行为
   */
  function smoothScrollTo(target, opts) {
    opts = opts || {};
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) return;
    var top = el.getBoundingClientRect().top + window.pageYOffset - (opts.offset || 56);
    try {
      window.scrollTo({ top: top, behavior: opts.behavior || 'smooth' });
    } catch(e) {
      window.scrollTo(0, top);
    }
  }

  // ====================== 全局交互反馈（Apple: pointerdown 即时响应） ======================
  /**
   * 为所有交互元素注入 :active 即时反馈
   * CSS 已处理 scale(0.97)，此处添加 pointer 捕获确保拖拽时不丢失反馈
   */
  function initGlobalFeedback() {
    // 防止移动端长按弹出菜单干扰交互
    document.addEventListener('contextmenu', function(e) {
      if (e.target.closest('.btn, .card, .menu-item, [role="button"], .conv-item, .game-card')) {
        // 仅在移动端预防长按菜单
        if ('ontouchstart' in window) e.preventDefault();
      }
    }, { passive: false });

    // 全局 pointerdown 添加即时高亮（配合 :active）
    document.addEventListener('pointerdown', function(e) {
      var el = e.target.closest('.btn, .menu-item, .card, .game-card, .conv-item, [role="button"]');
      if (el) {
        el.style.transition = 'transform 80ms cubic-bezier(0.23,0.01,0,1)';
      }
    }, { passive: true });
  }

  // ====================== 滚动边缘渐变遮罩 ======================
  /**
   * 为滚动容器自动添加顶部/底部渐变遮罩（Apple 风格：替代硬分割线）
   * @param {string|Element} container - 滚动容器选择器或元素
   */
  function applyScrollEdgeMask(container) {
    if (typeof container === 'string') container = document.querySelector(container);
    if (!container) return;

    function update() {
      var hasTop = container.scrollTop > 4;
      var hasBottom = container.scrollTop + container.clientHeight < container.scrollHeight - 4;
      container.style.maskImage = [
        hasTop ? 'linear-gradient(to bottom, transparent 0%, black 20px)' : 'none',
        hasBottom ? 'linear-gradient(to top, transparent 0%, black 20px)' : 'none'
      ].filter(Boolean).join(', ') || 'none';
      container.style.webkitMaskImage = container.style.maskImage;
    }

    container.addEventListener('scroll', update, { passive: true });
    update();
  }

  // ====================== 主题系统（三模式：自动/浅色/深色） ======================
  /**
   * 获取系统是否为深色模式
   */
  function getSystemDark() {
    return global.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  /**
   * 当前实际是否深色
   */
  function isActuallyDark() {
    var mode = safeStorage.getItem('theme');
    return mode === 'dark' || (!mode && getSystemDark());
  }

  /**
   * 更新主题 UI（DOM 无关，返回状态供页面使用）
   * @returns {{dark: boolean, mode: string}} mode: 'auto'|'light'|'dark'
   */
  function getThemeState() {
    var mode = safeStorage.getItem('theme') || 'auto';
    var dark = mode === 'dark' || (mode === 'auto' && getSystemDark());
    return { dark: dark, mode: mode };
  }

  /**
   * 应用主题到 document 和 meta theme-color
   * @param {string} [themeColorLight='#f5f5f7']
   * @param {string} [themeColorDark='#000']
   */
  function applyTheme(themeColorLight, themeColorDark) {
    var state = getThemeState();
    var root = document.documentElement;
    var metaTheme = document.querySelector('meta[name="theme-color"]');

    root.dataset.theme = state.dark ? 'dark' : '';
    if (metaTheme) {
      metaTheme.content = state.dark ? (themeColorDark || '#000') : (themeColorLight || '#f5f5f7');
    }
    return state;
  }

  /**
   * 获取主题按钮应显示的图标 HTML
   * @param {string} [mode] - 可选，不传则自动读取 localStorage
   * @returns {string} Font Awesome icon HTML
   */
  function getThemeIcon(mode) {
    var m = mode || safeStorage.getItem('theme');
    if (m === 'dark') return '<i class="fas fa-sun"></i>';
    if (m === 'light') return '<i class="fas fa-moon"></i>';
    return '<i class="fas fa-circle-half-stroke"></i>';
  }

  /**
   * 切换主题（循环：自动 → 浅色 → 深色 → 自动）
   * @returns {{dark: boolean, mode: string}} 新状态
   */
  function toggleTheme() {
    var mode = safeStorage.getItem('theme');
    if (!mode) safeStorage.setItem('theme', 'light');
    else if (mode === 'light') safeStorage.setItem('theme', 'dark');
    else safeStorage.removeItem('theme');
    return getThemeState();
  }

  /**
   * 监听系统主题变化
   * @param {function} callback - 回调函数
   */
  function onSystemThemeChange(callback) {
    global.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', callback);
  }

  // ====================== 账号偏好（本地 ⇄ 云端） ======================
  /**
   * 三项跨设备有意义的偏好：主题、阅读字号、首页资讯组件是否被移除。
   *
   * 生命周期：
   *   · 未登录 → 只写本地，并打 touched 标记（登录时才知道要不要问用户合并）
   *   · 已登录 → 改动后防抖 1.2 秒推到 user_prefs
   *   · 退出   → 清空本地，回到默认，换个人用这台机器看不到上一个人的设置
   *
   * 首页组件「布局」不在这里：它有自己的 home_layouts 表与 RPC，
   * 由首页自己同步，避免两套机制互相覆盖。
   */
  var PREF_META_KEY = 'kj_prefs_meta';
  var PREF_KEY_MAP = { theme: 1, kj_read_fs: 1, kj_news_dismissed_v1: 1 };
  var LAYOUT_PREFIX = 'kj_home_layout_v1_';

  var _prefsSb = null;
  var _prefsTimer = null;
  var _prefsApplying = false;   // 应用云端值时抑制写入钩子，避免回环
  var _prefsLast = '';

  function prefReadMeta() {
    try {
      var v = JSON.parse(safeStorage.getItem(PREF_META_KEY) || '{}');
      return { touched: v && v.touched === true, ts: Number(v && v.ts) || 0 };
    } catch (e) { return { touched: false, ts: 0 }; }
  }

  function prefMarkTouched() {
    try {
      safeStorage.setItem(PREF_META_KEY, JSON.stringify({ touched: true, ts: Date.now() }));
    } catch (e) {}
  }

  function prefClearMeta() {
    try { safeStorage.removeItem(PREF_META_KEY); } catch (e) {}
  }

  /** 本地当前的三项偏好 */
  function readLocalPrefs() {
    var fs = parseInt(safeStorage.getItem('kj_read_fs') || '1', 10);
    if (!(fs >= 0 && fs <= 2)) fs = 1;
    return {
      theme: safeStorage.getItem('theme') || 'auto',
      read_fs: fs,
      news_dismissed: safeStorage.getItem('kj_news_dismissed_v1') === '1' ? 1 : 0
    };
  }

  /** 只改 DOM 的深色标记；各页底色不同，具体 color 仍由页面自己的 applyTheme 决定 */
  function refreshThemeDom() {
    try {
      var st = getThemeState();
      document.documentElement.dataset.theme = st.dark ? 'dark' : '';
    } catch (e) {}
  }

  function applyLocalPrefs(p) {
    if (!p) return;
    var t = p.theme;
    if (t === 'light' || t === 'dark') safeStorage.setItem('theme', t);
    else if (t === 'auto') safeStorage.removeItem('theme');

    if (p.read_fs != null) {
      var v = Number(p.read_fs);
      if (v >= 0 && v <= 2) safeStorage.setItem('kj_read_fs', String(v));
    }
    if (p.news_dismissed === 1 || p.news_dismissed === true) {
      safeStorage.setItem('kj_news_dismissed_v1', '1');
    } else if (p.news_dismissed === 0 || p.news_dismissed === false) {
      safeStorage.removeItem('kj_news_dismissed_v1');
    }
    refreshThemeDom();
  }

  /**
   * 写入钩子：任何页面改动三项偏好之一都会走到这里。
   * 由 safeStorage.setItem / removeItem 调用。
   */
  function onPrefKeyWritten(k) {
    if (_prefsApplying || !PREF_KEY_MAP[k]) return;
    if (_prefsSb) {
      clearTimeout(_prefsTimer);
      _prefsTimer = setTimeout(function () { pushPrefsNow(false); }, 1200);
    } else {
      prefMarkTouched();
    }
  }

  function prefEqual(a, b) {
    a = a || {}; b = b || {};
    return String(a.theme || 'auto') === String(b.theme || 'auto')
        && Number(a.read_fs == null ? 1 : a.read_fs) === Number(b.read_fs == null ? 1 : b.read_fs)
        && Number(a.news_dismissed || 0) === Number(b.news_dismissed || 0);
  }

  async function pushPrefsNow(force) {
    var sb = _prefsSb;
    if (!sb) return null;
    var p = readLocalPrefs();
    var sig = JSON.stringify(p);
    if (!force && sig === _prefsLast) return null;
    try {
      var r = await sb.rpc('save_prefs', { p_prefs: p, p_client_ts: Date.now() });
      if (r.error) throw r.error;
      var row = (r.data && r.data[0]) || null;
      if (row && row.applied === false && row.prefs) {
        // 另一台设备刚改过：以云端为准，本地跟着对齐
        _prefsApplying = true;
        applyLocalPrefs(row.prefs);
        _prefsApplying = false;
        _prefsLast = JSON.stringify(row.prefs);
      } else {
        _prefsLast = sig;
      }
      return row;
    } catch (e) {
      console.warn('save_prefs failed:', e);
      return null;
    }
  }

  /** 登录后调用：拉云端，决定静默采用还是询问合并 */
  async function initPrefsSync(sb) {
    if (!sb || _prefsSb) return;
    try {
      var sess = await sb.auth.getSession();
      var user = sess && sess.data && sess.data.session && sess.data.session.user;
      if (!user) return;
      _prefsSb = sb;

      var cloud = null;
      try {
        var r = await sb.rpc('get_prefs');
        if (!r.error && r.data && r.data[0]) cloud = r.data[0];
      } catch (e) { console.warn('get_prefs:', e); }

      var cp = (cloud && cloud.prefs) || null;
      var cloudHas = !!(cp && Object.keys(cp).length);
      var meta = prefReadMeta();
      var local = readLocalPrefs();

      if (meta.touched && cloudHas && !prefEqual(local, cp)) {
        showPrefsMerge(local, cp);
        return;
      }
      if (meta.touched && !cloudHas) {
        // 首次同步：把未登录时选的设置带上去
        await pushPrefsNow(true);
        prefClearMeta();
        return;
      }
      if (meta.touched) prefClearMeta();

      if (cloudHas) {
        _prefsApplying = true;
        applyLocalPrefs(cp);
        _prefsApplying = false;
        _prefsLast = JSON.stringify(cp);
      } else {
        _prefsLast = JSON.stringify(local);
      }
    } catch (e) {
      console.warn('initPrefsSync:', e);
    }
  }

  // ---------- 合并提示 ----------
  var PREF_LABEL = {
    theme: { auto: '跟随系统', light: '浅色', dark: '深色' },
    read_fs: { 0: '小', 1: '标准', 2: '大' },
    news_dismissed: { 0: '显示', 1: '已移除' }
  };

  function injectPrefsStyle() {
    if (document.getElementById('kj-prefs-style')) return;
    var st = document.createElement('style');
    st.id = 'kj-prefs-style';
    st.textContent = [
      '.kj-pm-overlay{position:fixed;inset:0;z-index:9100;display:grid;place-items:center;padding:20px;',
      '  background:rgba(0,0,0,.42);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);',
      '  animation:kjPmFade .2s ease both}',
      '@keyframes kjPmFade{from{opacity:0}}',
      '@keyframes kjPmUp{from{opacity:0;transform:translateY(12px) scale(.98)}}',
      '.kj-pm-card{width:100%;max-width:380px;background:#fff;color:#1d1d1f;border-radius:20px;padding:24px 22px 18px;',
      '  box-shadow:0 24px 60px rgba(0,0,0,.28);animation:kjPmUp .28s cubic-bezier(.2,.8,.2,1) both}',
      'html[data-theme="dark"] .kj-pm-card{background:#1c1c1e;color:#f5f5f7}',
      '.kj-pm-card h3{font-size:16.5px;font-weight:650;margin:0 0 6px;text-align:center}',
      '.kj-pm-tip{font-size:12.5px;line-height:1.65;color:#8e8e93;margin:0 0 16px;text-align:center}',
      '.kj-pm-head,.kj-pm-row{display:grid;grid-template-columns:1fr 78px 78px;align-items:center;gap:4px}',
      '.kj-pm-head{font-size:11px;color:#8e8e93;padding:0 2px 6px;border-bottom:1px solid rgba(128,128,128,.18)}',
      '.kj-pm-head span:not(:first-child),.kj-pm-v{text-align:center}',
      '.kj-pm-row{font-size:13.5px;padding:9px 2px;border-bottom:1px solid rgba(128,128,128,.12)}',
      '.kj-pm-k{color:#8e8e93}',
      '.kj-pm-cloud{color:#8e8e93}',
      '.kj-pm-row .kj-pm-v:not(.kj-pm-cloud){font-weight:600}',
      '.kj-pm-acts{display:flex;gap:10px;margin-top:18px}',
      '.kj-pm-btn{flex:1;padding:11px 8px;border-radius:999px;border:1px solid rgba(128,128,128,.3);',
      '  background:transparent;color:inherit;font-size:13.5px;font-weight:500;font-family:inherit;cursor:pointer}',
      '.kj-pm-btn.is-primary{background:#0a84ff;border-color:transparent;color:#fff}',
      '.kj-pm-btn:active{transform:scale(.97)}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  function showPrefsMerge(local, cloud) {
    if (document.getElementById('kjPrefsMerge')) return;
    // 两个弹层都在 9000+，同时出现会互相压住；先收掉更新提示（未标记已读，下次还会提示）
    try {
      var rel = document.getElementById('kjReleaseModal');
      if (rel && rel.parentNode) rel.parentNode.removeChild(rel);
    } catch (e) {}
    injectPrefsStyle();

    var rows = [];
    function add(label, lv, cv) {
      if (lv === cv) return;
      rows.push('<div class="kj-pm-row"><span class="kj-pm-k">' + label + '</span>' +
        '<span class="kj-pm-v">' + lv + '</span>' +
        '<span class="kj-pm-v kj-pm-cloud">' + cv + '</span></div>');
    }
    add('主题',
        PREF_LABEL.theme[local.theme] || '跟随系统',
        PREF_LABEL.theme[cloud.theme] || '跟随系统');
    add('阅读字号',
        PREF_LABEL.read_fs[local.read_fs] || '标准',
        PREF_LABEL.read_fs[Number(cloud.read_fs == null ? 1 : cloud.read_fs)] || '标准');
    add('首页资讯',
        PREF_LABEL.news_dismissed[local.news_dismissed] || '显示',
        PREF_LABEL.news_dismissed[Number(cloud.news_dismissed || 0)] || '显示');

    if (!rows.length) { prefClearMeta(); return; }

    var html = '<div class="kj-pm-overlay" id="kjPrefsMerge">' +
      '<div class="kj-pm-card" role="dialog" aria-modal="true" aria-labelledby="kjPmTitle">' +
        '<h3 id="kjPmTitle">未登录时调过这些设置</h3>' +
        '<p class="kj-pm-tip">这些改动还没同步到账号。<br>要合并，还是用账号里已有的设置？</p>' +
        '<div class="kj-pm-head"><span></span><span>本机</span><span>账号</span></div>' +
        rows.join('') +
        '<div class="kj-pm-acts">' +
          '<button type="button" class="kj-pm-btn" id="kjPmCloud">用账号设置</button>' +
          '<button type="button" class="kj-pm-btn is-primary" id="kjPmMerge">合并我的</button>' +
        '</div>' +
      '</div></div>';
    document.body.insertAdjacentHTML('beforeend', html);

    var ov = document.getElementById('kjPrefsMerge');
    function close() { if (ov && ov.parentNode) ov.parentNode.removeChild(ov); }

    document.getElementById('kjPmCloud').addEventListener('click', function () {
      _prefsApplying = true;
      applyLocalPrefs(cloud);
      _prefsApplying = false;
      _prefsLast = JSON.stringify(cloud);
      prefClearMeta();
      close();
      KJ.toast('已使用账号里的设置');
    });

    document.getElementById('kjPmMerge').addEventListener('click', function () {
      prefClearMeta();
      close();
      pushPrefsNow(true).then(function (row) {
        if (row) KJ.toast('已把本机设置合并到账号');
      });
    });

    ov.addEventListener('click', function (e) {
      if (e.target === ov) {          // 点遮罩＝暂不决定，保留本地，下次再问
        close();
      }
    });
  }

  /** 清空本地偏好（不碰登录凭证、游戏成绩、编辑器草稿、本机登录记录） */
  function clearLocalPrefs() {
    _prefsApplying = true;
    try {
      safeStorage.removeItem('theme');
      safeStorage.removeItem('kj_read_fs');
      safeStorage.removeItem('kj_news_dismissed_v1');
      safeStorage.removeItem(PREF_META_KEY);
      var del = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(LAYOUT_PREFIX) === 0) del.push(k);
      }
      for (var j = 0; j < del.length; j++) localStorage.removeItem(del[j]);
    } catch (e) {}
    _prefsApplying = false;
    refreshThemeDom();
  }

  function detachPrefs() {
    clearTimeout(_prefsTimer);
    _prefsSb = null;
    _prefsLast = '';
  }

  // ====================== 移动端汉堡菜单 ======================
  /**
   * 为移动端汉堡菜单绑定事件
   * @param {string} hamburgerSelector
   * @param {string} menuSelector
   */
  function setupMobileMenu(hamburgerSelector, menuSelector) {
    var hamburger = document.querySelector(hamburgerSelector);
    var menu = document.querySelector(menuSelector);
    if (!hamburger || !menu) return;

    if (!hamburger.getAttribute('aria-label')) hamburger.setAttribute('aria-label', '菜单');
    if (menu.id) hamburger.setAttribute('aria-controls', menu.id);
    hamburger.setAttribute('aria-expanded', menu.classList.contains('open') ? 'true' : 'false');

    function setOpen(open) {
      menu.classList.toggle('open', open);
      hamburger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    hamburger.addEventListener('click', function(e) {
      e.stopPropagation();
      setOpen(!menu.classList.contains('open'));
    });

    document.addEventListener('click', function(e) {
      if (!hamburger.contains(e.target) && !menu.contains(e.target)) {
        setOpen(false);
      }
    });

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && menu.classList.contains('open')) {
        setOpen(false);
        try { hamburger.focus(); } catch (err) {}
      }
    });

    window.addEventListener('resize', function() {
      if (window.innerWidth > 980 && menu.classList.contains('open')) setOpen(false);
    });
  }

  // ====================== 导航栏滚动材质（Apple: 滚动时变实） ======================
  /**
   * 监听页面滚动，给导航栏添加 scrolled 状态：
   * 滚动超过阈值后，玻璃材质变实 + 阴影加深，替代硬分割线。
   */
  function setupNavScrollEffect() {
    var menuBar = document.querySelector('.menu-bar');
    if (!menuBar || menuBar._kjNavScrollBound) return;
    menuBar._kjNavScrollBound = true;

    var lastState = false;
    function update() {
      var scrolled = (window.scrollY || document.documentElement.scrollTop) > 12;
      if (scrolled !== lastState) {
        lastState = scrolled;
        menuBar.classList.toggle('scrolled', scrolled);
      }
    }
    // 使用 rAF 节流，避免滚动性能抖动
    var ticking = false;
    function onScroll() {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(function() { update(); ticking = false; });
      }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    update();
  }

  // ====================== 开放重定向防护 ======================
  /**
   * 安全重定向 URL 校验
   * @param {string} raw - 原始 URL
   * @param {string} [fallback='/'] - 默认跳转
   * @returns {string}
   */
  function safeRedirect(raw, fallback) {
    var def = fallback || '/';
    if (!raw) return def;
    try {
      var u = new URL(raw, location.origin);
      if (u.origin === location.origin && !raw.startsWith('//')) return raw;
    } catch(e) {}
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    return def;
  }

  // ====================== 错误格式化 ======================
  function formatSupabaseError(err) {
    var msg = typeof err === 'string' ? err : (err?.message || err?.toString() || '未知错误');
    if (msg.includes('Invalid login credentials')) return '邮箱或密码错误';
    if (msg.includes('Email not confirmed')) return '邮箱未验证';
    if (msg.includes('already registered') || msg.includes('already exists')) return '该邮箱已被注册';
    // 检测注册功能是否被关闭（Supabase 控制台可禁用注册）
    if (/sign\s*ups?\s*(are\s*)?not\s*allowed|sign\s*ups?\s*(are\s*)?disabled|sign\s*up\s*(is\s*)?disabled|registration\s*(is\s*)?disabled|signups?\s*not\s*enabled/i.test(msg)) {
      return '暂时关闭注册功能，请联系管理员：LinLyndon153@163.com';
    }
    if (msg.includes('429')) return '请求频繁，请稍后重试';
    // 网络层失败（请求根本没到服务器）：给出可操作的提示，而不是抛英文原文
    if (/failed to fetch|networkerror|load failed|fetch failed|network request failed|err_network|err_connection|err_name_not_resolved|err_internet_disconnected/i.test(msg)) {
      return '网络连接失败，请检查网络后重试';
    }
    if (/timeout|timed out|aborted/i.test(msg)) return '连接超时，请稍后重试';
    if (msg.includes('JWT') || msg.includes('expired')) return '登录已过期，请重新登录';
    return msg;
  }

  // ====================== 下载（指定真实文件名） ======================
  /**
   * 跨域链接直接用 <a download> 会被浏览器忽略，最终按 URL 末段命名
   * （云盘对象名是编码后的路径，于是出现「文件名错乱、后缀丢失」）。
   * 这里先 fetch 成 Blob 再用同源 objectURL 下载；失败时退回给地址加
   * ?download= 让存储服务端返回 Content-Disposition。
   */
  async function downloadUrl(url, filename) {
    var name = String(filename || '文件').replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 180) || '文件';
    if (!url) { toast('下载地址无效'); return false; }
    try {
      var res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var blob = await res.blob();
      var obj = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = obj;
      a.download = name;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(obj); }, 10000);
      return true;
    } catch (e) {
      try {
        var u = new URL(url, location.href);
        u.searchParams.set('download', name);
        var link = document.createElement('a');
        link.href = u.toString();
        link.target = '_blank';
        link.rel = 'noopener';
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return true;
      } catch (_) {
        toast('下载失败，请稍后重试');
        return false;
      }
    }
  }

  // ====================== 站点更新提示 ======================
  var RELEASE_SEEN_KEY = 'kj_release_seen';

  function injectReleaseStyle() {
    if (document.getElementById('kj-release-style')) return;
    var st = document.createElement('style');
    st.id = 'kj-release-style';
    st.textContent = [
      '.kj-rel-overlay{position:fixed;inset:0;z-index:9000;display:flex;align-items:center;justify-content:center;',
      'padding:20px;background:rgba(0,0,0,.34);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);',
      'animation:kjRelFade .22s ease both}',
      '@keyframes kjRelFade{from{opacity:0}}',
      '.kj-rel-card{width:100%;max-width:400px;max-height:82vh;overflow-y:auto;',
      'background:var(--color-bg-glass-solid,#fff);border-radius:22px;padding:26px 24px 20px;',
      'box-shadow:0 24px 60px rgba(0,0,0,.28);text-align:left;',
      'animation:kjRelPop .34s cubic-bezier(.2,.9,.25,1) both}',
      '@keyframes kjRelPop{from{transform:scale(.92) translateY(14px);opacity:0}}',
      '.kj-rel-badge{width:52px;height:52px;border-radius:16px;margin-bottom:14px;',
      'display:grid;place-items:center;font-size:22px;color:#fff;',
      'background:linear-gradient(135deg,#0a84ff,#5e5ce6);box-shadow:0 8px 22px rgba(10,132,255,.32)}',
      '.kj-rel-card h3{font-size:18px;font-weight:700;margin:0 0 5px;color:var(--color-text-primary,#1d1d1f);letter-spacing:-.01em}',
      '.kj-rel-sub{font-size:12px;color:var(--color-text-tertiary,#86868b);margin:0 0 16px}',
      '.kj-rel-list{margin:0 0 20px;padding:0;list-style:none}',
      '.kj-rel-list li{position:relative;padding-left:20px;margin-bottom:9px;font-size:13.5px;line-height:1.65;',
      'color:var(--color-text-secondary,#3a3a3c)}',
      '.kj-rel-list li::before{content:"";position:absolute;left:6px;top:9px;width:5px;height:5px;border-radius:50%;',
      'background:var(--color-accent-fill);opacity:.75}',
      '.kj-rel-btn{width:100%;padding:13px;border:none;border-radius:14px;background:var(--color-accent-fill);',
      'color:#fff;font-size:15px;font-weight:600;font-family:inherit;cursor:pointer;transition:transform .12s ease}',
      '.kj-rel-btn:active{transform:scale(.97)}',
      '.kj-rel-link{display:block;width:100%;margin-top:10px;padding:6px;background:none;border:none;',
      'color:var(--color-text-tertiary,#86868b);font-size:12.5px;font-family:inherit;cursor:pointer;text-decoration:none;text-align:center}',
      '.kj-rel-link:hover{color:var(--color-accent-strong)}'
    ].join('');
    document.head.appendChild(st);
  }

  function closeReleaseModal(rel) {
    var el = document.getElementById('kjReleaseModal');
    if (el) el.remove();
    if (rel && rel.version) {
      try { localStorage.setItem(RELEASE_SEEN_KEY, rel.version); } catch (e) {}
    }
  }

  function showReleaseModal(rel) {
    if (!rel || document.getElementById('kjReleaseModal')) return;
    injectReleaseStyle();

    var list = (rel.changes || []).map(function (c) {
      return '<li>' + escapeHtml(c) + '</li>';
    }).join('');
    var when = '';
    try {
      var d = new Date(rel.released_at);
      if (!isNaN(d)) when = ' · ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
    } catch (e) {}

    var html = '<div class="kj-rel-overlay" id="kjReleaseModal">' +
      '<div class="kj-rel-card" role="dialog" aria-modal="true" aria-labelledby="kjRelTitle">' +
        '<div class="kj-rel-badge"><i class="fas fa-wand-magic-sparkles"></i></div>' +
        '<h3 id="kjRelTitle">' + escapeHtml(rel.title || '网站已更新') + '</h3>' +
        '<p class="kj-rel-sub">版本 ' + escapeHtml(rel.version || '') + when + '</p>' +
        (list ? '<ul class="kj-rel-list">' + list + '</ul>' : '') +
        '<button type="button" class="kj-rel-btn" id="kjRelOk">知道啦</button>' +
        '<a class="kj-rel-link" href="/docs/#update-log">查看完整更新日志</a>' +
      '</div></div>';
    document.body.insertAdjacentHTML('beforeend', html);

    var ov = document.getElementById('kjReleaseModal');
    var card = ov.querySelector('.kj-rel-card');
    var okBtn = document.getElementById('kjRelOk');
    var logLink = ov.querySelector('.kj-rel-link');
    var prevFocus = document.activeElement;

    function markSeen() {
      if (rel && rel.version) {
        try { localStorage.setItem(RELEASE_SEEN_KEY, rel.version); } catch (e) {}
      }
    }
    function onKey(e) {
      if (e.key === 'Escape') { closeAll(); return; }
      if (e.key !== 'Tab' || !card) return;
      var items = Array.prototype.filter.call(
        card.querySelectorAll('button, a[href]'),
        function (el) { return !el.disabled && el.offsetParent !== null; }
      );
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function closeAll() {
      document.removeEventListener('keydown', onKey);
      closeReleaseModal(rel);
      try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } catch (e) {}
    }

    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', function (e) { if (e.target === ov) closeAll(); });
    okBtn.addEventListener('click', closeAll);
    if (logLink) logLink.addEventListener('click', markSeen);
    try { okBtn.focus({ preventScroll: true }); } catch (e) {}
  }

  /**
   * 检查是否有新版本；与上次看到的版本不同则弹窗
   * 登录页、站内信页不打扰
   */
  function initReleaseNotice() {
    var p = (global.location && global.location.pathname) || '/';
    // 只在「浏览类」页面提示；聊天 / 登录 / 管理后台等操作页不打断
    // 游戏内页（rps / dino / snake …）不弹，避免打断对战与邀请弹窗
    var ALLOW = [/^\/$/, /^\/news\//, /^\/discuss\//, /^\/game\/$/, /^\/game\/rank\//, /^\/docs\//,
                 /^\/u\//, /^\/settings\//, /^\/cloud\//];
    var allowed = false;
    for (var i = 0; i < ALLOW.length; i++) { if (ALLOW[i].test(p)) { allowed = true; break; } }
    if (!allowed) return;

    var attempt = 0;
    var run = function () {
      var sb = null;
      try { sb = createSupabase(); } catch (e) {}
      if (!sb) {
        // 首页是动态加载 SDK 的，弱网下可能要十几秒；给足 40 次（约 28 秒）
        if (attempt++ < 40) setTimeout(run, 700);
        return;
      }
      // 只在已登录时提示：访客不需要知道"更新了什么"
      if (!hasStoredAuth()) return;
      sb.auth.getSession().then(function (sess) {
        if (!sess || !sess.data || !sess.data.session) return;
        return sb.rpc('latest_release').then(function (r) {
          if (r.error || !r.data || !r.data.length) return;
          var rel = r.data[0];
          var seen = '';
          try { seen = localStorage.getItem(RELEASE_SEEN_KEY) || ''; } catch (e) {}
          if (seen === rel.version) return;
          setTimeout(function () { showReleaseModal(rel); }, 900);
        });
      }).catch(function () {});
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 800); });
    } else {
      setTimeout(run, 800);
    }
  }

  // ====================== 日期格式化 ======================
  function formatDate(iso) {
    if (!iso) return '--';
    var d = new Date(iso);
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }) +
      ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  // ====================== 服务预热（仅在需要时调用） ======================
  /**
   * 后台预热 REST API 和 Auth 服务，减少冷启动延迟。
   * 注意：不预热 verify-captcha Edge Function，避免发送无效 token 触发 hCaptcha 限流！
   */
  function warmUpServices() {
    setTimeout(function() {
      var opts = { signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined };
      // 预热 REST：访问/rest/v1/ 根路径在任何权限下都返回 401，
      // 会让控制台一直挂着两条红色错误；改成对一个公开表取一行。
      fetch(SUPABASE_URL + '/rest/v1/posts?select=id&limit=1', {
        method: 'GET',
        headers: { 'apikey': SUPABASE_KEY },
        signal: opts.signal
      }).catch(function() {});
      // 预热 Auth：健康检查同样需要 apikey，否则 401
      fetch(SUPABASE_URL + '/auth/v1/health', {
        headers: { 'apikey': SUPABASE_KEY },
        signal: opts.signal
      }).catch(function() {});
    }, 3000);
  }

  // ====================== 设备记录 ======================
  // 防重入：同一 client 60 秒内只记录一次（SIGNED_IN 事件与页面显式调用会先后触发，避免双写）
  var _lastDeviceRecord = { sb: null, ts: 0 };
  /**
   * 记录登录设备到 Supabase + localStorage
   * @param {object} sb - Supabase 客户端实例
   */
  async function recordLoginDevice(sb) {
    if (!sb) return;
    var nowMs = Date.now();
    if (_lastDeviceRecord.sb === sb && nowMs - _lastDeviceRecord.ts < 60000) return;
    _lastDeviceRecord.sb = sb;
    _lastDeviceRecord.ts = nowMs;
    try {
      // 获取当前用户 ID
      var userId = null;
      try {
        var { data: { session } } = await sb.auth.getSession();
        if (session && session.user) userId = session.user.id;
      } catch(e) {}
      if (!userId) return; // 无用户则跳过（未登录状态）

      var ua = parseUA();
      var ip = '获取中...';
      try {
        // 经本站 Edge Function 获取真实 IP（SEC-006）
        // 不再请求任何第三方 IP 查询服务，
        // 避免把用户 IP 泄露给无关第三方，也减少对外部服务的依赖
        var ctrl = new AbortController();
        var timer = setTimeout(function() { ctrl.abort(); }, 4000);
        var resp = await fetch(SUPABASE_URL + '/functions/v1/client-ip', { signal: ctrl.signal });
        clearTimeout(timer);
        if (resp.ok) {
          var data = await resp.json();
          if (data && data.success && data.ip) ip = data.ip;
        }
      } catch(e) {}

      // 写入 Supabase（包含 user_id 和 logged_in_at）
      // 同一设备只保留最新一条：先删同设备旧记录再插入，
      // 否则每次访问都会新增一行（历史上曾累积到 600+ 行，设备列表失去意义）
      var now = new Date().toISOString();
      var browserLabel = ua.browser + (ua.osVer ? ' ' + ua.osVer : '');
      try {
        await sb.from('login_devices')
          .delete()
          .eq('user_id', userId)
          .eq('browser', browserLabel)
          .eq('os', ua.os);
      } catch(_) {}

      var { error } = await sb.from('login_devices').insert({
        user_id: userId,
        browser: browserLabel,
        os: ua.os,
        os_ver: ua.osVer || '',
        screen: ua.screen,
        ip: ip,
        logged_in_at: now
      });
      if (error) console.warn('Device record insert error:', error);

      // 同时保留 localStorage 记录（离线回退，同样按设备去重）
      try {
        var history = JSON.parse(localStorage.getItem('kjllin_login_history') || '[]');
        var rec = { browser: browserLabel, os: ua.os, time: now, ip: ip };
        history = history.filter(function(h) {
          return !(h && h.browser === rec.browser && h.os === rec.os);
        });
        history.push(rec);
        if (history.length > 20) history = history.slice(-20);
        localStorage.setItem('kjllin_login_history', JSON.stringify(history));
      } catch(e) {}
    } catch(e) {
      console.warn('recordLoginDevice failed:', e);
    }
  }

  function parseUA() {
    var u = navigator.userAgent;
    var b = 'Unknown';
    if (u.includes('Edg/')) b = 'Edge';
    else if (u.includes('Chrome/')) b = 'Chrome';
    else if (u.includes('Firefox/')) b = 'Firefox';
    else if (u.includes('Safari/') && !u.includes('Chrome/')) b = 'Safari';
    var os = 'Unknown', osVer = '';
    if (u.includes('Windows NT 10')) { os = 'Windows'; osVer = '10/11'; }
    else if (u.includes('Windows NT 6')) { os = 'Windows'; osVer = '7/8'; }
    else if (u.includes('Mac OS X')) { os = 'macOS'; var m1 = u.match(/Mac OS X ([0-9_]+)/); if (m1) osVer = m1[1].replace(/_/g, '.'); }
    else if (u.includes('Linux') && !u.includes('Android')) { os = 'Linux'; }
    else if (u.includes('Android')) { os = 'Android'; var m2 = u.match(/Android ([0-9.]+)/); if (m2) osVer = m2[1]; }
    else if (u.includes('iOS') || u.includes('iPhone') || u.includes('iPad')) { os = 'iOS'; var m3 = u.match(/OS ([0-9_]+)/); if (m3) osVer = m3[1].replace(/_/g, '.'); }
    var screen = '屏幕: ' + window.screen.width + '\u00d7' + window.screen.height + ', ' + navigator.language;
    return { browser: b, os: os, osVer: osVer, screen: screen };
  }

  // ====================== 统一导航栏 Auth 初始化 ======================
  // initNav 专用的模块级懒初始化单例 client（未传入 sb 时复用，避免每次调用都新建客户端）
  var _navSb = null;
  function getNavSupabase() {
    if (_navSb) return _navSb;
    // 统一走 createSupabase()：全站只允许存在一个 GoTrue 客户端。
    // 两个实例会各自持有内存 session 并争抢刷新，导致会话被清掉、用户被登出。
    if (_primaryClient) { _navSb = _primaryClient; return _navSb; }
    if (!global.supabase) return null;
    var shared = createSupabase();
    if (shared) { _navSb = shared; return shared; }
    try {
      _navSb = global.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          persistSession: true,
          storage: {
            getItem: function(k) { return safeStorage.getItem(k); },
            setItem: function(k, v) { safeStorage.setItem(k, v); },
            removeItem: function(k) { safeStorage.removeItem(k); }
          }
        }
      });
    } catch(e) { _navSb = null; }
    return _navSb;
  }

  /**
   * 初始化顶部导航栏的登录状态：隐藏/显示登出按钮、填充用户名
   * 解决全站 14+ 页面重复编写 auth UI 代码的问题
   * 
   * 使用方式（页面仅需一行）：
   *   KJ.initNav(sb);  // sb 为 Supabase 客户端，可选（不传则自动创建）
   * 
   * @param {object} [sb] - Supabase 客户端实例（可选）
   * @param {object} [opts]
   * @param {string} [opts.logoutBtn='#logoutBtn']  - 退出按钮选择器
   * @param {string} [opts.userTag='#userTag']      - 用户标签选择器
   * @param {string} [opts.loginUrl='/login/']       - 登录页路径
   * @param {string} [opts.homeUrl='/']              - 退出后跳转
   */
  /**
   * 自动高亮当前页面对应的导航项
   * 页面里手写的 active 容易漏改，这里按 pathname 统一计算一次
   */
  function markActiveNav() {
    try {
      var path = global.location.pathname.replace(/\/index\.html$/, '/');
      if (path.length > 1) path = path.replace(/\/$/, '');
      var links = document.querySelectorAll('.menu-item[href]');
      for (var i = 0; i < links.length; i++) {
        var a = links[i];
        var href = a.getAttribute('href') || '';
        if (href.charAt(0) !== '/') continue;
        var base = href.split('?')[0].replace(/\/index\.html$/, '/');
        if (base.length > 1) base = base.replace(/\/$/, '');
        var match;
        if (base === '' || base === '/') match = (path === '' || path === '/');
        else match = (path === base || path.indexOf(base + '/') === 0);
        if (match) {
          a.classList.add('active');
          a.setAttribute('aria-current', 'page');
        } else {
          a.classList.remove('active');
          a.removeAttribute('aria-current');
        }
      }
    } catch (e) {}
  }

  /**
   * 移动端下拉补齐「通知中心 / 设置」入口
   * 避免每个页面手工维护同样的菜单
   */
  /**
   * 全站补「资讯」入口（插在文章广场之后）
   * 新增栏目时只改这里，不必逐个修改 26 个页面的导航 HTML
   */
  function ensureNewsLinks() {
    try {
      var sets = document.querySelectorAll('.menu-bar, #mobileMenu');
      for (var i = 0; i < sets.length; i++) {
        var box = sets[i];
        if (!box || box.querySelector('a.menu-item[href="/news/"]')) continue;
        var anchor = box.querySelector('a.menu-item[href^="/discuss"]');
        if (!anchor) continue;                 // 该容器没有文章广场项，跳过
        var a = document.createElement('a');
        a.href = '/news/';
        a.className = 'menu-item';
        a.innerHTML = '<i class="fas fa-newspaper"></i> 资讯';
        anchor.parentNode.insertBefore(a, anchor.nextSibling);
      }
    } catch (e) {}
  }

  function ensureMobileLinks() {
    try {
      var dd = document.getElementById('mobileMenu');
      if (!dd) return;
      var existing = {};
      var links = dd.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        existing[(links[i].getAttribute('href') || '').replace(/\/$/, '')] = true;
      }
      var extras = [
        ['/notifications/', 'fa-bell', '通知中心'],
        ['/settings/', 'fa-gear', '设置']
      ];
      for (var j = 0; j < extras.length; j++) {
        var href = extras[j][0];
        if (existing[href.replace(/\/$/, '')]) continue;
        var a = document.createElement('a');
        a.href = href;
        a.className = 'menu-item';
        a.innerHTML = '<i class="fas ' + extras[j][1] + '"></i> ' + extras[j][2];
        dd.appendChild(a);
      }
    } catch (e) {}
  }

  /** 导航样式：移动端把「退出登录」收进下拉菜单，不再常驻顶栏 */
  function injectNavStyle() {
    if (document.getElementById('kj-nav-style')) return;
    var st = document.createElement('style');
    st.id = 'kj-nav-style';
    st.textContent = [
      '/* 移动端：顶栏退出按钮隐藏，改由下拉菜单提供 */',
      '@media (max-width: 980px) { #logoutBtn { display: none !important; } }',
      '#mobileMenu .mobile-logout {',
      '  display: none; width: 100%; text-align: left;',
      '  background: none; border: 0; border-radius: var(--radius-sm);',
      '  font: inherit; font-size: inherit; cursor: pointer;',
      '  color: var(--color-danger, #e5484d);',
      '}',
      '#mobileMenu .mobile-logout:active { background: var(--color-bg-hover); }',
      '@media (max-width: 980px) { #mobileMenu .mobile-logout.show { display: block; } }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  /** 在移动端下拉菜单末尾补一个「退出登录」（仅在登录时显示） */
  function ensureMobileLogout(onClick) {
    var menu = document.getElementById('mobileMenu');
    if (!menu) return null;
    var btn = menu.querySelector('.mobile-logout');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item mobile-logout';
      btn.innerHTML = '<i class="fas fa-right-from-bracket"></i> 退出登录';
      menu.appendChild(btn);
    }
    if (onClick && !btn._kjBound) {
      btn._kjBound = true;
      btn.addEventListener('click', onClick);
    }
    return btn;
  }

  function initNav(sb, opts) {
    opts = opts || {};
    injectNavStyle();

    // 偏好云同步与导航是否存在无关，放在最前面。
    // 首页的 SDK 是动态加载的，这里做几次重试等它到齐。
    (function bootPrefs() {
      var tries = 0;
      function tryInit() {
        var c = sb || getNavSupabase();
        if (c) { initPrefsSync(c); return; }
        if (tries++ < 40) setTimeout(tryInit, 500);
      }
      setTimeout(tryInit, 400);
    })();

    var logoutSel = opts.logoutBtn || '#logoutBtn';
    var userTagSel = opts.userTag || '#userTag';
    var loginUrl = opts.loginUrl || '/login/';
    var homeUrl = opts.homeUrl || '/';
    
    var logoutBtn = document.querySelector(logoutSel);
    var userTag = document.querySelector(userTagSel);
    
    // 如果页面没有导航栏，静默退出
    if (!logoutBtn && !userTag) return;

    // 导航栏滚动材质效果（Apple: 滚动时材质变实，而非硬分割线）
    setupNavScrollEffect();
    // 先补齐移动端入口，再统一计算高亮（新加的元素也要参与）
    ensureMobileLinks();
    ensureNewsLinks();
    markActiveNav();

    // 创建 Supabase 客户端（如果未传入；复用模块级懒初始化单例，而不是每次新建）
    if (!sb) sb = getNavSupabase();

    function mobileLogoutEl() { return document.querySelector('#mobileMenu .mobile-logout'); }

    function hideLogout() {
      if (logoutBtn) logoutBtn.style.display = 'none';
      var ml = mobileLogoutEl();
      if (ml) ml.classList.remove('show');
      // 未登录：菜单项恢复默认"个人主页"文案，userTag 位置显示登录按钮
      setProfileMenuItem(null);
      if (userTag) {
        userTag.style.display = '';
        var currentPath = encodeURIComponent(global.location.pathname + global.location.search);
        userTag.innerHTML = '<a href="/login/?redirect=' + currentPath + '" class="menu-item" style="color:var(--color-accent-strong);font-weight:600"><i class="fas fa-key"></i> 登录</a>';
      }
    }

    function showLogout() {
      if (logoutBtn) logoutBtn.style.display = '';
      var ml = mobileLogoutEl();
      if (ml) ml.classList.add('show');
    }

    // 头像缓存：uid → avatar_url（'' 表示确认没有）
    var avatarCache = {};
    var avatarPending = {};

    function fetchAvatar(user, nickOverride) {
      if (!user || !user.id || !sb) return;
      var uid = user.id;
      if (avatarCache[uid] !== undefined) {
        setProfileMenuItem(user, nickOverride, avatarCache[uid]);
        return;
      }
      if (avatarPending[uid]) return;
      avatarPending[uid] = true;
      sb.from('users').select('avatar_url').eq('id', uid).maybeSingle()
        .then(function(r) {
          avatarCache[uid] = (r && r.data && r.data.avatar_url) || '';
          setProfileMenuItem(user, nickOverride, avatarCache[uid]);
          if (!avatarCache[uid]) {
            ensureInitialAvatar(sb, uid).then(function(url) {
              if (!url) return;
              avatarCache[uid] = url;
              setProfileMenuItem(user, nickOverride, url);
            });
          }
        })
        .catch(function() {})
        .then(function() { avatarPending[uid] = false; });
    }

    // 将导航栏"个人主页"菜单项（桌面 + 移动下拉）显示为用户昵称 + 头像；user 为空时恢复默认文案
    function setProfileMenuItem(user, nickOverride, avatarUrl) {
      var items = document.querySelectorAll('a.menu-item[href^="/u/"]');
      if (!items.length) return;
      var nick = user ? (nickOverride || getDisplayNick(user)) : '';
      for (var i = 0; i < items.length; i++) {
        var a = items[i];
        if (user && nick) {
          var display = nick.length > 12 ? nick.slice(0, 12) + '…' : nick;
          var icon = avatarUrl
            ? avatarHtml({ id: user.id, nick: nick, avatar_url: avatarUrl }, { size: 18, className: 'kj-av--nav' })
            : '<i class="fas fa-circle-user"></i>';
          a.href = user.id ? '/u/?id=' + encodeURIComponent(user.id) : '/u/';
          a.innerHTML = icon + ' ' + escapeHtml(display);
          a.title = nick;
        } else {
          a.href = '/u/';
          a.innerHTML = '<i class="fas fa-circle-user"></i> 个人主页';
          a.removeAttribute('title');
        }
      }
    }

    function setUserTag(user, nickOverride) {
      // 昵称直接显示在"个人主页"菜单项中，userTag 不再单独显示昵称
      var known = user && user.id && avatarCache[user.id] !== undefined ? avatarCache[user.id] : undefined;
      setProfileMenuItem(user, nickOverride, known);
      if (user && known === undefined) fetchAvatar(user, nickOverride);
      if (userTag) {
        userTag.innerHTML = '';
        userTag.style.display = 'none';
      }
    }

    // 退出登录：先让服务端失效会话，网络慢也不卡住（1.2 秒兜底跳转）
    var _loggingOut = false;
    function doLogout() {
      if (_loggingOut) return;
      if (!confirm('确定退出登录？')) return;
      _loggingOut = true;
      var finished = false;
      function go() {
        if (finished) return;
        finished = true;
        clearAuthLocal();
        global.location.href = homeUrl;
      }
      try {
        if (sb) sb.auth.signOut().then(go).catch(go);
        else go();
      } catch (e) { go(); }
      setTimeout(go, 1200);
    }

    ensureMobileLogout(doLogout);
    if (logoutBtn && !logoutBtn._kjNavBound) {
      logoutBtn._kjNavBound = true;
      logoutBtn.addEventListener('click', doLogout);
    }

    // 先从 localStorage 立即显示（无闪烁）
    var storedUser = getStoredUser(sb);
    if (storedUser) {
      showLogout();
      setUserTag(storedUser);
    } else {
      hideLogout();
    }

    // 然后从 Supabase 异步确认（修正可能的偏差）
    if (sb) {
      sb.auth.onAuthStateChange(function(event, session) {
        if (session && session.user) {
          showLogout();
          setUserTag(session.user);
          // CPOAuth 等第三方登录可能没有 user_metadata.nick — 尝试从 identities 获取
          if (!session.user.user_metadata?.nick && !session.user.email) {
            sb.auth.getUserIdentities().then(function(idResp) {
              var identities = idResp?.data?.identities;
              if (identities && identities.length) {
                var idName = identities[0].identity_data?.user_name
                  || identities[0].identity_data?.full_name
                  || identities[0].identity_data?.name
                  || identities[0].identity_data?.email?.split('@')[0];
                if (idName) setUserTag(session.user, idName);
              }
            }).catch(function() {});
          }
        } else {
          hideLogout();
        }
      });
      sb.auth.getSession().then(function(r) {
        if (r?.data?.session?.user) {
          showLogout();
          setUserTag(r.data.session.user);
        } else {
          hideLogout();
        }
      }).catch(function() {
        // 网络失败时保留 localStorage 的检测结果
      });
    }

    // 初始化站内信横幅 + 通知铃铛 + 全站公告
    if (sb) initMessageBanner(sb);
    if (sb) initNotificationBell(sb);
    if (sb) initAnnouncement(sb);
  }

  /**
   * 从 localStorage 读取当前用户信息
   * @param {object} [sb] - 可选 Supabase 客户端
   * @returns {object|null}
   */
  function getStoredUser(sb) {
    try {
      var now = Date.now();
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (key && key.indexOf('sb-') === 0 && key.indexOf('auth-token') !== -1) {
          var val = JSON.parse(localStorage.getItem(key));
          if (val && val.user) {
            // 注意：不要因为 access token 过期就删除凭证。
            // access token 只有 1 小时，refresh token 仍可无限续期；
            // 删掉整条记录等于把用户踢下线（这正是「保持登录留不住」的根因之一）。
            // 只有连 refresh token 都没有时，才算彻底失效。
            var expired = val.expires_at && (val.expires_at * 1000 <= now);
            if (expired && !val.refresh_token) {
              try { localStorage.removeItem(key); } catch (e) {}
              return null;
            }
            return val.user;
          }
        }
      }
    } catch(e) {}
    return null;
  }

  /**
   * 获取用户展示昵称（支持 CPOAuth 等第三方登录）
   * @param {object} user - Supabase user 对象
   * @returns {string}
   */
  function getDisplayNick(user) {
    if (!user) return '用户';
    // 1. 自定义昵称
    if (user.user_metadata?.nick) return user.user_metadata.nick;
    // 2. CPOAuth/OAuth username
    if (user.user_metadata?.user_name) return user.user_metadata.user_name;
    // 3. CPOAuth/OAuth full_name  
    if (user.user_metadata?.full_name) return user.user_metadata.full_name;
    if (user.user_metadata?.name) return user.user_metadata.name;
    // 4. Email 前缀
    if (user.email) return user.email.split('@')[0];
    return '用户';
  }
  /**
   * 初始化站内信横幅通知（全站通用，在 /chat 页面自动隐藏）
   * 
   * 使用方式：
   *   页面加载 Supabase 后调用 KJ.initMessageBanner(sb)
   *   支持 Realtime 实时推送新消息时弹出横幅
   * 
   * @param {object} sb - Supabase 客户端实例
   * @param {object} [opts]
   * @param {string} [opts.chatPath='/chat'] - 站内信页面路径
   */
  var _bannerState = { channel: null, currentUnread: 0, sb: null };
  var BANNER_WATERMARK_KEY = 'kj_pm_banner_watermark';

  /**
   * 读取横幅"未读水位"：用户叉掉横幅时记录当时的未读数，
   * 只有未读数超过该水位（出现了新的未读消息）才会再次提醒
   */
  function getBannerWatermark() {
    var v = parseInt(safeStorage.getItem(BANNER_WATERMARK_KEY) || '0', 10);
    return (isNaN(v) || v < 0) ? 0 : v;
  }

  function initMessageBanner(sb, opts) {
    opts = opts || {};
    var chatPath = opts.chatPath || '/chat';

    // 在 /chat 页面本身不显示横幅
    if (global.location.pathname.indexOf(chatPath) === 0) return;

    _bannerState.sb = sb;

    // 初始检查未读消息
    checkAndShowBanner(sb, chatPath);

    // 订阅 Realtime：新消息到达时更新横幅
    try {
      if (_bannerState.channel) _bannerState.channel.unsubscribe();
      _bannerState.channel = sb
        .channel('kj_banner_pm')
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'private_messages' },
          function(payload) {
            // 只处理发给当前用户的消息
            var msg = payload.new || {};
            getCurrentUserId(sb).then(function(uid) {
              if (msg.recipient_id === uid) {
                // 有新消息，重新检查未读数
                checkAndShowBanner(sb, chatPath);
              }
            }).catch(function() {});
          }
        )
        .subscribe();
    } catch(e) {
      console.warn('Message banner realtime subscribe failed:', e);
    }
  }

  /**
   * 获取当前登录用户 ID
   */
  async function getCurrentUserId(sb) {
    try {
      var { data: { session } } = await sb.auth.getSession();
      return session && session.user ? session.user.id : null;
    } catch(e) { return null; }
  }

  /**
   * 检查未读消息并显示/更新横幅
   */
  async function checkAndShowBanner(sb, chatPath) {
    if (global.location.pathname.indexOf(chatPath) === 0) return;

    try {
      var uid = await getCurrentUserId(sb);
      if (!uid) { removeBanner(); return; }

      var { count, error } = await sb
        .from('private_messages')
        .select('*', { count: 'exact', head: true })
        .eq('recipient_id', uid)
        .or('read.eq.false,read.is.null');

      if (error) { removeBanner(); return; }

      var unread = count || 0;
      _bannerState.currentUnread = unread;

      if (unread === 0) {
        // 未读清零时重置水位
        if (getBannerWatermark() !== 0) safeStorage.setItem(BANNER_WATERMARK_KEY, '0');
        removeBanner();
      } else if (unread > getBannerWatermark()) {
        // 有超过水位的新未读 → 显示/更新横幅
        showBanner(unread, chatPath);
      } else {
        // 用户已叉掉，且没有新的未读 → 不再出现
        removeBanner();
      }
    } catch(e) {
      removeBanner();
    }
  }

  /**
   * 显示横幅
   */
  function showBanner(unread, chatPath) {
    // 移除旧横幅
    var existing = document.getElementById('kj-msg-banner');
    if (existing) {
      existing.querySelector('.kj-banner-count').textContent = unread > 99 ? '99+' : unread;
      existing.style.display = '';
      return;
    }

    var banner = document.createElement('div');
    banner.id = 'kj-msg-banner';
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'polite');

    var countText = unread > 99 ? '99+' : unread;
    var msgText = '您有 ' + countText + ' 条未读站内信';

    banner.innerHTML =
      '<div class="kj-banner-inner">' +
        '<div class="kj-banner-left">' +
          '<i class="fas fa-envelope kj-banner-icon"></i>' +
          '<span class="kj-banner-text">' + escapeHtml(msgText) + '</span>' +
        '</div>' +
        '<div class="kj-banner-right">' +
          '<a href="' + chatPath + '" class="kj-banner-action">查看</a>' +
          '<button class="kj-banner-close" aria-label="关闭通知" title="关闭">' +
            '<i class="fas fa-times"></i>' +
          '</button>' +
        '</div>' +
      '</div>';

    // 关闭按钮
    banner.querySelector('.kj-banner-close').addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      dismissBanner();
    });

    // 插入 body 最前面
    document.body.insertBefore(banner, document.body.firstChild);

    // 动画入场（延迟一帧确保 DOM 就绪）
    requestAnimationFrame(function() {
      requestAnimationFrame(function() {
        banner.classList.add('kj-banner-visible');
      });
    });

    // 调整页面顶部间距（如果有固定导航栏）
    adjustPagePadding(true);
  }

  /**
   * 移除横幅
   */
  function removeBanner() {
    var banner = document.getElementById('kj-msg-banner');
    if (!banner) return;
    banner.classList.remove('kj-banner-visible');
    setTimeout(function() {
      if (banner.parentNode) banner.parentNode.removeChild(banner);
      adjustPagePadding(false);
    }, 350);
  }

  /**
   * 关闭横幅：记录当前未读数水位，
   * 之后只有出现比水位更多的新未读消息时才会再次提醒
   */
  function dismissBanner() {
    safeStorage.setItem(BANNER_WATERMARK_KEY, String(_bannerState.currentUnread || 0));
    removeBanner();
  }

  /**
   * 调整页面顶部间距以容纳横幅
   * 如果页面使用 fixed/sticky 导航栏，需要下移
   */
  function adjustPagePadding(add) {
    // .top-menu 是全站统一的 fixed 导航栏（theme.css），横幅出现时一并下移避免遮挡
    var nav = document.querySelector('.top-menu, .kj-nav, nav.glass-nav, header.glass-nav, .site-nav');
    if (nav && nav.style) {
      if (add) {
        nav.style.top = '44px';
      } else {
        nav.style.top = '0';
      }
    }
    // 同时调整 body padding
    if (add) {
      document.body.style.paddingTop = '44px';
    } else {
      document.body.style.paddingTop = '';
    }
  }

  // ====================== 通知系统：导航栏铃铛 ======================
  // 由 initNav 自动初始化：注入铃铛图标 + 未读徽标，
  // 订阅 notifications 表 Realtime INSERT 事件实时刷新
  var _notifState = { channel: null, sb: null };

  function injectBellStyle() {
    if (document.getElementById('kj-bell-style')) return;
    var style = document.createElement('style');
    style.id = 'kj-bell-style';
    style.textContent =
      '.kj-nav-bell{position:relative;display:inline-flex;align-items:center;justify-content:center;' +
      'min-width:34px;height:34px;border-radius:50%;color:inherit;text-decoration:none;' +
      'font-size:15px;transition:background .2s;cursor:pointer}' +
      '.kj-nav-bell:hover{background:var(--color-bg-glass-hover,rgba(0,0,0,.06))}' +
      '.kj-nav-bell .kj-bell-badge{position:absolute;top:1px;right:0;min-width:16px;height:16px;' +
      'padding:0 4px;border-radius:8px;background:var(--color-danger,#ff3b30);color:#fff;' +
      'font-size:10px;font-weight:600;line-height:16px;text-align:center;box-sizing:border-box;' +
      'pointer-events:none}';
    document.head.appendChild(style);
  }

  function refreshBellBadge(sb) {
    var bell = document.getElementById('kj-nav-bell');
    if (!bell) return;
    sb.auth.getSession().then(function(r) {
      var user = r?.data?.session?.user;
      var badge = bell.querySelector('.kj-bell-badge');
      if (!user) {
        bell.style.display = 'none';
        if (badge) badge.style.display = 'none';
        return;
      }
      bell.style.display = '';
      sb.from('notifications')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('read', false)
        .then(function(res) {
          if (res.error || !badge) return;
          var n = res.count || 0;
          if (n > 0) {
            badge.textContent = n > 99 ? '99+' : n;
            badge.style.display = '';
          } else {
            badge.style.display = 'none';
          }
        }).catch(function() {});
    }).catch(function() {});
  }

  function subscribeNotifications(sb) {
    try {
      if (_notifState.channel) {
        try { sb.removeChannel(_notifState.channel); } catch(_) {}
        _notifState.channel = null;
      }
      sb.auth.getSession().then(function(r) {
        var user = r?.data?.session?.user;
        if (!user) return;
        _notifState.channel = sb.channel('kj_notif_' + user.id)
          .on('postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + user.id },
            function(payload) {
              refreshBellBadge(sb);
              // 后台标签页时弹系统桌面通知
              var n = payload.new || {};
              showDesktopNotification('新的站内通知', n.title || '你收到一条新通知', n.link || '/notifications/');
            })
          .subscribe();
      }).catch(function() {});
    } catch(e) {
      console.warn('Notification bell subscribe failed:', e);
    }
  }

  function initNotificationBell(sb) {
    if (!sb) return;
    _notifState.sb = sb;
    injectBellStyle();

    // 注入铃铛到导航栏（userTag 之前，一次性）
    var userTag = document.querySelector('#userTag');
    if (userTag && userTag.parentNode && !document.getElementById('kj-nav-bell')) {
      var bell = document.createElement('a');
      bell.id = 'kj-nav-bell';
      bell.className = 'kj-nav-bell';
      bell.href = '/notifications/';
      bell.title = '通知';
      bell.setAttribute('aria-label', '通知');
      bell.style.display = 'none'; // 登录确认后再显示
      bell.innerHTML = '<i class="far fa-bell"></i><span class="kj-bell-badge" style="display:none"></span>';
      userTag.parentNode.insertBefore(bell, userTag);
    }

    // 移动端下拉菜单注入"通知"入口（一次性）
    var mobileMenu = document.getElementById('mobileMenu');
    if (mobileMenu && !mobileMenu.querySelector('a[href="/notifications/"]')) {
      var a = document.createElement('a');
      a.href = '/notifications/';
      a.className = 'menu-item';
      a.innerHTML = '<i class="fas fa-bell"></i> 通知';
      mobileMenu.insertBefore(a, mobileMenu.firstChild);
    }

    refreshBellBadge(sb);
    subscribeNotifications(sb);

    // 登录态变化时刷新铃铛（登出隐藏 / 登录显示）
    try {
      sb.auth.onAuthStateChange(function(event) {
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') {
          refreshBellBadge(sb);
          if (event === 'SIGNED_IN') subscribeNotifications(sb);
        }
      });
    } catch(e) {}
  }

  // ====================== 浏览器原生通知（Notifications API） ======================
  // 在浏览器支持且用户授权后，后台标签页有新通知时弹出系统桌面通知
  var DESKTOP_NOTIF_KEY = 'kj_desktop_notif_on';

  function isBrowserNotificationEnabled() {
    try { return safeStorage.getItem(DESKTOP_NOTIF_KEY) === '1'; } catch(e) { return false; }
  }

  function browserNotifSupported() {
    return typeof global.Notification !== 'undefined';
  }

  /**
   * 请求浏览器通知权限并开启桌面通知。
   * 必须在用户手势（点击）中调用，否则浏览器会忽略授权请求。
   * @returns {Promise<{ok:boolean, reason?:string}>}
   */
  async function requestBrowserNotification() {
    if (!browserNotifSupported()) return { ok: false, reason: 'unsupported' };
    if (global.Notification.permission === 'granted') {
      safeStorage.setItem(DESKTOP_NOTIF_KEY, '1');
      return { ok: true, permission: 'granted' };
    }
    if (global.Notification.permission === 'denied') {
      return { ok: false, reason: 'denied' };
    }
    try {
      var p = await global.Notification.requestPermission();
      if (p === 'granted') safeStorage.setItem(DESKTOP_NOTIF_KEY, '1');
      else safeStorage.removeItem(DESKTOP_NOTIF_KEY);
      return { ok: p === 'granted', permission: p };
    } catch(e) {
      return { ok: false, reason: 'error' };
    }
  }

  function disableBrowserNotification() {
    safeStorage.removeItem(DESKTOP_NOTIF_KEY);
  }

  /**
   * 展示系统桌面通知（仅当已授权、开启，且当前页面在后台时触发，避免前台打扰）
   */
  function showDesktopNotification(title, body, link) {
    try {
      if (!browserNotifSupported()) return;
      if (isBrowserNotificationEnabled() !== true) return;
      if (global.Notification.permission !== 'granted') return;
      // 页面处于前台（可见）时不在系统层打扰，可看到站内横幅/铃铛
      if (document.visibilityState === 'visible') return;
      var n = new global.Notification(String(title || '新通知'), {
        body: String(body || ''),
        icon: '/favicon.svg',
        badge: '/favicon.svg',
        tag: 'kj-desktop-notif'
      });
      if (link) {
        n.onclick = function() {
          try { if (global.parent && global.parent !== global) global.parent.focus(); else global.focus(); } catch(e) {}
          try { global.location.href = link; } catch(e) {}
          n.close();
        };
      }
      // 自动关闭，避免占据通知中心
      setTimeout(function() { try { n.close(); } catch(e) {} }, 15000);
    } catch(e) {}
  }

  // ====================== 全站公告横幅 ======================
  // 管理员通过后台发布的公告，全站（所有调用 initNav 的页面）顶部展示一次
  var ANNOUNCEMENT_HIDE_KEY = 'kj_announcement_hidden';

  function injectAnnounceStyle() {
    if (document.getElementById('kj-announce-style')) return;
    var style = document.createElement('style');
    style.id = 'kj-announce-style';
    style.textContent =
      '#kj-announce-bar{position:fixed;top:0;left:0;right:0;z-index:10001;height:44px;' +
      'display:flex;align-items:center;gap:10px;padding:0 14px;box-sizing:border-box;' +
      'background:linear-gradient(90deg,var(--color-warning,#ff9f0a) 0%,#ff6b1a 100%);color:#fff;font-size:13px;overflow:hidden;' +
      'box-shadow:0 1px 10px rgba(255,140,20,.35)}' +
      '#kj-announce-bar .kj-announce-icon{flex-shrink:0}' +
      '#kj-announce-bar .kj-announce-body{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '#kj-announce-bar .kj-announce-body b{font-weight:600;margin-right:4px}' +
      '#kj-announce-bar a.kj-announce-link{color:#fff;font-weight:600;text-decoration:underline;flex-shrink:0}' +
      '#kj-announce-bar .kj-announce-close{border:none;background:rgba(255,255,255,.22);color:#fff;' +
      'width:22px;height:22px;border-radius:50%;cursor:pointer;font-size:11px;line-height:1;flex-shrink:0}' +
      '#kj-announce-bar .kj-announce-close:hover{background:rgba(255,255,255,.35)}';
    document.head.appendChild(style);
  }

  function showAnnounceBanner(announce) {
    removeAnnounceBanner();
    var bar = document.createElement('div');
    bar.id = 'kj-announce-bar';
    bar.setAttribute('role', 'banner');
    bar.innerHTML =
      '<i class="fas fa-bullhorn kj-announce-icon"></i>' +
      '<span class="kj-announce-body"><b>' + escapeHtml(announce.title || '公告') + '</b>' +
        (announce.content ? escapeHtml(announce.content) : '') + '</span>' +
      (announce.link
        ? '<a class="kj-announce-link" href="' + escapeHtml(announce.link) + '" target="_blank" rel="noopener noreferrer">查看详情</a>'
        : '') +
      '<button class="kj-announce-close" aria-label="关闭公告" title="关闭">&#10005;</button>';
    bar.querySelector('.kj-announce-close').addEventListener('click', function() {
      safeStorage.setItem(ANNOUNCEMENT_HIDE_KEY, announce.id);
      removeAnnounceBanner();
    });
    document.body.insertBefore(bar, document.body.firstChild);
    announceAdjustPadding(true);
  }

  function removeAnnounceBanner() {
    var bar = document.getElementById('kj-announce-bar');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
    // 仅当没有站内信横幅时复位顶部偏移，避免二者同显时把导航顶歪
    if (!document.getElementById('kj-msg-banner')) announceAdjustPadding(false);
  }

  // 公告出现/消失时把固定导航与页面顶部下移/复位 44px
  function announceAdjustPadding(add) {
    try {
      var nav = document.querySelector('.top-menu, .kj-nav, nav.glass-nav, header.glass-nav, .site-nav');
      var bodyPad = 44;
      if (!document.getElementById('kj-msg-banner')) {
        if (nav && nav.style) nav.style.top = add ? bodyPad + 'px' : '0px';
        if (add && document.getElementById('kj-announce-bar')) {
          document.body.style.paddingTop = bodyPad + 'px';
        } else if (!add) {
          document.body.style.paddingTop = '';
        }
      }
    } catch(e) {}
  }

  /**
   * 初始化全站公告：拉取最新一条启用中的公告并展示（已关闭则不再出现）。
   * 由 initNav 在登录态初始化后调用；匿名访问者也可见。
   */
  function initAnnouncement(sb) {
    if (!sb) return;
    injectAnnounceStyle();
    sb.from('announcements')
      .select('id,title,content,link')
      .eq('active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .then(function(res) {
        if (res.error || !res.data || !res.data.length) return;
        var a = res.data[0];
        var hid = safeStorage.getItem(ANNOUNCEMENT_HIDE_KEY);
        if (hid === a.id) return;
        showAnnounceBanner(a);
      }).catch(function() {});
  }

  // ====================== 客户端频率限制（防止操作过于频繁） ======================
  /**
   * 客户端请求频率限制器
   * 使用滑动窗口记录操作时间戳，超出阈值返回 false
   * 
   * 使用方式：if (!KJ.rateLimit('upload', 3000)) return; // 3秒内只能操作一次
   * 
   * @param {string} key - 操作标识（如 'upload', 'post', 'delete'）
   * @param {number} [windowMs=3000] - 时间窗口（毫秒）
   * @param {number} [maxOps=1] - 窗口内最大操作次数
   * @param {string} [msg='操作过于频繁，请稍后再试'] - 超限提示
   * @returns {boolean} true=允许操作，false=被限制
   */
  var _rateLimitStore = {};
  function rateLimit(key, windowMs, maxOps, msg) {
    windowMs = windowMs || 3000;
    maxOps = maxOps || 1;
    msg = msg || '操作过于频繁，请稍后再试';
    var now = Date.now();
    if (!_rateLimitStore[key]) _rateLimitStore[key] = [];
    var timestamps = _rateLimitStore[key];
    // 清理过期记录
    while (timestamps.length > 0 && now - timestamps[0] > windowMs) timestamps.shift();
    if (timestamps.length >= maxOps) {
      toast(msg, 2800);
      return false;
    }
    timestamps.push(now);
    return true;
  }

  // ====================== Motion v2 — 连续性交互 ======================
  /**
   * 全站动效控制器。只做四件事，且全部可降级：
   *   · 把滚动进度写进 --kj-scroll（驱动背景视差等 CSS）
   *   · 用 IntersectionObserver 给 .kj-reveal 做错峰浮现
   *   · 封装 document.startViewTransition（不支持时直接执行）
   *   · 数字 count-up（统计类数值从 0 滚到目标）
   *
   * 约定：任何依赖 JS 的初始隐藏状态都必须挂在 html.kj-motion 下，
   * 脚本没跑时内容照常可见 —— 宁可没动画，也不能白屏。
   */
  var motion = (function() {
    var reduceMotion = false;
    try { reduceMotion = global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

    var booted = false;
    var _io = null;

    /* ---------- 滚动进度 ---------- */
    function initScrollProgress() {
      var root = document.documentElement;
      var ticking = false;

      function update() {
        ticking = false;
        var max = root.scrollHeight - root.clientHeight;
        var y = global.pageYOffset || root.scrollTop || 0;
        var p = max > 8 ? Math.min(1, Math.max(0, y / max)) : 0;
        root.style.setProperty('--kj-scroll', p.toFixed(4));
      }

      function onScroll() {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(update);
      }

      global.addEventListener('scroll', onScroll, { passive: true });
      global.addEventListener('resize', onScroll, { passive: true });
      update();
    }

    /* ---------- 错峰浮现 ---------- */
    function ensureObserver() {
      if (_io || !('IntersectionObserver' in global)) return _io;
      _io = new IntersectionObserver(function(entries) {
        for (var i = 0; i < entries.length; i++) {
          var en = entries[i];
          if (!en.isIntersecting) continue;
          en.target.classList.add('is-in');
          _io.unobserve(en.target);
        }
      }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
      return _io;
    }

    /**
     * 观察容器内（或全页）未进场的 .kj-reveal
     * 同一父级下的元素自动按顺序错峰 55ms，最多 8 档
     * @param {Element|string} [rootEl]
     */
    function observe(rootEl) {
      var scope = rootEl
        ? (typeof rootEl === 'string' ? document.querySelector(rootEl) : rootEl)
        : document;
      if (!scope) return;

      var items = [].slice.call(scope.querySelectorAll('.kj-reveal:not(.is-in)'));
      if (!items.length) return;

      if (reduceMotion || !('IntersectionObserver' in global)) {
        items.forEach(function(el) { el.classList.add('is-in'); });
        return;
      }

      var io = ensureObserver();
      items.forEach(function(el) {
        if (!el.hasAttribute('data-reveal-delay')) {
          var parent = el.parentNode;
          var sibs = parent ? [].slice.call(parent.children).filter(function(c) {
            return c.classList && c.classList.contains('kj-reveal');
          }) : [];
          var idx = sibs.indexOf(el);
          if (idx > 0) el.style.setProperty('--kj-reveal-delay', Math.min(idx, 8) * 55 + 'ms');
        }
        io.observe(el);
      });
    }

    /* ---------- 转场封装 ---------- */
    /**
     * 在 View Transition 中执行 DOM 变更；不支持或用户要求减弱动效时直接执行
     * @param {Function} fn 同步或返回 Promise 的变更函数
     */
    function transition(fn) {
      if (typeof fn !== 'function') return;
      if (reduceMotion || typeof document.startViewTransition !== 'function') {
        try { fn(); } catch (e) { console.warn('transition:', e); }
        return;
      }
      try {
        document.startViewTransition(function() { return fn(); });
      } catch (e) {
        try { fn(); } catch (e2) {}
      }
    }

    /* ---------- 数字滚动 ---------- */
    /**
     * @param {Element|string} el
     * @param {number} to 目标值
     * @param {object} [opts] { duration=700, decimals=0, suffix='', prefix='' }
     */
    function countUp(el, to, opts) {
      if (typeof el === 'string') el = document.querySelector(el);
      if (!el) return;
      opts = opts || {};
      var decimals = opts.decimals || 0;
      var prefix = opts.prefix || '';
      var suffix = opts.suffix || '';
      var target = Number(to);
      if (!isFinite(target)) { el.textContent = prefix + String(to) + suffix; return; }

      function fmt(n) {
        return prefix + (decimals
          ? n.toFixed(decimals)
          : Math.round(n).toLocaleString('zh-CN')) + suffix;
      }

      if (reduceMotion) { el.textContent = fmt(target); return; }

      var raw = (el.textContent || '').replace(/[^\d.-]/g, '');
      var from = Number(raw);
      if (!isFinite(from) || Math.abs(from - target) < 1) { el.textContent = fmt(target); return; }

      var dur = opts.duration || 700;
      var start = 0;
      function step(ts) {
        if (!start) start = ts;
        var p = Math.min(1, (ts - start) / dur);
        var eased = 1 - Math.pow(1 - p, 3);   // easeOutCubic，收尾自然
        el.textContent = fmt(from + (target - from) * eased);
        if (p < 1) requestAnimationFrame(step);
        else el.textContent = fmt(target);
      }
      requestAnimationFrame(step);
    }

    /* ---------- 启动 ---------- */
    function start() {
      if (booted) return;
      booted = true;
      document.documentElement.classList.add('kj-motion');
      initScrollProgress();
      observe();
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start);
    } else {
      start();
    }

    return {
      start: start,
      observe: observe,
      transition: transition,
      countUp: countUp,
      reduceMotion: function() { return reduceMotion; }
    };
  })();

  // ====================== 回到顶部（长页面） ======================
  /**
   * 右下角浮动圆钮，滚过一屏才出现。
   * 站内信是固定高度布局，右下角常驻输入区，跳过。
   */
  function initBackToTop() {
    if (document.getElementById('kj-top')) return;
    if (!document.querySelector('.top-menu')) return;
    if (/^\/chat(\/|$)/.test(location.pathname) || /^\/login(\/|$)/.test(location.pathname)) return;

    var btn = document.createElement('button');
    btn.id = 'kj-top';
    btn.type = 'button';
    btn.setAttribute('aria-label', '回到顶部');
    btn.innerHTML = '<i class="fas fa-arrow-up" aria-hidden="true"></i>';
    document.body.appendChild(btn);

    var shown = false;
    var ticking = false;

    function update() {
      ticking = false;
      var y = global.pageYOffset || document.documentElement.scrollTop || 0;
      var max = document.documentElement.scrollHeight - global.innerHeight;
      // 阈值跟着页面长度走：短页面滚到一半就该出现，
      // 固定 560px 会让只有一屏半的页面永远等不到按钮。
      var threshold = Math.max(300, Math.min(700, max * 0.45));
      var next = max > 240 && y > threshold;
      if (next === shown) return;
      shown = next;
      btn.classList.toggle('is-on', shown);
    }

    global.addEventListener('scroll', function() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    }, { passive: true });

    btn.addEventListener('click', function() {
      try { global.scrollTo({ top: 0, behavior: 'smooth' }); }
      catch (e) { global.scrollTo(0, 0); }
    });

    // 文档页右下角有目录浮钮，别叠在一起
    function avoidFab() {
      var fab = document.querySelector('.mobile-sidebar-toggle');
      var clash = false;
      if (fab) {
        try { clash = global.getComputedStyle(fab).display !== 'none'; } catch (e) {}
      }
      btn.classList.toggle('kj-top-lift', clash);
    }
    avoidFab();
    global.addEventListener('resize', avoidFab, { passive: true });

    update();
  }

  // ====================== 页面离场（同源跳转淡出） ======================
  /**
   * 点击站内链接时先让页面轻微淡出再跳转，避免"啪"一下换页。
   * 只在明确安全的情况下接管：左键、无修饰键、同源、非新窗口、非下载。
   * 任何异常都放行原始跳转 —— 绝不能因为动画把导航弄坏。
   */
  function initPageLeave() {
    var reduce = false;
    try { reduce = global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    if (reduce) return;

    var leaving = false;

    document.addEventListener('click', function(e) {
      if (leaving) return;
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      if (a.target && a.target !== '_self') return;
      if (a.hasAttribute('download')) return;
      if (a.hasAttribute('data-no-transition')) return;

      var href = a.getAttribute('href') || '';
      if (!href || href.charAt(0) === '#' || /^(javascript|mailto|tel):/i.test(href)) return;

      var url;
      try { url = new URL(a.href, location.href); } catch (err) { return; }
      if (url.origin !== location.origin) return;
      // 同页仅 hash/查询变化的，交给浏览器自己处理
      if (url.pathname === location.pathname && url.search === location.search) return;

      e.preventDefault();
      leaving = true;
      document.documentElement.classList.add('kj-leaving');

      setTimeout(function() {
        if (!leaving) return;
        location.href = url.href;
      }, 130);

      // 兜底：万一跳转被拦（扩展、下载策略等），把页面恢复回来
      setTimeout(function() {
        leaving = false;
        document.documentElement.classList.remove('kj-leaving');
      }, 1600);
    });
  }

  // ====================== 导航活跃指示器 ======================
  /**
   * 在 .menu-bar 里塞一块绝对定位的底，跟着 active / hover 滑动。
   * 纯增量：拿不到菜单就直接跳过，页面结构一行都不用改。
   */
  function initNavPill() {
    var bar = document.querySelector('.menu-bar');
    if (!bar) return;
    if (bar.querySelector('.nav-pill')) return;

    var items = [].slice.call(bar.querySelectorAll('.menu-item'));
    if (!items.length) return;

    var pill = document.createElement('span');
    pill.className = 'nav-pill';
    pill.setAttribute('aria-hidden', 'true');
    bar.insertBefore(pill, bar.firstChild);

    var current = null;

    function place(el) {
      if (!el) { pill.style.opacity = '0'; return; }
      var r = el.getBoundingClientRect();
      var br = bar.getBoundingClientRect();
      if (!r.width) { pill.style.opacity = '0'; return; }
      pill.style.width = r.width + 'px';
      pill.style.height = r.height + 'px';
      pill.style.transform = 'translate(' + (r.left - br.left) + 'px,' + (r.top - br.top) + 'px)';
      pill.style.opacity = '1';
    }

    function activeItem() {
      // 没有 active 的页面（比如 404）就不显示底块
      return bar.querySelector('.menu-item.active');
    }

    function refresh() {
      current = activeItem();
      place(current);
    }

    // 用委托而不是逐个绑定：资讯等菜单项可能是 initNav 之后才插进来的
    bar.addEventListener('mouseover', function(e) {
      var it = e.target && e.target.closest ? e.target.closest('.menu-item') : null;
      if (it && bar.contains(it)) place(it);
    });
    bar.addEventListener('focusin', function(e) {
      var it = e.target && e.target.closest ? e.target.closest('.menu-item') : null;
      if (it && bar.contains(it)) place(it);
    });
    bar.addEventListener('mouseleave', function() { place(activeItem()); });

    var tick = false;
    global.addEventListener('resize', function() {
      if (tick) return;
      tick = true;
      requestAnimationFrame(function() { tick = false; place(activeItem()); });
    }, { passive: true });

    // 字体加载完成后宽度会变，等它稳定再量一次
    pill.style.transition = 'none';       // 首帧直接就位，不要从左上角滑进来
    refresh();
    requestAnimationFrame(function() {
      place(activeItem());
      requestAnimationFrame(function() { pill.style.transition = ''; });
    });
    try {
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function() {
          pill.style.transition = 'none';
          place(activeItem());
          requestAnimationFrame(function() { pill.style.transition = ''; });
        });
      }
    } catch (e) {}
    setTimeout(function() {
      pill.style.transition = 'none';
      place(activeItem());
      requestAnimationFrame(function() { pill.style.transition = ''; });
    }, 600);
  }

  // ====================== 游戏对局票据 ======================
  // 服务端只认「开局时签发的票据」+ 对局时长，客户端不能凭空造成绩。
  // 用法：开局 begin(client, game)；结算 submit(client, game, score)。
  var gameRunState = {};

  function beginGameRun(client, game) {
    if (!client || !game) { return Promise.resolve(null); }

    var st = gameRunState[game];
    // 1.5 秒内的重复调用（连点、开局逻辑重入）复用同一张票，其余情况重新领
    if (st && !st.used && st.at && (Date.now() - st.at) < 1500) { return st.promise; }

    st = { promise: null, token: null, used: false, at: Date.now() };
    gameRunState[game] = st;

    st.promise = client.auth.getSession().then(function(sr) {
      // 未登录不必领票，省一次请求
      if (!sr || !sr.data || !sr.data.session) { return null; }

      return client.rpc('game_start', { p_game: game }).then(function(r) {
        if (r && !r.error && r.data) {
          st.token = r.data;
          return r.data;
        }
        if (r && r.error) { console.warn('[game] 开局凭据获取失败: ' + r.error.message); }
        return null;
      });
    }).catch(function() {
      return null;
    });

    return st.promise;
  }

  function submitGameScore(client, game, score) {
    if (!client || !game) {
      return Promise.resolve({ data: null, error: { message: '云端服务未就绪' } });
    }

    var st = gameRunState[game];
    var ready = st ? st.promise : Promise.resolve(null);

    return ready.then(function(token) {
      return client.rpc('submit_game_score', {
        p_game: game,
        p_score: score,
        p_token: token
      });
    }).then(function(r) {
      // 一局一票：只标记本次提交用的那张票。若玩家结算后很快重开（已换了新票），
      // 不能把新票也一并标成已用，否则下一局可能被当成重复提交。
      if (st) { st.used = true; }
      return r;
    });
  }

  // ====================== 暴露 API ======================
  var KJ = {
    SUPABASE_URL: SUPABASE_URL,
    SUPABASE_KEY: SUPABASE_KEY,
    safeStorage: safeStorage,
    createSupabase: createSupabase,
    sdkMissing: sdkMissing,
    AUTH_KEEP_DAYS: AUTH_KEEP_DAYS,
    clearAuthLocal: clearAuthLocal,
    prefs: {
      read: readLocalPrefs,
      apply: applyLocalPrefs,
      pushNow: pushPrefsNow,
      init: initPrefsSync,
      clearLocal: clearLocalPrefs,
      detach: detachPrefs,
      touched: function () { return prefReadMeta().touched; }
    },
    authPersist: authPersist,
    setAuthPersist: setAuthPersist,
    authRemainingDays: authRemainingDays,
    escapeHtml: escapeHtml,
    avatarSrc: avatarSrc,
    avatarInitial: avatarInitial,
    avatarHtml: avatarHtml,
    fetchProfiles: fetchProfiles,
    paintAvatar: paintAvatar,
    injectAvatarStyle: injectAvatarStyle,
    toast: toast,
    ensureInitialAvatar: ensureInitialAvatar,
    coverPresets: COVER_PRESETS,
    normalizeCover: normalizeCover,
    coverPaint: coverPaint,
    paintCover: paintCover,
    openCoverPicker: openCoverPicker,
    gameRun: {
      begin: beginGameRun,
      submit: submitGameScore,
      reset: function(game) { if (game) { delete gameRunState[game]; } else { gameRunState = {}; } }
    },
    injectToastStyle: injectToastStyle,
    smoothScrollTo: smoothScrollTo,
    motion: motion,
    initGlobalFeedback: initGlobalFeedback,
    applyScrollEdgeMask: applyScrollEdgeMask,
    getSystemDark: getSystemDark,
    isActuallyDark: isActuallyDark,
    getThemeState: getThemeState,
    applyTheme: applyTheme,
    getThemeIcon: getThemeIcon,
    toggleTheme: toggleTheme,
    onSystemThemeChange: onSystemThemeChange,
    setupMobileMenu: setupMobileMenu,
    safeRedirect: safeRedirect,
    formatSupabaseError: formatSupabaseError,
    downloadUrl: downloadUrl,
    formatDate: formatDate,
    warmUpServices: warmUpServices,
    recordLoginDevice: recordLoginDevice,
    parseUA: parseUA,
    initMessageBanner: initMessageBanner,
    dismissMessageBanner: dismissBanner,
    initNotificationBell: initNotificationBell,
    requestBrowserNotification: requestBrowserNotification,
    disableBrowserNotification: disableBrowserNotification,
    isBrowserNotificationEnabled: isBrowserNotificationEnabled,
    rateLimit: rateLimit,
    initNav: initNav,
    initReleaseNotice: initReleaseNotice,
    showReleaseModal: showReleaseModal,
    ensureNewsLinks: ensureNewsLinks
  };

  // 注入 Toast 样式
  injectToastStyle();

  // 注入全局交互反馈
  initGlobalFeedback();

  // 回到顶部 / 页面离场淡出
  function initChrome() {
    try { initNetworkStatus(); } catch (e) {}
    try { initBackToTop(); } catch (e) {}
    try { initPageLeave(); } catch (e) {}
    try { initNavPill(); } catch (e) {}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initChrome);
  } else {
    initChrome();
  }

  // ====================== Font Awesome CDN 回退 ======================
  /**
   * 检测 Font Awesome 是否成功加载，失败时自动切换到备用 CDN
   * 解决 cdnjs.cloudflare.com 在某些地区不可达的问题
   */
  (function() {
    setTimeout(function() {
      try {
        var test = document.createElement('i');
        test.className = 'fas fa-check';
        test.style.cssText = 'position:absolute;visibility:hidden;width:auto;height:auto;font-size:16px;line-height:1';
        document.body.appendChild(test);
        var w = test.offsetWidth;
        test.remove();
        // FA 图标宽度为 0 说明字体未加载成功
        if (w === 0) {
          var fallback = document.createElement('link');
          fallback.rel = 'stylesheet';
          fallback.href = 'https://cdn.bootcdn.net/ajax/libs/font-awesome/6.5.1/css/all.min.css';
          fallback.crossOrigin = 'anonymous';
          document.head.appendChild(fallback);
          console.warn('Font Awesome CDN fallback activated (primary CDN unreachable)');
        }
      } catch(e) {}
    }, 2500);
  })();

  // 挂载到全局
  global.KJ = KJ;

  // 站点更新提示（全站自动检查，登录页与站内信页跳过）
  try { initReleaseNotice(); } catch (e) {}

})(window);

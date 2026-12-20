/*!
 * KJFiles — 通用文件预览层
 * 依赖：preview.css、Font Awesome（可选，缺失时用文字降级）
 *
 * 用法：
 *   KJFiles.open({
 *     items: [{ name, type, size, time, url }],
 *     index: 0,
 *     resolveUrl: function(item) { return urlOrPromise; },   // 可选：私有文件需临时签名
 *     onDownload: function(item) {}                           // 可选：自定义下载
 *   });
 *   KJFiles.close();
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var PV = {
    items: [], index: 0, item: null, kind: '', url: '',
    scale: 1, tx: 0, ty: 0, token: 0,
    lastFocus: null, prevOverflow: '',
    resolveUrl: null, onDownload: null,
    open: false
  };

  var TEXT_LIMIT = 2 * 1024 * 1024;      // 文本类上限
  var LINES_LIMIT = 400 * 1024;          // 超过则不画行号
  var IMG_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico|heic|heif)$/i;
  var VID_EXT = /\.(mp4|webm|ogv|mov|m4v)$/i;
  var AUD_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;
  var TXT_EXT = /\.(txt|log|ini|cfg|conf|env|yml|yaml|toml|xml|json|jsonc|csv|tsv|md|markdown|js|mjs|cjs|ts|tsx|jsx|css|scss|sass|less|html?|vue|svelte|py|rb|go|rs|java|kt|c|h|cpp|hpp|cc|cs|php|sh|bash|zsh|fish|ps1|sql|lua|pl|r|swift|dart|gradle|dockerfile|makefile)$/i;

  function $(sel) { return doc.querySelector(sel); }
  function el(id) { return doc.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function fmtSize(bytes) {
    var n = Number(bytes) || 0;
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }) + ' ' +
      d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  /** 判定预览器类型（MIME 优先，扩展名兜底） */
  function kindOf(type, name) {
    var t = String(type || '').toLowerCase();
    var n = String(name || '');
    if (t.indexOf('image/') === 0 || (!t && IMG_EXT.test(n))) return 'image';
    if (t.indexOf('video/') === 0 || (!t && VID_EXT.test(n))) return 'video';
    if (t.indexOf('audio/') === 0 || (!t && AUD_EXT.test(n))) return 'audio';
    if (t === 'application/pdf' || /\.pdf$/i.test(n)) return 'pdf';
    if (t.indexOf('csv') !== -1 || /\.(csv|tsv)$/i.test(n)) return 'csv';
    if (t.indexOf('markdown') !== -1 || /\.(md|markdown)$/i.test(n)) return 'markdown';
    if (t.indexOf('json') !== -1 || /\.json$/i.test(n)) return 'json';
    if (t.indexOf('text/') === 0 || /javascript|xml|x-sh|x-python|sql|yaml/.test(t) || TXT_EXT.test(n)) return 'text';
    return 'other';
  }

  function typeLabel(type, name) {
    var k = kindOf(type, name);
    var m = String(name).match(/\.([a-z0-9]+)$/i);
    var ext = m ? m[1].toUpperCase() : '';
    var map = { image: '图片', video: '视频', audio: '音频', pdf: 'PDF 文档', csv: '表格', markdown: 'Markdown', json: 'JSON', text: '文本' };
    if (k === 'other') return ext ? ext + ' 文件' : '文件';
    return map[k] + (ext ? ' · ' + ext : '');
  }

  function fileIcon(type, name) {
    var k = kindOf(type, name);
    if (k === 'image') return 'fa-file-image';
    if (k === 'video') return 'fa-video';
    if (k === 'audio') return 'fa-music';
    if (k === 'pdf') return 'fa-file-pdf';
    var ext = (String(name).match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
    if (/^(zip|rar|7z|gz|tar)$/.test(ext)) return 'fa-box-archive';
    if (/^(html?|xhtml)$/.test(ext)) return 'fa-file-code';
    if (/^(doc|docx)$/.test(ext)) return 'fa-file-word';
    if (/^(xls|xlsx)$/.test(ext)) return 'fa-file-excel';
    if (/^(ppt|pptx)$/.test(ext)) return 'fa-file-powerpoint';
    if (k === 'markdown') return 'fa-file-pen';
    return 'fa-paperclip';
  }

  // ====================== DOM ======================
  function ensureDom() {
    if (el('kjPreview')) return;
    var wrap = doc.createElement('div');
    wrap.id = 'kjPreview';
    wrap.hidden = true;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'pvName');
    wrap.setAttribute('tabindex', '-1');
    wrap.innerHTML =
      '<div class="pv-bar">' +
        '<div class="pv-head"><div class="pv-name" id="pvName"></div><div class="pv-sub" id="pvSub"></div></div>' +
        '<div class="pv-tools">' +
          '<button class="pv-btn is-off" id="pvZoomOut" type="button" title="缩小（-）" aria-label="缩小"><i class="fas fa-minus"></i></button>' +
          '<button class="pv-btn is-off" id="pvZoomIn" type="button" title="放大（+）" aria-label="放大"><i class="fas fa-plus"></i></button>' +
          '<button class="pv-btn" id="pvDownload" type="button" title="下载" aria-label="下载"><i class="fas fa-download"></i></button>' +
          '<a class="pv-btn is-off" id="pvOpenNew" target="_blank" rel="noopener" title="在新窗口打开" aria-label="在新窗口打开"><i class="fas fa-arrow-right-from-bracket"></i></a>' +
          '<button class="pv-btn pv-close" id="pvClose" type="button" title="关闭（Esc）" aria-label="关闭"><i class="fas fa-xmark"></i></button>' +
        '</div>' +
      '</div>' +
      '<div class="pv-stage" id="pvStage">' +
        '<button class="pv-nav pv-prev" id="pvPrev" type="button" title="上一个（←）" aria-label="上一个" hidden><i class="fas fa-chevron-left"></i></button>' +
        '<div class="pv-body" id="pvBody"></div>' +
        '<button class="pv-nav pv-next" id="pvNext" type="button" title="下一个（→）" aria-label="下一个" hidden><i class="fas fa-chevron-right"></i></button>' +
      '</div>' +
      '<div class="pv-foot" id="pvFoot"></div>';
    doc.body.appendChild(wrap);
    bindStatic();
  }

  function bindStatic() {
    el('pvClose').addEventListener('click', close);
    el('pvPrev').addEventListener('click', function () { step(-1); });
    el('pvNext').addEventListener('click', function () { step(1); });
    el('pvZoomIn').addEventListener('click', function () { zoomStep(1.25); });
    el('pvZoomOut').addEventListener('click', function () { zoomStep(0.8); });

    el('pvDownload').addEventListener('click', function () {
      var it = PV.item;
      if (!it) return;
      if (PV.onDownload) { PV.onDownload(it); return; }
      if (it.url) downloadUrl(it.url, it.name);
    });

    el('pvStage').addEventListener('click', function (e) {
      if (e.target === this) { close(); return; }
      if (e.target.classList && e.target.classList.contains('pv-img-wrap')) { close(); return; }
      var body = el('pvBody');
      if (e.target === body && !body.classList.contains('pv-doc')) close();
    });

    el('pvBody').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-pv]');
      if (!btn) return;
      if (btn.dataset.pv === 'retry') { render(); return; }
      if (btn.dataset.pv === 'download') {
        var it = PV.item;
        if (!it) return;
        if (PV.onDownload) PV.onDownload(it);
        else if (it.url) downloadUrl(it.url, it.name);
      }
    });

    doc.addEventListener('keydown', function (e) {
      if (!PV.open) return;
      var k = e.key;
      if (k === 'Escape') { e.preventDefault(); close(); return; }
      if (k === 'ArrowLeft') { e.preventDefault(); step(-1); return; }
      if (k === 'ArrowRight') { e.preventDefault(); step(1); return; }
      if (k === '+' || k === '=') { e.preventDefault(); zoomStep(1.25); return; }
      if (k === '-' || k === '_') { e.preventDefault(); zoomStep(0.8); return; }
      if (k === '0') { e.preventDefault(); resetZoom(); }
    });
  }

  function downloadUrl(url, name) {
    if (global.KJ && global.KJ.downloadUrl) { global.KJ.downloadUrl(url, name); return; }
    var a = doc.createElement('a');
    a.href = url;
    a.download = name || '';
    a.rel = 'noopener';
    doc.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ====================== 图片缩放 ======================
  function applyTransform(img, animate) {
    if (!img) return;
    img.style.transition = animate ? 'transform 0.22s cubic-bezier(0.22,1,0.36,1)' : 'none';
    img.style.transform = 'translate(' + PV.tx + 'px,' + PV.ty + 'px) scale(' + PV.scale + ')';
    img.classList.toggle('zoomed', PV.scale > 1.001);
  }

  function clampPan() {
    var img = $('#kjPreview .pv-img');
    var wrap = img && img.parentElement;
    if (!img || !wrap) return;
    var r = wrap.getBoundingClientRect();
    var maxX = Math.max(0, (img.offsetWidth * PV.scale - r.width) / 2);
    var maxY = Math.max(0, (img.offsetHeight * PV.scale - r.height) / 2);
    PV.tx = Math.max(-maxX, Math.min(maxX, PV.tx));
    PV.ty = Math.max(-maxY, Math.min(maxY, PV.ty));
  }

  function zoomStep(factor) {
    var img = $('#kjPreview .pv-img');
    if (!img) return;
    PV.scale = Math.min(8, Math.max(1, PV.scale * factor));
    if (PV.scale <= 1.001) { PV.scale = 1; PV.tx = 0; PV.ty = 0; }
    clampPan();
    applyTransform(img, true);
  }

  function resetZoom() {
    var img = $('#kjPreview .pv-img');
    PV.scale = 1; PV.tx = 0; PV.ty = 0;
    applyTransform(img, true);
  }

  /** 按容器尺寸适配图片：大图缩小、小图适度放大（上限 2 倍，避免糊） */
  function fitImage(img) {
    var wrap = img.parentElement;
    if (!wrap) return;
    var cw = wrap.clientWidth - 8;
    var ch = wrap.clientHeight - 8;
    var nw = img.naturalWidth, nh = img.naturalHeight;
    if (!cw || !ch || !nw || !nh) return;
    var s = Math.min(cw / nw, ch / nh);
    s = Math.min(s, 2);
    img.style.width = Math.max(1, Math.round(nw * s)) + 'px';
    img.style.height = Math.max(1, Math.round(nh * s)) + 'px';
  }

  function showZoom(on) {
    ['pvZoomOut', 'pvZoomIn'].forEach(function (id) {
      var b = el(id);
      if (b) b.classList.toggle('is-off', !on);
    });
  }

  /** 图片手势：拖拽 / 双指缩放 / 双击 / 单指横滑切换 */
  function bindImage(img, wrap) {
    var pts = new Map();
    var drag = null, pinch = null;
    var tap = { t: 0, x: 0, y: 0, last: 0, lastX: 0, lastY: 0 };
    var swipe = null;

    function dist() {
      var a = Array.from(pts.values());
      return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    }

    wrap.addEventListener('pointerdown', function (e) {
      if (e.target !== img) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        drag = null; swipe = null;
        pinch = { d0: dist(), s0: PV.scale };
        img.classList.add('grabbing');
        return;
      }
      tap.t = Date.now(); tap.x = e.clientX; tap.y = e.clientY;
      if (PV.scale > 1.001) {
        drag = { x: e.clientX, y: e.clientY, tx: PV.tx, ty: PV.ty, id: e.pointerId };
        img.classList.add('grabbing');
        try { img.setPointerCapture(e.pointerId); } catch (_) {}
      } else {
        // 未放大时，单指横滑可切换上/下张
        swipe = { x: e.clientX, y: e.clientY, id: e.pointerId };
      }
    });

    wrap.addEventListener('pointermove', function (e) {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size >= 2) {
        var d = dist();
        if (pinch.d0 > 0) {
          PV.scale = Math.min(8, Math.max(1, pinch.s0 * d / pinch.d0));
          if (PV.scale <= 1.001) { PV.tx = 0; PV.ty = 0; }
          clampPan();
          applyTransform(img, false);
        }
        e.preventDefault();
        return;
      }
      if (drag && drag.id === e.pointerId) {
        PV.tx = drag.tx + (e.clientX - drag.x);
        PV.ty = drag.ty + (e.clientY - drag.y);
        clampPan();
        applyTransform(img, false);
        e.preventDefault();
        return;
      }
      if (swipe && swipe.id === e.pointerId) {
        // 横滑超过 12px 就锁方向，避免斜着滑时页面跟着抖
        var dx = e.clientX - swipe.x;
        var dy = e.clientY - swipe.y;
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) e.preventDefault();
      }
    });

    function end(e) {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;

      if (drag && drag.id === e.pointerId) {
        drag = null;
        img.classList.remove('grabbing');
      }

      if (swipe && swipe.id === e.pointerId) {
        var dx = e.clientX - swipe.x;
        var dy = e.clientY - swipe.y;
        var multi = PV.items.length > 1;
        if (multi && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          step(dx < 0 ? 1 : -1);
          swipe = null;
          return;
        }
        // 轻点：双击缩放
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && Date.now() - tap.t < 280) {
          var now = Date.now();
          if (now - tap.last < 320 && Math.abs(e.clientX - tap.lastX) < 40 && Math.abs(e.clientY - tap.lastY) < 40) {
            if (PV.scale > 1.001) resetZoom();
            else { PV.scale = 2.5; clampPan(); applyTransform(img, true); }
            tap.last = 0;
          } else {
            tap.last = now; tap.lastX = e.clientX; tap.lastY = e.clientY;
          }
        }
        swipe = null;
      }

      if (pts.size === 0) img.classList.remove('grabbing');
    }
    wrap.addEventListener('pointerup', end);
    wrap.addEventListener('pointercancel', end);

    wrap.addEventListener('wheel', function (e) {
      e.preventDefault();
      zoomStep(e.deltaY > 0 ? 0.85 : 1.18);
    }, { passive: false });

    img.addEventListener('dblclick', function (e) {
      e.preventDefault();
      if (PV.scale > 1.001) resetZoom();
      else { PV.scale = 2.5; clampPan(); applyTransform(img, true); }
    });

    // 屏幕旋转 / 窗口尺寸变化后重新适配
    var rt = null;
    var onResize = function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        if (!doc.body.contains(img)) { global.removeEventListener('resize', onResize); return; }
        if (PV.scale <= 1.001) { fitImage(img); applyTransform(img, false); }
      }, 180);
    };
    global.addEventListener('resize', onResize);
  }

  // ====================== 渲染 ======================
  function setLoading(text) {
    var c = el('pvBody');
    c.className = 'pv-body';
    c.innerHTML = '<div class="pv-center"><div class="pv-spin"></div><p>' + esc(text || '正在加载…') + '</p></div>';
  }

  function showError(msg, canRetry) {
    showZoom(false);
    var c = el('pvBody');
    c.className = 'pv-body';
    c.innerHTML =
      '<div class="pv-center">' +
        '<div class="pv-bigicon"><i class="fas fa-circle-exclamation"></i></div>' +
        '<h4>预览失败</h4><p>' + esc(msg || '无法加载该文件') + '</p>' +
        '<div class="pv-actions">' +
          (canRetry === false ? '' : '<button class="pv-action-btn" type="button" data-pv="retry"><i class="fas fa-arrows-rotate"></i> 重试</button>') +
          '<button class="pv-action-btn primary" type="button" data-pv="download"><i class="fas fa-download"></i> 下载</button>' +
        '</div>' +
      '</div>';
  }

  function showUnsupported(it) {
    showZoom(false);
    var c = el('pvBody');
    c.className = 'pv-body';
    var size = fmtSize(it.size);
    c.innerHTML =
      '<div class="pv-center">' +
        '<div class="pv-bigicon"><i class="fas ' + fileIcon(it.type, it.name) + '"></i></div>' +
        '<h4>' + esc(it.name) + '</h4>' +
        '<p>暂不支持在线预览这个类型，下载后可以用本地应用打开。</p>' +
        '<div class="pv-actions"><button class="pv-action-btn primary" type="button" data-pv="download"><i class="fas fa-download"></i> 下载' + (size ? '（' + size + '）' : '') + '</button></div>' +
      '</div>';
  }

  function showTooLarge(it) {
    showZoom(false);
    var c = el('pvBody');
    c.className = 'pv-body';
    c.innerHTML =
      '<div class="pv-center">' +
        '<div class="pv-bigicon"><i class="fas fa-file-lines"></i></div>' +
        '<h4>文件太大，不适合在线预览</h4>' +
        '<p>' + esc(it.name) + ' 有 ' + fmtSize(it.size) + '，直接打开会占用大量内存。</p>' +
        '<div class="pv-actions"><button class="pv-action-btn primary" type="button" data-pv="download"><i class="fas fa-download"></i> 下载查看</button></div>' +
      '</div>';
  }

  function renderImage(url, it, token) {
    var body = el('pvBody');
    var wrap = doc.createElement('div');
    wrap.className = 'pv-img-wrap';
    var img = doc.createElement('img');
    img.className = 'pv-img';
    img.alt = it.name;
    img.decoding = 'async';
    img.draggable = false;
    showZoom(true);

    img.addEventListener('load', function () {
      if (token !== PV.token) return;
      fitImage(img);
      applyTransform(img, false);
      img.classList.add('ready');
      clampPan();
      if (img.naturalWidth && img.naturalHeight) {
        var sub = el('pvSub');
        sub.textContent += '  ·  ' + img.naturalWidth + ' × ' + img.naturalHeight;
      }
    });
    img.addEventListener('error', function () {
      if (token !== PV.token) return;
      showError('图片加载失败，链接可能已过期', true);
    });

    img.src = url;
    wrap.appendChild(img);
    body.appendChild(wrap);
    bindImage(img, wrap);
  }

  function renderVideo(url) {
    var body = el('pvBody');
    var v = doc.createElement('video');
    v.className = 'pv-video';
    v.controls = true;
    v.autoplay = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = url;
    v.addEventListener('loadedmetadata', function () {
      if (v.videoWidth && v.videoHeight) v.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight;
    });
    v.addEventListener('error', function () { showError('视频无法播放（格式不受支持或链接已过期）', true); });
    body.appendChild(v);
    var p = v.play();
    if (p && p.catch) p.catch(function () {});
  }

  function renderAudio(url, it) {
    var body = el('pvBody');
    var card = doc.createElement('div');
    card.className = 'pv-audio-card';
    card.innerHTML =
      '<div class="pv-audio-ico"><i class="fas fa-music"></i></div>' +
      '<div class="pv-audio-name">' + esc(it.name) + '</div>' +
      '<div class="pv-audio-sub">' + [fmtSize(it.size), typeLabel(it.type, it.name)].filter(Boolean).join(' · ') + '</div>';
    var a = doc.createElement('audio');
    a.controls = true;
    a.autoplay = true;
    a.src = url;
    a.addEventListener('error', function () { showError('音频无法播放（格式不受支持或链接已过期）', true); });
    card.appendChild(a);
    body.appendChild(card);
    var p = a.play();
    if (p && p.catch) p.catch(function () {});
  }

  function renderPdf(url, it) {
    var body = el('pvBody');
    var wrap = doc.createElement('div');
    wrap.className = 'pv-pdf-wrap';
    var frame = doc.createElement('iframe');
    frame.className = 'pv-pdf';
    frame.title = it.name;
    frame.src = url + (url.indexOf('#') >= 0 ? '' : '#view=FitH');
    wrap.appendChild(frame);
    var tip = doc.createElement('div');
    tip.className = 'pv-pdf-tip';
    tip.innerHTML = '看不到内容？说明浏览器没有启用内置 PDF 阅读器 · <a href="' + esc(url) + '" target="_blank" rel="noopener">在新窗口打开</a>';
    wrap.appendChild(tip);
    body.appendChild(wrap);
  }

  function fetchText(url, token) {
    return new Promise(function (resolve, reject) {
      if (!global.fetch) { reject(new Error('no fetch')); return; }
      var ctl = global.AbortController ? new global.AbortController() : null;
      var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
      fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(function (txt) { clearTimeout(timer); if (token === PV.token) resolve(txt); })
        .catch(function (e) { clearTimeout(timer); if (token === PV.token) reject(e); });
    });
  }

  function renderCode(text, wrapLines) {
    var body = el('pvBody');
    var lines = text.split('\n');
    var box = doc.createElement('div');
    box.className = 'pv-code' + (wrapLines ? ' is-wrap' : '');
    if (text.length <= LINES_LIMIT && lines.length <= 20000) {
      var ln = doc.createElement('div');
      ln.className = 'pv-lines';
      ln.textContent = lines.map(function (_, i) { return i + 1; }).join('\n');
      box.appendChild(ln);
    }
    var pre = doc.createElement('pre');
    var code = doc.createElement('code');
    code.textContent = text;
    pre.appendChild(code);
    box.appendChild(pre);
    body.appendChild(box);
  }

  function inlineMd(s) {
    var t = esc(s);
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    t = t.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    return t;
  }

  function markdownToHtml(src) {
    var lines = String(src).replace(/\r\n?/g, '\n').split('\n');
    var out = [], i = 0;
    while (i < lines.length) {
      var line = lines[i];

      var fence = line.match(/^\s*```\s*([\w+#.-]*)\s*$/);
      if (fence) {
        var buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (/^\s*$/.test(line)) { i++; continue; }
      if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(line)) { out.push('<hr>'); i++; continue; }

      var h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        var lv = Math.min(4, h[1].length);
        out.push('<h' + lv + '>' + inlineMd(h[2].trim()) + '</h' + lv + '>');
        i++;
        continue;
      }

      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
        var parseRow = function (row) {
          return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); });
        };
        var head = parseRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(parseRow(lines[i])); i++; }
        var html = '<table><thead><tr>' + head.map(function (c) { return '<th>' + inlineMd(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
        html += rows.map(function (r) {
          return '<tr>' + r.map(function (c) { return '<td>' + inlineMd(c) + '</td>'; }).join('') + '</tr>';
        }).join('');
        out.push(html + '</tbody></table>');
        continue;
      }

      if (/^\s*>/.test(line)) {
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push('<blockquote>' + inlineMd(q.join(' ')) + '</blockquote>');
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        var ul = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          ul.push('<li>' + inlineMd(lines[i].replace(/^\s*[-*+]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + ul.join('') + '</ul>');
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        var ol = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          ol.push('<li>' + inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ol>' + ol.join('') + '</ol>');
        continue;
      }

      var para = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}\s|```|\s*>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])) {
        para.push(lines[i]); i++;
      }
      if (para.length) out.push('<p>' + inlineMd(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    return out.join('\n');
  }

  function parseCsv(text, delim) {
    var rows = [], row = [], cell = '', quoted = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else quoted = false;
        } else cell += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delim) {
        row.push(cell); cell = '';
      } else if (ch === '\n') {
        row.push(cell); rows.push(row); row = []; cell = '';
        if (rows.length > 1000) break;
      } else if (ch !== '\r') {
        cell += ch;
      }
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function renderCsv(text, it) {
    var delim = /\.tsv$/i.test(it.name) ? '\t' : ',';
    var all = parseCsv(text, delim).filter(function (r) { return r.some(function (c) { return c !== ''; }); });
    if (!all.length) { renderCode(text, true); return; }
    var MAX_ROWS = 300, MAX_COLS = 40;
    var head = all[0];
    var rows = all.slice(1, MAX_ROWS + 1);
    var cols = Math.min(MAX_COLS, Math.max.apply(null, all.map(function (r) { return r.length; })));

    var wrap = doc.createElement('div');
    wrap.className = 'pv-table-wrap';
    var html = '<table class="pv-table"><thead><tr>';
    for (var c = 0; c < cols; c++) html += '<th>' + esc(head[c] == null || head[c] === '' ? '第 ' + (c + 1) + ' 列' : head[c]) + '</th>';
    html += '</tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr>';
      for (var c2 = 0; c2 < cols; c2++) html += '<td title="' + esc(r[c2] || '') + '">' + esc(r[c2] || '') + '</td>';
      html += '</tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
    if (all.length - 1 > MAX_ROWS) {
      var note = doc.createElement('div');
      note.className = 'pv-table-note';
      note.textContent = '仅显示前 ' + MAX_ROWS + ' 行，共 ' + (all.length - 1) + ' 行 · 下载后可查看完整表格';
      wrap.appendChild(note);
    }
    el('pvBody').appendChild(wrap);
  }

  function renderJson(text) {
    var pretty = text;
    try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
    renderCode(pretty, false);
  }

  function release() {
    var c = el('pvBody');
    if (!c) return;
    c.querySelectorAll('video,audio').forEach(function (m) {
      try {
        m.pause();
        m.removeAttribute('src');
        m.load();
      } catch (e) {}
    });
    c.innerHTML = '';
    c.className = 'pv-body';
    showZoom(false);
  }

  function setHeader(it) {
    el('pvName').textContent = it.name;
    var bits = [];
    if (it.size) bits.push(fmtSize(it.size));
    var label = typeLabel(it.type, it.name);
    if (label) bits.push(label);
    if (it.time) bits.push(fmtDate(it.time));
    if (PV.items.length > 1) bits.push((PV.index + 1) + ' / ' + PV.items.length);
    el('pvSub').textContent = bits.join('  ·  ');
  }

  function isTouch() {
    try {
      return !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
    } catch (e) { return false; }
  }

  function updateNav() {
    var multi = PV.items.length > 1;
    var prev = el('pvPrev'), next = el('pvNext');
    prev.hidden = !multi;
    next.hidden = !multi;
    prev.disabled = PV.index <= 0;
    next.disabled = PV.index >= PV.items.length - 1;

    var hint;
    if (isTouch()) {
      hint = multi ? '左右滑动切换 · 双指缩放 · 双击放大' : '双指缩放 · 双击放大';
    } else {
      hint = multi ? '<b>←</b> <b>→</b> 切换 · <b>Esc</b> 关闭' : '<b>Esc</b> 关闭';
    }
    el('pvFoot').innerHTML = '<span class="pv-kbd-hint">' + hint + '</span>';
  }

  function render() {
    var it = PV.items[PV.index];
    if (!it) return;
    var kind = kindOf(it.type, it.name);
    PV.kind = kind;
    PV.item = it;
    PV.scale = 1; PV.tx = 0; PV.ty = 0;
    PV.url = '';
    var token = ++PV.token;

    release();
    setHeader(it);
    updateNav();
    setLoading();
    el('pvOpenNew').classList.add('is-off');

    if (kind === 'other') { showUnsupported(it); return; }
    if ((kind === 'text' || kind === 'json' || kind === 'csv' || kind === 'markdown') &&
        Number(it.size) > TEXT_LIMIT) { showTooLarge(it); return; }

    Promise.resolve(PV.resolveUrl ? PV.resolveUrl(it) : it.url).then(function (url) {
      if (token !== PV.token) return;
      if (!url) { showError('获取预览链接失败，请稍后重试'); return; }
      PV.url = url;

      var open = el('pvOpenNew');
      open.href = url;
      open.classList.remove('is-off');

      // 清掉加载态，避免骨架与内容同框
      var bodyEl = el('pvBody');
      bodyEl.innerHTML = '';
      bodyEl.className = 'pv-body';

      if (kind === 'image') { renderImage(url, it, token); return; }
      if (kind === 'video') { renderVideo(url, it); return; }
      if (kind === 'audio') { renderAudio(url, it); return; }
      if (kind === 'pdf') { renderPdf(url, it); return; }

      setLoading('正在读取文件…');
      fetchText(url, token).then(function (text) {
        if (token !== PV.token) return;
        var c = el('pvBody');
        c.className = 'pv-body pv-doc';
        c.innerHTML = '';
        if (kind === 'json') renderJson(text);
        else if (kind === 'csv') renderCsv(text, it);
        else if (kind === 'markdown') {
          var div = doc.createElement('div');
          div.className = 'pv-md';
          div.innerHTML = markdownToHtml(text);
          c.appendChild(div);
        } else {
          var longest = text.split('\n').reduce(function (m, l) { return Math.max(m, l.length); }, 0);
          renderCode(text, longest <= 120 && text.length < 20000);
        }
      }).catch(function () {
        if (token === PV.token) showError('文件内容加载失败，可能链接已过期', true);
      });
    }).catch(function () {
      if (token === PV.token) showError('获取预览链接失败，请稍后重试');
    });
  }

  function step(delta) {
    var next = PV.index + delta;
    if (next < 0 || next >= PV.items.length) return;
    PV.index = next;
    render();
  }

  // ====================== 对外接口 ======================
  function open(opts) {
    opts = opts || {};
    var items = (opts.items || []).filter(Boolean);
    if (!items.length) return;
    ensureDom();

    PV.items = items;
    var idx = Number(opts.index) || 0;
    PV.index = Math.max(0, Math.min(items.length - 1, idx));
    PV.resolveUrl = opts.resolveUrl || null;
    PV.onDownload = opts.onDownload || null;
    PV.lastFocus = doc.activeElement;
    PV.prevOverflow = doc.body.style.overflow;
    PV.open = true;

    var wrap = el('kjPreview');
    wrap.hidden = false;
    doc.body.style.overflow = 'hidden';

    render();

    setTimeout(function () {
      // 焦点交给容器：键盘操作由 document 统一处理，避免打开瞬间在关闭按钮上留下焦圈
      if (wrap.focus) wrap.focus({ preventScroll: true });
    }, 30);
  }

  function close() {
    var wrap = el('kjPreview');
    if (!wrap || wrap.hidden) return;
    PV.open = false;
    PV.token++;
    release();
    wrap.hidden = true;
    doc.body.style.overflow = PV.prevOverflow || '';
    try { if (PV.lastFocus && PV.lastFocus.focus) PV.lastFocus.focus({ preventScroll: true }); } catch (e) {}
    PV.lastFocus = null;
    PV.item = null;
    PV.items = [];
    PV.index = 0;
    PV.url = '';
    PV.kind = '';
  }

  global.KJFiles = {
    open: open,
    close: close,
    kindOf: kindOf,
    isOpen: function () { return PV.open; }
  };
})(window);

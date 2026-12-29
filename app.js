(function () {
  'use strict';

  const SESSION_KEY = 'nh_reps_session_v1';
  const PENDING_REG_KEY = 'nh_reps_pending_reg_v1';
  const THEME_KEY = 'nh_reps_theme_v1';
  const INSTALL_DISMISS_KEY = 'nh_reps_install_dismissed_v1';
  const WELCOME_SEEN_KEY = 'nh_reps_welcome_v1_seen';
  const ABOUT_DISCLAIMER_FULL = 'هذا التطبيق هو أداة رقمية مساندة غير رسمية وُضعت لتبسيط الرقابة والمتابعة وتوحيد المواقف وتقليل العبء الإداري، ولا يُعدّ وثيقة رسمية ولا يُغني بأي حال عن الكتب والمخاطبات الرسمية أو السجلات المخزنية المعتمدة. جميع الأرقام والمؤشرات المعروضة فيه استرشادية وتخضع للتدقيق والاعتماد وفق السجلات والكتب الرسمية فقط.';
  const ABOUT_DISCLAIMER_SHORT = 'تنويه: هذا التطبيق أداة رقمية مساندة غير رسمية لتبسيط المتابعة والمواقف، ولا يُغني عن المخاطبات والكتب الرسمية المعتمدة.';

  let cfg = null;
  let session = null;
  let profile = null;
  let authTab = 'login'; // 'login' | 'register'
  let regStep = 1; // 1 = institution join code, 2 = personal account
  let institutions = [];
  let verifiedInst = null; // { id, name, joinCode }
  let dashTab = 'pending'; // 'pending' | 'history'
  let pendingQueries = [];
  let historyResponses = [];
  let transferNotices = [];
  let repAlerts = [];
  let showAlertForm = false;
  let toastTimer = null;
  let deferredInstallPrompt = null;
  let isOffline = !navigator.onLine;
  let usingOfflineCache = false;
  let cacheSavedAt = 0;
  let swReloading = false;
  let swPendingReload = false;
  const SOURCE_BADGES = {
    allocation: { label: 'تحصيص من القسم', cls: 'b-teal' },
    purchase: { label: 'مشتريات فرعية', cls: 'b-warn' },
    transfer: { label: 'مناقلة', cls: 'b-warn' },
    stock_check: { label: 'جرد رصيد حالي', cls: 'b-ok' }
  };

  function sGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function sDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', !!dark);
    sSet(THEME_KEY, dark ? 'dark' : 'light');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#020617' : '#0f2942');
  }

  function isStandalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    } catch (e) { return false; }
  }

  function renderTopBanners() {
    const out = [];
    if (usingOfflineCache) {
      out.push('<div class="notice n-warn">⚠ وضع عدم الاتصال — يتم عرض آخر الاستعلامات المحفوظة. اكتب الأرقام الآن وستُحفظ تلقائياً كمسودات محلية حتى عودة الإنترنت.</div>');
    } else if (isOffline) {
      out.push('<div class="notice n-warn">⚠ لا يوجد اتصال بالإنترنت حالياً — يرجى إعادة المحاولة عند توفر الشبكة.</div>');
    }
    if (!isStandalone() && sGet(INSTALL_DISMISS_KEY) !== '1') {
      if (deferredInstallPrompt) {
        out.push(`<div class="notice n-ok banner-row"><span>📲 ثبّت بوابة المخولين على الشاشة الرئيسية لفتح أسرع.</span><span style="display:flex;gap:6px;"><button type="button" class="mini-btn" id="btn-install-pwa">تثبيت الآن</button><button type="button" class="mini-btn" id="btn-dismiss-pwa">لاحقاً</button></span></div>`);
      } else if (/iphone|ipad|ipod/i.test(String(navigator.userAgent || ''))) {
        out.push(`<div class="notice n-ok banner-row"><span>📲 على iPhone: اضغط زر <b>مشاركة</b> ثم <b>إضافة إلى الشاشة الرئيسية</b>.</span><button type="button" class="mini-btn" id="btn-dismiss-pwa">إغلاق</button></div>`);
      }
    }
    return out.join('');
  }

  function bindBannerEvents() {
    const inst = document.getElementById('btn-install-pwa');
    if (inst) inst.onclick = async () => {
      if (!deferredInstallPrompt) return;
      try { deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice; } catch (e) {}
      deferredInstallPrompt = null;
      sSet(INSTALL_DISMISS_KEY, '1');
      render();
    };
    const dis = document.getElementById('btn-dismiss-pwa');
    if (dis) dis.onclick = () => { sSet(INSTALL_DISMISS_KEY, '1'); render(); };
  }

  function translateAuthError(msg) {
    const s = String(msg || '');
    if (/invalid login credentials/i.test(s)) return 'اسم المستخدم أو كلمة المرور غير صحيحة.';
    if (/user already registered|already exists/i.test(s)) return 'هذا الحساب مسجل مسبقاً — انتقل إلى تبويب «تسجيل الدخول».';
    if (/email not confirmed/i.test(s)) return 'البريد الإلكتروني غير مؤكد بعد — يرجى تأكيده أو مراجعة مدير القسم.';
    if (/password should be at least/i.test(s)) return 'كلمة المرور قصيرة جداً (يجب أن لا تقل عن 6 أحرف).';
    if (/unable to validate email|invalid email/i.test(s)) return 'صيغة البريد الإلكتروني أو اسم المستخدم غير صالحة (استخدم حروفاً إنجليزية وأرقاماً فقط).';
    if (/failed to fetch|networkerror/i.test(s)) return 'تعذر الاتصال بالخادم — تحقق من اتصال الإنترنت.';
    if (/jwt expired/i.test(s)) return 'انتهت الجلسة — يرجى المحاولة مجدداً.';
    if (/rate limit|too many requests/i.test(s)) return 'طلبات كثيرة خلال وقت قصير — انتظر قليلاً ثم أعد المحاولة.';
    if (/suspended|تجميد/i.test(s)) return 'تم تجميد الحساب من قبل مدير القسم.';
    return s;
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
  }

  function normalizeEmail(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (s.includes('@')) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
    }
    const clean = s.replace(/[^a-z0-9._-]/g, '');
    if (clean.length < 2) return '';
    return `${clean}@reps.nineveh.local`;
  }

  function getTodayYmd() {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const m = {};
      parts.forEach((p) => { m[p.type] = p.value; });
      if (m.year && m.month && m.day) return `${m.year}-${m.month}-${m.day}`;
    } catch (e) {}
    return new Date().toISOString().slice(0, 10);
  }

  async function loadConfig() {
    try {
      const r = await fetch('./reps-config.json', { cache: 'no-cache' });
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      if (r.ok && ct.includes('json')) {
        const d = await r.json();
        if (d && /^https:\/\//i.test(String(d.url || '').trim()) && String(d.anonKey || '').trim().length > 20) {
          cfg = { url: String(d.url).trim().replace(/\/+$/, ''), anonKey: String(d.anonKey).trim() };
        }
      }
    } catch (e) {}
  }

  async function sbFetch(path, opts = {}) {
    if (!cfg) throw new Error('إعدادات بوابة المخولين غير منشورة بعد.');
    const usedUserSession = Boolean(opts.authToken === undefined && session && session.access_token);
    const token = (opts.authToken !== undefined ? opts.authToken : (session && session.access_token)) || cfg.anonKey;
    const headers = Object.assign({
      apikey: cfg.anonKey,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Accept-Profile': 'public',
      'Content-Profile': 'public'
    }, opts.headers || {});
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${cfg.url}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    });
    if (resp.status === 401 && usedUserSession && !opts._retried) {
      const refreshed = await refreshSessionIfNeeded();
      if (refreshed) {
        return sbFetch(path, Object.assign({}, opts, { _retried: true }));
      }
    }
    const txt = await resp.text();
    let json = null;
    if (txt) { try { json = JSON.parse(txt); } catch (e) { json = txt; } }
    if (!resp.ok) {
      const msg = (json && (json.error_description || json.msg || json.message)) || (`HTTP ${resp.status}`);
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return json;
  }

  function loadStoredSession() {
    try {
      const raw = sGet(SESSION_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      return (p && p.access_token && p.user && p.user.id) ? p : null;
    } catch (e) { return null; }
  }

  function saveSession(s) {
    session = s;
    if (s) sSet(SESSION_KEY, JSON.stringify(s));
    else sDel(SESSION_KEY);
  }

  async function refreshSessionIfNeeded() {
    if (!session || !session.refresh_token) return false;
    try {
      const res = await sbFetch('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        authToken: cfg.anonKey,
        body: { refresh_token: session.refresh_token }
      });
      if (res && res.access_token) {
        saveSession(res);
        return true;
      }
    } catch (e) {}
    return false;
  }

  async function loadInstitutions() {
    try {
      const rows = await sbFetch('/rest/v1/rpc/nh_list_active_institutions', {
        method: 'POST',
        authToken: cfg.anonKey,
        body: {}
      });
      institutions = Array.isArray(rows) ? rows : [];
    } catch (e) {
      institutions = [];
    }
  }

  async function completePendingRegistration() {
    const raw = sGet(PENDING_REG_KEY);
    if (!raw || !session) return;
    try {
      const p = JSON.parse(raw);
      if (p && p.institution_id && p.join_code && p.full_name) {
        await sbFetch('/rest/v1/rpc/nh_register_rep_profile', {
          method: 'POST',
          body: {
            p_institution_id: p.institution_id,
            p_join_code: p.join_code,
            p_full_name: p.full_name,
            p_phone: p.phone || '',
            p_job_title: p.job_title || '',
            p_email: p.email || ''
          }
        });
      }
      sDel(PENDING_REG_KEY);
    } catch (e) {}
  }

  function cacheKeyForSession() {
    return (session && session.user && session.user.id) ? ('nh_reps_cache_v1_' + session.user.id) : '';
  }

  async function loadProfileAndData() {
    if (!session) return;
    try {
      try {
        const profs = await sbFetch(`/rest/v1/nh_rep_profiles?user_id=eq.${encodeURIComponent(session.user.id)}&select=*`);
        profile = (Array.isArray(profs) && profs[0]) ? profs[0] : null;
      } catch (e) {
        if (e.status === 401) {
          const ok = await refreshSessionIfNeeded();
          if (ok) return loadProfileAndData();
          saveSession(null);
          profile = null;
          render();
          return;
        }
        throw e;
      }

      if (!profile) {
        await completePendingRegistration();
        const profs2 = await sbFetch(`/rest/v1/nh_rep_profiles?user_id=eq.${encodeURIComponent(session.user.id)}&select=*`);
        profile = (Array.isArray(profs2) && profs2[0]) ? profs2[0] : null;
        if (!profile) {
          await loadInstitutions();
        }
      }

      if (profile && profile.status === 'approved') {
        let qs;
        try {
          qs = await sbFetch('/rest/v1/nh_stock_queries?status=eq.pending&select=id,cycle_id,institution_id,stage_no,stage_label,query_type,source_type,material_code,material_name,unit,batch_no,expiry_date,prompt_note,sent_at,status&order=sent_at.desc');
        } catch (qErr) {
          qs = await sbFetch('/rest/v1/nh_stock_queries?status=eq.pending&select=id,cycle_id,institution_id,stage_no,stage_label,query_type,material_code,material_name,unit,batch_no,expiry_date,prompt_note,sent_at,status&order=sent_at.desc');
        }
        let rs;
        try {
          rs = await sbFetch('/rest/v1/nh_stock_responses?select=id,query_id,opening_stock_qty,transferred_out_qty,transferred_in_qty,reported_qty,event_date,stockout_date,damaged_or_expired_qty,rep_full_name,notes,submitted_at,nh_stock_queries(material_name,material_code,unit,stage_label,query_type,source_type)&order=submitted_at.desc&limit=30');
        } catch (rErr) {
          try {
            rs = await sbFetch('/rest/v1/nh_stock_responses?select=id,query_id,opening_stock_qty,reported_qty,event_date,stockout_date,damaged_or_expired_qty,rep_full_name,notes,submitted_at,nh_stock_queries(material_name,material_code,unit,stage_label,query_type,source_type)&order=submitted_at.desc&limit=30');
          } catch (rErr2) {
            rs = await sbFetch('/rest/v1/nh_stock_responses?select=id,query_id,reported_qty,event_date,damaged_or_expired_qty,rep_full_name,notes,submitted_at,nh_stock_queries(material_name,material_code,unit,stage_label,query_type)&order=submitted_at.desc&limit=30');
          }
        }
        const [tnRows, alRows] = await Promise.all([
          sbFetch('/rest/v1/nh_transfer_notices?status=eq.active&order=sent_at.desc&limit=20').catch(() => []),
          sbFetch('/rest/v1/nh_rep_alerts?order=created_at.desc&limit=15').catch(() => [])
        ]);
        pendingQueries = Array.isArray(qs) ? qs : [];
        historyResponses = Array.isArray(rs) ? rs : [];
        transferNotices = Array.isArray(tnRows) ? tnRows : [];
        repAlerts = Array.isArray(alRows) ? alRows : [];
      } else {
        pendingQueries = [];
        historyResponses = [];
        transferNotices = [];
        repAlerts = [];
      }
      usingOfflineCache = false;
      cacheSavedAt = Date.now();
      const ck = cacheKeyForSession();
      if (ck && profile) {
        sSet(ck, JSON.stringify({ savedAt: cacheSavedAt, profile, pendingQueries, historyResponses, transferNotices, repAlerts }));
      }
    } catch (netErr) {
      const ck = cacheKeyForSession();
      let restored = false;
      if (ck) {
        try {
          const cached = JSON.parse(sGet(ck) || 'null');
          if (cached && cached.profile) {
            profile = cached.profile;
            pendingQueries = Array.isArray(cached.pendingQueries) ? cached.pendingQueries : [];
            historyResponses = Array.isArray(cached.historyResponses) ? cached.historyResponses : [];
            transferNotices = Array.isArray(cached.transferNotices) ? cached.transferNotices : [];
            repAlerts = Array.isArray(cached.repAlerts) ? cached.repAlerts : [];
            usingOfflineCache = true;
            cacheSavedAt = Number(cached.savedAt) || 0;
            restored = true;
          }
        } catch (e) {}
      }
      if (!restored) throw netErr;
    }
  }

  function updateHeader() {
    const sub = document.getElementById('top-sub');
    const act = document.getElementById('top-actions');
    if (profile && profile.institution_name) {
      sub.textContent = `${profile.institution_name} — ${profile.full_name}`;
    } else {
      sub.textContent = 'دائرة صحة نينوى / قسم الصيدلة';
    }
    const themeBtnHtml = '<button type="button" class="icon-btn" id="btn-theme" title="تبديل المظهر" aria-label="تبديل المظهر">◐</button>';
    const aboutBtnHtml = '<button type="button" class="icon-btn" id="btn-about" title="حول التطبيق والدليل" aria-label="حول التطبيق والدليل">ⓘ</button>';
    if (session) {
      act.innerHTML = `
        <button type="button" class="icon-btn" id="btn-refresh" aria-label="تحديث">↻</button>
        ${aboutBtnHtml}
        ${themeBtnHtml}
        <button type="button" class="icon-btn" id="btn-logout">خروج</button>
      `;
      document.getElementById('btn-refresh').onclick = async () => {
        try {
          await loadProfileAndData();
          render();
          toast(usingOfflineCache ? 'لا يوجد إنترنت — يتم عرض آخر نسخة محفوظة محلياً' : 'تم التحديث');
        } catch (e) { toast(translateAuthError(e.message)); }
      };
      document.getElementById('btn-logout').onclick = () => {
        saveSession(null);
        profile = null;
        pendingQueries = [];
        historyResponses = [];
        render();
      };
    } else {
      act.innerHTML = aboutBtnHtml + themeBtnHtml;
    }
    const ab = document.getElementById('btn-about');
    if (ab) ab.onclick = openRepsAboutModal;
    const tb = document.getElementById('btn-theme');
    if (tb) tb.onclick = () => applyTheme(!document.documentElement.classList.contains('dark'));
  }

  async function openRepsAboutModal() {
    const ov = document.getElementById('reps-about-overlay');
    const body = document.getElementById('reps-about-body');
    if (!ov || !body) return;
    const canMsg = Boolean(session && profile && profile.status === 'approved');
    body.innerHTML = `
      <div class="notice n-warn" style="line-height:1.75;">
        <strong>⚠ تنويه وإخلاء مسؤولية مهم:</strong><br>${esc(ABOUT_DISCLAIMER_FULL)}
      </div>
      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px;font-size:12.5px;line-height:1.75;margin-bottom:10px;">
        <div style="font-weight:900;margin-bottom:4px;">حول البوابة — الإصدار <span class="mono">v2.26.7</span></div>
        <div style="color:var(--muted);">واجهة مساندة مخصّصة لمخولي المؤسسات الصحية لاستلام استعلامات الأرصدة والإجابة عنها بسهولة وسرية تامة.</div>
      </div>
      <details open style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:10px 12px;font-size:12.5px;line-height:1.75;margin-bottom:10px;">
        <summary style="font-weight:900;cursor:pointer;">📖 دليل الاستخدام السريع</summary>
        <ul style="margin:6px 0 0;padding-right:18px;">
          <li><strong>تأكيد الاستلام:</strong> يُسجّل الكمية المستلمة فعلياً من المؤسسة وتاريخها.</li>
          <li><strong>استعلام الرصيد:</strong> يُسجّل الكمية المتبقية وقت الإجابة، مع إمكانية إضافة <strong>+ مناقلة (صادرة/واردة)</strong> أو <strong>+ تالف / منتهي</strong> حتى لا تُحسب ضمن الصرف الفعلي.</li>
          <li><strong>إبلاغ عاجل:</strong> استخدم زر البلاغ لإشعار قسم الصيدلة فوراً عن أي شحّ حرج أو فائض قريب الانتهاء.</li>
          <li><strong>التثبيت على الهاتف:</strong> من متصفح Chrome على أندرويد (تثبيت التطبيق)، أو من Safari على آيفون (مشاركة ← إضافة إلى الشاشة الرئيسية).</li>
        </ul>
      </details>
      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px;">
        <div style="font-weight:900;font-size:13px;margin-bottom:6px;">✉️ إرسال رسالة أو ملاحظة لإدارة النظام</div>
        ${canMsg ? `
          <form id="form-reps-support">
            <div class="field">
              <label>التصنيف</label>
              <select class="select" id="rs-cat">
                <option value="feedback">ملاحظة عامة</option>
                <option value="issue">مشكلة تقنية</option>
                <option value="suggestion">اقتراح تطوير</option>
              </select>
            </div>
            <div class="field">
              <label>نص الرسالة</label>
              <textarea class="textarea" id="rs-msg" rows="3" maxlength="1500" required placeholder="اكتب رسالتك هنا — تصل مباشرة إلى لوحة إدارة النظام فقط..."></textarea>
            </div>
            <button type="submit" class="btn btn-primary" id="rs-submit">إرسال الرسالة لإدارة النظام</button>
          </form>
          <div id="rs-history" style="margin-top:10px;"></div>
        ` : `
          <div class="notice n-warn" style="margin-bottom:0;">تُفعّل خانة مراسلة إدارة النظام تلقائياً بعد تسجيل الدخول واعتماد حسابك.</div>
        `}
      </div>
    `;
    ov.classList.remove('hidden');

    if (canMsg) {
      const histEl = body.querySelector('#rs-history');
      const loadSent = async () => {
        if (!histEl) return;
        try {
          const rows = await sbFetch('/rest/v1/nh_support_messages?select=id,category,message_text,status,created_at&order=created_at.desc&limit=5');
          if (!Array.isArray(rows) || !rows.length) { histEl.innerHTML = ''; return; }
          histEl.innerHTML = `<div style="font-size:11.5px;font-weight:800;color:var(--muted);margin-bottom:4px;">آخر رسائلك المرسلة:</div>` + rows.map((r) => {
            const st = r.status === 'unread' ? 'بانتظار القراءة' : 'تمت القراءة ✓';
            return `<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:7px 9px;font-size:11.5px;margin-bottom:5px;">
              <div style="display:flex;justify-content:space-between;color:var(--muted);margin-bottom:2px;"><span class="mono">${esc(String(r.created_at || '').slice(0, 10))}</span><span>${st}</span></div>
              <div style="white-space:pre-wrap;">${esc(r.message_text || '')}</div>
            </div>`;
          }).join('');
        } catch (e) { histEl.innerHTML = ''; }
      };
      loadSent();

      const fSup = body.querySelector('#form-reps-support');
      if (fSup) {
        fSup.onsubmit = async (e) => {
          e.preventDefault();
          const btn = body.querySelector('#rs-submit');
          const cat = body.querySelector('#rs-cat').value;
          const msg = body.querySelector('#rs-msg').value.trim();
          if (msg.length < 3) { toast('يرجى كتابة نص رسالة واضح (3 أحرف على الأقل)'); return; }
          if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
          try {
            await sbFetch('/rest/v1/rpc/nh_submit_support_message', {
              method: 'POST',
              body: { p_app_kind: 'reps', p_category: cat, p_message: msg }
            });
            body.querySelector('#rs-msg').value = '';
            toast('تم إرسال رسالتك إلى إدارة النظام بنجاح ✓');
            await loadSent();
          } catch (err) {
            const m = String((err && err.message) || '');
            if (/nh_submit_support_message|does not exist|schema cache|404/i.test(m)) {
              toast('خدمة الرسائل قيد التفعيل حالياً من إدارة النظام');
            } else {
              toast('تعذر الإرسال: ' + translateAuthError(m));
            }
          } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'إرسال الرسالة لإدارة النظام'; }
          }
        };
      }
    }
  }

  function renderAuthView() {
    const instOpts = institutions.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
    return `
      <div class="card">
        <div class="tabs">
          <button type="button" class="tab-btn${authTab === 'login' ? ' active' : ''}" id="tab-login">تسجيل الدخول</button>
          <button type="button" class="tab-btn${authTab === 'register' ? ' active' : ''}" id="tab-register">تسجيل مخول جديد</button>
        </div>

        ${authTab === 'login' ? `
          <form id="form-login">
            <div class="field">
              <label>البريد الإلكتروني أو اسم المستخدم</label>
              <input type="text" class="input ltr" id="lg-email" required autocomplete="username">
            </div>
            <div class="field">
              <label>كلمة المرور الشخصية</label>
              <input type="password" class="input ltr" id="lg-pass" required autocomplete="current-password">
            </div>
            <button type="submit" class="btn btn-primary">دخول إلى بوابة المؤسسة</button>
          </form>
        ` : (regStep === 1 ? `
          <div class="notice n-warn">الخطوة 1 من 2: اختر مؤسستك وأدخل كلمة سر المؤسسة التي استلمتها من مدير قسم الصيدلة.</div>
          <form id="form-reg-step1">
            <div class="field">
              <label>المؤسسة الصحية</label>
              <select class="select" id="rg-inst" required>
                <option value="">— اختر المؤسسة —</option>
                ${instOpts}
              </select>
            </div>
            <div class="field">
              <label>كلمة سر المؤسسة</label>
              <input type="password" class="input ltr" id="rg-code" required autocomplete="off">
            </div>
            <button type="submit" class="btn btn-primary">التحقق والمتابعة</button>
          </form>
        ` : `
          <div class="notice n-ok">تم التحقق من مؤسسة: <strong>${esc(verifiedInst.name)}</strong> ✓<br>الخطوة 2 من 2: أنشئ حسابك الشخصي (سيبقى بانتظار موافقة مدير القسم).</div>
          <form id="form-reg-step2">
            <div class="field"><label>الاسم الثلاثي الكامل</label><input type="text" class="input" id="rg-name" required></div>
            <div class="field"><label>الصفة الوظيفية (مثلاً: صيدلي مسؤول المخزن)</label><input type="text" class="input" id="rg-job"></div>
            <div class="field"><label>رقم الهاتف (اختياري)</label><input type="tel" class="input ltr" id="rg-phone"></div>
            <div class="field"><label>البريد الإلكتروني أو اسم مستخدم</label><input type="text" class="input ltr" id="rg-email" required></div>
            <div class="field"><label>كلمة المرور الشخصية (6 أحرف على الأقل)</label><input type="password" class="input ltr" id="rg-pass" minlength="6" required></div>
            <button type="submit" class="btn btn-primary">إرسال طلب الانضمام للموافقة</button>
            <button type="button" class="btn btn-secondary" id="rg-back" style="margin-top:8px;">رجوع</button>
          </form>
        `)}
        <div class="notice n-warn" style="margin-top:12px;margin-bottom:8px;font-size:11.5px;line-height:1.65;">${esc(ABOUT_DISCLAIMER_SHORT)}</div>
        <button type="button" class="btn btn-secondary" id="btn-auth-about">ℹ️ حول التطبيق وإخلاء المسؤولية ودليل الاستخدام</button>
      </div>
    `;
  }

  function renderPendingApprovalView() {
    if (!profile) {
      const instOpts = institutions.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
      return `
        <div class="card">
          <div class="notice n-warn">حسابك مسجل الدخول ولكن لم يُربط بمؤسسة بعد. أكمل ربط حسابك بمؤسستك مباشرة من هنا:</div>
          <form id="form-link-inst">
            <div class="field">
              <label>المؤسسة الصحية</label>
              <select class="select" id="lk-inst" required>
                <option value="">— اختر المؤسسة —</option>
                ${instOpts}
              </select>
            </div>
            <div class="field">
              <label>كلمة سر المؤسسة</label>
              <input type="password" class="input ltr" id="lk-code" required autocomplete="off">
            </div>
            <div class="field"><label>الاسم الثلاثي الكامل</label><input type="text" class="input" id="lk-name" required></div>
            <div class="field"><label>الصفة الوظيفية</label><input type="text" class="input" id="lk-job"></div>
            <div class="field"><label>رقم الهاتف (اختياري)</label><input type="tel" class="input ltr" id="lk-phone"></div>
            <button type="submit" class="btn btn-primary">ربط الحساب بالمؤسسة وإرسال للموافقة</button>
          </form>
        </div>
      `;
    }
    const lbl = profile.status === 'pending'
      ? 'طلبك بانتظار موافقة مدير قسم الصيدلة'
      : (profile.status === 'suspended' ? 'تم تجميد هذا الحساب مؤقتاً من الإدارة' : 'تم رفض طلب الانضمام');
    const cls = profile.status === 'pending' ? 'n-warn' : 'n-err';
    return `
      <div class="card">
        <div class="notice ${cls}"><strong>${lbl}</strong></div>
        <p style="font-size:13px;color:var(--muted);">المؤسسة: <strong>${esc(profile.institution_name)}</strong><br>الاسم: <strong>${esc(profile.full_name)}</strong></p>
        <button type="button" class="btn btn-primary" id="btn-check-approval">تحديث حالة الاعتماد</button>
      </div>
    `;
  }

  function renderDashboardView() {
    const showWelcome = !sGet(WELCOME_SEEN_KEY);
    const welcomeHtml = showWelcome ? `
      <div class="card" style="border:1.5px solid rgba(13,148,136,0.45);background:linear-gradient(155deg,var(--surface) 0%,var(--teal-soft) 100%);">
        <div style="font-size:14px;font-weight:900;color:var(--teal-text);margin-bottom:6px;">أهلاً بك في بوابة مخولي المؤسسات 👋</div>
        <ul style="margin:0 0 8px;padding-right:18px;font-size:12.5px;line-height:1.7;">
          <li>أجب على الاستعلامات المطلوبة بدقة حسب الرصيد الفعلي المتوفر بالمخزن.</li>
          <li>عند استعلام الرصيد استخدم <strong>+ مناقلة</strong> أو <strong>+ تالف</strong> لفصل الحركات غير الاستهلاكية.</li>
          <li>هذه أداة مساندة غير رسمية، ويمكنك مراسلة الإدارة أو قراءة الدليل في أي وقت من زر <strong>ⓘ</strong> بالأعلى.</li>
        </ul>
        <button type="button" class="btn btn-primary" id="btn-dismiss-welcome">فهمت — لا تظهرها مجدداً</button>
      </div>
    ` : '';
    const noticesHtml = transferNotices.length ? transferNotices.map((nt) => `
      <div class="card" style="border:1.5px solid rgba(13,148,136,0.5);background:linear-gradient(155deg,var(--surface) 0%,rgba(13,148,136,0.08) 100%);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div style="font-size:14px;font-weight:900;color:var(--teal-text);">💡 مقترح مناقلة من قسم الصيدلة</div>
          <span class="badge b-teal">${esc((nt.sent_at || '').slice(0, 10))}</span>
        </div>
        <div style="font-size:13.5px;margin-top:6px;line-height:1.65;">
          <div><strong>المادة:</strong> ${esc(nt.material_name)}${nt.material_code ? ` <span class="mono" style="font-size:11px;color:var(--muted)">(${esc(nt.material_code)})</span>` : ''}</div>
          <div><strong>الكمية المقترحة:</strong> ${Number(nt.suggested_qty || 0).toLocaleString('en-US')}${nt.unit ? ' ' + esc(nt.unit) : ''}</div>
          <div><strong>المصدر:</strong> ${nt.donor_institution_name ? esc(nt.donor_institution_name) : 'متوفر فائض للمناقلة عبر قسم الصيدلة'}</div>
          ${nt.director_note ? `<div><strong>ملاحظة:</strong> ${esc(nt.director_note)}</div>` : ''}
        </div>
        <div class="notice n-warn" style="margin-top:8px;margin-bottom:8px;">
          ${esc(nt.footer_text || 'يرجى اتباع الإجراءات المعتمدة في حال رغبتكم بالمناقلة.')}
        </div>
        <button type="button" class="btn btn-secondary btn-ack-notice" data-nid="${esc(nt.id)}" style="width:100%;">تم الاطلاع ✓</button>
      </div>
    `).join('') : '';

    const alertFormHtml = `
      <div style="margin-bottom:10px;">
        <button type="button" class="btn ${showAlertForm ? 'btn-secondary' : 'btn-primary'}" id="btn-toggle-rep-alert" style="width:100%;background:${showAlertForm ? '' : '#b91c1c'};">
          ${showAlertForm ? 'إخفاء نموذج البلاغ العاجل' : '🚨 إبلاغ عاجل للقسم (شحّ / فائض وصلاحية)'}
        </button>
        ${showAlertForm ? `
          <div class="card" style="margin-top:8px;border:1.5px solid rgba(220,38,38,0.35);">
            <form id="form-rep-alert">
              <div class="field">
                <label>نوع البلاغ</label>
                <select class="input" id="ra-type">
                  <option value="urgent_shortage">🔴 إنذار شحّ عاجل (قريبة النفاذ أو نفدت)</option>
                  <option value="surplus_expiry">🟢 إبلاغ عن فائض أو قرب نفاذ صلاحية (متاحة للمناقلة)</option>
                </select>
              </div>
              <div class="field"><label>اسم المادة</label><input type="text" class="input" id="ra-mat" required placeholder="مثال: Insulin / Ceftriaxone"></div>
              <div class="field"><label>الكمية المتوفرة حالياً (اختياري)</label><input type="number" min="0" step="any" class="input ltr" id="ra-qty" value="0"></div>
              <div class="field"><label>الوحدة (اختياري)</label><input type="text" class="input" id="ra-unit" placeholder="علبة / فيال / حبة"></div>
              <div class="field"><label>الرمز الوطني (اختياري)</label><input type="text" class="input ltr" id="ra-code"></div>
              <div class="field"><label>تاريخ انتهاء الصلاحية (مهم للفائض)</label><input type="date" class="input" id="ra-exp"></div>
              <div class="field"><label>ملاحظة</label><input type="text" class="input" id="ra-notes" placeholder="أي توضيح مهم لقسم الصيدلة"></div>
              <button type="submit" class="btn btn-primary" style="width:100%;">إرسال البلاغ لقسم الصيدلة</button>
            </form>
          </div>
        ` : ''}
      </div>
    `;

    return `
      ${welcomeHtml}
      ${noticesHtml}
      ${alertFormHtml}
      <div class="tabs">
        <button type="button" class="tab-btn${dashTab === 'pending' ? ' active' : ''}" id="dtab-pending">الاستعلامات المطلوبة (${pendingQueries.length})</button>
        <button type="button" class="tab-btn${dashTab === 'history' ? ' active' : ''}" id="dtab-history">سجل إجابات المؤسسة (${historyResponses.length})</button>
      </div>
      ${dashTab === 'pending' ? (
        pendingQueries.length ? pendingQueries.map((q) => {
          const isReceipt = q.query_type === 'receipt_confirm';
          const srcType = String(q.source_type || 'allocation');
          const srcMeta = SOURCE_BADGES[srcType] || SOURCE_BADGES.allocation;
          const isStockCheck = srcType === 'stock_check';
          let draft = null;
          try { draft = JSON.parse(sGet('nh_reps_draft_' + q.id) || 'null'); } catch (e) { draft = null; }
          const dOpen = (draft && draft.openingStockQty !== undefined && draft.openingStockQty !== '') ? String(draft.openingStockQty) : '0';
          const dQty = draft && draft.qty !== undefined ? String(draft.qty) : '';
          const dDate = (draft && draft.eventDate) ? String(draft.eventDate) : getTodayYmd();
          const dSo = (draft && draft.stockoutDate) ? String(draft.stockoutDate) : '';
          const dDmg = (draft && draft.damagedQty !== undefined && draft.damagedQty !== '') ? String(draft.damagedQty) : '0';
          const dTrOut = (draft && draft.transferredOutQty !== undefined && draft.transferredOutQty !== '') ? String(draft.transferredOutQty) : '0';
          const dTrIn = (draft && draft.transferredInQty !== undefined && draft.transferredInQty !== '') ? String(draft.transferredInQty) : '0';
          const dNotes = (draft && draft.notes) ? String(draft.notes) : '';
          const showSo = !isReceipt && dQty !== '' && Number(dQty) === 0;
          const showTr = !isReceipt && (Number(dTrOut) > 0 || Number(dTrIn) > 0);
          const showDmg = Number(dDmg) > 0;
          const qtyLabel = isReceipt
            ? (isStockCheck ? 'الرصيد المتوفر حالياً لديكم في المخزن' : (srcType === 'purchase' ? 'الكمية الواردة من المشتريات فعلياً' : (srcType === 'transfer' ? 'الكمية الواردة من المناقلة فعلياً' : 'الكمية الواردة المستلمة فعلياً لديكم')))
            : 'الكمية المتبقية في رصيد المؤسسة حالياً';
          return `
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <div>
                  <div style="font-size:14.5px;font-weight:900;">${esc(q.material_name)}</div>
                  <div style="font-size:11.5px;color:var(--muted);margin-top:2px;">
                    ${q.material_code ? `<span class="mono">${esc(q.material_code)}</span> • ` : ''}
                    ${q.unit ? `${esc(q.unit)} • ` : ''}
                    ${q.batch_no ? `وجبة: ${esc(q.batch_no)} • ` : ''}
                    ${q.expiry_date ? `نفاذ: ${esc(q.expiry_date)}` : ''}
                  </div>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end;">
                  <span class="badge b-teal">${esc(q.stage_label)}</span>
                  ${srcType !== 'allocation' ? `<span class="badge ${srcMeta.cls}">${esc(srcMeta.label)}</span>` : ''}
                  ${dQty !== '' ? '<span class="badge b-warn">💾 مسودة محفوظة</span>' : ''}
                </div>
              </div>
              ${q.prompt_note ? `<div class="notice n-warn" style="margin-top:8px;">${esc(q.prompt_note)}</div>` : ''}
              <form class="q-form" data-qid="${esc(q.id)}" data-qtype="${esc(q.query_type)}" data-src="${esc(srcType)}" style="margin-top:10px;">
                ${(isReceipt && !isStockCheck) ? `
                  <div class="field">
                    <label>الكمية الموجودة أصلاً قبل الاستلام (الرصيد السابق — 0 إن لم يوجد)</label>
                    <input type="number" min="0" step="any" class="input ltr" name="openingStockQty" value="${esc(dOpen)}" placeholder="0">
                  </div>
                ` : ''}
                <div class="field">
                  <label>${qtyLabel}</label>
                  <input type="number" min="0" step="any" class="input ltr" name="qty" value="${esc(dQty)}" required placeholder="أدخل الرقم الفعلي فقط">
                </div>
                <div class="field">
                  <label>${isReceipt ? (isStockCheck ? 'تاريخ الجرد الحالي' : 'تاريخ الاستلام الفعلي') : 'تاريخ الجرد الفعلي'}</label>
                  <input type="date" class="input" name="eventDate" value="${esc(dDate)}" max="${getTodayYmd()}" required>
                </div>
                ${!isReceipt ? `
                  <div class="field stockout-wrap${showSo ? '' : ' hidden'}" style="padding:10px;border:1.5px solid rgba(217,119,6,0.55);border-radius:12px;background:var(--warn-soft);">
                    <label style="color:var(--warn);">⚠ إلزامي: تاريخ نفاذ المادة تقريباً (لأن المتبقي = 0)</label>
                    <input type="date" class="input" name="stockoutDate" value="${esc(dSo)}" max="${getTodayYmd()}"${showSo ? ' required' : ''}>
                  </div>
                ` : ''}
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 8px;">
                  ${!isReceipt ? `<button type="button" class="mini-btn btn-tog-transfer" style="${showTr ? 'border-color:var(--teal);color:var(--teal-text);' : ''}">🔄 ${showTr ? 'إخفاء المناقلة' : '+ مناقلة (صادرة/واردة)'}</button>` : ''}
                  <button type="button" class="mini-btn btn-tog-damage" style="${showDmg ? 'border-color:var(--warn);color:var(--warn);' : ''}">🗑 ${showDmg ? 'إخفاء التالف' : '+ تالف / منتهي'}</button>
                </div>
                ${!isReceipt ? `
                  <div class="transfer-wrap${showTr ? '' : ' hidden'}" style="padding:10px;border:1px dashed var(--teal);border-radius:12px;background:var(--surface-2);margin-bottom:8px;">
                    <div class="field" style="margin-bottom:8px;">
                      <label>كمية مُناقَلة صادرة لجهة أخرى (تُطرح من المصروف الفعلي)</label>
                      <input type="number" min="0" step="any" class="input ltr" name="transferredOutQty" value="${esc(dTrOut)}">
                    </div>
                    <div class="field" style="margin-bottom:0;">
                      <label>كمية مُناقَلة واردة خلال الفترة (اختياري)</label>
                      <input type="number" min="0" step="any" class="input ltr" name="transferredInQty" value="${esc(dTrIn)}">
                    </div>
                  </div>
                ` : ''}
                <div class="field damage-wrap${showDmg ? '' : ' hidden'}" style="padding:10px;border:1px dashed var(--warn);border-radius:12px;background:var(--warn-soft);margin-bottom:8px;">
                  <label>كمية تالفة أو منتهية الصلاحية (تُطرح من المصروف الفعلي)</label>
                  <input type="number" min="0" step="any" class="input ltr" name="damagedQty" value="${esc(dDmg)}">
                </div>
                <div class="field">
                  <label>ملاحظة (اختياري)</label>
                  <input type="text" class="input" name="notes" value="${esc(dNotes)}" placeholder="نقص، تلف، أو أي توضيح">
                </div>
                <button type="submit" class="btn btn-primary">${isReceipt ? (isStockCheck ? 'إرسال الرصيد الحالي' : 'إرسال الكمية المستلمة') : 'إرسال الكمية المتبقية'}</button>
              </form>
            </div>
          `;
        }).join('') : '<div class="card empty">لا توجد استعلامات معلّقة حالياً لمؤسستك ✓</div>'
      ) : (
        (historyResponses.length ? historyResponses.map((r, rIdx) => {
          const qInfo = r.nh_stock_queries || {};
          const matName = qInfo.material_name || 'مادة مخزنية';
          const stageLbl = qInfo.stage_label || (qInfo.query_type === 'receipt_confirm' ? (qInfo.source_type === 'stock_check' ? 'جرد رصيد حالي' : 'تأكيد استلام') : 'جرد متبقٍ');
          const unitTxt = qInfo.unit ? ` ${esc(qInfo.unit)}` : '';
          const openQty = Number(r.opening_stock_qty) || 0;
          return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div>
                <div style="font-size:14px;font-weight:900;">${esc(matName)}</div>
                <div style="font-size:11px;color:var(--muted);">${qInfo.material_code ? `<span class="mono">${esc(qInfo.material_code)}</span> • ` : ''}${esc(stageLbl)}</div>
              </div>
              <span class="badge b-ok">تم الإرسال ✓</span>
            </div>
            <div style="font-size:13px;font-weight:800;margin-top:6px;">
              الكمية المبلّغ عنها: ${Number(r.reported_qty).toLocaleString('en-US')}${unitTxt}
              ${openQty > 0 ? `<div style="font-size:12px;color:var(--teal-text);font-weight:700;">الرصيد السابق قبل الاستلام: ${openQty.toLocaleString('en-US')}${unitTxt}</div>` : ''}
            </div>
            <div style="font-size:12px;color:var(--muted);margin-top:4px;">
              تاريخ القراءة: <span class="mono">${esc(r.event_date)}</span> • بواسطة: ${esc(r.rep_full_name)}
              ${r.stockout_date ? ` • تاريخ النفاذ: <span class="mono">${esc(r.stockout_date)}</span>` : ''}
              ${Number(r.transferred_out_qty) > 0 ? ` • مُناقَل صادر: <b>${Number(r.transferred_out_qty)}</b>` : ''}
              ${Number(r.transferred_in_qty) > 0 ? ` • مُناقَل وارد: <b>${Number(r.transferred_in_qty)}</b>` : ''}
              ${Number(r.damaged_or_expired_qty) > 0 ? ` • تالف/منتهي: ${Number(r.damaged_or_expired_qty)}` : ''}
            </div>
            ${r.notes ? `<div style="font-size:12px;margin-top:4px;">${esc(r.notes)}</div>` : ''}
            <button type="button" class="mini-btn btn-copy-receipt" data-ridx="${rIdx}" style="margin-top:8px;">📋 نسخ إيصال الرد</button>
          </div>`;
        }).join('') : '<div class="card empty">لا يوجد سجل إجابات بعد.</div>') +
        (repAlerts.length ? `
          <div style="font-size:13px;font-weight:900;margin:14px 4px 8px;">البلاغات العاجلة المرسلة من مؤسستكم (${repAlerts.length})</div>
          ${repAlerts.map((al) => {
            const isSurp = al.alert_type === 'surplus_expiry';
            const stLbl = al.status === 'resolved' ? 'تمت المعالجة ✓' : (al.status === 'reviewed' ? 'قيد المراجعة' : 'مفتوح');
            return `<div class="card">
              <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
                <strong>${esc(al.material_name)}</strong>
                <span class="badge ${isSurp ? 'b-ok' : 'b-err'}">${isSurp ? 'فائض / صلاحية' : 'شحّ عاجل'}</span>
              </div>
              <div style="font-size:12px;color:var(--muted);margin-top:4px;">الكمية: ${Number(al.current_qty || 0).toLocaleString('en-US')} ${esc(al.unit || '')}${al.expiry_date ? ` • الصلاحية: ${esc(al.expiry_date)}` : ''} • الحالة: <b>${stLbl}</b></div>
            </div>`;
          }).join('')}
        ` : '')
      )}
    `;
  }

  function render() {
    updateHeader();
    const main = document.getElementById('app-main');
    if (!cfg) {
      main.innerHTML = '<div class="card"><div class="notice n-warn">بوابة المخولين قيد التهيئة حالياً — يرجى مراجعة قسم الصيدلة.</div></div>';
      return;
    }
    const banners = renderTopBanners();
    if (!session) {
      main.innerHTML = banners + renderAuthView();
      bindBannerEvents();
      bindAuthEvents();
      return;
    }
    if (!profile || profile.status !== 'approved') {
      main.innerHTML = banners + renderPendingApprovalView();
      bindBannerEvents();
      const linkForm = document.getElementById('form-link-inst');
      if (linkForm) {
        linkForm.onsubmit = async (e) => {
          e.preventDefault();
          const btn = linkForm.querySelector('button[type="submit"]');
          const oldTxt = btn ? btn.textContent : '';
          if (btn) { btn.disabled = true; btn.textContent = 'جاري الربط...'; }
          try {
            await sbFetch('/rest/v1/rpc/nh_register_rep_profile', {
              method: 'POST',
              body: {
                p_institution_id: document.getElementById('lk-inst').value,
                p_join_code: document.getElementById('lk-code').value.trim(),
                p_full_name: document.getElementById('lk-name').value.trim(),
                p_job_title: document.getElementById('lk-job').value.trim(),
                p_phone: document.getElementById('lk-phone').value.trim(),
                p_email: (session && session.user && session.user.email) || ''
              }
            });
            toast('تم ربط حسابك بالمؤسسة وإرساله للموافقة ✓');
            await loadProfileAndData();
            render();
          } catch (err) {
            toast('تعذر الربط: ' + translateAuthError(err.message));
          } finally {
            if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
          }
        };
      }
      const b = document.getElementById('btn-check-approval');
      if (b) b.onclick = async () => {
        const oldTxt = b.textContent;
        b.disabled = true;
        b.textContent = 'جاري التحقق...';
        try {
          await loadProfileAndData();
          render();
          toast('تم تحديث حالة الاعتماد');
        } catch (err) {
          toast('تعذر التحديث: ' + translateAuthError(err.message));
        } finally {
          b.disabled = false;
          b.textContent = oldTxt;
        }
      };
      return;
    }
    main.innerHTML = banners + renderDashboardView();
    bindBannerEvents();
    bindDashEvents();
  }

  function bindAuthEvents() {
    const authAboutBtn = document.getElementById('btn-auth-about');
    if (authAboutBtn) authAboutBtn.onclick = openRepsAboutModal;
    document.getElementById('tab-login').onclick = () => { authTab = 'login'; render(); };
    document.getElementById('tab-register').onclick = async () => {
      authTab = 'register';
      regStep = 1;
      await loadInstitutions();
      render();
    };

    const fLogin = document.getElementById('form-login');
    if (fLogin) {
      fLogin.onsubmit = async (e) => {
        e.preventDefault();
        const email = normalizeEmail(document.getElementById('lg-email').value);
        if (!email) {
          toast('يرجى إدخال بريد إلكتروني أو اسم مستخدم بحروف إنجليزية وأرقام فقط مثل: ahmed.ibnsina');
          return;
        }
        const btn = fLogin.querySelector('button[type="submit"]');
        const oldTxt = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الدخول...'; }
        try {
          const password = document.getElementById('lg-pass').value;
          const res = await sbFetch('/auth/v1/token?grant_type=password', {
            method: 'POST',
            authToken: cfg.anonKey,
            body: { email, password }
          });
          saveSession(res);
          await loadProfileAndData();
          render();
        } catch (err) {
          toast('تعذر تسجيل الدخول: ' + translateAuthError(err.message));
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
        }
      };
    }

    const fStep1 = document.getElementById('form-reg-step1');
    if (fStep1) {
      fStep1.onsubmit = async (e) => {
        e.preventDefault();
        const sel = document.getElementById('rg-inst');
        const instId = sel.value;
        const instName = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : '';
        const joinCode = document.getElementById('rg-code').value.trim();
        const btn = fStep1.querySelector('button[type="submit"]');
        const oldTxt = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'جاري التحقق...'; }
        try {
          const ok = await sbFetch('/rest/v1/rpc/nh_verify_institution_code', {
            method: 'POST',
            authToken: cfg.anonKey,
            body: { p_institution_id: instId, p_join_code: joinCode }
          });
          if (!ok) { toast('كلمة سر المؤسسة غير صحيحة'); return; }
          verifiedInst = { id: instId, name: instName, joinCode };
          regStep = 2;
          render();
        } catch (err) {
          toast('خطأ في التحقق: ' + translateAuthError(err.message));
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
        }
      };
    }

    const rgBack = document.getElementById('rg-back');
    if (rgBack) rgBack.onclick = () => { regStep = 1; render(); };

    const fStep2 = document.getElementById('form-reg-step2');
    if (fStep2) {
      fStep2.onsubmit = async (e) => {
        e.preventDefault();
        const rawEmail = document.getElementById('rg-email').value.trim();
        const email = normalizeEmail(rawEmail);
        if (!email) {
          toast('يرجى إدخال بريد إلكتروني أو اسم مستخدم بحروف إنجليزية وأرقام فقط مثل: ahmed.ibnsina');
          return;
        }
        const btn = fStep2.querySelector('button[type="submit"]');
        const oldTxt = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
        try {
          const fullName = document.getElementById('rg-name').value.trim();
          const jobTitle = document.getElementById('rg-job').value.trim();
          const phone = document.getElementById('rg-phone').value.trim();
          const password = document.getElementById('rg-pass').value;

          const regInfo = {
            institution_id: verifiedInst.id,
            join_code: verifiedInst.joinCode,
            full_name: fullName,
            job_title: jobTitle,
            phone,
            email
          };
          sSet(PENDING_REG_KEY, JSON.stringify(regInfo));

          const su = await sbFetch('/auth/v1/signup', {
            method: 'POST',
            authToken: cfg.anonKey,
            body: { email, password }
          });

          if (su && su.access_token) {
            saveSession(su);
            await completePendingRegistration();
            await loadProfileAndData();
            toast('تم إرسال طلبك بنجاح وبانتظار موافقة مدير القسم');
            render();
          } else {
            toast('تم إنشاء الحساب — إذا كان تأكيد البريد مفعلاً، أكّد بريدك ثم سجّل الدخول.');
            authTab = 'login';
            render();
          }
        } catch (err) {
          toast('تعذر إنشاء الحساب: ' + translateAuthError(err.message));
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
        }
      };
    }
  }

  function bindDashEvents() {
    const dismissWelcome = document.getElementById('btn-dismiss-welcome');
    if (dismissWelcome) dismissWelcome.onclick = () => { sSet(WELCOME_SEEN_KEY, '1'); render(); };
    document.getElementById('dtab-pending').onclick = () => { dashTab = 'pending'; render(); };
    document.getElementById('dtab-history').onclick = () => { dashTab = 'history'; render(); };

    const toggleAlertBtn = document.getElementById('btn-toggle-rep-alert');
    if (toggleAlertBtn) toggleAlertBtn.onclick = () => { showAlertForm = !showAlertForm; render(); };
    const alertForm = document.getElementById('form-rep-alert');
    if (alertForm) {
      alertForm.onsubmit = async (e) => {
        e.preventDefault();
        const btn = alertForm.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
        try {
          await sbFetch('/rest/v1/rpc/nh_submit_rep_alert', {
            method: 'POST',
            body: {
              p_alert_type: document.getElementById('ra-type').value,
              p_material_name: document.getElementById('ra-mat').value.trim(),
              p_current_qty: Number(document.getElementById('ra-qty').value) || 0,
              p_unit: document.getElementById('ra-unit').value.trim(),
              p_material_code: document.getElementById('ra-code').value.trim(),
              p_expiry_date: document.getElementById('ra-exp').value || null,
              p_notes: document.getElementById('ra-notes').value.trim()
            }
          });
          showAlertForm = false;
          toast('تم إرسال البلاغ العاجل لقسم الصيدلة ✓');
          await loadProfileAndData();
          render();
        } catch (err) {
          toast('تعذر إرسال البلاغ: ' + translateAuthError(err.message));
          if (btn) { btn.disabled = false; btn.textContent = 'إرسال البلاغ لقسم الصيدلة'; }
        }
      };
    }
    document.querySelectorAll('.btn-ack-notice').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          await sbFetch('/rest/v1/rpc/nh_ack_transfer_notice', {
            method: 'POST',
            body: { p_notice_id: btn.dataset.nid }
          });
          transferNotices = transferNotices.filter((n) => n.id !== btn.dataset.nid);
          toast('تم تسجيل اطلاعكم على مقترح المناقلة ✓');
          render();
        } catch (err) {
          toast('تعذر التحديث: ' + translateAuthError(err.message));
          btn.disabled = false;
        }
      };
    });
    document.querySelectorAll('.btn-copy-receipt').forEach((btn) => {
      btn.onclick = async () => {
        const r = historyResponses[Number(btn.dataset.ridx)];
        if (!r) return;
        const qi = r.nh_stock_queries || {};
        const txt = [
          'إيصال إبلاغ مخزني — دائرة صحة نينوى / قسم الصيدلة',
          `المؤسسة: ${(profile && profile.institution_name) || ''}`,
          `المادة: ${qi.material_name || ''}${qi.material_code ? ' (' + qi.material_code + ')' : ''}`,
          `نوع القراءة: ${qi.stage_label || ''}`,
          Number(r.opening_stock_qty) > 0 ? `الرصيد السابق قبل الاستلام: ${r.opening_stock_qty}` : '',
          `الكمية المبلّغ عنها: ${r.reported_qty} ${qi.unit || ''}`,
          `تاريخ القراءة: ${r.event_date}`,
          Number(r.transferred_out_qty) > 0 ? `مُناقَل صادر: ${r.transferred_out_qty}` : '',
          Number(r.transferred_in_qty) > 0 ? `مُناقَل وارد: ${r.transferred_in_qty}` : '',
          Number(r.damaged_or_expired_qty) > 0 ? `تالف/منتهي: ${r.damaged_or_expired_qty}` : '',
          r.stockout_date ? `تاريخ النفاذ: ${r.stockout_date}` : '',
          `بواسطة: ${r.rep_full_name}`
        ].filter(Boolean).join('\n');
        try {
          if (navigator.share) { await navigator.share({ text: txt }); return; }
          if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(txt); toast('تم نسخ إيصال الرد ✓'); return; }
        } catch (e) {}
        toast('تعذر النسخ التلقائي');
      };
    });

    document.querySelectorAll('.q-form').forEach((form) => {
      const qid = form.dataset.qid;
      const draftKey = 'nh_reps_draft_' + qid;
      const qtyInp = form.querySelector('[name="qty"]');
      const soWrap = form.querySelector('.stockout-wrap');
      const saveDraft = () => {
        const openEl = form.querySelector('[name="openingStockQty"]');
        const soEl = form.querySelector('[name="stockoutDate"]');
        const evEl = form.querySelector('[name="eventDate"]');
        const dmgEl = form.querySelector('[name="damagedQty"]');
        const trOutEl = form.querySelector('[name="transferredOutQty"]');
        const trInEl = form.querySelector('[name="transferredInQty"]');
        const ntEl = form.querySelector('[name="notes"]');
        sSet(draftKey, JSON.stringify({
          openingStockQty: openEl ? openEl.value : '0',
          qty: qtyInp ? qtyInp.value : '',
          eventDate: evEl ? evEl.value : '',
          stockoutDate: soEl ? soEl.value : '',
          damagedQty: dmgEl ? dmgEl.value : '0',
          transferredOutQty: trOutEl ? trOutEl.value : '0',
          transferredInQty: trInEl ? trInEl.value : '0',
          notes: ntEl ? ntEl.value : ''
        }));
      };
      const togTrBtn = form.querySelector('.btn-tog-transfer');
      const trWrap = form.querySelector('.transfer-wrap');
      if (togTrBtn && trWrap) {
        togTrBtn.onclick = () => {
          const isHid = trWrap.classList.toggle('hidden');
          togTrBtn.textContent = isHid ? '🔄 + مناقلة (صادرة/واردة)' : '🔄 إخفاء المناقلة';
        };
      }
      const togDmgBtn = form.querySelector('.btn-tog-damage');
      const dmgWrap = form.querySelector('.damage-wrap');
      if (togDmgBtn && dmgWrap) {
        togDmgBtn.onclick = () => {
          const isHid = dmgWrap.classList.toggle('hidden');
          togDmgBtn.textContent = isHid ? '🗑 + تالف / منتهي' : '🗑 إخفاء التالف';
        };
      }
      form.addEventListener('input', saveDraft);
      form.addEventListener('change', saveDraft);
      if (qtyInp && soWrap) {
        qtyInp.addEventListener('input', () => {
          const v = qtyInp.value;
          const isZero = v !== '' && Number(v) === 0;
          soWrap.classList.toggle('hidden', !isZero);
          const soInput = soWrap.querySelector('[name="stockoutDate"]');
          if (soInput) soInput.required = isZero;
        });
      }
      form.onsubmit = async (e) => {
        e.preventDefault();
        const isRec = form.dataset.qtype === 'receipt_confirm';
        const openEl = form.querySelector('[name="openingStockQty"]');
        const openingQty = openEl ? Math.max(0, Number(openEl.value) || 0) : 0;
        const qty = Number(qtyInp.value);
        if (!Number.isFinite(qty) || qty < 0) { toast('أدخل كمية صحيحة'); return; }
        const evDate = form.querySelector('[name="eventDate"]').value;
        const todayYmd = getTodayYmd();
        if (!evDate || evDate > todayYmd) {
          toast('تاريخ الاستلام أو الجرد لا يمكن أن يكون في المستقبل');
          return;
        }
        const soEl = form.querySelector('[name="stockoutDate"]');
        const soVal = (!isRec && qty === 0 && soEl && soEl.value) ? soEl.value : '';
        if (!isRec && qty === 0 && !soVal) {
          toast('يرجى تحديد تاريخ نفاذ المادة تقريباً لأن الكمية المتبقية صفر');
          if (soEl) soEl.focus();
          return;
        }
        if (soVal && soVal > evDate) {
          toast('تاريخ النفاذ لا يمكن أن يكون بعد تاريخ الجرد');
          return;
        }
        const dmg = Number(form.querySelector('[name="damagedQty"]').value) || 0;
        const trOutEl = form.querySelector('[name="transferredOutQty"]');
        const trInEl = form.querySelector('[name="transferredInQty"]');
        const trOut = (!isRec && trOutEl) ? (Number(trOutEl.value) || 0) : 0;
        const trIn = (!isRec && trInEl) ? (Number(trInEl.value) || 0) : 0;
        if (dmg < 0 || trOut < 0 || trIn < 0) {
          toast('كميات التالف أو المناقلة لا يمكن أن تكون سالبة');
          return;
        }
        const extraLines = [];
        if (isRec && openingQty > 0) extraLines.push(`الرصيد السابق: ${openingQty.toLocaleString('en-US')}`);
        if (trOut > 0) extraLines.push(`مُناقَل صادر: ${trOut.toLocaleString('en-US')}`);
        if (trIn > 0) extraLines.push(`مُناقَل وارد: ${trIn.toLocaleString('en-US')}`);
        if (dmg > 0) extraLines.push(`تالف/منتهي: ${dmg.toLocaleString('en-US')}`);
        const confirmMsg = extraLines.length
          ? `تأكيد إرسال الكمية: ${qty.toLocaleString('en-US')}؟\n${extraLines.join('\n')}`
          : `تأكيد إرسال الكمية: ${qty.toLocaleString('en-US')}؟`;
        if (!window.confirm(confirmMsg)) return;
        const notes = form.querySelector('[name="notes"]').value.trim();
        const btn = form.querySelector('button[type="submit"]');
        const oldTxt = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
        try {
          try {
            await sbFetch('/rest/v1/rpc/nh_submit_stock_response', {
              method: 'POST',
              body: {
                p_query_id: qid,
                p_reported_qty: qty,
                p_event_date: evDate,
                p_stockout_date: soVal || null,
                p_damaged_qty: dmg,
                p_notes: notes,
                p_opening_stock_qty: isRec ? openingQty : 0,
                p_transferred_out_qty: trOut,
                p_transferred_in_qty: trIn
              }
            });
          } catch (rpcErr) {
            if (/PGRST202|p_transferred_out_qty|p_opening_stock_qty|Could not find/i.test(String(rpcErr.message || ''))) {
              const tags = [];
              if (isRec && openingQty > 0) tags.push(`[رصيد سابق: ${openingQty}]`);
              if (trOut > 0) tags.push(`[مناقلة صادرة: ${trOut}]`);
              if (trIn > 0) tags.push(`[مناقلة واردة: ${trIn}]`);
              const fbNotes = `${tags.join(' ')} ${notes}`.trim();
              try {
                await sbFetch('/rest/v1/rpc/nh_submit_stock_response', {
                  method: 'POST',
                  body: {
                    p_query_id: qid,
                    p_reported_qty: qty,
                    p_event_date: evDate,
                    p_stockout_date: soVal || null,
                    p_damaged_qty: dmg,
                    p_notes: fbNotes,
                    p_opening_stock_qty: isRec ? openingQty : 0
                  }
                });
              } catch (rpcErr2) {
                await sbFetch('/rest/v1/rpc/nh_submit_stock_response', {
                  method: 'POST',
                  body: {
                    p_query_id: qid,
                    p_reported_qty: qty,
                    p_event_date: evDate,
                    p_stockout_date: soVal || null,
                    p_damaged_qty: dmg,
                    p_notes: fbNotes
                  }
                });
              }
            } else {
              throw rpcErr;
            }
          }
          sDel(draftKey);
          toast('تم إرسال الرد بنجاح ✓');
          if (swPendingReload) { window.location.reload(); return; }
          await loadProfileAndData();
          render();
        } catch (err) {
          toast('تعذر الإرسال: ' + translateAuthError(err.message));
          if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
        }
      };
    });
  }

  async function init() {
    if (sGet(THEME_KEY) === 'dark') applyTheme(true);
    const aboutClose = document.getElementById('reps-about-close');
    const aboutOv = document.getElementById('reps-about-overlay');
    if (aboutClose && aboutOv) aboutClose.onclick = () => aboutOv.classList.add('hidden');
    if (aboutOv) aboutOv.onclick = (e) => { if (e.target === aboutOv) aboutOv.classList.add('hidden'); };
    window.addEventListener('online', () => { isOffline = false; render(); });
    window.addEventListener('offline', () => { isOffline = true; render(); });
    window.addEventListener('beforeinstallprompt', (e) => {
      try { e.preventDefault(); } catch (err) {}
      deferredInstallPrompt = e;
      render();
    });
    if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol)) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || swReloading) return;
        const ae = document.activeElement;
        const typing = ae && /^(INPUT|TEXTAREA|SELECT)$/i.test(ae.tagName);
        if (typing) {
          swPendingReload = true;
          toast('✨ يتوفر تحديث جديد — سيتم التطبيق تلقائياً فور حفظ/إرسال الإدخال.');
          return;
        }
        swReloading = true;
        window.location.reload();
      });
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => { try { reg.update(); } catch (e) {} })
        .catch(() => {});
    }
    await loadConfig();
    if (cfg) {
      session = loadStoredSession();
      if (session) {
        try { await loadProfileAndData(); } catch (e) { toast(e.message); }
      } else {
        await loadInstitutions();
      }
    }
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

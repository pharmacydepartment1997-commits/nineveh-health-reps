(function () {
  'use strict';

  const SESSION_KEY = 'nh_reps_session_v1';
  const PENDING_REG_KEY = 'nh_reps_pending_reg_v1';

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
  let toastTimer = null;

  function sGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function sDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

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
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function normalizeEmail(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    return s.includes('@') ? s : `${s.replace(/[^a-z0-9._-]/g, '')}@reps.nineveh.local`;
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

  async function loadProfileAndData() {
    if (!session) return;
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
    }

    if (profile && profile.status === 'approved') {
      const [qs, rs] = await Promise.all([
        sbFetch('/rest/v1/nh_stock_queries?status=eq.pending&select=*&order=sent_at.desc'),
        sbFetch('/rest/v1/nh_stock_responses?select=*&order=submitted_at.desc&limit=50')
      ]);
      pendingQueries = Array.isArray(qs) ? qs : [];
      historyResponses = Array.isArray(rs) ? rs : [];
    } else {
      pendingQueries = [];
      historyResponses = [];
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
    if (session) {
      act.innerHTML = `
        <button type="button" class="icon-btn" id="btn-refresh">↻</button>
        <button type="button" class="icon-btn" id="btn-logout">خروج</button>
      `;
      document.getElementById('btn-refresh').onclick = async () => {
        try { await loadProfileAndData(); render(); toast('تم التحديث'); } catch (e) { toast(e.message); }
      };
      document.getElementById('btn-logout').onclick = () => {
        saveSession(null);
        profile = null;
        pendingQueries = [];
        historyResponses = [];
        render();
      };
    } else {
      act.innerHTML = '';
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
      </div>
    `;
  }

  function renderPendingApprovalView() {
    if (!profile) {
      return `
        <div class="card">
          <div class="notice n-warn">حسابك مسجل الدخول ولكن لم يُربط بمؤسسة بعد. يرجى الخروج وإكمال التسجيل عبر كلمة سر المؤسسة.</div>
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
    return `
      <div class="tabs">
        <button type="button" class="tab-btn${dashTab === 'pending' ? ' active' : ''}" id="dtab-pending">الاستعلامات المطلوبة (${pendingQueries.length})</button>
        <button type="button" class="tab-btn${dashTab === 'history' ? ' active' : ''}" id="dtab-history">سجل إجاباتي (${historyResponses.length})</button>
      </div>
      ${dashTab === 'pending' ? (
        pendingQueries.length ? pendingQueries.map((q) => {
          const isReceipt = q.query_type === 'receipt_confirm';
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
                <span class="badge b-teal">${esc(q.stage_label)}</span>
              </div>
              ${q.prompt_note ? `<div class="notice n-warn" style="margin-top:8px;">${esc(q.prompt_note)}</div>` : ''}
              <form class="q-form" data-qid="${esc(q.id)}" data-qtype="${esc(q.query_type)}" style="margin-top:10px;">
                <div class="field">
                  <label>${isReceipt ? 'الكمية المستلمة فعلياً لديكم' : 'الكمية المتبقية في رصيد المؤسسة حالياً'}</label>
                  <input type="number" min="0" step="any" class="input ltr" name="qty" required placeholder="أدخل الرقم الفعلي فقط">
                </div>
                <div class="field">
                  <label>${isReceipt ? 'تاريخ الاستلام الفعلي' : 'تاريخ الجرد الفعلي'}</label>
                  <input type="date" class="input" name="eventDate" value="${getTodayYmd()}" required>
                </div>
                ${!isReceipt ? `
                  <div class="field stockout-wrap hidden">
                    <label>تاريخ نفاذ المادة تقريباً (لأن المتبقي = 0)</label>
                    <input type="date" class="input" name="stockoutDate">
                  </div>
                ` : ''}
                <div class="field">
                  <label>كمية تالفة أو منتهية الصلاحية (اختياري)</label>
                  <input type="number" min="0" step="any" class="input ltr" name="damagedQty" value="0">
                </div>
                <div class="field">
                  <label>ملاحظة (اختياري)</label>
                  <input type="text" class="input" name="notes" placeholder="نقص، تلف، أو أي توضيح">
                </div>
                <button type="submit" class="btn btn-primary">${isReceipt ? 'إرسال الكمية المستلمة' : 'إرسال الكمية المتبقية'}</button>
              </form>
            </div>
          `;
        }).join('') : '<div class="card empty">لا توجد استعلامات معلّقة حالياً لمؤسستك ✓</div>'
      ) : (
        historyResponses.length ? historyResponses.map((r) => `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>الكمية المبلّغ عنها: ${Number(r.reported_qty).toLocaleString('en-US')}</strong>
              <span class="badge b-ok">تم الإرسال ✓</span>
            </div>
            <div style="font-size:12px;color:var(--muted);margin-top:4px;">
              تاريخ القراءة: <span class="mono">${esc(r.event_date)}</span> • بواسطة: ${esc(r.rep_full_name)}
              ${Number(r.damaged_or_expired_qty) > 0 ? ` • تالف/منتهي: ${Number(r.damaged_or_expired_qty)}` : ''}
            </div>
            ${r.notes ? `<div style="font-size:12px;margin-top:4px;">${esc(r.notes)}</div>` : ''}
          </div>
        `).join('') : '<div class="card empty">لا يوجد سجل إجابات بعد.</div>'
      )}
    `;
  }

  function render() {
    updateHeader();
    const main = document.getElementById('app-main');
    if (!cfg) {
      main.innerHTML = '<div class="card"><div class="notice n-warn">بوابة المخولين جاهزة، بانتظار ربطها بمشروع Supabase الثاني عبر <strong>نشر_بوابة_المخولين.bat</strong>.</div></div>';
      return;
    }
    if (!session) {
      main.innerHTML = renderAuthView();
      bindAuthEvents();
      return;
    }
    if (!profile || profile.status !== 'approved') {
      main.innerHTML = renderPendingApprovalView();
      const b = document.getElementById('btn-check-approval');
      if (b) b.onclick = async () => { await loadProfileAndData(); render(); };
      return;
    }
    main.innerHTML = renderDashboardView();
    bindDashEvents();
  }

  function bindAuthEvents() {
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
        try {
          const email = normalizeEmail(document.getElementById('lg-email').value);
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
          toast('تعذر تسجيل الدخول: ' + err.message);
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
          toast('خطأ في التحقق: ' + err.message);
        }
      };
    }

    const rgBack = document.getElementById('rg-back');
    if (rgBack) rgBack.onclick = () => { regStep = 1; render(); };

    const fStep2 = document.getElementById('form-reg-step2');
    if (fStep2) {
      fStep2.onsubmit = async (e) => {
        e.preventDefault();
        try {
          const fullName = document.getElementById('rg-name').value.trim();
          const jobTitle = document.getElementById('rg-job').value.trim();
          const phone = document.getElementById('rg-phone').value.trim();
          const rawEmail = document.getElementById('rg-email').value.trim();
          const email = normalizeEmail(rawEmail);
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
          toast('تعذر إنشاء الحساب: ' + err.message);
        }
      };
    }
  }

  function bindDashEvents() {
    document.getElementById('dtab-pending').onclick = () => { dashTab = 'pending'; render(); };
    document.getElementById('dtab-history').onclick = () => { dashTab = 'history'; render(); };

    document.querySelectorAll('.q-form').forEach((form) => {
      const qtyInp = form.querySelector('[name="qty"]');
      const soWrap = form.querySelector('.stockout-wrap');
      if (qtyInp && soWrap) {
        qtyInp.addEventListener('input', () => {
          const v = qtyInp.value;
          soWrap.classList.toggle('hidden', v === '' || Number(v) !== 0);
        });
      }
      form.onsubmit = async (e) => {
        e.preventDefault();
        const qid = form.dataset.qid;
        const qty = Number(qtyInp.value);
        if (!Number.isFinite(qty) || qty < 0) { toast('أدخل كمية صحيحة'); return; }
        if (!window.confirm(`تأكيد إرسال الكمية: ${qty.toLocaleString('en-US')}؟`)) return;
        const evDate = form.querySelector('[name="eventDate"]').value;
        const soEl = form.querySelector('[name="stockoutDate"]');
        const dmg = Number(form.querySelector('[name="damagedQty"]').value) || 0;
        const notes = form.querySelector('[name="notes"]').value.trim();
        try {
          await sbFetch('/rest/v1/rpc/nh_submit_stock_response', {
            method: 'POST',
            body: {
              p_query_id: qid,
              p_reported_qty: qty,
              p_event_date: evDate,
              p_stockout_date: (qty === 0 && soEl && soEl.value) ? soEl.value : null,
              p_damaged_qty: dmg,
              p_notes: notes
            }
          });
          toast('تم إرسال الرد بنجاح ✓');
          await loadProfileAndData();
          render();
        } catch (err) {
          toast('تعذر الإرسال: ' + err.message);
        }
      };
    });
  }

  async function init() {
    if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol)) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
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

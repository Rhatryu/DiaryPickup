// Manual AI summary and background refresh
$('generate').onclick = async () => {
  if (generating) return;
  const signature = lastSignature,
    b = $('generate');
  generating = true;
  b.disabled = true;
  b.lastChild.textContent = '整理中…';
  try {
    const next = await api({}, '/brief');
    if (signature === lastSignature) insight = next;
  } catch {
    if (signature === lastSignature) insight = { ...data.local, mode: 'offline' };
  } finally {
    generating = false;
    b.disabled = false;
    b.lastChild.textContent = '產生 AI 摘要';
    render();
  }
};

async function load() {
  const rev = ++revision;
  try {
    const fresh = demo ? sample() : await api();
    if (rev !== revision) return;
    data = fresh;
    if (data.account?.pending && dialog.open && $('inviteLink')) accountPanel();
    $('account').hidden = !data.account;
    if (data.account) $('account').title = '帳號設定 · ' + data.account.name;

    if (!demo) {
      $('hint').textContent = data.extractionAI
        ? '文字和近期任務會交給 AI 整理，確認後才會提醒。'
        : '本機解析 · 一次一件，例如「明天 18:00 交報告」。可在草稿補日期。';
      message.placeholder = data.extractionAI ? '輸入任務或貼上公告…' : '明天 18:00 交報告';
    }
    $('status').className = '';
    $('statusLabel').textContent = demo ? '示例 · 僅供瀏覽' : '已同步 ' + data.updated;
    if (data.health && (!data.health.ok || data.health.error)) {
      $('status').className = 'error';
      $('statusLabel').textContent = '排程待檢查';
    }
    const signature = JSON.stringify([
      data.today,
      data.account,
      data.extractionAI,
      data.items,
      data.events,
      data.local,
      data.reviews,
    ]);
    if (!busy && signature === lastSignature && insight) return true;
    if (!busy && signature !== lastSignature && reviewIds.length) drawReview();
    if (signature !== lastSignature || insight?.mode === 'local') insight = data.local;
    lastSignature = signature;
    if (demo) {
      insight = {
        mode: 'demo',
        summary:
          '今天先完成資料分析簡報，晚上再和組員確認展示分工。助教通知人機互動報告延期三天，請核對新期限後再更新提醒。',
        focus: [
          { id: 1, reason: '先核對圖表來源，再練習五分鐘口頭報告' },
          { id: 2, reason: '整理設備清單，會前確認誰負責操作' },
          { id: 3, reason: '有一則改期通知，先核對助教的原文' },
        ],
      };
      render();
      return true;
    }
    render();
    return true;
  } catch {
    $('status').className = 'error';
    $('statusLabel').textContent = '同步失敗，請檢查連線或重新整理';
  }
}
function signOut() {
  sessionStorage.removeItem('pickup-key');
  location.replace(location.pathname);
}
$('login').oncancel = (e) => e.preventDefault();
let authMode;
function authScreen(mode) {
  authMode = mode;
  const legacy = mode === 'login',
    signup = mode === 'register';
  $('loginTitle').textContent = legacy ? '開啟舊版清單' : signup ? '建立我的待辦清單' : '登入拾訊';
  $('intro').textContent = legacy
    ? '使用原本的個人金鑰開啟舊清單。'
    : signup
      ? '只要帳號和密碼，就能開始整理待辦。'
      : '登入後繼續管理你的待辦。';
  $('nameField').hidden = legacy;
  $('username').disabled = legacy;
  $('passwordLabel').textContent = legacy ? '個人金鑰' : '密碼';
  $('secret').value = '';
  $('secret').autocomplete = signup ? 'new-password' : 'current-password';
  $('secret').placeholder = legacy ? '輸入原本的金鑰' : signup ? '至少 10 個字元' : '輸入密碼';
  $('submitLogin').textContent = signup ? '註冊並開始使用' : '登入';
  $('switchLogin').textContent = signup
    ? '已有帳號？登入'
    : legacy
      ? '返回帳號登入'
      : '還沒有帳號？註冊';
  $('legacyLogin').hidden = legacy || signup;
  $('loginNote').textContent = '';
}
$('legacyLogin').onclick = () => authScreen('login');
$('switchLogin').onclick = () => authScreen(authMode === 'signin' ? 'register' : 'signin');
$('access').onsubmit = async (e) => {
  e.preventDefault();
  const mode = authMode,
    password = $('secret').value;
  $('submitLogin').disabled = true;
  $('loginNote').textContent = '處理中…';
  try {
    const r = await fetch('/' + mode, {
      method: 'POST',
      ...(mode === 'login'
        ? { headers: { Authorization: 'Bearer ' + password.trim() } }
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: $('username').value, password }),
          }),
    });
    const result = await r.json();
    if (!r.ok) {
      $('loginNote').textContent = result.error || '金鑰無效，請重新核對。';
      return;
    }
    key = result.token;
    sessionStorage.setItem('pickup-key', key);
    localStorage.setItem('pickup-returning', '1');
    $('secret').value = '';
    $('login').close();
    await load();
    if (mode === 'register') message.focus();
  } catch {
    $('loginNote').textContent = '無法連線，請稍後再試。';
  } finally {
    $('submitLogin').disabled = false;
  }
};
if (demo || key) load();
else {
  authScreen(localStorage.getItem('pickup-returning') ? 'signin' : 'register');
  $('login').showModal();
}
if (!demo) {
  document.addEventListener('visibilitychange', () => {
    if (key && !document.hidden && !busy) load();
  });
  setInterval(() => {
    if (key && !busy && !$('detail').open && !document.hidden) load();
  }, 15000);
}

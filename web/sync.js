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
    $('status').className = '';
    $('status').textContent = demo ? '示例 · 僅供瀏覽' : '已同步 ' + data.updated;
    if (data.health && (!data.health.ok || data.health.error)) {
      $('status').className = 'error';
      $('status').textContent = '排程待檢查';
    }
    const signature = JSON.stringify([
      data.today,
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
    $('status').textContent = '同步失敗，請回 Telegram 傳送 /web 重新開啟';
  }
}
load();
if (!demo)
  setInterval(() => {
    if (!busy && !$('detail').open && !document.hidden) load();
  }, 15000);

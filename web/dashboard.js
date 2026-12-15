// Navigation, shared UI helpers and dashboard rendering

const $ = (s) => document.getElementById(s),
  token = /^#[a-f0-9]{48}$/.test(location.hash) ? location.hash.slice(1) : '',
  demo =
    location.protocol === 'file:' ||
    (!token && location.pathname.endsWith('/index.html') && !sessionStorage.getItem('pickup-key'));
if (!demo && token) {
  sessionStorage.setItem('pickup-key', token);
  history.replaceState(null, '', location.pathname);
}
let key = demo ? '' : sessionStorage.getItem('pickup-key');
const paths = {
  image: 'M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5M15 8h.1',
  plus: 'M5 12h14M12 5v14',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4m-4 0h8',
  chat: 'M3 4h18v13H9l-6 4zM8 9h8m-8 4h5',
  stop: 'M6 6h12v12H6z',
  settings:
    'M10 3h4l.6 2.4 2 .9 2.2-1.2 2 3.5-1.8 1.7v2.4l1.8 1.7-2 3.5-2.2-1.2-2 .9-.6 2.4h-4l-.6-2.4-2-.9-2.2 1.2-2-3.5L5 12.7v-2.4L3.2 8.6l2-3.5 2.2 1.2 2-.9L10 3z M15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  down: 'm6 9 6 6 6-6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  arrow: 'm9 6 6 6-6 6',
  clock: 'M12 7v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  change: 'M4 7h16l-4-4M20 17H4l4 4',
  check: 'm5 12 5 5 9-10',
  notice: 'M12 5v9m0 4v1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  close: 'M6 6l12 12M6 18 18 6',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  spark: 'M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9M19 2v6m-3-3h6',
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [attr, v] of Object.entries({
    d: paths[name],
    stroke: 'currentColor',
    fill: 'none',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }))
    p.setAttribute(attr, v);
  svg.append(p);
  return svg;
}
$('send').append(icon('send'));
$('close').append(icon('close'));
$('generate').prepend(icon('spark'));
const pageTabs = [...$('nav').querySelectorAll('button:not(#account)')];
pageTabs.forEach((b, i) => b.prepend(icon(['grid', 'list', 'clock'][i])));
$('account').prepend(icon('settings'));
$('status').append(icon('down'));
for (const id of ['all', 'history']) $(id).append(icon('arrow'));

function landscape() {
  const c = $('waves'),
    w = c.clientWidth,
    h = c.clientHeight;
  if (!w || !h) return;
  const g = c.getContext('2d');
  c.width = w * 2;
  c.height = h * 2;
  g.scale(2, 2);
  const x = w * 0.72,
    y = h * 0.46,
    r = Math.min(h * 0.24, w * 0.12);
  g.fillStyle = '#f7cf80';
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 3; i++) {
    const wave = (v) =>
      h * ([0.62, 0.77, 0.94][i] + 0.155 * Math.sin(v * 5.8 + i * 2.4) - v * 0.11);
    g.beginPath();
    g.moveTo(0, h);
    for (let j = 0; j <= w; j += 2) g.lineTo(j, wave(j / w));
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = ['#bddfcf', '#94c7b2', '#599e87'][i];
    g.fill();
    g.strokeStyle = 'rgba(245,255,244,.5)';
    g.lineWidth = 0.8;
    for (let l = 1; l < 12; l++) {
      g.beginPath();
      for (let j = 0; j <= w; j += 2) g.lineTo(j, wave(j / w) + l * 7);
      g.stroke();
    }
  }
}
new ResizeObserver(landscape).observe($('waves'));
const scroller = $('dashboard');

function markOverflow() {
  scroller.classList.toggle(
    'more',
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 3,
  );
}
const layoutObserver = new ResizeObserver(markOverflow);
layoutObserver.observe(scroller);
layoutObserver.observe($('top'));
scroller.onscroll = markOverflow;
const dates = (n) =>
  new Date(Date.now() + 28800000 + 86400000 * n).toISOString().slice(0, 10).replaceAll('-', '/');

function sample() {
  const t = dates(0),
    items = [
      [
        '整理資料分析期末簡報',
        '課業',
        'active',
        t + ' 16:00',
        '課程公告',
        '確認圖表來源，準備五分鐘口頭報告。',
        t + ' 15:00',
      ],
      [
        '確認專題展示分工',
        '會議',
        'active',
        t + ' 19:30',
        '語音',
        '與組員確認展示順序和設備。',
        t + ' 18:30',
      ],
      [
        '上傳人機互動期末報告',
        '課業',
        'active',
        dates(2) + ' 18:00',
        '原公告',
        '每組一份 PDF，由組長上傳。',
        dates(2) + ' 17:00',
      ],
      [
        '上傳人機互動期末報告',
        '課業',
        'draft',
        '',
        '助教補充',
        '同一份作業延後三天，繳交方式不變。',
        '',
      ],
      ['歸還圖書館借書', '生活', 'done', t + ' 12:00', '私訊', '請攜帶學生證。', ''],
      [
        '繳交設計課海報',
        '課業',
        'active',
        dates(5) + '（截止時刻未公布）',
        '轉傳訊息',
        '上傳海報電子檔。',
        dates(5) + ' 09:00',
      ],
    ].map(([title, category, state, due, source, notes, alarm], i) => ({
      id: i + 1,
      title,
      category,
      state,
      due,
      source,
      notes,
      alarm,
      options: i === 3 ? [dates(5) + ' 18:00'] : [],
      before: i === 3 ? dates(2) + ' 18:00' : '',
      originals: [
        {
          source,
          at: t + (i === 3 ? ' 09:20' : ' 08:30'),
          text: title + ' ' + (due || dates(5) + ' 18:00') + '。' + notes,
        },
      ],
    }));
  items[3].previousSource = items[2].source;
  items[3].previews = [dates(5) + ' 17:00'];
  items[3].originals.unshift(...items[2].originals);
  const events = [
    [4, 'draft', '09:20'],
    [5, 'done', '08:55'],
    [2, 'alarm', '08:40'],
    [1, 'active', '08:30'],
  ].map(([id, kind, time]) => {
    const a = items[id - 1];
    return {
      id,
      title: a.title,
      kind,
      at: t + ' ' + time,
      before: id === 2 ? t + ' 19:00' : a.before,
      after: id === 2 ? a.alarm : a.options[0] || a.due,
    };
  });
  return { items, events, today: t, watch: false, reviews: [] };
}
let data,
  insight,
  view = 0,
  tab = '待辦',
  cat = '',
  busy = false,
  revision = 0,
  lastSignature = '',
  generating = false;
const node = (tag, text, p, cls = '') => {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  p.append(e);
  return e;
};

function button(label, p, fn, cls = '') {
  const b = node('button', label, p, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}

function modal(title) {
  $('heading').textContent = title;
  $('body').replaceChildren();
  $('notice').textContent = '';
  if (!$('detail').open) $('detail').showModal();
  return $('body');
}
const dialog = $('detail');

function outside(e) {
  const r = dialog.getBoundingClientRect();
  return (
    e.target === dialog &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  );
}
let backdrop = false;
dialog.onpointerdown = (e) => {
  backdrop = outside(e);
};
dialog.onclick = (e) => {
  if (backdrop && outside(e)) dialog.close();
};

$('close').onclick = () => $('detail').close();
const find = (id) => data.items.find((t) => t.id === id);

function short(s) {
  return s
    ? s
        .replace(data.today + ' ', '今天 ')
        .replace(/^\d{4}\//, '')
        .replace('（截止時刻未公布）', ' 時刻未定')
    : '';
}

function change(index, name = '待辦', category = '') {
  if (!data) return;
  view = index;
  tab = name;
  cat = category;
  $('search').value = '';
  render();
  $('dashboard').scrollTop = 0;
}
pageTabs.forEach((b, i) => (b.onclick = () => change(i)));

$('home').onclick = () => change(0);
$('all').onclick = () => change(1);
$('history').onclick = () => change(2);
$('search').oninput = render;
const kinds = {
  draft: '新增草稿',
  active: '建立提醒',
  done: '已完成',
  moved: '已改期',
  alarm: '提醒時間變更',
  removed: '已移除',
  sent: '已提醒',
  cancelled: '已取消草稿',
  unknown: '送達待查',
};

function eventRow(e, p) {
  const current = find(e.id);
  const label = e.kind === 'draft' && e.before ? '收到改期通知' : kinds[e.kind];
  const row = button(
    '',
    p,
    () => {
      if (current) return show(current);
      const b = modal(e.title);
      node('p', e.at + '　' + label, b);
      node('p', e.before ? e.before + ' → ' + e.after : e.after, b);
      node('small', '此版本已結案或被替換。', b);
    },
    'row event',
  );
  const badge = node('span', '', row, 'badge' + (e.kind === 'draft' ? ' pending' : ''));
  badge.append(
    icon({ draft: 'notice', active: 'plus', done: 'check', moved: 'change' }[e.kind] || 'clock'),
  );
  const mid = node('span', '', row, 'copy'),
    line = node('span', label, mid, 'line');
  node('time', short(e.at), line);
  node('strong', e.title, mid);
  if (e.before && e.after) {
    const diff = node('small', '', mid);
    node(e.kind === 'draft' ? 'span' : 'del', short(e.before), diff);
    diff.append('  →  ' + short(e.after));
  } else if (e.after && !['done', 'removed', 'cancelled'].includes(e.kind))
    node('small', '截止 ' + short(e.after), mid);
}

function pretty(value) {
  if (!value) return '日期待補';
  const date = value.slice(0, 10),
    weekday = '日一二三四五六'[new Date(date.replaceAll('/', '-') + 'T12:00:00').getDay()];
  return (
    date + '（' + weekday + '）' + (value.slice(10, 11) === ' ' ? value.slice(11) : '時刻未定')
  );
}

function taskRow(t, p, compact = false) {
  const group = node('div', '', p, 'todo ' + t.state);
  if (!['draft', 'sending'].includes(t.state)) {
    const check = node('input', '', group);
    check.type = 'checkbox';
    check.checked = check.disabled = t.state === 'done';
    check.setAttribute('aria-label', (check.checked ? '已完成 ' : '標記完成 ') + t.title);
    check.onchange = () => {
      check.checked = false;
      finish(t);
    };
  }
  const row = button('', group, () => show(t), 'row');
  const mid = node('span', '', row, 'copy');
  node('strong', t.title, mid);
  const reason = insight?.mode === 'ai' && insight.focus.find((x) => x.id === t.id)?.reason;
  if (!compact || reason) node('small', compact ? reason : t.category + ' · ' + t.source, mid);
  const due = compact ? (t.due.slice(10, 11) === ' ' ? t.due.slice(11) : '時刻未定') : short(t.due);
  node(
    'span',
    t.before ? '改期待確認' : due || '草稿',
    row,
    'due' + (t.due && t.due.slice(0, 10) < data.today && t.state !== 'done' ? ' hot' : ''),
  );
}

function agenda(active, today, late) {
  const f = $('focus'),
    done = data.items.filter((t) => t.state === 'done' && t.due.startsWith(data.today));
  const total = today.length + done.length;
  $('progress').max = total || 1;
  $('progress').value = done.length;
  $('ratio').textContent = total
    ? '今天 ' + done.length + ' / ' + total + ' 完成'
    : '今天沒有到期待辦';
  const tomorrow = new Date(Date.parse(data.today.replaceAll('/', '-') + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10)
    .replaceAll('-', '/');
  f.replaceChildren();
  function section(label, items, empty = '', compact = false) {
    if (!items.length && !empty) return;
    node('div', label, f, 'dayLabel');
    if (!items.length) node('p', empty, f, 'empty');
    for (const t of items) taskRow(t, f, compact);
  }
  section('已過期', late);
  section(
    '今天 · ' + data.today.slice(5),
    [...today, ...done],
    '今天沒有待辦，可以從下方輸入。',
    true,
  );
  section(
    '明天 · ' + tomorrow.slice(5),
    active.filter((t) => t.due.startsWith(tomorrow)),
    '明天尚未安排任務。',
    true,
  );
  section('接下來', active.filter((t) => t.due.slice(0, 10) > tomorrow).slice(0, 3));
}

function render() {
  if (!data) return;
  const active = data.items.filter((x) => !['draft', 'done'].includes(x.state)),
    today = active.filter((x) => x.due.startsWith(data.today)),
    late = active.filter((x) => x.due.slice(0, 10) < data.today);
  const draft = data.items.filter((x) => x.state === 'draft'),
    count = draft.length + data.reviews.length;
  const groups = {
    待辦: active,
    今天: today,
    已過期: late,
    待確認: draft,
    已完成: data.items.filter((x) => x.state === 'done'),
  };
  $('page').textContent = ['我的空間', '任務清單', '異動紀錄'][view];
  $('date').textContent =
    data.today.replace(/\d{4}\/(\d+)\/(\d+)/, (_, m, d) => Number(m) + ' 月 ' + Number(d) + ' 日') +
    '　星期' +
    '日一二三四五六'[new Date(data.today.replaceAll('/', '-') + 'T12:00:00').getDay()] +
    '　／　台北時間';
  pageTabs.forEach((b, i) => (b.className = i === view ? 'on' : ''));
  ['overview', 'list', 'feed'].forEach((id, i) => ($(id).hidden = i !== view));
  const fillEvents = (p, events) => {
    p.replaceChildren();
    if (!events.length) node('p', '近七天沒有新的異動。', p, 'empty');
    events.forEach((e) => eventRow(e, p));
  };
  const due = active
    .filter((t) => ['sent', 'unknown'].includes(t.state))
    .sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0));
  const alert = $('dueNow');
  alert.hidden = !due.length;
  if (due.length) {
    alert.textContent =
      '提醒時間已到 · ' +
      due[0].title +
      (due.length > 1 ? ' 等 ' + due.length + ' 件' : '') +
      '　查看任務';
    alert.onclick = () => show(due[0]);
  }
  if (view === 2) {
    fillEvents($('events'), data.events);
    return;
  }
  if (view === 1) {
    $('filters').replaceChildren();
    for (const [name, arr] of Object.entries(groups))
      button(
        name + ' ' + (name === '待確認' ? count : arr.length),
        $('filters'),
        () => change(1, name),
        name === tab ? 'on' : '',
      );
    const select = node('select', '', $('filters'));
    select.setAttribute('aria-label', '任務分類');
    for (const c of ['', ...new Set(groups[tab].map((t) => t.category))])
      node('option', c || '所有分類', select).value = c;
    select.value = cat;
    select.onchange = () => {
      cat = select.value;
      render();
    };
    const rows = $('rows');
    rows.replaceChildren();
    if (tab === '待確認' && draft.length > 1)
      button(
        '批次核對 ' + Math.min(10, draft.length) + ' 件草稿',
        rows,
        () => review(draft.slice(0, 10).map((t) => t.id)),
        'on',
      );
    if (tab === '待確認')
      for (const r of data.reviews)
        button(
          r.source + ' · ' + r.body.slice(0, 30) + '　回 Telegram 核對',
          rows,
          () => {
            const p = modal(r.source);
            node('p', r.body, p);
            node('small', '請在 Telegram 私訊核對後再整理。', p);
          },
          'row',
        );
    for (const t of groups[tab])
      if (
        (!cat || t.category === cat) &&
        [t.title, t.notes, t.source]
          .join('')
          .toLowerCase()
          .includes($('search').value.trim().toLowerCase())
      )
        taskRow(t, rows);
    if (!rows.children.length) node('p', '沒有符合的事項。', rows, 'empty');
    return;
  }
  $('mode').textContent = {
    ai: 'AI 今日摘要',
    demo: 'AI 今日摘要 · 示範文案',
    pending: 'AI 正在整理，本機摘要先顯示',
    offline: 'AI 暫時無法使用 · 本機摘要',
    local: '本機摘要',
  }[insight.mode];
  $('mode').prepend(icon(insight.mode === 'ai' || demo ? 'spark' : 'list'));
  $('generate').hidden =
    !data.aiEnabled ||
    insight.mode === 'ai' ||
    !data.items.some((t) => ['active', 'sent', 'unknown', 'draft'].includes(t.state));
  $('brief').textContent = insight.summary;
  $('metrics').replaceChildren();
  for (const [name, n] of [
    ['今天', today.length],
    ['待辦', active.length],
    ['已過期', late.length],
  ])
    button(
      { 今天: '今天尚餘', 待辦: '未完成', 已過期: '已過期' }[name] + ' ' + n + ' 件',
      $('metrics'),
      () => change(1, name),
    );
  const w = $('waiting');
  w.replaceChildren();
  w.hidden = !count;
  if (count) {
    const pending = draft.find((x) => x.before) || draft[0],
      b = button(
        '',
        w,
        () => (count === 1 && pending ? show(pending) : change(1, '待確認')),
        'row',
      );
    b.append(icon('notice'));
    const mid = node('span', '', b, 'copy');
    if (count === 1 && pending?.before) {
      node('strong', '改期待確認　·　' + pending.title, mid);
      node(
        'small',
        short(pending.before) +
          '  →  ' +
          pending.options.map(short).join(' 或 ') +
          '　確認前保留原排程',
        mid,
      );
    } else {
      node('span', count + ' 件待確認', mid);
    }
    node('b', '查看', b);
    b.append(icon('arrow'));
  }
  agenda(active, today, late);
  const next = active.filter((t) => t.alarm).sort((a, b) => a.alarm.localeCompare(b.alarm))[0];
  $('alarm').hidden = !next;
  if (next) {
    $('alarm').textContent = '下次提醒　' + short(next.alarm) + '　' + next.title;
    $('alarm').prepend(icon('clock'));
    $('alarm').onclick = () => show(next);
  }
  fillEvents($('recent'), data.events.slice(0, 3));
}

$('status').onclick = () => {
  if (!data?.health) return feedback('請從本機服務開啟個人空間。');
  const h = data.health,
    p = modal('提醒與行事曆');
  node(
    'p',
    (h.ok ? '排程運作中' : '排程待檢查') + ' · 最近檢查 ' + (h.last || '尚無紀錄') + ' ' + h.error,
    p,
  );
  node('small', '電腦休眠或程式關閉時無法準時推送。', p);
  if (data.telegram) {
    node('p', 'Telegram 每日摘要 · 台北時間，留空即關閉', p);
    const clock = node('input', '', p);
    clock.type = 'time';
    clock.value = h.clock;
    button(
      '儲存',
      p,
      async () => {
        if (await mutate({ daily: clock.value }))
          feedback(clock.value ? '每日摘要 ' + clock.value : '已關閉每日摘要');
      },
      'primary',
    );
  } else {
    node(
      'p',
      data.forwarding
        ? '已開啟 Telegram 到期推播。請在網頁管理這份清單。'
        : '網頁提醒會在分頁開啟時更新。關閉網頁後，請回到這裡查看，或匯出至行事曆。',
      p,
    );
  }
  button('匯出待辦 .ics', p, async () => {
    try {
      const { ics } = await api({ calendar: true });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
      a.download = 'pickup.ics';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch {
      $('notice').textContent = '匯出失敗，請稍後再試。';
    }
  });
  node('small', '匯出當下未完成任務，日後改期不會自動同步。', p);
  button('登出', p, async () => {
    try {
      await api({}, '/logout');
    } finally {
      signOut();
    }
  });
};

function chooseTask(t) {
  const p = modal('這則公告要修改哪一項？');
  node('p', t.title + ' · ' + t.options.join(' 或 '), p);
  const input = node('input', '', p);
  input.placeholder = '搜尋全部未完成任務';
  const list = node('div', '', p);
  async function choose(target) {
    const result = await mutate({ link: { id: t.id, target } });
    if (result) review(reviewIds.map((id) => (id === t.id ? result.id : id)));
  }
  input.oninput = () => {
    list.replaceChildren();
    const terms = new Set(t.title);
    const score = (x) => Array.from(x.title).filter((c) => terms.has(c)).length;
    const items = data.items
      .filter(
        (x) =>
          ['active', 'sent', 'unknown'].includes(x.state) && x.title.includes(input.value.trim()),
      )
      .sort((a, b) => score(b) - score(a));
    for (const x of items.slice(0, input.value ? items.length : 3))
      button(x.title + ' · ' + x.due, list, () => choose(x.id), 'row');
  };
  input.oninput();
  button('另建任務', p, () => choose(0), 'on');
  button('稍後處理', p, () => dialog.close());
}

function originals(t, p) {
  const d = node('details', '', p);
  node('summary', '查看原文 · ' + t.originals.length + ' 則', d);
  for (const i of t.originals) node('p', i.at + '　' + i.source + '\n' + i.text, d);
}

function show(t) {
  if (t.state === 'draft') {
    review([t.id]);
    return;
  }
  const p = modal(t.title);
  node('small', '#' + t.id + '　' + t.category + '　·　' + t.source, p);
  node('p', t.notes, p);
  node('p', '截止　' + pretty(t.due), p);
  node(
    'p',
    t.alarm
      ? '提醒　' + t.alarm
      : {
          sent: '已提醒',
          unknown: '送達狀態未明，請查閱 Telegram',
          sending: '發送中',
          done: '已完成',
        }[t.state],
    p,
  );
  originals(t, p);
  if (t.state === 'done' || (t.moved && t.state !== 'sending'))
    button(t.state === 'done' ? '復原完成' : '復原改期', p, async () => {
      const result = await mutate({ undo: t.id });
      if (result) review([result.id], '復原預覽，確認後才生效。');
    });
  if (!['done', 'sending'].includes(t.state)) {
    button('修改日期與時間', p, () => editDate(t), 'on');
    button('標記完成', p, () => finish(t), 'primary');
  }
}

$('account').onclick = () => accountPanel();
function accountPanel(note = '') {
  const a = data.account;
  const p = modal('帳號設定');
  node('strong', a.name, p);
  button('登出', p, async () => {
    try {
      await api({}, '/logout');
    } finally {
      signOut();
    }
  });
  $('notice').textContent = note;
  async function update(body, success) {
    try {
      const result = await api(body, '/settings');
      if (result.url) {
        const box = modal(body.group ? '邀請機器人到群組' : '綁定 Telegram 私訊');
        node(
          'p',
          body.group
            ? '請由群組管理員開啟連結並選擇群組。你可以把連結交給管理員。'
            : '開啟 Telegram，按「開始」並核對帳號，然後回來確認綁定。',
          box,
        );
        const link = node('a', body.group ? '選擇群組 ↗' : '開啟 Telegram ↗', box);
        link.id = 'inviteLink';
        link.href = result.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        if (body.group) {
          const url = node('input', '', box);
          url.readOnly = true;
          url.value = result.url;
          url.setAttribute('aria-label', '群組邀請連結');
          button('複製邀請連結', box, async () => {
            try {
              await navigator.clipboard.writeText(result.url);
              $('notice').textContent = '已複製。';
            } catch {
              url.select();
              $('notice').textContent = '請手動複製連結。';
            }
          });
        }
        node('p', '連結 10 分鐘內有效，確認前不會發送任務。', box);
        button(
          '重新檢查綁定',
          box,
          async () => {
            if ((await load()) && data.account?.pending) accountPanel();
            else $('notice').textContent = '尚未收到回覆，請完成 Telegram 操作後再試。';
          },
          'primary',
        );
        button('取消', box, () => update({ action: 'cancel' }, '已取消邀請。'));
        return;
      }
      if (await load()) accountPanel(success);
      else $('notice').textContent = '已送出設定，請重新整理。';
    } catch (e) {
      $('notice').textContent = e.message;
    }
  }
  node('h3', 'Telegram 到期提醒', p);
  const target = (t) => (t.group ? '群組' : '私訊') + ' · ' + t.title + '（' + t.id + '）';
  node(
    'p',
    a.destination
      ? '目前送至 ' + target(a.destination)
      : a.bot
        ? '尚未綁定，提醒只顯示在網頁。'
        : '目前僅提供網頁提醒，機器人尚未連線。',
    p,
  );
  if (a.pending) {
    const box = node('div', '', p, 'callout');
    node('strong', '請核對 ' + target(a.pending), box);
    node(
      'p',
      a.pending.group
        ? '所有群組成員都會看到你的任務標題和期限。確認後會取代原收件人。'
        : '確認後會合併此私訊的任務、原文與紀錄，之後兩邊自動同步。解除綁定後，已合併的任務會留在網頁。',
      box,
    );
    button(
      '確認綁定',
      box,
      () => update({ action: 'confirm', confirm: a.confirm }, '已綁定 Telegram。'),
      'primary',
    );
    button('取消', box, () => update({ action: 'cancel' }, '已取消邀請。'));
  } else if (a.bot) {
    button('綁定私訊', p, () => update({ action: 'invite' }));
    button('邀請到群組', p, () => update({ action: 'invite', group: true }));
  }
  if (a.destination)
    button('解除綁定', p, () => update({ action: 'unlink' }, '已停止 Telegram 推播。'));
  node('h3', 'OpenAI 金鑰', p);
  node(
    'p',
    a.offline
      ? '目前為本機解析模式。'
      : a.keyError
        ? '無法解密，請重新輸入或移除金鑰。'
        : a.personal
          ? '使用個人金鑰，費用由你的 OpenAI 帳戶支付。'
          : a.shared
            ? '使用站方提供的金鑰，不需自行設定。'
            : '目前使用本機解析，可新增個人金鑰啟用 AI。',
    p,
  );
  if (!a.offline) {
    const details = node('details', '', p);
    node('summary', a.personal ? '更換個人金鑰' : '使用自己的 API Key', details);
    node(
      'p',
      '金鑰會在主機加密保存。任務分析、AI 摘要和已啟用的語音轉錄將使用此金鑰向 OpenAI 請求，費用由你負擔。',
      details,
    );
    const input = node('input', '', details);
    input.type = 'password';
    input.autocomplete = 'off';
    input.placeholder = 'sk-…';
    input.maxLength = 500;
    input.setAttribute('aria-label', 'OpenAI API Key');
    button(
      '儲存並使用',
      details,
      () => {
        const value = input.value.trim();
        if (!value) return ($('notice').textContent = '請先輸入金鑰。');
        input.value = '';
        update({ action: 'key', key: value }, '已儲存，首次使用 AI 時會驗證金鑰。');
      },
      'primary',
    );
  }
  if (a.personal)
    button('移除金鑰並恢復預設', p, () => update({ action: 'key', key: '' }, '已移除個人金鑰。'));
}

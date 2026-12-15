// Conversation, draft review and task actions
const message = $('message'),
  answer = $('answer'),
  exchange = $('exchange');
let feedbackTimer,
  recognition,
  reviewIds = [],
  choices = new Map(),
  selected = new Set(),
  reviewNote = '';

function feedback(text, timeout = 4800) {
  clearTimeout(feedbackTimer);
  const p = $('feedback');
  p.hidden = !text;
  p.textContent = text;
  if (timeout) feedbackTimer = setTimeout(() => (p.hidden = true), timeout);
}

function panel(open, large = false) {
  exchange.hidden = !open;
  exchange.classList.toggle('large', large);
  $('expand').textContent = large ? '縮小' : '展開';
  $('resume').hidden = open || !answer.textContent;
}
$('resume').append(icon('chat'));

$('resume').onclick = () => panel(true, reviewIds.length > 0);
$('dismiss').append(icon('down'));

$('dismiss').onclick = () => panel(false);

$('expand').onclick = () => panel(true, !exchange.classList.contains('large'));

function review(ids, note = '', fromChat = false) {
  reviewIds = ids;
  reviewNote = note;
  choices.clear();
  selected.clear();
  if (!fromChat) $('sentText').replaceChildren();
  $('sentText').hidden = !fromChat;
  for (const id of ids) {
    const t = find(id);
    if (!t?.unlinked && !t?.repeated && t?.options.length === 1 && t.previews?.[0] !== '') {
      choices.set(id, 0);
      selected.add(id);
    }
  }
  panel(true, true);
  drawReview();
  $('thread').scrollTop = 0;
}

function drawReview() {
  const drafts = reviewIds.map(find).filter((t) => t?.state === 'draft');
  reviewIds = drafts.map((t) => t.id);
  answer.replaceChildren();
  if (!drafts.length) {
    answer.textContent = reviewNote || '草稿狀態已更新，請查看任務清單。';
    return;
  }
  const multi = drafts.length > 1;
  node(
    'div',
    (multi
      ? '整理出 ' + drafts.length + ' 件任務，請勾選要建立的項目。'
      : drafts[0].before
        ? '改期待確認，原提醒仍有效。'
        : '任務草稿 · 尚未排入提醒') + (reviewNote ? ' ' + reviewNote : ''),
    answer,
    'summaryLine',
  );
  const checks = [];
  for (const t of drafts) {
    const card = node('section', '', answer, 'draftCard'),
      head = node('header', '', card);
    const label = node(multi ? 'label' : 'div', '', head, 'draftName');
    const valid = () => !t.unlinked && choices.has(t.id) && t.previews?.[choices.get(t.id)] !== '';
    if (!valid()) selected.delete(t.id);
    if (multi) {
      const check = node('input', '', label);
      check.type = 'checkbox';
      check.disabled = !valid();
      check.checked = valid() && selected.has(t.id);
      check.onchange = () => {
        if (check.checked) selected.add(t.id);
        else selected.delete(t.id);
        update();
      };
      checks.push({ check, id: t.id });
    }
    node('span', t.title, label);
    for (const line of t.evidence || []) node('small', line, card);
    if (t.unlinked) {
      button('選擇任務', head, () => chooseTask(t), 'primary');
      originals(t, card);
      button('略過', card, () => applyBatch([t.id], true));
      continue;
    }
    if (t.repeated)
      node('strong', '注意：這是曾被取代的期限。確定要改回時再選取日期。', card, 'hot');
    if (t.oldAlarm && t.before) node('small', '原提醒 ' + t.oldAlarm, card);
    button('修改', head, () => editDate(t), 'on');
    if (t.notes && t.notes !== '無') node('small', t.notes, card);
    const options = node('div', '', card, 'options');
    if (t.before) {
      const prev = node('div', '', options, 'choice previous');
      node('small', '目前期限 · ' + (t.previousSource || '原公告'), prev);
      node('strong', pretty(t.before), prev);
    }
    t.options.forEach((date, i) => {
      const chosen = choices.get(t.id) === i;
      const opt = button(
        '',
        options,
        () => {
          choices.set(t.id, i);
          selected.add(t.id);
          const y = $('thread').scrollTop;
          drawReview();
          $('thread').scrollTop = y;
        },
        'choice' + (chosen ? ' chosen' : ''),
      );
      opt.setAttribute('aria-pressed', String(chosen));
      opt.disabled = t.previews?.[i] === '';
      node(
        'small',
        (chosen ? '✓ ' : '') + (t.before ? '新期限 · ' : '') + (t.optionSources?.[i] || t.source),
        opt,
      );
      node('strong', pretty(date), opt);
      node(
        'small',
        opt.disabled
          ? '提醒已過或無效，請修改'
          : '提醒 ' + (t.previews?.[i] || t.timing || '依排程'),
        opt,
      );
    });
    if (!t.options.length)
      node(
        'span',
        '請補上日期。' + (t.partialTime ? '已知時間 ' + t.partialTime : ''),
        options,
        'hot',
      );
    else if (!valid())
      node('small', t.options.length > 1 ? '請選擇一個截止日期。' : '請修改期限。', card);
    originals(t, card);
    const actions = node('div', '', card, 'reviewActions');
    button(t.before ? '保留原期限' : '取消草稿', actions, () => applyBatch([t.id], true), 'quiet');
    if (!multi)
      button(
        t.before ? '確認改期' : '確認新增',
        actions,
        () => applyBatch([t.id]),
        'primary',
      ).disabled = !valid();
  }
  let confirm, all;
  function update() {
    const enabled = checks.filter((x) => !x.check.disabled);
    const count = enabled.filter((x) => x.check.checked).length;
    all.textContent = count && count === enabled.length ? '清除勾選' : '全選';
    confirm.disabled = !count;
    confirm.textContent = '確認選取的 ' + count + ' 件';
  }
  if (multi) {
    const bar = node('div', '', answer, 'reviewActions batchBar');
    all = button(
      '全選',
      bar,
      () => {
        const value = checks.some((x) => !x.check.disabled && !x.check.checked);
        for (const { id, check } of checks)
          if (!check.disabled) {
            check.checked = value;
            if (value) selected.add(id);
            else selected.delete(id);
          }
        update();
      },
      'quiet',
    );
    button('捨棄全部', bar, () => {
      const p = modal('取消這 ' + drafts.length + ' 件草稿？');
      node('p', '已排定的提醒不會變動。', p);
      button('返回', p, () => dialog.close());
      button('確認取消', p, () => applyBatch(reviewIds, true), 'primary');
    });
    confirm = button(
      '',
      bar,
      () => applyBatch(checks.filter((x) => x.check.checked && !x.check.disabled).map((x) => x.id)),
      'primary',
    );
    update();
  }
}

function editDate(t) {
  const p = modal('修改日期與時間');
  node('strong', t.title, p);
  const current =
    t.options[choices.get(t.id) ?? (t.options.length === 1 ? 0 : -1)] ||
    t.due ||
    t.partialDate ||
    '';
  const fields = node('div', '', p, 'dateForm');
  const date = node('input', '', node('label', '截止日期', fields));
  date.type = 'date';
  date.min = data.today.replaceAll('/', '-');
  date.value = current.slice(0, 10).replaceAll('/', '-');
  const time = node('input', '', node('label', '截止時間（選填）', fields));
  time.type = 'time';
  time.value = current[10] === ' ' ? current.slice(11) : t.partialTime || '';
  const lead = node('select', '', node('label', '提醒方式 ', p));
  for (const [value, label] of [
    ['', '預設'],
    [0, '準時'],
    [10, '提前 10 分鐘'],
    [60, '提前一小時'],
    [1440, '提前一天'],
  ])
    node('option', label, lead).value = value;
  if (t.lead != null && ![0, 10, 60, 1440].includes(t.lead))
    node('option', '提前 ' + t.lead + ' 分鐘', lead).value = t.lead;
  lead.value = t.lead ?? '';
  const clock = node('select', '', lead.parentNode);
  for (const h of ['', 9, 12, 18, 20])
    node('option', h ? '當天 ' + h + ':00' : '預設（當天 09:00，已過則儘快）', clock).value = h;
  function options() {
    clock.hidden = !!time.value;
    lead.hidden = !time.value;
  }
  time.oninput = options;
  options();
  if (t.fixed) node('p', '原本指定固定提醒時刻，改期請重新選擇提醒方式。', p, 'hot');
  node(
    'p',
    '使用台北時間。修改會取代這項任務的待確認草稿，確認前保留原排程。不填截止時刻可選當日提醒。',
    p,
    'sub',
  );
  button('取消', p, () => dialog.close());
  button(
    '預覽修改',
    p,
    async () => {
      if (!date.value || !date.reportValidity() || !time.reportValidity()) {
        $('notice').textContent = '請選擇有效日期與時間。';
        return;
      }
      const result = await mutate({
        edit: {
          id: t.id,
          date: date.value,
          time: time.value,
          clock: !time.value && clock.value ? Number(clock.value) : undefined,
          lead: lead.value === '' ? null : Number(lead.value),
        },
      });
      if (!result) return;
      const ids = reviewIds.includes(t.id)
        ? reviewIds.map((id) => (id === t.id ? result.id : id))
        : [result.id];
      const keep = new Set(selected),
        prior = new Map(choices);
      review(
        ids,
        result.notified ? '' : 'Telegram 同步通知失敗。',
        reviewIds.includes(t.id) && !$('sentText').hidden,
      );
      for (const id of ids)
        if (id !== result.id) {
          if (!keep.has(id)) selected.delete(id);
          if (prior.has(id)) choices.set(id, prior.get(id));
          if (keep.has(id)) selected.add(id);
        }
      drawReview();
    },
    'primary',
  );
}

function resizeMessage() {
  message.style.height = 'auto';
  message.style.height = message.scrollHeight + 'px';
  $('send').disabled = busy || !!recognition || !message.value.trim();
  $('mic').disabled = busy;
}

function displayMessage(text) {
  const sent = $('sentText'),
    lines = text.split(/\r?\n/);
  sent.replaceChildren();
  if (lines.length <= 3 && text.length <= 100) {
    sent.textContent = text;
    return;
  }
  const preview = Array.from(lines[0]).slice(0, 60).join('');
  node('div', preview + '…', sent, 'preview');
  const details = node('details', '', sent),
    label = node('summary', '', details);
  node('span', '展開原文', label, 'expand');
  node('span', '收合原文', label, 'collapse');
  const body = node('div', '', details, 'original');
  const field =
    /^(允許遲交|成績比重|繳交期限|截止日期|截止時間|開始時間|結束時間|繳交方式|作業名稱|作業類型|滿分|評分方式|附件|課程名稱)(?:\s*[:：\t]\s*| +|$)(.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].trim().match(field);
    const next = lines[i + 1]?.trim();
    if (match && (match[2] || (next && !field.test(next)))) {
      const row = node('div', '', body, 'field');
      node('span', match[1], row);
      node('strong', match[2] || lines[++i].trim(), row);
    } else body.append(document.createTextNode(lines[i] + (i < lines.length - 1 ? '\n' : '')));
  }
}

function revealReply() {
  const thread = $('thread');
  thread.scrollTop = thread.scrollHeight;
}
message.oninput = resizeMessage;
window.addEventListener('resize', resizeMessage);
message.onkeydown = (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  $('composer').requestSubmit();
};
$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const text = message.value.trim();
  if (!text || busy || recognition) return;
  feedback('');
  reviewIds = [];
  reviewNote = '';
  $('sentText').hidden = false;
  displayMessage(text);
  answer.textContent = '正在整理任務…';
  panel(true);
  revealReply();
  if (demo) {
    answer.textContent = '示例僅供瀏覽，請在個人網址傳送任務。';
    return;
  }
  busy = true;
  message.value = '';
  message.readOnly = true;
  resizeMessage();
  try {
    const result = await api({ text });
    const synced = await load();
    if (!synced) answer.textContent = '已送出，尚未取得最新草稿。請重新整理清單。';
    else if (result.ids.length) review(result.ids, result.warnings.join(' '), true);
    else {
      answer.textContent = result.warnings.join(' ') || '沒有新增任務。';
      message.value = text;
    }
  } catch {
    message.value = text;
    answer.textContent = '未收到傳送結果，請先查看任務清單，再決定是否重送。';
  } finally {
    busy = false;
    message.readOnly = false;
    resizeMessage();
    if (!reviewIds.length) revealReply();
  }
};

async function api(body, url = '/api') {
  const r = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 403) signOut();
  const result = await r.json();
  if (!r.ok) throw Error(result.error || '無法確認操作結果，請重新同步後再試。');
  return result;
}

async function mutate(body) {
  const report = (text) => {
    if (dialog.open) $('notice').textContent = text;
    else feedback(text);
  };
  if (demo) {
    report('示例僅供瀏覽，請使用本機個人網址。');
    return;
  }
  if (busy || recognition) {
    report('請先完成目前的操作。');
    return;
  }
  busy = true;
  resizeMessage();
  report('處理中…');
  try {
    const result = await api(body);
    if (dialog.open) dialog.close();
    feedback('');
    if (!(await load())) {
      feedback('已送出，請重新同步確認任務狀態。');
      return;
    }
    return result;
  } catch (e) {
    report(e.message);
    await load();
    if (reviewIds.length) drawReview();
  } finally {
    busy = false;
    resizeMessage();
  }
}

async function finish(t) {
  const result = await mutate({ action: 'done:' + t.id });
  if (!result) return;
  feedback(find(t.id)?.state === 'done' ? '✓ 已完成 · ' + t.title : '任務已變更，請查看最新狀態。');
  if (reviewIds.length) drawReview();
}

async function applyBatch(ids, cancel = false) {
  const batch = ids.map((id) => ({ id, choice: cancel ? 'cancel' : choices.get(id) }));
  const result = await mutate({ batch });
  if (!result) return;
  const t = ids.length === 1 ? find(ids[0]) : undefined;
  const msg =
    (cancel
      ? '已取消 ' + ids.length + ' 件草稿，原排程不變'
      : t
        ? '✓ 已排定提醒 · ' + t.alarm
        : '✓ 已確認 ' + ids.length + ' 件任務') +
    (result.notified ? '' : '（Telegram 同步通知失敗）');
  feedback(msg);
  reviewNote = msg;
  drawReview();
  if (!reviewIds.length) panel(false);
}

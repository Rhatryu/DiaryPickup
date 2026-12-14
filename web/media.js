// Local image editing, OCR and speech input
const attach = $('attach');
attach.append(icon('image'));
attach.onclick = () => {
  const p = modal('圖片轉文字');
  node('p', '可貼上截圖、拖曳圖片，或選擇 10 MB 內的 PNG、JPEG、WebP。圖片只在本機處理。', p);
  for (const camera of [false, true]) {
    const picker = node('input', '', p);
    picker.hidden = true;
    picker.type = 'file';
    picker.accept = 'image/png,image/jpeg,image/webp';
    if (camera) picker.setAttribute('capture', 'environment');
    picker.onchange = () => openPhoto(picker.files[0]);
    button(camera ? '拍照' : '選擇圖片', p, () => picker.click(), camera ? 'on' : 'primary');
  }
};
document.addEventListener('paste', (e) => {
  const file = e.clipboardData.files[0];
  if (file?.type.startsWith('image/') && !dialog.open) {
    e.preventDefault();
    openPhoto(file);
  }
});
document.ondragover = (e) => {
  if (e.dataTransfer.types.includes('Files')) {
    e.preventDefault();
    document.body.classList.add('dragging');
  }
};
document.ondragleave = () => document.body.classList.remove('dragging');
document.ondrop = (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (!dialog.open) openPhoto(e.dataTransfer.files[0]);
};

async function openPhoto(file) {
  if (!file || busy || recognition) return;
  const p = modal('圖片轉文字');
  if (file.size > 10485760 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    $('notice').textContent = '請選擇 10 MB 內的 PNG、JPEG 或 WebP。';
    return;
  }
  const canvas = node('canvas', '', p);
  canvas.id = 'photoCanvas';
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    $('notice').textContent = '無法開啟圖片。';
    return;
  }
  if (!dialog.open || !canvas.isConnected) {
    bitmap.close();
    return;
  }
  dialog.addEventListener(
    'close',
    () => {
      bitmap.close();
      canvas.width = 0;
      if (!dialog.open) p.replaceChildren();
    },
    { once: true },
  );
  const g = canvas.getContext('2d'),
    scale = Math.min(1, 2800 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale),
    h = Math.round(bitmap.height * scale);
  let turn = 0,
    box,
    start;
  function paint() {
    canvas.width = turn % 2 ? h : w;
    canvas.height = turn % 2 ? w : h;
    g.save();
    g.translate(canvas.width / 2, canvas.height / 2);
    g.rotate((turn * Math.PI) / 2);
    g.drawImage(bitmap, -w / 2, -h / 2, w, h);
    g.restore();
    if (box) {
      g.beginPath();
      g.rect(0, 0, canvas.width, canvas.height);
      g.rect(...box);
      g.fillStyle = '#10282088';
      g.fill('evenodd');
    }
  }
  paint();
  function point(e) {
    const r = canvas.getBoundingClientRect();
    return [
      Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * canvas.width),
      Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * canvas.height),
    ];
  }
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
  };
  canvas.onpointermove = (e) => {
    if (!start) return;
    const [x, y] = point(e),
      [a, b] = start;
    box = [Math.min(x, a), Math.min(y, b), Math.abs(x - a), Math.abs(y - b)];
    paint();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    start = null;
    if (box && (box[2] < 10 || box[3] < 10)) {
      box = null;
      paint();
    }
  };
  node('p', '拖曳框選文字範圍，或直接辨識整張。圖片只送到本機 OCR。', p, 'sub');
  button('旋轉 90°', p, () => {
    turn++;
    box = null;
    paint();
  });
  button('還原', p, () => {
    turn = 0;
    box = null;
    paint();
  });
  const read = button(
    '本機辨識',
    p,
    async () => {
      if (demo) {
        $('notice').textContent = '請使用啟動拾訊後的本機網址。';
        return;
      }
      read.disabled = true;
      $('notice').textContent = '辨識中…';
      try {
        const [x, y, width, height] = box || [0, 0, canvas.width, canvas.height];
        const crop = document.createElement('canvas');
        crop.width = width;
        crop.height = height;
        const c = crop.getContext('2d');
        c.fillStyle = 'white';
        c.fillRect(0, 0, width, height);
        c.drawImage(canvas, x, y, width, height, 0, 0, width, height);
        const blob = await new Promise((resolve) => crop.toBlob(resolve, 'image/jpeg', 0.96));
        if (!read.isConnected || !dialog.open) return;
        const response = await fetch('/ocr', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key },
          body: blob,
        });
        const result = await response.json();
        if (!read.isConnected || !dialog.open) return;
        if (!result.text) {
          $('notice').textContent = result.error || '找不到文字，請重新框選。';
          return;
        }
        const review = modal('核對辨識文字');
        node('p', '請核對日期、時間與地點。加入輸入框後，按傳送才交給 AI。', review, 'sub');
        const area = node('textarea', '', review);
        area.id = 'photoText';
        area.value = result.text;
        area.setAttribute('aria-label', '辨識文字');
        button('返回裁切', review, () => openPhoto(file));
        button(
          '確認並加入輸入框',
          review,
          () => {
            const value = [message.value.trim(), area.value.trim()].filter(Boolean).join('\n');
            if (!area.value.trim() || value.length > 4000) {
              $('notice').textContent = '請輸入文字，合計不可超過 4000 字。';
              return;
            }
            message.value = value;
            resizeMessage();
            dialog.close();
            message.focus();
          },
          'primary',
        );
      } catch {
        if (read.isConnected) $('notice').textContent = '本機辨識失敗，請稍後重試。';
      } finally {
        read.disabled = false;
      }
    },
    'primary',
  );
}
const mic = $('mic');
mic.append(icon('mic'));

function recordForAPI(voice) {
  const p = modal('錄音轉文字');
  node('p', '錄音暫存於此分頁，最長 60 秒。停止後可選擇上傳或捨棄，關閉視窗會捨棄錄音。', p, 'sub');
  node(
    'p',
    '只有按「同意上傳並轉錄」才會將音訊透過本機服務送往 ' +
      voice.origin +
      '（' +
      voice.model +
      '）。可能產生 API 費用，保存方式依該服務的隱私政策。',
    p,
    'callout',
  );
  const start = button(
    '開始錄音',
    p,
    async () => {
      start.disabled = true;
      let stream, recorder, timer;
      const chunks = [];
      const release = () => {
        clearTimeout(timer);
        stream?.getTracks().forEach((track) => track.stop());
      };
      dialog.addEventListener(
        'close',
        () => {
          release();
          chunks.length = 0;
          if (!dialog.open) p.replaceChildren();
        },
        { once: true },
      );
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!dialog.open || !start.isConnected) {
          release();
          return;
        }
        const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((type) =>
          MediaRecorder.isTypeSupported(type),
        );
        if (!mimeType) throw Error();
        recorder = new MediaRecorder(stream, { mimeType });
        const begin = Date.now();
        const stop = () => {
          if (recorder.state === 'recording') recorder.stop();
        };
        recorder.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder.onerror = () => {
          release();
          start.remove();
          $('notice').textContent = '錄音失敗，請關閉後重試。';
        };
        recorder.onstop = () => {
          release();
          if (!dialog.open || !start.isConnected) return;
          const seconds = Math.min(60, Math.max(1, Math.ceil((Date.now() - begin) / 1000)));
          const audio = new Blob(chunks, { type: mimeType });
          start.remove();
          if (!audio.size || audio.size > 5 * 1024 * 1024) {
            $('notice').textContent = '錄音為空或超過 5 MB，請重新錄音。';
            return;
          }
          node('p', '錄音長度約 ' + seconds + ' 秒。', p);
          const discard = button('捨棄', p, () => dialog.close());
          const upload = button(
            '同意上傳並轉錄',
            p,
            async () => {
              upload.disabled = discard.disabled = busy = true;
              message.readOnly = true;
              resizeMessage();
              $('notice').textContent = '已上傳，轉錄中…';
              try {
                const r = await fetch('/transcribe', {
                  method: 'POST',
                  headers: { Authorization: 'Bearer ' + key, 'X-Audio-Seconds': String(seconds) },
                  body: audio,
                });
                if (!r.ok) throw Error();
                const { text } = await r.json();
                if (!text) throw Error();
                const combined = message.value + (message.value ? ' ' : '') + text;
                message.value = combined.slice(0, message.maxLength);
                if (upload.isConnected && dialog.open) dialog.close();
                feedback(
                  combined.length > message.maxLength
                    ? '已達 4000 字上限，請核對內容。'
                    : '轉錄完成，請核對後傳送。',
                );
              } catch {
                const error = '無法轉錄，請檢查服務設定或錄音。未自動重試。';
                if (dialog.open && upload.isConnected) {
                  $('notice').textContent = error;
                  discard.disabled = false;
                } else feedback(error);
              } finally {
                busy = false;
                message.readOnly = false;
                resizeMessage();
              }
            },
            'primary',
          );
        };
        recorder.start();
        timer = setTimeout(stop, 60000);
        start.disabled = false;
        start.textContent = '停止錄音';
        start.onclick = stop;
      } catch {
        release();
        start.disabled = false;
        $('notice').textContent = '無法錄音，請檢查麥克風權限及瀏覽器支援。';
      }
    },
    'primary',
  );
}
mic.onclick = async () => {
  if (recognition) {
    recognition.stop();
    return;
  }
  if (busy) return;
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const p = modal('語音輸入');
  node(
    'p',
    '辨識結果只填入輸入框，可先修改。按傳送後，文字及近期任務資料會交給 OpenAI 整理，結果同步到 Telegram。',
    p,
    'sub',
  );
  if (data?.voice && window.MediaRecorder && navigator.mediaDevices?.getUserMedia) {
    const voice = data.voice;
    button('其他方式 · API 錄音轉錄（付費）', p, () => recordForAPI(voice), 'on');
  }
  if (!Speech) {
    node(
      'p',
      '這個瀏覽器不支援語音辨識。可使用支援語音辨識的 Chrome、系統聽寫或 Telegram 語音。',
      p,
    );
    return;
  }
  const local = node('div', '', p);
  node('p', '正在檢查本機中文語音包…', local);
  node(
    'p',
    '線上辨識的隱私權說明\n瀏覽器可能將錄音傳給其語音服務商。處理與保存方式依服務商政策，請勿口述敏感資料。拾訊不保存錄音，不會使用你的 OpenAI 語音額度。',
    p,
    'callout',
  );
  button('同意並使用線上辨識一次', p, () => startSpeech(Speech, 'zh-TW', false));
  try {
    if (!Speech.available || !('processLocally' in Speech.prototype)) throw Error();
    const langs = ['zh-TW', 'zh-CN'];
    const states = await Promise.all(
      langs.map((lang) =>
        Speech.available({ langs: [lang], processLocally: true }).catch(() => 'unavailable'),
      ),
    );
    if (!local.isConnected || !dialog.open) return;
    const lang = langs[states.indexOf('available')] || langs[states.indexOf('downloadable')];
    if (!lang) throw Error();
    const opts = { langs: [lang], processLocally: true };
    local.replaceChildren();
    node('small', '本機辨識 · ' + lang + '　音訊留在這台裝置。', local);
    if (states[langs.indexOf(lang)] === 'available') {
      button('開始本機辨識', local, () => startSpeech(Speech, lang, true), 'primary');
    } else {
      const b = button(
        '下載本機語音包',
        local,
        async () => {
          b.disabled = true;
          b.textContent = '下載中…';
          try {
            if (!(await Speech.install(opts))) throw Error();
            b.textContent = '開始本機辨識';
            b.onclick = () => startSpeech(Speech, lang, true);
          } catch {
            b.textContent = '重試下載';
            $('notice').textContent = '下載失敗，請檢查瀏覽器語音設定。';
          } finally {
            b.disabled = false;
          }
        },
        'primary',
      );
    }
  } catch {
    local.textContent = '目前無法使用本機中文辨識。也可改用系統聽寫。';
  }
};

function startSpeech(Speech, lang, local) {
  if (recognition || busy) return;
  const before = message.value;
  const session = new Speech();
  session.lang = lang;
  session.interimResults = true;
  session.continuous = false;
  if (local) session.processLocally = true;
  let failure = '',
    transcript = '',
    timer;
  function end() {
    if (recognition !== session) return;
    clearTimeout(timer);
    recognition = null;
    message.readOnly = false;
    mic.replaceChildren(icon('mic'));
    mic.classList.remove('recording');
    mic.title = '語音輸入';
    mic.setAttribute('aria-label', mic.title);
    const value = before + (before && transcript ? ' ' : '') + transcript;
    message.value = value.slice(0, message.maxLength);
    resizeMessage();
    feedback(
      failure ||
        (value.length > message.maxLength
          ? '已達 4000 字上限，請核對文字。'
          : transcript
            ? '辨識完成，請核對後傳送。'
            : '沒聽到語音，請再試一次。'),
    );
  }
  session.onresult = (e) => {
    if (recognition !== session) return;
    transcript = Array.from(e.results, (r) => r[0].transcript)
      .join('')
      .trim();
    message.value = (before + (before ? ' ' : '') + transcript).slice(0, message.maxLength);
    resizeMessage();
  };
  session.onerror = (e) => {
    failure =
      {
        'not-allowed': '未取得麥克風權限。',
        'audio-capture': '找不到可用的麥克風。',
        'no-speech': '沒聽到語音，請再試一次。',
        network: '語音服務連線失敗。',
        'language-not-supported': '這個語音服務不支援選定語言。',
      }[e.error] || '語音辨識無法啟動，請檢查瀏覽器設定。';
    end();
  };
  session.onend = end;
  dialog.close();
  recognition = session;
  message.readOnly = true;
  resizeMessage();
  mic.replaceChildren(icon('stop'));
  mic.classList.add('recording');
  mic.title = '停止辨識';
  mic.setAttribute('aria-label', mic.title);
  feedback((local ? '本機' : '線上') + '辨識中，說完可按停止。', 0);
  timer = setTimeout(() => session.stop(), 60000);
  try {
    session.start();
  } catch {
    failure = '無法啟動語音辨識。';
    end();
  }
}

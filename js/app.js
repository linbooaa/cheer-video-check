// 頁面邏輯：讀檔、跑分析、畫結果、讓教練逐段確認。
import { extractPoses, delegateInUse } from './pose.js';
import { analyze, analyzeAudio, RULE_TEXT, fmt } from './detect.js';

const $ = (id) => document.getElementById(id);
const fileIn = $('file'), startBtn = $('start'), player = $('player'), wv = $('worker-video');

const state = { filter: 'all', manual: [], file: null, url: null, pose: null, audio: null, result: null, verdicts: {}, stop: false, busy: false, thumbQueue: [], thumbBusy: false, segEnd: null };
const WHO = ['A', 'B', 'C', 'D'];

function showErr(msg) { const e = $('err'); e.textContent = msg; e.hidden = !msg; }

fileIn.addEventListener('change', () => {
  const f = fileIn.files && fileIn.files[0];
  if (!f) return;
  if (state.url) URL.revokeObjectURL(state.url);
  state.file = f; state.url = URL.createObjectURL(f);
  player.src = state.url; wv.src = state.url;
  startBtn.disabled = false; showErr('');
});

const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); rej(new Error('這個影片檔瀏覽器打不開，請換成 MP4（H.264）再試。')); };
  el.addEventListener(ev, ok); el.addEventListener('error', bad);
});

async function decodeAudio(file) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    const buf = await ac.decodeAudioData(await file.arrayBuffer());
    const ch = buf.getChannelData(0);
    const info = analyzeAudio(ch, buf.sampleRate);
    ac.close && ac.close();
    return info;
  } catch (e) {
    return null; // 沒有聲音或格式解不開：只是少了音樂長度和節拍
  }
}

startBtn.addEventListener('click', async () => {
  if (state.busy || !state.file) return;
  state.busy = true; state.stop = false; startBtn.disabled = true; showErr('');
  $('prog').hidden = false; $('barfill').style.width = '0%'; $('progtext').textContent = '讀取影片與音樂';
  try {
    if (wv.readyState < 1) await once(wv, 'loadedmetadata');
    if (!wv.videoWidth) throw new Error('這個檔案沒有影像軌，請確認是影片檔。');
    state.audio = await decodeAudio(state.file);
    $('progtext').textContent = '載入姿勢辨識模型（第一次會久一點）';
    const numPeople = +$('event').value;
    const t0 = performance.now();
    const test = window.__test || {};
    state.pose = await extractPoses(wv, {
      fps: 12, numPoses: numPeople, t0: test.t0 || 0, t1: test.t1,
      shouldStop: () => state.stop,
      onProgress: (p, t, note) => {
        $('barfill').style.width = (p * 100).toFixed(1) + '%';
        if (note) { $('progtext').textContent = note + '（快好了）'; return; }
        const el = (performance.now() - t0) / 1000;
        const left = p > 0.03 ? Math.max(0, el / p - el) : null;
        $('progtext').textContent = `分析中 ${fmt(t)} / ${fmt(wv.duration)}` + (left != null ? `，大約還要 ${left > 90 ? Math.round(left / 60) + ' 分鐘' : Math.round(left) + ' 秒'}` : '');
      },
    });
    if (state.stop) { $('prog').hidden = true; return; }
    state.elapsed = (performance.now() - t0) / 1000;
    state.verdicts = {}; state.manual = []; state.filter = 'all';
    if (state.audio) $('bpm').value = state.audio.bpm;
    compute();
    $('prog').hidden = true; $('intro').hidden = true;
  } catch (e) {
    showErr(e && e.message ? e.message : '分析失敗，請重新整理後再試一次。');
    $('prog').hidden = true;
  } finally {
    state.busy = false; startBtn.disabled = !state.file;
    if (state.result) pumpThumbs();
  }
});
$('cancel').addEventListener('click', () => { state.stop = true; });

function compute() {
  const bpm = parseFloat($('bpm').value) || (state.audio && state.audio.bpm) || null;
  state.result = analyze(state.pose, state.audio, { numPeople: +$('event').value, division: $('division').value, limitSec: 90, bpm });
  render();
}
let bpmTimer = null;
$('bpm').addEventListener('input', () => { clearTimeout(bpmTimer); bpmTimer = setTimeout(() => state.pose && compute(), 300); });
$('bpm-half').addEventListener('click', () => { $('bpm').value = (parseFloat($('bpm').value) / 2).toFixed(1); state.pose && compute(); });
$('bpm-dbl').addEventListener('click', () => { $('bpm').value = (parseFloat($('bpm').value) * 2).toFixed(1); state.pose && compute(); });
$('division').addEventListener('change', () => state.pose && compute());

const keyOf = (e) => `${e.type}@${e.t0.toFixed(1)}`;
const LEVEL = { flag: '可能違規', check: '要確認', info: '參考', manual: '教練標記' };
// 工具抓到的事件，加上教練自己標的時間點
const allEvents = () => [...state.result.events, ...state.manual].sort((a, b) => a.t0 - b.t0);
const isVio = (e) => state.verdicts[keyOf(e)] === 'fix';

$('mark').addEventListener('click', () => {
  if (!state.result) return;
  const t = player.currentTime || 0;
  const e = { type: 'manual', manual: true, t0: Math.max(0, t - 0.6), t1: t + 0.6, name: '教練標記', level: 'flag', detail: '', who: [], notes: ['你自己標記的時間點。'], rule: null };
  state.manual.push(e); state.verdicts[keyOf(e)] = 'fix';
  renderCounts(); renderTimeline(); renderList();
});

function render() {
  const { summary } = state.result;
  $('summary').hidden = false; $('work').hidden = false;
  const m = summary.music;
  if (m) {
    $('v-music').textContent = `${Math.floor(m.length / 60)} 分 ${(m.length % 60).toFixed(1)} 秒`;
    const over = m.over;
    $('st-music').classList.toggle('bad', over >= 5);
    $('n-music').textContent = over >= 5 ? `超過上限 ${over.toFixed(1)} 秒，會被扣分` : over > 0 ? `超過上限 ${over.toFixed(1)} 秒，5 秒內不扣分` : `上限 1 分 30 秒，還有 ${(-over).toFixed(1)} 秒`;
    $('n-music').textContent += '（誤差約半秒）';
  } else { $('v-music').textContent = '讀不到'; $('n-music').textContent = '影片沒有聲音，或瀏覽器解不開音軌'; }
  const bpm = parseFloat($('bpm').value);
  $('n-bpm').textContent = bpm ? `四拍 = ${(240 / bpm).toFixed(2)} 秒` : '沒有節拍就不會算間隔';
  const cov = summary.coverage.map((c) => Math.round(c * 100));
  $('v-cov').textContent = cov.map((c) => c + '%').join(' / ');
  $('n-cov').textContent = (Math.min(...cov) < 60 ? '偏低，可能漏抓比較多。拍近一點、光線亮一點會改善' : '比例越高，漏抓越少') + (state.elapsed ? `。這次分析花了 ${Math.round(state.elapsed)} 秒（${delegateInUse() === 'GPU' ? '顯示卡' : 'CPU'}）` : '');
  renderCounts(); renderTimeline(); renderList();
}

function renderCounts() {
  const events = allEvents();
  const nf = events.filter((e) => e.level === 'flag' && !e.manual).length, nc = events.filter((e) => e.level === 'check').length, ni = events.filter((e) => e.level === 'info').length;
  const nv = events.filter(isVio).length;
  $('v-count').textContent = `${nf + nc} 處`;
  $('n-count').textContent = `可能違規 ${nf}、要確認 ${nc}、參考 ${ni}` + (nv ? `。你標為違規 ${nv} 處` : '');
  const box = $('filters'); box.textContent = '';
  const defs = [['all', '全部', events.length], ['flag', '可能違規', nf], ['check', '要確認', nc], ['info', '參考', ni], ['vio', '我標的違規', nv]];
  for (const [val, label, n] of defs) {
    const b = document.createElement('button');
    b.className = 'chip' + (val === 'flag' || val === 'vio' ? ' red' : '');
    b.textContent = `${label} ${n}`; b.setAttribute('aria-pressed', state.filter === val ? 'true' : 'false');
    b.addEventListener('click', () => { state.filter = val; renderCounts(); renderList(); });
    box.appendChild(b);
  }
}

function renderTimeline() {
  const tl = $('tl'); const dur = player.duration || state.pose.duration;
  tl.querySelectorAll('.mk').forEach((n) => n.remove());
  for (const e of allEvents()) {
    const d = document.createElement('div');
    d.className = 'mk ' + e.level + (isVio(e) ? ' vfix' : '');
    d.style.left = (e.t0 / dur * 100) + '%';
    d.style.width = Math.max(0.4, (e.t1 - e.t0) / dur * 100) + '%';
    d.title = `${fmt(e.t0)} ${e.name}`;
    tl.appendChild(d);
  }
}
$('tl').addEventListener('click', (ev) => {
  const r = $('tl').getBoundingClientRect();
  player.currentTime = (ev.clientX - r.left) / r.width * (player.duration || 0);
});
$('tl').addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowRight') player.currentTime += 1;
  if (ev.key === 'ArrowLeft') player.currentTime -= 1;
});
player.addEventListener('timeupdate', () => {
  if (player.duration) $('tl-now').style.left = (player.currentTime / player.duration * 100) + '%';
  if (state.segEnd != null && player.currentTime >= state.segEnd) { player.pause(); player.playbackRate = 1; state.segEnd = null; }
});

function playSeg(e, rate) {
  player.playbackRate = rate;
  player.currentTime = Math.max(0, e.t0 - 0.8);
  state.segEnd = e.t1 + 0.8;
  player.play().catch(() => {});
  if (getComputedStyle(player.parentElement).position !== 'sticky' || window.innerWidth > 860) player.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderList() {
  const list = $('list'); list.textContent = '';
  const f = state.filter;
  const evs = allEvents().filter((e) => f === 'all' || (f === 'vio' ? isVio(e) : f === 'flag' ? (e.level === 'flag' && !e.manual) : e.level === f));
  if (!evs.length) {
    const p = document.createElement('p'); p.className = 'muted';
    p.textContent = allEvents().length ? (f === 'vio' ? '你還沒有標任何違規。在每一筆按「違規」，或播到某個時間點按影片下方的標記按鈕。' : '這個分類沒有項目。') : '這段影片沒有抓到技巧動作。可能是舞者太小、太暗，或影片不是全身入鏡。';
    list.appendChild(p); return;
  }
  state.thumbQueue = [];
  for (const e of evs) {
    const k = keyOf(e);
    const card = document.createElement('article');
    card.className = 'ev ' + e.level + (state.verdicts[k] === 'ok' ? ' done-ok' : state.verdicts[k] === 'miss' ? ' done-miss' : state.verdicts[k] === 'fix' ? ' done-fix' : '');
    const top = document.createElement('div'); top.className = 'top';
    const pill = document.createElement('span'); pill.className = 'pill ' + e.level; pill.textContent = e.manual ? LEVEL.manual : LEVEL[e.level];
    const time = document.createElement('span'); time.className = 'time'; time.textContent = `${fmt(e.t0)}–${fmt(e.t1)}`;
    const name = document.createElement('strong'); name.textContent = e.name;
    const det = document.createElement('span'); det.className = 'muted small';
    det.textContent = [e.detail, e.who.length ? '舞者 ' + e.who.map((w) => WHO[w] || w).sort().join('、') : null, e.gapBeats != null ? `距前一個技巧 ${e.gapBeats} 拍` : null].filter(Boolean).join('　');
    top.append(pill, time, name, det);
    card.appendChild(top);

    const strip = document.createElement('div'); strip.className = 'strip';
    card.appendChild(strip);
    state.thumbQueue.push({ e, strip });

    if (e.notes.length) {
      const ul = document.createElement('ul'); ul.className = 'notes small';
      for (const n of e.notes) { const li = document.createElement('li'); li.textContent = n; ul.appendChild(li); }
      card.appendChild(ul);
    }
    const rules = [e.rule, e.gapRule ? 'gap' : null].filter(Boolean);
    if (rules.length) {
      const d = document.createElement('details'); const s = document.createElement('summary'); s.textContent = '對應的規則';
      d.appendChild(s);
      for (const r of rules) { const p = document.createElement('p'); p.style.margin = '6px 0 0'; p.textContent = RULE_TEXT[r]; d.appendChild(p); }
      card.appendChild(d);
    }
    const acts = document.createElement('div'); acts.className = 'acts';
    const b1 = document.createElement('button'); b1.className = 'btn'; b1.textContent = '播放這段'; b1.addEventListener('click', () => playSeg(e, 1));
    const b2 = document.createElement('button'); b2.className = 'btn'; b2.textContent = '慢動作'; b2.addEventListener('click', () => playSeg(e, 0.4));
    const seg = document.createElement('div'); seg.className = 'seg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', '你的判斷');
    if (e.manual) {
      const b = document.createElement('button'); b.textContent = '移除這筆標記';
      b.addEventListener('click', () => { state.manual = state.manual.filter((x) => x !== e); delete state.verdicts[k]; renderCounts(); renderTimeline(); renderList(); });
      seg.appendChild(b);
    } else for (const [val, label] of [['fix', '違規'], ['ok', '沒問題'], ['miss', '抓錯了']]) {
      const b = document.createElement('button'); b.textContent = label; b.setAttribute('aria-pressed', state.verdicts[k] === val ? 'true' : 'false');
      if (val === 'fix') b.className = 'vio';
      b.addEventListener('click', () => { state.verdicts[k] = state.verdicts[k] === val ? undefined : val; renderCounts(); renderTimeline(); renderList(); });
      seg.appendChild(b);
    }
    acts.append(b1, b2, seg);
    card.appendChild(acts);
    list.appendChild(card);
  }
  pumpThumbs();
}

// 每一筆事件截 6 格縮圖，框在舞者身上
const thumbCache = new Map();
function boxAt(t) {
  const fr = state.pose.frames; const i = Math.max(0, Math.min(fr.length - 1, Math.round((t - fr[0].t) * state.pose.fps)));
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0, n = 0;
  for (let j = Math.max(0, i - 2); j <= Math.min(fr.length - 1, i + 2); j++) for (const p of fr[j].p) for (const k of p) { x0 = Math.min(x0, k[0]); y0 = Math.min(y0, k[1]); x1 = Math.max(x1, k[0]); y1 = Math.max(y1, k[1]); n++; }
  if (!n) return [0, 0, 1, 1];
  const mx = (x1 - x0) * 0.15 + 0.03, my = (y1 - y0) * 0.12 + 0.03;
  return [Math.max(0, x0 - mx), Math.max(0, y0 - my), Math.min(1, x1 + mx), Math.min(1, y1 + my)];
}
async function pumpThumbs() {
  if (state.thumbBusy || state.busy) return;
  state.thumbBusy = true;
  try {
    while (state.thumbQueue.length && !state.busy) {
      const { e, strip } = state.thumbQueue.shift();
      if (!strip.isConnected) continue;
      const k = keyOf(e) + '|' + e.t1.toFixed(1);
      let canv = thumbCache.get(k);
      if (!canv) {
        canv = [];
        const N = 6, a = Math.max(0, e.t0 - 0.15), b = Math.min(wv.duration - 0.05, e.t1 + 0.15);
        const span = Math.min(b - a, 2.4), start = a + Math.max(0, (b - a - span) / 2) * 0; // 長事件只看開頭 2.4 秒
        for (let i = 0; i < N; i++) {
          const t = start + span * i / (N - 1);
          await new Promise((res) => { const h = () => { wv.removeEventListener('seeked', h); res(); }; wv.addEventListener('seeked', h); wv.currentTime = t; });
          const [x0, y0, x1, y1] = boxAt(t);
          const W = wv.videoWidth, H = wv.videoHeight;
          const sw = Math.max(8, (x1 - x0) * W), sh = Math.max(8, (y1 - y0) * H);
          const c = document.createElement('canvas'); c.height = 184; c.width = Math.max(40, Math.min(420, Math.round(184 * sw / sh)));
          c.getContext('2d').drawImage(wv, x0 * W, y0 * H, sw, sh, 0, 0, c.width, c.height);
          c.title = fmt(t);
          canv.push(c);
        }
        thumbCache.set(k, canv);
      }
      if (strip.isConnected) strip.append(...canv);
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally { state.thumbBusy = false; }
}

function summaryText() {
  const { summary } = state.result; const events = allEvents(); const L = [];
  L.push(`啦啦舞影片自查｜${$('event').selectedOptions[0].textContent.replace(/（.*/, '')}｜${$('division').value === 'general' ? '一般組' : '公開組'}`);
  if (summary.music) L.push(`音樂長度 ${summary.music.length} 秒（上限 ${summary.music.limit} 秒）`);
  const bpm = parseFloat($('bpm').value); if (bpm) L.push(`節拍 ${bpm} BPM`);
  L.push('');
  const V = { ok: '沒問題', fix: '違規', miss: '抓錯了' };
  for (const e of events) {
    if (e.level === 'info' && !state.verdicts[keyOf(e)]) continue;
    L.push(`[${e.manual ? LEVEL.manual : LEVEL[e.level]}] ${fmt(e.t0)}–${fmt(e.t1)} ${e.name}${e.detail ? '（' + e.detail + '）' : ''}${state.verdicts[keyOf(e)] ? ' → ' + V[state.verdicts[keyOf(e)]] : ''}`);
    for (const n of e.notes) L.push('  ・' + n);
  }
  L.push('', '僅供教練自查，實際認定以協會規則原文和現場裁判為準。');
  return L.join('\n');
}
$('copy').addEventListener('click', async () => {
  if (!state.result) return;
  const text = summaryText(); const box = $('copybox');
  try { await navigator.clipboard.writeText(text); $('copy').textContent = '已複製'; setTimeout(() => { $('copy').textContent = '複製結果文字'; }, 1600); }
  catch (e) { box.hidden = false; box.value = text; box.focus(); box.select(); }
});

// 事件偵測：純計算，不碰 DOM。輸入是 pose.js 的骨架資料與音訊，輸出是「請教練確認」的時間點。
// 這裡所有判斷都是幾何上的粗略規則，不是裁判認定。

const L = { nose: 0, ls: 11, rs: 12, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };

const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const quantile = (a, q) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};

function poseFeat(p, aspect, cam) {
  // x 乘上畫面長寬比，讓兩個方向的距離可比較；並扣掉鏡頭移動量，讓「地板」盡量固定
  const cx = cam ? cam[0] : 0, cy = cam ? cam[1] : 0;
  const X = (i) => (p[i][0] - cx) * aspect, Y = (i) => p[i][1] - cy;
  const shX = (X(L.ls) + X(L.rs)) / 2, shY = (Y(L.ls) + Y(L.rs)) / 2;
  const hipX = (X(L.lh) + X(L.rh)) / 2, hipY = (Y(L.lh) + Y(L.rh)) / 2;
  const kneeY = (Y(L.lk) + Y(L.rk)) / 2;
  const legL = Math.hypot(X(L.lh) - X(L.lk), Y(L.lh) - Y(L.lk)) + Math.hypot(X(L.lk) - X(L.la), Y(L.lk) - Y(L.la));
  const legR = Math.hypot(X(L.rh) - X(L.rk), Y(L.rh) - Y(L.rk)) + Math.hypot(X(L.rk) - X(L.ra), Y(L.rk) - Y(L.ra));
  // 膝蓋彎曲角度（180 是伸直）與兩腳張開的距離，用來描述跳躍的樣子
  const kneeAngle = (h, k, a) => {
    const v1x = X(h) - X(k), v1y = Y(h) - Y(k), v2x = X(a) - X(k), v2y = Y(a) - Y(k);
    const c = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) + 1e-9);
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  };
  const hasZ = p[L.ls].length > 3;
  // 身體朝向（以「圈」為單位）：用左右肩的左右差與前後差算
  const dz = hasZ ? ((p[L.ls][3] - p[L.rs][3]) + 0.5 * (p[L.lh][3] - p[L.rh][3])) * aspect : 0;
  const dx = (X(L.ls) - X(L.rs)) + 0.5 * (X(L.lh) - X(L.rh));
  return {
    shX, shY, hipX, hipY, kneeY,
    noseY: Y(L.nose),
    torso: Math.hypot(shX - hipX, shY - hipY),
    leg: Math.max(legL, legR),
    shdx: X(L.ls) - X(L.rs),
    theta: hasZ ? Math.atan2(dz, dx) / (2 * Math.PI) : null,
    ankLow: Math.max(Y(L.la), Y(L.ra)),   // 比較低的那隻腳（y 越大越低）
    ankHigh: Math.min(Y(L.la), Y(L.ra)),  // 比較高的那隻腳
    wrLow: Math.max(Y(L.lw), Y(L.rw)),    // 比較低的那隻手
    wrVis: Math.max(p[L.lw][2], p[L.rw][2]),
    pts: { lw: [X(L.lw), Y(L.lw)], rw: [X(L.rw), Y(L.rw)], ls: [X(L.ls), Y(L.ls)], rs: [X(L.rs), Y(L.rs)], lh: [X(L.lh), Y(L.lh)], rh: [X(L.rh), Y(L.rh)] },
    tilt: Math.atan2(Math.abs(shX - hipX), Math.max(1e-6, hipY - shY)) * 180 / Math.PI, // 上身偏離垂直幾度
    kneeL: kneeAngle(L.lh, L.lk, L.la), kneeR: kneeAngle(L.rh, L.rk, L.ra),
    feetApart: Math.hypot(X(L.la) - X(L.ra), Y(L.la) - Y(L.ra)),
    vis: (p[L.ls][2] + p[L.rs][2] + p[L.lh][2] + p[L.rh][2]) / 4,
  };
}

// 把每一格的骨架分配給固定的「人」。兩人交叉換位時可能互換編號，不影響事件本身。
function buildTracks(frames, numPeople, aspect) {
  const n = frames.length;
  const tracks = Array.from({ length: numPeople }, () => new Array(n).fill(null));
  const last = new Array(numPeople).fill(null);
  const lastSeen = new Array(numPeople).fill(-1e9);
  for (let i = 0; i < n; i++) {
    let feats = frames[i].p.map((p) => poseFeat(p, aspect, frames[i].cam)).filter((f) => f.torso > 0.02);
    // 同一個人被抓到兩次時去掉重複
    feats = feats.filter((f, a) => !feats.some((g, b) => b < a && Math.hypot(f.hipX - g.hipX, f.hipY - g.hipY) < 0.5 * Math.max(f.torso, g.torso)));
    const used = new Set();
    const pairs = [];
    feats.forEach((f, fi) => last.forEach((l, ti) => {
      if (l) pairs.push([Math.hypot(f.hipX - l.hipX, f.hipY - l.hipY) + 0.002 * Math.min(60, i - lastSeen[ti]), fi, ti]);
    }));
    pairs.sort((a, b) => a[0] - b[0]);
    const tUsed = new Set();
    for (const [d, fi, ti] of pairs) {
      if (used.has(fi) || tUsed.has(ti)) continue;
      const gap = i - lastSeen[ti];
      if (d > 0.35 + 0.01 * Math.min(gap, 30)) continue;
      used.add(fi); tUsed.add(ti);
      tracks[ti][i] = feats[fi]; last[ti] = feats[fi]; lastSeen[ti] = i;
    }
    feats.forEach((f, fi) => {
      if (used.has(fi)) return;
      // 沒對上的骨架：給還沒用過、或最久沒出現的編號
      let best = -1;
      for (let ti = 0; ti < numPeople; ti++) {
        if (tUsed.has(ti)) continue;
        if (best < 0 || lastSeen[ti] < lastSeen[best]) best = ti;
      }
      if (best >= 0) { tracks[best][i] = f; last[best] = f; lastSeen[best] = i; tUsed.add(best); }
    });
  }
  return tracks;
}

function rollingStat(vals, i, half, fn) {
  const a = [];
  for (let j = Math.max(0, i - half); j <= Math.min(vals.length - 1, i + half); j++) if (vals[j] != null && !Number.isNaN(vals[j])) a.push(vals[j]);
  return fn(a);
}

// 把布林序列變成區段，容許中間缺幾格
function runs(flags, maxGap, times, maxSec) {
  const out = [];
  let s = -1, e = -1;
  for (let i = 0; i < flags.length; i++) {
    // 兩格之間隔太久（影片取樣有洞）就不當成同一段
    if (flags[i] && s >= 0 && times && times[i] - times[e] > maxSec) { out.push([s, e]); s = -1; }
    if (flags[i]) { if (s < 0) s = i; e = i; }
    else if (s >= 0 && i - e > maxGap) { out.push([s, e]); s = -1; }
  }
  if (s >= 0) out.push([s, e]);
  return out;
}

// 每個人的基本序列：身體尺度、地板線、臀部離地高度
function baseSeries(track, fps) {
  const n = track.length;
  const scaleRaw = track.map((g) => (g ? Math.max(g.torso, g.leg * 0.55) : null));
  const ank = track.map((g) => (g ? g.ankLow : null));
  const hip = track.map((g) => (g ? g.hipY : null));
  const S = new Array(n), floor = new Array(n), hipBase = new Array(n), hipH = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    S[i] = rollingStat(scaleRaw, i, Math.round(fps * 1.5), (a) => quantile(a, 0.7));
    floor[i] = rollingStat(ank, i, Math.round(fps * 1.0), (a) => quantile(a, 0.75));
    hipBase[i] = rollingStat(hip, i, Math.round(fps * 1.0), (a) => quantile(a, 0.7));
    const f = track[i];
    if (f && S[i]) hipH[i] = (Math.max(f.ankLow, floor[i]) - f.hipY) / S[i];
  }
  const airQuick = new Array(n).fill(false);
  for (let i = 0; i < n; i++) { const f = track[i]; if (f && S[i]) airQuick[i] = (floor[i] - f.ankLow) / S[i] > 0.42 && (hipBase[i] - f.hipY) / S[i] > 0.25; }
  return { S, floor, hipBase, hipH, airQuick };
}

function analyzeTrack(ti, tracks, series, times, fps) {
  const track = tracks[ti];
  const { S, floor, hipBase, hipH } = series[ti];
  const seriesAir = series.map((x) => x.airQuick);
  const n = track.length;
  const air = new Array(n).fill(false), low = new Array(n).fill(false), inv = new Array(n).fill(false), elevated = new Array(n).fill(false), above = new Array(n).fill(false);
  const liftLevel = new Array(n).fill(0), flipped = new Array(n).fill(false);
  const nearOther = new Array(n).fill(false), contact = new Array(n).fill(false), onLow = new Array(n).fill(false), lean = new Array(n).fill(0), merged = new Array(n).fill(false);
  const reach = Math.round(fps * 2.5);
  for (let i = 0; i < n; i++) {
    const f = track[i]; const s = S[i];
    if (!f || !s) continue;
    const rise = (floor[i] - f.ankLow) / s;        // 比較低的那隻腳離開地板線多少
    const hipRise = (hipBase[i] - f.hipY) / s;
    air[i] = rise > 0.42 && hipRise > 0.25 && f.hipY < f.ankLow - 0.3 * s;
    low[i] = hipH[i] < 0.95;
    // 臀部高過肩膀、兩腳都高過臀部、而且臀部離地有高度：側手翻、倒立這一類
    inv[i] = f.hipY < f.shY - 0.15 * s && f.ankLow < f.hipY + 0.15 * s && hipH[i] > 0.7;
    // 被旁邊站著的人抬高：托舉
    tracks.forEach((o, oi) => {
      if (oi === ti) return;
      const g = o[i]; const gs = series[oi].S[i]; const gh = series[oi].hipH[i];
      if (!g) {
        // 搭檔這一格沒被抓到，但消失前、出現後都在自己旁邊：兩人貼在一起或前後重疊，鏡頭只認得出一個人
        let a = -1, b = -1;
        for (let j = i - 1; j >= Math.max(0, i - reach); j--) if (o[j]) { a = j; break; }
        for (let j = i + 1; j <= Math.min(n - 1, i + reach); j++) if (o[j]) { b = j; break; }
        if (a >= 0 && b >= 0) {
          // 兩人身體大小要差不多（站在同一個深度）。一前一後排隊形時前面的人會明顯比較大，那不是雙人動作
          const nearAt = (j) => { const me = track[j] || f; const os = series[oi].S[j] || s; const ms = series[ti].S[j] || s; const r = ms / os; return r > 0.8 && r < 1.25 && Math.hypot(o[j].hipX - me.hipX, o[j].hipY - me.hipY) < 2.2 * Math.max(ms, os); };
          if (nearAt(a) && nearAt(b)) merged[i] = true;
        }
        return;
      }
      if (!gs || gh == null) return;
      const close = Math.abs(g.hipX - f.hipX) < 1.1 * Math.max(s, gs);
      const similar = s / gs > 0.75 && s / gs < 1.33;
      if (close && similar && gh > 1.1 && f.hipY < g.shY + 0.1 * gs && f.hipY < g.hipY - 0.6 * gs) {
        elevated[i] = true;
        // 被舉的人臀部相對於支撐者的高度：1 胸到肩、2 肩到頭、3 過頭
        liftLevel[i] = f.hipY < g.noseY - 0.25 * gs ? 3 : f.hipY < g.shY - 0.15 * gs ? 2 : 1;
        if (f.hipY < f.shY - 0.1 * s) flipped[i] = true;
      }
      if (close && f.ankLow < g.shY) above[i] = true;
      // 雙人：靠得很近、手碰到對方（或對方的手碰到自己）
      const m = Math.max(s, gs);
      const dHip = Math.hypot(g.hipX - f.hipX, g.hipY - f.hipY);
      if (dHip < 1.6 * m && similar) nearOther[i] = true;
      if (dHip < 2.8 * m && similar) {
        // 手碰到對方的手、肩或臀；離得比較遠時要碰得更確實才算
        const lim = (dHip < 1.5 * m ? 0.45 : 0.3) * m;
        const touch = (A, B) => ['lw', 'rw'].some((w) => ['lw', 'rw', 'ls', 'rs', 'lh', 'rh'].some((k) => Math.hypot(A.pts[w][0] - B.pts[k][0], A.pts[w][1] - B.pts[k][1]) < lim));
        if (touch(f, g) || touch(g, f)) { contact[i] = true; lean[i] = Math.max(f.tilt, g.tilt); }
      }
      // 對方在低位（跪、坐、躺），自己的腳高過對方的臀部：踩或坐在搭檔身上
      if (Math.abs(g.hipX - f.hipX) < 0.5 * m && similar && gh < 0.9 && f.ankLow < g.hipY - 0.25 * gs && hipH[i] != null && hipH[i] > 1.2) onLow[i] = true;
    });
  }

  const ev = [];
  const T = (i) => times[i];
  const minF = (sec) => Math.max(1, Math.round(sec * fps));

  // 托舉
  const liftRuns = runs(elevated, minF(0.3), times, 0.6).filter(([s, e]) => T(e) - T(s) + 1 / fps >= 0.5);
  for (const [s, e] of liftRuns) {
    let overShoulder = 0, lv = [0, 0, 0, 0], fl = 0;
    for (let i = s; i <= e; i++) { if (above[i]) overShoulder++; lv[liftLevel[i]]++; if (flipped[i]) fl++; }
    const level = lv[3] >= 2 ? 3 : lv[2] >= 2 ? 2 : 1;
    ev.push({ type: 'lift', t0: T(s), t1: T(e), overShoulder: overShoulder >= minF(0.3), liftLevel: level, inverted: fl >= 2 });
  }
  const inLift = (i) => liftRuns.some(([s, e]) => i >= s - 3 && i <= e + 3);

  // 跳躍：兩腳離地 0.12–0.9 秒，而且起跳前、落地後腳都回到地板線附近
  for (const [s, e] of runs(air, 1, times, 2.5 / fps)) {
    if (inLift(s) || inLift(e)) continue;
    const dur = T(e) - T(s) + 1 / fps;
    if (dur < 0.12 || dur > 0.9) continue;
    const near = (from, to) => {
      for (let i = from; i <= to; i++) if (i >= 0 && i < n && track[i] && S[i] && (floor[i] - track[i].ankLow) / S[i] < 0.2) return true;
      return false;
    };
    if (!near(s - minF(0.45), s - 1) || !near(e + 1, e + minF(0.45))) continue;
    const before = [];
    for (let i = Math.max(0, s - minF(0.6)); i < s; i++) if (hipH[i] != null) before.push(hipH[i]);
    if (!before.length || median(before) < 1.25) continue; // 起跳前不是站著的，多半是地板動作的雜訊
    let peak = 0, apart = 0, bentBoth = 0, bentOne = 0, cnt = 0, th0 = null, spin = 0, prevTh = null;
    for (let i = s; i <= e; i++) {
      const f = track[i];
      if (!f || !S[i]) continue;
      cnt++;
      peak = Math.max(peak, (floor[i] - f.ankLow) / S[i]);
      apart = Math.max(apart, f.feetApart / S[i]);
      const kMin = Math.min(f.kneeL, f.kneeR), kMax = Math.max(f.kneeL, f.kneeR);
      // 兩膝都彎、而且兩腳沒有張很開：屈腿；只有一膝彎：記一筆
      if (kMin < 115 && kMax < 145 && f.feetApart / S[i] < 1.15) bentBoth++; else if (kMin < 115) bentOne++;
      if (f.theta != null) { if (prevTh != null) { let d = f.theta - prevTh; d -= Math.round(d); spin += d; } prevTh = f.theta; }
    }
    // 跳躍的樣子：只看得出大概的形狀，分不出正式名稱
    let shape = 'straight';
    if (bentBoth >= 1) shape = 'tuck';
    else if (apart >= 1.15 && bentOne >= 1) shape = 'splitBent';
    else if (apart >= 1.15) shape = 'split';
    let assisted = 0, both = 0;
    for (let i = s; i <= e; i++) {
      if (contact[i] || merged[i]) assisted++;
      tracks.forEach((o, oi) => { if (oi !== ti && seriesAir && seriesAir[oi] && seriesAir[oi][i]) both++; });
    }
    ev.push({ type: 'jump', t0: T(s), t1: T(e), height: +peak.toFixed(2), air: +dur.toFixed(2), shape, spin: +Math.abs(spin).toFixed(2), assisted: assisted >= 1 && both === 0 });
  }

  // 翻轉、倒立類
  for (const [s, e] of runs(inv, minF(0.2), times, 0.5)) {
    if (e - s + 1 < 2) continue;
    // 手有沒有撐地：手腕看得清楚才下判斷，看不清楚就說不確定
    let down = 0, up = 0;
    for (let i = s; i <= e; i++) {
      const f = track[i]; if (!f || !S[i]) continue;
      const h = (floor[i] - f.wrLow) / S[i];
      if (h < 0.45) down++; else if (h > 0.9 && f.wrVis >= 0.6) up++;
    }
    let nearCnt = 0;
    for (let i = s; i <= e; i++) if (nearOther[i]) nearCnt++;
    ev.push({ type: 'tumble', t0: T(s), t1: T(e), hands: down >= 1 ? true : up >= 2 ? false : null, nearPartner: nearCnt >= 2 });
  }

  // 轉圈：把身體朝向一格一格接起來，找同一方向連續轉超過約一圈的區段
  {
    let prev = null, prevI = -1, run = null;
    const close = () => {
      if (run) {
        const net = Math.abs(run.net), dur = (run.last - run.start) / fps;
        const upright = run.cnt ? run.up / run.cnt : 0;
        if (net >= 0.8 && dur > 0 && net / dur >= 0.55 && upright >= 0.6) {
          const onKnees = run.lowFrames > (run.last - run.start) * 0.6;
          // 一隻腳明顯抬起（passé 之類）、或連續轉一圈半以上，當成技巧性的轉；其餘算踩地的走位轉
          const oneFoot = run.cnt ? run.one / run.cnt : 0;
          ev.push({ type: 'turn', t0: T(run.start), t1: T(run.last), rotations: Math.round(net * 4) / 4, onKnees, oneFoot: +oneFoot.toFixed(2), kind: onKnees ? 'knee' : (oneFoot >= 0.3 || net >= 1.5) ? 'pirouette' : 'step' });
        }
      }
      run = null;
    };
    for (let i = 0; i < n; i++) {
      const f = track[i];
      if (!f || f.theta == null) continue;
      if (prev == null || (i - prevI) / fps > 0.3) { close(); prev = f.theta; prevI = i; continue; }
      let d = f.theta - (prev - Math.round(prev));
      d -= Math.round(d);                       // 取最短的那個方向
      const th = prev + d;
      const step = d;
      if (!run) run = { start: prevI, last: prevI, net: 0, dir: Math.sign(step) || 1, back: 0, stall: 0, lowFrames: 0, one: 0, up: 0, cnt: 0 };
      if (Math.sign(step) === run.dir || Math.abs(step) < 0.03) {
        run.net += step; if (Math.abs(step) >= 0.03) { run.last = i; run.stall = 0; run.back = 0; } else run.stall += (i - prevI);
        if (hipH[i] != null && hipH[i] < 0.95) run.lowFrames += (i - prevI);
        run.cnt++;
        if ((f.ankLow - f.ankHigh) / S[i] > 0.35) run.one++;
        if ((f.hipY - f.shY) / S[i] > 0.45) run.up++;
        if (run.stall / fps > 0.45) { close(); }
      } else {
        run.back += Math.abs(step);
        if (run.back > 0.18) { close(); run = { start: prevI, last: i, net: step, dir: Math.sign(step), back: 0, stall: 0, lowFrames: 0, one: 0, up: 0, cnt: 0 }; }
      }
      prev = th; prevI = i;
    }
    close();
  }

  // 雙人接觸段落：靠近並且有手的接觸，持續一段時間
  const together = contact.map((c, i) => c || merged[i]);
  for (const [s, e] of runs(together, minF(0.35), times, 0.6)) {
    if (T(e) - T(s) < 0.6) continue;
    let mx = 0, mg = 0, tot = 0;
    const ls = [];
    for (let i = s; i <= e; i++) { if (contact[i]) ls.push(lean[i]); if (merged[i]) mg++; if (together[i]) tot++; }
    // 傾斜角度看持續的值，不看單一格（兩人重疊時骨架常會亂跳）
    mx = ls.length >= 3 ? quantile(ls, 0.7) : 0;
    // 這段裡看得到的那個人在做什麼：腳離地多久、有沒有倒過來、是不是一高一低
    let up = 0, upMax = 0, invN = 0, lowN = 0, highN = 0;
    for (let i = s; i <= e; i++) {
      if (air[i]) { up++; upMax = Math.max(upMax, up); } else if (track[i]) up = 0;
      if (inv[i]) invN++;
      if (track[i] && hipH[i] != null) { if (hipH[i] < 0.8) lowN++; else if (hipH[i] > 1.15) highN++; }
    }
    const span = e - s + 1;
    const sub = invN >= 2 ? 'inverted' : upMax / fps >= 0.45 ? 'offground' : null;
    ev.push({ type: 'partner', sub, offSec: +(upMax / fps).toFixed(1), lowFrac: lowN / span, highFrac: highN / span, t0: T(s), t1: T(e), lean: Math.round(mx), overlap: mg / Math.max(1, tot) > 0.5 });
  }
  for (const [s, e] of runs(onLow, minF(0.3), times, 0.6)) {
    if (T(e) - T(s) < 0.4) continue;
    ev.push({ type: 'onpartner', t0: T(s), t1: T(e) });
  }

  // 下地板：從站姿到低位花了多久
  for (const [s, e] of runs(low, minF(0.3))) {
    if ((e - s + 1) / fps < 0.5) continue;
    let k = s;
    while (k > 0 && s - k < fps * 2 && !(hipH[k] != null && hipH[k] > 1.45)) k--;
    const hadStand = hipH[k] != null && hipH[k] > 1.45;
    const descent = hadStand ? (s - k) / fps : null;
    const hs = [];
    for (let i = s; i <= e; i++) if (hipH[i] != null) hs.push(hipH[i]);
    ev.push({ type: 'floor', t0: T(s), t1: T(e), descent, posture: median(hs) < 0.45 ? 'ground' : 'kneel' });
  }
  return ev;
}

// 兩個人同時做同一件事時合併成一筆
function mergeAcrossPeople(perTrack) {
  const all = [];
  perTrack.forEach((evs, who) => evs.forEach((e) => all.push({ ...e, who: [who] })));
  all.sort((a, b) => a.t0 - b.t0);
  const out = [];
  for (const e of all) {
    const m = out.find((o) => o.type === e.type && !o.who.includes(e.who[0]) && e.t0 <= o.t1 + 0.35 && e.t1 >= o.t0 - 0.35);
    if (m) {
      m.t0 = Math.min(m.t0, e.t0); m.t1 = Math.max(m.t1, e.t1); m.who.push(e.who[0]);
      if (e.rotations) m.rotations = Math.max(m.rotations || 0, e.rotations);
      if (e.kind === 'pirouette') m.kind = 'pirouette';
      if (e.descent != null) m.descent = m.descent == null ? e.descent : Math.min(m.descent, e.descent);
      if (e.overShoulder) m.overShoulder = true;
      if (e.height) m.height = Math.max(m.height || 0, e.height);
      if (e.air) m.air = Math.max(m.air || 0, e.air);
      if (e.spin) m.spin = Math.max(m.spin || 0, e.spin);
      if (e.shape && e.shape !== m.shape) m.shape2 = e.shape;
      if (e.liftLevel) m.liftLevel = Math.max(m.liftLevel || 0, e.liftLevel);
      if (e.inverted) m.inverted = true;
      if (e.hands === false && m.hands !== true) m.hands = false; else if (e.hands === true) m.hands = true;
      if (e.posture === 'ground') m.posture = 'ground';
      if (e.lean) m.lean = Math.max(m.lean || 0, e.lean);
      if (e.assisted) m.assisted = true;
      if (e.overlap === false) m.overlap = false;
      if (e.type === 'partner') { if (e.sub === 'inverted' || (e.sub && !m.sub)) m.sub = e.sub; m.offSec = Math.max(m.offSec || 0, e.offSec || 0); if (m.lowFrac > 0.5 && e.highFrac > 0.5 || m.highFrac > 0.5 && e.lowFrac > 0.5) m.levels = true; }
      if (e.nearPartner) m.nearPartner = true;
    } else out.push({ ...e });
  }
  // 雙人接觸的段落互相重疊時併成一段（太長就不併，免得整首歌變成一筆）
  const fused = [];
  for (const e of out.sort((a, b) => a.t0 - b.t0)) {
    const m = e.type === 'partner' ? fused.find((o) => o.type === 'partner' && e.t0 <= o.t1 + 0.3 && Math.max(o.t1, e.t1) - o.t0 <= 6) : null;
    if (m) {
      m.t1 = Math.max(m.t1, e.t1); m.lean = Math.max(m.lean || 0, e.lean || 0);
      if (e.sub === 'inverted' || (e.sub && !m.sub)) m.sub = e.sub; m.offSec = Math.max(m.offSec || 0, e.offSec || 0); if (e.levels) m.levels = true;
      if (e.overlap === false) m.overlap = false;
      e.who.forEach((w) => { if (!m.who.includes(w)) m.who.push(w); });
    } else fused.push(e);
  }
  return fused;
}

// ---- 音樂：長度與節拍 ----
export function analyzeAudio(samples, sr) {
  const hop = Math.round(sr / 100);
  const nFr = Math.floor(samples.length / hop);
  const env = new Float32Array(nFr);
  for (let i = 0; i < nFr; i++) {
    let s = 0;
    for (let j = i * hop, e = j + hop; j < e; j++) s += samples[j] * samples[j];
    env[i] = Math.sqrt(s / hop);
  }
  // 音樂起訖：比背景明顯大聲、而且持續的區段（用分貝比較）
  const db = new Float32Array(nFr);
  for (let i = 0; i < nFr; i++) db[i] = 20 * Math.log10(env[i] + 1e-6);
  const sortedDb = Float32Array.from(db).sort();
  const noise = sortedDb[Math.floor(nFr * 0.03)] || -90;
  const loud = sortedDb[Math.floor(nFr * 0.7)] || -20;
  const thrDb = noise + Math.max(6, (loud - noise) * 0.4);
  const thr = Math.pow(10, thrDb / 20);
  // 超過門檻的格子，中間安靜不到 2.5 秒的視為同一段音樂；取最長的一段
  const GAP = 250;
  let best = null, runStart = -1, lastOn = -1;
  for (let i = 0; i < nFr; i++) {
    if (env[i] <= thr) continue;
    if (runStart < 0 || i - lastOn > GAP) {
      if (runStart >= 0 && (!best || lastOn - runStart > best[1] - best[0])) best = [runStart, lastOn];
      runStart = i;
    }
    lastOn = i;
  }
  if (runStart >= 0 && (!best || lastOn - runStart > best[1] - best[0])) best = [runStart, lastOn];
  let musicStart = best ? best[0] : 0, musicEnd = best ? best[1] + 1 : nFr;
  // 頭尾如果只是零星的聲音（講話、拍手），往內修到聲音連續的地方
  const dense = (from) => { let c = 0; for (let j = from; j < from + 100 && j < nFr; j++) if (env[j] > thr) c++; return c >= 50; };
  while (musicEnd - musicStart > 300 && !dense(musicEnd - 100)) { musicEnd -= 5; while (musicEnd > musicStart && env[musicEnd - 1] <= thr) musicEnd--; }
  while (musicEnd - musicStart > 300 && !dense(musicStart)) { musicStart += 5; while (musicStart < musicEnd && env[musicStart] <= thr) musicStart++; }

  // 起音強度（對數能量的正向變化）
  const flux = new Float32Array(nFr);
  for (let i = 1; i < nFr; i++) flux[i] = Math.max(0, Math.log(1e-4 + env[i]) - Math.log(1e-4 + env[i - 1]));
  const a = musicStart, b = musicEnd;
  let mean = 0;
  for (let i = a; i < b; i++) mean += flux[i];
  mean /= Math.max(1, b - a);
  let bestBpm = 120, bestScore = -1;
  const scores = [];
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const lag = 6000 / bpm;
    let sc = 0;
    for (let i = a; i + lag * 2 < b; i++) {
      const j = i + lag, j0 = Math.floor(j), fr = j - j0;
      const v1 = flux[j0] * (1 - fr) + flux[j0 + 1] * fr;
      const k = i + lag * 2, k0 = Math.floor(k), fr2 = k - k0;
      const v2 = flux[k0] * (1 - fr2) + flux[k0 + 1] * fr2;
      sc += (flux[i] - mean) * ((v1 - mean) + 0.5 * (v2 - mean));
    }
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.55, 2));
    sc *= prior;
    scores.push([bpm, sc]);
    if (sc > bestScore) { bestScore = sc; bestBpm = bpm; }
  }
  // 第一拍的位置
  const lag = 6000 / bestBpm;
  let bestPh = 0, phScore = -1;
  for (let ph = 0; ph < lag; ph += 1) {
    let sc = 0;
    for (let x = a + ph; x < b; x += lag) sc += flux[Math.round(x)] || 0;
    if (sc > phScore) { phScore = sc; bestPh = ph; }
  }
  return { musicStart: musicStart / 100, musicEnd: musicEnd / 100, bpm: bestBpm, beat0: (a + bestPh) / 100, confidence: bestScore > 0 ? 1 : 0 };
}

// ---- 規則對照 ----
export const RULE_TEXT = {
  gap: '附錄一 A.1／B.1：做完一個技巧到下一個技巧之間要隔四拍。',
  turn: '附錄一 A.2：原地轉最多兩圈，要在 passé、coupé、pencil 或 attitude 位置，轉完雙腳完整停在地面。',
  jump: '附錄一 A.3：預備只能一步或 chassé；不可 switch leap、C jump、空中轉體，騰空時不可仰頭或後仰。',
  tumble: '附錄一 B：側手翻、前後滾翻、倒立可以；軟翻、手翻、空翻、無手側翻不可。臀部過頭的承重技巧不可連接其他技巧。',
  floor: '附錄一 B.4：沒有先用手或腳承重，不可直接落在膝、大腿、背或坐地。',
  lift: '附錄一 C、D：支撐者要一直接觸地面；不可拋、不可 elevator 或伸直托舉。',
  partner: '附錄一 C：雙人或團體的技巧，支撐者要一直接觸地面；被支撐的人沒有接觸地面時，不可做臀部過頭的翻轉；不可拋。',
  o_partner: '各類型安全規則 B（所有組別）：被支撐的人高過肩膀時至少一位支撐者要接觸地面；臀部過頭的翻轉要持續接觸到回到地面；不可越過他人或在他人下方做臀部過頭的翻轉。',
  o_tumble: '各類型安全規則 A（所有組別）：有手撐的騰空翻轉最多連續兩個；無手撐的騰空翻轉限轉體一圈以內、不可連接另一個無手撐騰空技巧；不可越過他人或在他人下方做臀部過頭的翻轉；手上持物時不可做有手撐的騰空翻轉。',
  o_floor: '各類型安全規則 A4（所有組別）：騰空後不可用手和腳以外的部位著地。例外是肩、背或坐姿著地，而且騰空高度不超過臀部。',
  o_lift: '各類型安全規則 B、C（所有組別）：被舉的人高過肩膀時，至少一位支撐者要接觸地面；高過頭部時全程要有支撐者接觸；臀部過頭的翻轉要持續接觸到回到地面。爵士與嘻哈離開或被拋時，身體任何部位不可高過頭部，被拋後要以腳著地。',
  time: '一般規則 B：個人與雙人最長 1 分 30 秒，團體小組與團體最長 2 分鐘；超過 5 秒開始扣分。',
};

const NAME = { jump: '跳躍', turn: '轉圈', tumble: '翻轉／倒立類', floor: '下地板', lift: '托舉', partner: '雙人接觸', onpartner: '雙人：在搭檔身上' };

export function analyze(poseData, audio, opts = {}) {
  const numPeople = opts.numPeople || 2;
  const general = opts.division !== 'open';
  const limit = opts.limitSec || 90;
  const frames = poseData.frames;
  const fps = poseData.fps;
  const aspect = poseData.width / poseData.height;
  const times = frames.map((f) => f.t);
  const tracks = buildTracks(frames, numPeople, aspect);
  const series = tracks.map((tr) => baseSeries(tr, fps));
  const per = tracks.map((tr, i) => analyzeTrack(i, tracks, series, times, fps));
  let events = mergeAcrossPeople(per);

  const bpm = opts.bpm || (audio && audio.bpm) || null;
  const beatLen = bpm ? 60 / bpm : null;

  // 一個托舉期間偵測到的「跳躍」多半是被舉的人，併掉
  const lifts = events.filter((e) => e.type === 'lift');
  events = events.filter((e) => !(e.type === 'jump' && lifts.some((l) => e.t0 >= l.t0 - 0.3 && e.t1 <= l.t1 + 0.3)));

  // 翻轉前後半秒內的「轉圈」、轉圈當中很低的「跳躍」，多半是同一個動作被重複抓到
  const tumbles = events.filter((e) => e.type === 'tumble');
  events = events.filter((e) => !(e.type === 'turn' && tumbles.some((u) => e.t0 <= u.t1 + 0.5 && e.t1 >= u.t0 - 0.5)));
  events = events.filter((e) => !(e.type === 'turn' && lifts.some((l) => e.t0 <= l.t1 + 0.6 && e.t1 >= l.t0 - 0.6)));
  // 托舉當中的「雙人接觸」是同一件事，不重複列
  events = events.filter((e) => !((e.type === 'partner' || e.type === 'onpartner') && lifts.some((l) => e.t0 <= l.t1 + 0.2 && e.t1 >= l.t0 - 0.2 && Math.min(e.t1, l.t1) - Math.max(e.t0, l.t0) > 0.4 * (e.t1 - e.t0))));
  const turns = events.filter((e) => e.type === 'turn');
  events = events.filter((e) => !(e.type === 'jump' && (e.height || 0) < 0.7 && turns.some((u) => e.t0 >= u.t0 - 0.1 && e.t1 <= u.t1 + 0.1)));
  // 只有一格的跳躍訊號太弱，不列
  events = events.filter((e) => !(e.type === 'jump' && e.t1 - e.t0 < 1.5 / fps && e.who.length < 2));
  // 托舉前一刻被抓成跳躍的，是被舉的人離地：併進托舉
  for (const l of events.filter((e) => e.type === 'lift')) {
    for (const j of events.filter((e) => e.type === 'jump' && e.t1 >= l.t0 - 0.7 && e.t0 <= l.t0)) { l.t0 = Math.min(l.t0, j.t0); j.drop = true; }
  }
  events = events.filter((e) => !e.drop).sort((a, b) => a.t0 - b.t0);

  const isSkill = (e) => e.type === 'jump' || e.type === 'tumble' || (e.type === 'turn' && e.kind === 'pirouette');
  const skills = events.filter(isSkill);
  events.forEach((e, idx) => {
    e.id = idx + 1;
    e.name = NAME[e.type];
    e.notes = [];
    e.level = 'check';
    if (e.type === 'turn') {
      const rot = `約 ${String(+e.rotations.toFixed(2)).replace(/\.?0+$/, '')} 圈`;
      e.rule = general ? 'turn' : null;
      if (e.kind === 'pirouette') {
        e.name = '單腳轉圈';
        e.detail = rot;
        if (!general) { e.level = 'info'; e.rule = null; e.notes.push('公開組的主要規則沒有限制轉圈的圈數和種類，列出來只是讓你知道位置。'); } else
        if (general && e.rotations > 2.25) { e.level = 'flag'; e.notes.push('看起來超過兩圈（含起轉的預備在內，請自己數一次）。'); }
        else e.notes.push('確認沒有超過兩圈、轉完雙腳有踩穩。圈數可能含起轉的預備半圈。');
      } else if (e.kind === 'knee') {
        e.name = '低位轉'; e.detail = rot; e.level = 'info';
        e.notes.push('在地板或跪姿的轉，不算原地轉圈技巧。');
      } else {
        e.name = '踩地轉'; e.detail = rot; e.level = 'info';
        e.notes.push('兩腳輪流踩地的轉身，看起來不是技巧性的轉。如果其實是 pirouette，請當成技巧看。');
      }
    } else if (e.type === 'jump') {
      const SHAPE = { tuck: '屈腿跳（兩膝彎曲）', split: '分腿或跨跳（兩腿張開、腿伸直）', splitBent: '跨跳，有一腿彎曲', straight: '直體小跳' };
      e.name = '跳躍：' + (e.shape2 ? '兩人形狀不同' : SHAPE[e.shape].replace(/（.*/, ''));
      e.detail = `看起來像${e.shape2 ? SHAPE[e.shape] + '／' + SHAPE[e.shape2] : SHAPE[e.shape]}，滯空約 ${e.air} 秒`;
      if (e.assisted) { e.name = '雙人：扶助跳躍'; e.rule = general ? 'partner' : 'o_partner'; e.notes.unshift('跳的時候跟搭檔有接觸，看起來是搭檔扶或帶的跳。確認不是被拋出去，落地是自己的腳先著地。'); }
      if (e.spin >= 0.35) { e.notes.push(`空中身體朝向轉了約 ${Math.round(e.spin * 360)} 度，可能有空中轉體。`); if (general) e.level = 'flag'; }
      if (general) { e.rule = 'jump'; e.notes.push('確認不是 switch leap 或 C jump，空中沒有轉體、沒有仰頭。'); }
      else { e.rule = null; e.level = 'info'; e.notes.push('公開組的主要規則沒有限制跳躍的種類，列出來只是讓你知道位置。'); }
    } else if (e.type === 'tumble') {
      e.name = e.hands === false ? '翻轉：看起來沒有手撐' : e.hands === true ? '翻轉／倒立：有手撐' : '翻轉／倒立類';
      e.detail = e.hands === false ? '臀部高過頭、兩腳離地，手沒有碰地' : e.hands === true ? '臀部高過頭，手有撐地' : '臀部高過頭、兩腳離地；手有沒有撐地看不清楚';
      if (e.nearPartner && numPeople > 1) e.notes.push(general ? '翻轉時離搭檔很近。確認沒有越過搭檔或靠搭檔支撐著翻。' : '翻轉時離搭檔很近。不可越過他人或在他人下方做臀部過頭的翻轉。');
      if (e.hands === false) { e.notes.push(general ? '看起來是沒有用手撐的翻轉。一般組不允許無手側翻、空翻這類動作，請優先確認。' : '看起來是沒有用手撐的騰空翻轉，確認轉體在一圈以內、沒有連接另一個無手翻轉。'); if (general) e.level = 'flag'; }
      e.rule = general ? 'tumble' : 'o_tumble';
      e.notes.push(general ? '確認是允許的動作（側手翻、滾翻、倒立），而且前後沒有緊接其他技巧。' : '確認連續翻轉沒有超過兩個；無手的騰空翻轉沒有連接、沒有越過另一位舞者。');
    } else if (e.type === 'floor') {
      e.rule = general ? 'floor' : 'o_floor';
      if (e.descent != null && e.descent < 0.34) { e.detail = `從站姿到低位約 ${e.descent.toFixed(1)} 秒`; e.notes.push('下去得很快，確認有先用腳或手承重，不是直接跪或坐下去。'); }
      else { e.detail = e.descent != null ? `從站姿到低位約 ${e.descent.toFixed(1)} 秒` : '低位動作'; e.level = 'info'; e.notes.push('下地板速度看起來有控制。'); }
      e.name = e.posture === 'ground' ? '下地板：坐或躺' : '下地板：跪或蹲';
    } else if (e.type === 'partner') {
      e.rule = general ? 'partner' : 'o_partner';
      const sec = (e.t1 - e.t0).toFixed(1);
      if (e.sub === 'inverted') { e.name = '雙人：搭檔扶著的倒立或翻轉'; e.detail = `兩人有接觸約 ${sec} 秒，其中一人臀部高過頭`; e.notes.push(general ? '接觸搭檔的時候有人倒過來。確認倒過來的人手或腳有撐在地上；被支撐的人沒有接觸地面時不可做臀部過頭的翻轉。' : '接觸搭檔的時候有人倒過來。臀部過頭的翻轉要持續接觸到回到地面，不可越過他人或在他人下方做。'); }
      else if (e.sub === 'offground') { e.name = '雙人：被搭檔帶離地面'; e.detail = `兩人有接觸約 ${sec} 秒，其中一人雙腳離地約 ${e.offSec} 秒`; e.notes.push(general ? '離地的時間比自己跳起來久，看起來是被搭檔抱、托或帶起來。確認支撐的人腳一直在地上、高度沒有過頭、放下來不是用拋的。' : '離地的時間比自己跳起來久，看起來是被搭檔抱、托或帶起來。高過肩膀時支撐者要接觸地面。'); }
      else if (e.lean < 35 && e.levels && !e.overlap) { e.name = '雙人：一高一低的接觸'; e.detail = `兩人有接觸約 ${sec} 秒，一人站著、一人在低位`; e.level = 'info'; e.notes.push('一人站、一人跪或坐，手有接觸，像是拉起來、扶下去或高低造型。'); }
      else if (e.lean >= 35) { e.name = '雙人：互相依靠或拉撐'; e.detail = `兩人有接觸約 ${sec} 秒，上身最多傾斜約 ${e.lean} 度`; e.notes.push('看起來有把重心交給對方（下腰、後仰、拉手平衡這類）。確認支撐的人腳有踩穩，被支撐的人沒有離地翻轉。'); }
      else if (e.overlap) { e.name = '雙人：貼身或重疊的動作'; e.detail = `兩人貼在一起約 ${sec} 秒`; e.notes.push(general ? '兩人貼得很近或前後重疊，工具分不出誰在做什麼，雙人技巧常常就在這種時候。請自己播這段確認：支撐的人腳一直在地上、被支撐的人沒有離地翻轉、沒有拋。' : '兩人貼得很近或前後重疊，工具分不出誰在做什麼，雙人技巧常常就在這種時候。請自己播這段確認有沒有高過肩膀的支撐或臀部過頭的翻轉。'); }
      else { e.name = '雙人：接觸動作'; e.detail = `兩人有接觸約 ${sec} 秒`; e.level = 'info'; e.notes.push('兩人靠近並有手的接觸，看起來沒有明顯承重。'); }
    } else if (e.type === 'onpartner') {
      e.rule = general ? 'partner' : 'o_partner';
      e.detail = `持續約 ${(e.t1 - e.t0).toFixed(1)} 秒`;
      e.notes.push('一人在低位（跪、坐或躺），另一人的腳高過她的臀部，可能是踩、坐或撐在搭檔身上。確認低位的人有穩定接觸地面。');
    } else if (e.type === 'lift') {
      e.rule = general ? 'lift' : 'o_lift';
      const LV = { 1: '胸到肩的高度', 2: '肩到頭的高度', 3: '高過支撐者的頭' };
      e.name = '托舉：' + LV[e.liftLevel || 1];
      e.detail = `被舉的人臀部在支撐者${LV[e.liftLevel || 1]}，持續約 ${(e.t1 - e.t0).toFixed(1)} 秒`;
      if (e.inverted) { e.notes.push('被舉的人上半身低於臀部，可能有倒置或翻轉。' + (general ? '一般組在離地狀態下不可做臀部過頭的翻轉。' : '臀部過頭的翻轉要全程有支撐者接觸。')); if (general) e.level = 'flag'; }
      if ((e.liftLevel || 1) === 3) e.notes.push(general ? '高度已經過頭，請確認不是 elevator 或伸直托舉。' : '高過頭部時，全程要有支撐者接觸。');
      e.notes.push(general ? '確認支撐的人腳一直在地上、放下來不是用拋的。' : '確認支撐的人有接觸地面；放下或拋出時，被舉的人身體沒有高過頭部，而且是腳先著地。');
      if (e.overShoulder) { e.notes.push('被舉的人腳的位置高過支撐者肩膀，請確認不是伸直托舉。'); if (general) e.level = 'flag'; }
    }
  });

  // 技巧之間的間隔
  if (general) {
    for (let i = 1; i < skills.length; i++) {
      const a = skills[i - 1], b = skills[i];
      const gap = b.t0 - a.t1;
      if (gap < 0) continue;
      b.gapSec = +gap.toFixed(2);
      if (beatLen) {
        b.gapBeats = +(gap / beatLen).toFixed(1);
        if (b.gapBeats < 3.5) {
          b.level = 'flag';
          b.notes.unshift(`距離前一個技巧（${a.name} ${fmt(a.t0)}）只有約 ${b.gapBeats} 拍，少於四拍。`);
          b.gapRule = true;
        }
      }
    }
  }

  const detected = tracks.map((tr) => tr.filter(Boolean).length / Math.max(1, tr.length));
  const summary = { coverage: detected, fps, frames: frames.length };
  if (audio) {
    const len = audio.musicEnd - audio.musicStart;
    summary.music = { start: audio.musicStart, end: audio.musicEnd, length: +len.toFixed(1), limit, over: +(len - limit).toFixed(1) };
    summary.bpm = bpm;
  }
  return { events, summary };
}

export function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

// 姿勢擷取：在瀏覽器內逐格讀影片、跑 MediaPipe Pose，影片不會離開這台裝置。
import { FilesetResolver, PoseLandmarker } from '../mp/vision_bundle.mjs';

let landmarkerPromise = null;
let landmarkerPoses = 0;
let preferDelegate = 'GPU';
let usedDelegate = '';
export const delegateInUse = () => usedDelegate;
export function setDelegate(d) { if (d !== preferDelegate) { preferDelegate = d; landmarkerPromise = null; } }

export async function getLandmarker(numPoses) {
  if (landmarkerPromise && landmarkerPoses === numPoses) return landmarkerPromise;
  landmarkerPoses = numPoses;
  landmarkerPromise = (async () => {
    const base = new URL('../mp', import.meta.url).href;
    const fileset = await FilesetResolver.forVisionTasks(base);
    // 模型以 base64 放在 JSON 裡（跟頁面放在一起，不連外）
    const pack = await (await fetch(base + '/pose_full.json')).json();
    const bin = atob(pack.data);
    const model = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) model[i] = bin.charCodeAt(i);
    const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate },
      runningMode: 'IMAGE',
      numPoses,
      minPoseDetectionConfidence: 0.3,
      minPosePresenceConfidence: 0.3,
      minTrackingConfidence: 0.3,
    });
    // 先試顯示卡（快很多），不行再退回 CPU
    if (preferDelegate !== 'CPU') {
      try { const g = await make('GPU'); usedDelegate = 'GPU'; return g; } catch (e) { /* 退回 CPU */ }
    }
    usedDelegate = 'CPU';
    return make('CPU');
  })();
  return landmarkerPromise;
}

// 跳到指定時間，並等到那一格真的畫出來。
// 有些瀏覽器（Safari）會先通知「跳好了」，畫面卻還停在上一格，這時截到的圖會對不上時間。
let frameCbState = 'unknown'; // unknown | works | useless
let frameCbMisses = 0;
export function seekTo(video, t) {
  return new Promise((resolve) => {
    let settled = false, seeked = false, gotFrame = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    const useCb = frameCbState !== 'useless' && typeof video.requestVideoFrameCallback === 'function';
    if (useCb) video.requestVideoFrameCallback(() => { gotFrame = true; frameCbState = 'works'; frameCbMisses = 0; if (seeked) finish(); });
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      seeked = true;
      if (!useCb || gotFrame) return finish();
      setTimeout(() => {
        if (!gotFrame && frameCbState !== 'works' && ++frameCbMisses >= 4) frameCbState = 'useless';
        finish();
      }, frameCbState === 'works' ? 300 : 120);
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = t;
  });
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 回傳 { fps, width, height, duration, frames:[{t, p:[[ [x,y,vis] x33 ], ...]}] }
// 座標是整個畫面的 0..1（可能略超出，代表模型推估在畫面外）。
export async function extractPoses(video, opts = {}) {
  const fps = opts.fps || 12;
  const numPoses = opts.numPoses || 2;
  const t0 = opts.t0 || 0;
  const t1 = Math.min(opts.t1 || Infinity, video.duration);
  const onProgress = opts.onProgress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  let lm = await getLandmarker(numPoses);

  const W = video.videoWidth, H = video.videoHeight;
  const work = document.createElement('canvas');
  const g = work.getContext('2d', { willReadFrequently: false });
  const frames = [];
  let roi = null;       // {x,y,w,h} 以像素計；null 表示整個畫面
  let misses = 0;

  // 估計鏡頭移動：把整張畫面縮小成灰階，找跟上一格最吻合的位移
  const GW = 160, GH = 90, SR = 10;
  const small = document.createElement('canvas'); small.width = GW; small.height = GH;
  const sg = small.getContext('2d', { willReadFrequently: true });
  let prevGray = null; let camX = 0, camY = 0;
  const grayOf = () => {
    sg.drawImage(video, 0, 0, GW, GH);
    const d = sg.getImageData(0, 0, GW, GH).data; const o = new Uint8Array(GW * GH);
    for (let i = 0, j = 0; j < o.length; i += 4, j++) o[j] = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
    return o;
  };
  const shiftOf = (a, b) => {
    let best = Infinity, bx = 0, by = 0;
    for (let dy = -SR; dy <= SR; dy++) for (let dx = -SR; dx <= SR; dx++) {
      let sad = 0;
      for (let y = SR; y < GH - SR; y += 2) {
        const ra = y * GW, rb = (y + dy) * GW + dx;
        for (let x = SR; x < GW - SR; x += 2) sad += Math.abs(a[ra + x] - b[rb + x]);
      }
      sad += (Math.abs(dx) + Math.abs(dy)) * 40; // 稍微偏好不動
      if (sad < best) { best = sad; bx = dx; by = dy; }
    }
    return [bx / GW, by / GH];
  };
  const runDetect = (r, zoom) => {
    const scale = Math.min(1, 720 / Math.max(r.w, r.h)) * (zoom ? Math.max(1, Math.min(2, 480 / Math.max(r.w, r.h))) : 1);
    work.width = Math.max(64, Math.round(r.w * scale));
    work.height = Math.max(64, Math.round(r.h * scale));
    g.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, work.width, work.height);
    const res = lm.detect(work);
    return res.landmarks.map((pts) => pts.map((k) => [
      +((r.x + k.x * r.w) / W).toFixed(4),
      +((r.y + k.y * r.h) / H).toFixed(4),
      +(k.visibility ?? 0).toFixed(2),
      +((k.z ?? 0) * r.w / W).toFixed(4),
    ]));
  };

  // 顯示卡如果其實是軟體模擬（比 CPU 還慢），先量一下，太慢就換回 CPU
  if (delegateInUse() === 'GPU') {
    await seekTo(video, t0 + (Math.min(t1, video.duration) - t0) * 0.5);
    runDetect({ x: 0, y: 0, w: W, h: H }, false);            // 第一次含初始化，不算
    const s0 = performance.now();
    runDetect({ x: 0, y: 0, w: W, h: H }, false); runDetect({ x: 0, y: 0, w: W, h: H }, false);
    if ((performance.now() - s0) / 2 > 140) { setDelegate('CPU'); lm = await getLandmarker(numPoses); }
  }

  // 處理目前顯示在 video 上的那一格
  const processFrame = (t, fill) => {
    // fill：事後補格，時間不是照順序的，鏡頭位移留到最後用前後格內插
    if (!fill) {
      const gray = grayOf();
      if (prevGray) { const [dx, dy] = shiftOf(prevGray, gray); camX += dx; camY += dy; }
      prevGray = gray;
    }

    const full = { x: 0, y: 0, w: W, h: H };
    const useRoi = roi && roi.w < W * 0.72 && !(misses >= 2 && misses % 2 === 0);
    let poses = runDetect(useRoi ? roi : full, useRoi);
    if (useRoi && poses.length < numPoses) {
      // 放大框裡沒找齊：同一格再看一次整個畫面，取找到比較多人的那次
      const alt = runDetect(full, false);
      if (alt.length > poses.length) poses = alt;
    }
    frames.push({ t: +t.toFixed(3), cam: fill ? null : [+camX.toFixed(4), +camY.toFixed(4)], p: poses });

    if (poses.length) {
      misses = 0;
      let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
      for (const p of poses) for (const k of p) {
        x0 = Math.min(x0, k[0]); y0 = Math.min(y0, k[1]); x1 = Math.max(x1, k[0]); y1 = Math.max(y1, k[1]);
      }
      const cx = (x0 + x1) / 2 * W, cy = (y0 + y1) / 2 * H;
      const bw = (x1 - x0) * W, bh = (y1 - y0) * H;
      // 留邊：跳躍、手舉高、另一位舞者都要還在框裡
      let w = Math.max(bw * 1.9, bh * 1.5, W * 0.3);
      let h = Math.max(bh * 1.7, H * 0.45);
      w = Math.min(w, W); h = Math.min(h, H);
      const nx = clamp(cx - w / 2, 0, W - w), ny = clamp(cy - h / 2, 0, H - h);
      if (!roi) roi = { x: nx, y: ny, w, h };
      else {
        const a = 0.5;
        roi = { x: roi.x + (nx - roi.x) * a, y: roi.y + (ny - roi.y) * a, w: roi.w + (w - roi.w) * a, h: roi.h + (h - roi.h) * a };
        roi.x = clamp(roi.x, 0, W - roi.w); roi.y = clamp(roi.y, 0, H - roi.h);
      }
      if (poses.length < numPoses && roi) {
        // 少找到人時把框放大，下一格比較容易找回來
        const gw = Math.min(W, roi.w * 1.25), gh = Math.min(H, roi.h * 1.15);
        roi = { x: clamp(roi.x - (gw - roi.w) / 2, 0, W - gw), y: clamp(roi.y - (gh - roi.h) / 2, 0, H - gh), w: gw, h: gh };
      }
    } else {
      misses++;
      if (misses >= 8) roi = null;
    }
  };

  const span = Math.max(1e-3, t1 - t0);
  let nextT = t0;
  let stalled = false;

  // 快的做法：讓影片照順序往前播，每到一個取樣時間就暫停、分析、再繼續。
  // 逐格跳轉（seek）每次都要從關鍵影格重新解碼，會慢好幾倍。
  // 預設用逐格跳轉：時間點最準。順序播放比較快，但有些瀏覽器的時間會對不上，只在明確要求時才用
  if (opts.playback === true && 'requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    await seekTo(video, t0);
    const prevRate = video.playbackRate, prevMuted = video.muted;
    video.muted = true; video.playbackRate = opts.rate || 3;
    await new Promise((resolve) => {
      let done = false, lastFrameAt = performance.now(), count = 0, lastT = null, big = 0, win = 0;
      const finish = () => {
        if (done) return; done = true;
        clearInterval(watch); video.removeEventListener('ended', finish); video.pause(); resolve();
      };
      const onFrame = (now, meta) => {
        if (done) return;
        lastFrameAt = performance.now();
        const t = meta.mediaTime;
        if (shouldStop() || t > t1) return finish();
        if (t + 1e-3 >= nextT) {
          video.pause();
          // 這台裝置如果常常一次跳過好幾格，就把播放速度降下來
          if (lastT != null && t - lastT > 1.6 / fps) big++;
          lastT = t;
          if (++win >= 12) { if (big >= 4 && video.playbackRate > 1) video.playbackRate = Math.max(1, video.playbackRate / 1.7); big = 0; win = 0; }
          processFrame(t);
          nextT = Math.max(nextT + 1 / fps, t + 0.5 / fps);
          if (++count % 6 === 0) onProgress(Math.min(1, (t - t0) / span), t);
          video.requestVideoFrameCallback(onFrame);
          video.play().catch(() => { stalled = true; finish(); });
        } else video.requestVideoFrameCallback(onFrame);
      };
      // 分頁在背景、或瀏覽器不肯播時不會有畫面回呼：改用逐格跳轉接手
      const watch = setInterval(() => {
        if (video.ended) return finish();
        if (performance.now() - lastFrameAt > 4000) { stalled = true; finish(); }
      }, 500);
      video.addEventListener('ended', finish);
      video.requestVideoFrameCallback(onFrame);
      video.play().catch(() => { stalled = true; finish(); });
    });
    video.playbackRate = prevRate; video.muted = prevMuted;
  } else stalled = true;

  if (stalled && !shouldStop()) {
    for (let i = 0; nextT <= t1; i++) {
      if (shouldStop()) break;
      await seekTo(video, nextT);
      processFrame(nextT);
      if (i % 6 === 0) { onProgress(Math.min(1, (nextT - t0) / span), nextT); await new Promise((r2) => setTimeout(r2, 0)); }
      nextT += 1 / fps;
    }
  }
  onProgress(1, t1);
  // 順序播放時瀏覽器偶爾會一次跳過好幾格（Safari 比較常見）：把空隙用逐格跳轉補起來
  if (!shouldStop() && frames.length > 1) {
    frames.sort((a, b) => a.t - b.t);
    const holes = [];
    for (let i = 1; i < frames.length; i++) {
      const gap = frames[i].t - frames[i - 1].t;
      if (gap > 1.8 / fps) { const k = Math.round(gap * fps) - 1; for (let j = 1; j <= k; j++) holes.push(frames[i - 1].t + gap * j / (k + 1)); }
    }
    if (frames[0].t - t0 > 1.8 / fps) for (let t = t0; t < frames[0].t - 0.5 / fps; t += 1 / fps) holes.push(t);
    roi = null; misses = 0;
    for (let i = 0; i < holes.length && !shouldStop(); i++) {
      await seekTo(video, holes[i]);
      processFrame(holes[i], true);
      if (i % 4 === 0) { onProgress(i / holes.length, holes[i], `補上被跳過的畫面 ${i}/${holes.length}`); await new Promise((r2) => setTimeout(r2, 0)); }
    }
    frames.sort((a, b) => a.t - b.t);
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].cam) continue;
      let a = i - 1, b = i + 1;
      while (a >= 0 && !frames[a].cam) a--;
      while (b < frames.length && !frames[b].cam) b++;
      const A = a >= 0 ? frames[a] : null, B = b < frames.length ? frames[b] : null;
      if (A && B) { const w = (frames[i].t - A.t) / Math.max(1e-6, B.t - A.t); frames[i].cam = [+(A.cam[0] + (B.cam[0] - A.cam[0]) * w).toFixed(4), +(A.cam[1] + (B.cam[1] - A.cam[1]) * w).toFixed(4)]; }
      else frames[i].cam = (A || B || { cam: [0, 0] }).cam.slice();
    }
  }
  // 取樣時間以影片實際影格為準，回報實際的平均取樣率
  const realFps = frames.length > 1 ? (frames.length - 1) / (frames[frames.length - 1].t - frames[0].t) : fps;
  return { fps: +realFps.toFixed(3), width: W, height: H, duration: video.duration, frames };
}

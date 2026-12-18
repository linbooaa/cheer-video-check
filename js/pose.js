// 姿勢擷取：在瀏覽器內逐格讀影片、跑 MediaPipe Pose，影片不會離開這台裝置。
import { FilesetResolver, PoseLandmarker } from '../mp/vision_bundle.mjs';

let landmarkerPromise = null;
let landmarkerPoses = 0;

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
    return PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numPoses,
      minPoseDetectionConfidence: 0.3,
      minPosePresenceConfidence: 0.3,
      minTrackingConfidence: 0.3,
    });
  })();
  return landmarkerPromise;
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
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
  const lm = await getLandmarker(numPoses);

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

  const total = Math.max(1, Math.floor((t1 - t0) * fps));
  for (let i = 0; i <= total; i++) {
    if (shouldStop()) break;
    const t = t0 + i / fps;
    if (t > t1) break;
    await seekTo(video, t);

    const gray = grayOf();
    if (prevGray) { const [dx, dy] = shiftOf(prevGray, gray); camX += dx; camY += dy; }
    prevGray = gray;

    const full = { x: 0, y: 0, w: W, h: H };
    const useRoi = roi && roi.w < W * 0.72 && !(misses >= 2 && misses % 2 === 0);
    let poses = runDetect(useRoi ? roi : full, useRoi);
    if (useRoi && poses.length < numPoses) {
      // 放大框裡沒找齊：同一格再看一次整個畫面，取找到比較多人的那次
      const alt = runDetect(full, false);
      if (alt.length > poses.length) poses = alt;
    }
    frames.push({ t: +t.toFixed(3), cam: [+camX.toFixed(4), +camY.toFixed(4)], p: poses });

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
    if (i % 6 === 0) { onProgress(i / total, t); await new Promise((r2) => setTimeout(r2, 0)); }
  }
  onProgress(1, t1);
  return { fps, width: W, height: H, duration: video.duration, frames };
}

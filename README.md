# 啦啦舞影片自查（試用版）

給舞蹈啦啦隊教練賽前自查用的小工具。上傳練習影片後，在瀏覽器裡分析，標出跳躍、轉圈、翻轉、下地板、托舉的時間點，算音樂長度和技巧之間隔幾拍，讓教練一段一段播放確認。

影片只在使用者自己的裝置上分析，不會上傳。

製作：林寶兒

## 目前能做的

- 音樂長度、節拍（BPM）
- 跳躍、單腳轉圈、踩地轉、翻轉／倒立類、下地板、托舉的時間點
- 技巧之間隔幾拍（一般組附錄一的四拍規定）
- 每一筆附逐格截圖，可播放該段、慢動作，並標記「沒問題／要改／抓錯了」

只支援個人組和雙人組。

## 限制

- 會漏抓，也會誤抓。清單是「請教練看一下」，不是判定。
- 分不出動作名稱（例如 C jump 和 stag jump），也看不出服裝、仰頭等細節。
- 遠景、動作快、兩人重疊時準確度會下降。
- 規則依中華民國台灣競技啦啦隊協會 2026 全國啦啦隊錦標賽舞蹈啦啦隊安全規則與附錄一整理，僅供自查。實際認定以協會原文和現場裁判為準。

## 怎麼跑

純靜態網頁，不需要後端。

```bash
python3 -m http.server 8000
# 打開 http://localhost:8000
```

也可以直接用 GitHub Pages：Settings → Pages → Source 選 main 分支的根目錄。

## 檔案

- `index.html`：頁面
- `js/app.js`：頁面邏輯
- `js/pose.js`：逐格讀影片、跑姿勢辨識、估計鏡頭移動
- `js/detect.js`：從骨架和音訊算出事件與規則對照（純計算，可在 Node 測試）
- `mp/`：MediaPipe Tasks Vision 的執行檔與姿勢模型

## 第三方元件

- [MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 0.10.14，Apache-2.0
- 姿勢模型取自 mediapipe 0.10.15 PyPI 套件內的 `pose_detection.tflite` 與 `pose_landmark_full.tflite`（Apache-2.0），補上輸入正規化的 metadata 後以 base64 存成 `mp/pose_full.json`

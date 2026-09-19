# Moss API 契約

核實日期：2026-09-19。官方來源：

- [單人語音生成](https://platform.mosi.cn/docs/reference/speech/)
- [帳戶音色列表](https://platform.mosi.cn/docs/reference/voices-list/)
- [串流語音生成](https://platform.mosi.cn/docs/reference/streaming-speech/)
- [錯誤碼](https://platform.mosi.cn/docs/errors-and-limits/error-codes/)

本套件使用 `https://api.mosi.cn`，Bearer 認證。同步 `POST /v1/audio/speech` 的欄位為 `model`、`input`、`voice_id`、`response_format: wav`、`delivery_method: audio`。模型選擇為 `moss-tts-1.5-flash` 或 `moss-tts-1.0-pro`。

非串流欄位表沒有 speed / language；CLI 對 speed 只接受 1，不將語言設定送往合成 API。Flash 的串流介面另有語速與語言欄位，本版採同步 WAV。Word timestamps 不在此語音生成契約內。

`GET /v1/audio/voices` 回傳帳戶可用音色。CLI 支援 `limit`（1–150，預設 20）與 `after`；有下一頁時使用回傳的 `next_cursor` 再查詢。不自動選擇列表中的第一個音色。

HTTP 401/403 表示認證或權限問題、402 表示帳務問題、429 表示限流；5xx 表示服務問題。CLI 顯示狀態與固定診斷，避免輸出伺服器可能回顯的秘密。請求有 120 秒上限、64 MiB 回應上限，且禁止 HTTP redirect 與自動重試。連線失敗不能證明任務尚未建立或計費。

WAV 驗證包含 RIFF 長度、chunk 邊界、PCM/float 格式、block alignment 與資料長度。時長依樣本資料計算。metadata 不包含完整旁白稿或 API key。

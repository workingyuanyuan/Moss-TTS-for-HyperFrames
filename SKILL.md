---
name: moss-tts
description: 使用 Moss 雲端 TTS 產生旁白 WAV 與 metadata，並可接入 HyperFrames。僅在使用者明確指定 Moss 或 $moss-tts 時使用。
---

# Moss-TTS

使用者明確選擇 Moss 時，才以 `--provider moss` 執行本套件。確認旁白文字、使用者帳戶可用的 voice ID、輸出位置，以及是否需要字幕時間戳。API key 從程序環境 `MOSS_API_KEY` 取得；不要將它放進指令參數、對話、文件或版本控制。

套件需要 Node.js 22+。所有腳本相對本技能目錄定位，可在任意專案使用，不需要特定 agent runtime。

## 產生獨立音檔

```sh
node <skill>/scripts/moss-tts.mjs voices --provider moss --limit 20
node <skill>/scripts/moss-tts.mjs synth --provider moss --text-file narration.txt --voice <account-voice-id> --out assets/voice/narration.wav
```

`voices` 顯示帳戶音色與分頁游標；使用者選定音色後以 `--voice` 或 `MOSS_VOICE_ID` 提供。CLI 預設 `moss-tts-1.5-flash`，可用 `--model moss-tts-1.0-pro`。輸出 WAV 與 `<wav>.json`；通用模式明確標記 `alignment: none`、`words: []`。

同步 WAV 模式僅接受 `speed=1`。語言由文字與音色決定；字幕轉寫語言是獨立設定。不要將非預設語速需求改成預設後繼續呼叫。

檔案衝突會在付費請求前報錯。需要重新產生並取代音檔時明確使用 `--force`。既有音檔不作跨 provider 快取。請求不自動重送；遇到逾時或連線中斷，先檢查帳戶任務與費用，再決定是否手動重試。

## HyperFrames

閱讀 [HyperFrames 接入與契約](references/hyperframes.md)，用 launcher 為單次工作流程設定 `HF_MEDIA_ENGINE`。每個 generate / fetch-sfx 步驟分別透過 launcher 執行。

需要字幕時保留預設 `--alignment hyperframes`，先提供已安裝的 HyperFrames CLI。取得的時間戳來自實際 WAV 轉寫；沒有有效結果時必須解決轉寫問題。只有明確不需要字幕的工作流程才使用 `--alignment none`。

## 維護與查核

- [README](README.md)：安裝、設定、命令與測試。
- [API 契約](references/api.md)：官方來源、模型、錯誤處理與同步介面限制。
- 交付時說明輸出路徑、所用音色及是否已有實際字幕對齊。離線 mock 測試只能驗證軟體契約；實際發音品質需以帳戶音色生成後聆聽確認。

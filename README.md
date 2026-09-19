# Moss-TTS

以 Node.js 22+ 呼叫 Moss 雲端語音 API 的可攜 CLI 與技能套件。使用者明確選擇 Moss 才啟用。

通用 CLI 使用環境中的 `MOSS_API_KEY`，產生獨立 WAV 與相對路徑 metadata；HyperFrames bridge 透過 `HF_MEDIA_ENGINE` 接入。程式沒有第三方 npm 相依套件。

## 快速使用

由目前 shell 或秘密管理器設定 `MOSS_API_KEY`，不要把金鑰寫進 repo。可選擇設定 `MOSS_VOICE_ID`，或每次以 `--voice` 提供帳戶音色 ID。

```powershell
node scripts/moss-tts.mjs voices --provider moss
node scripts/moss-tts.mjs synth --provider moss --text '這是一段旁白。' --voice '<account-voice-id>' --out narration.wav
node scripts/moss-tts.mjs synth --provider moss --text-file narration.txt --voice '<account-voice-id>' --out narration.wav --force
```

`--help` 顯示完整參數；`--version` 顯示版本。API 端點固定為 `https://api.mosi.cn`。支援同步 Flash / Pro WAV；非 1 倍語速會明確報錯。請求不自動重試，通用音檔不產生字幕時間戳。

音檔 metadata 預設為 `<wav>.json`，其中 path 相對 metadata 所在目錄。將音檔和 metadata 一起搬移可維持路徑有效。`--metadata` 可指定其他 JSON 路徑。輸入稿以 UTF-8 讀取。

## HyperFrames

以 [HyperFrames launcher](references/hyperframes.md) 接入現有 workflow。需要字幕時先安裝 HyperFrames CLI；本套件呼叫其公開 `transcribe` 命令，並驗證回傳時間戳。通用 CLI 本身不需要 HyperFrames。

## 安裝與維護

來源 repo 是維護基準；將已提交版本複製為 release：

```powershell
node scripts/install.mjs --to 'path/to/project/.agents/skills/moss-tts'
node scripts/install.mjs --verify 'path/to/project/.agents/skills/moss-tts'
```

目的地必須是新目錄且位於來源之外。安裝使用明確的 release 檔案清單，產生 `INSTALLATION.json`，記錄版本、來源 commit 及每個檔案的 SHA-256。安裝後可從目的地直接執行 `node scripts/moss-tts.mjs --version`，不需存取來源 repo。

更新流程：修改來源、執行測試、調整 package 版本、提交，再安裝到新的版本目錄；驗證後以該版本取代專案內的舊安裝。保留舊目錄可回復。任何 `.codex` 路徑都不是支援的安裝位置。`agents/openai.yaml` 是可選 discovery metadata，核心 CLI 與 SKILL.md 獨立運作。

## 驗證

```powershell
npm test
$env:HF_SKILLS_DIR = 'path/to/Hyperframes/.agents/skills'
npm run test:hyperframes
```

測試使用本機合成的 WAV fixture 與 mock fetch，不需要帳戶憑證。單元及子程序測試包含明確選用、防覆寫、錯誤、逾時、metadata、BGM/SFX 合併與字幕轉寫契約。設定 `HF_SKILLS_DIR` 後，另以實際三個 wrapper 及原音訊引擎驗證離線生成與音效合併。字幕 CLI 在測試中為可驗證的 fixture；真實模型辨識品質和 Moss 音質需以實際帳戶與本機轉寫環境另行確認。

官方來源與支援範圍見 [API 契約](references/api.md)，agent 使用入口為 [SKILL.md](SKILL.md)。

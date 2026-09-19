# HyperFrames 接入

本模組以既有 `HF_MEDIA_ENGINE` hook 接入。已核實 `product-launch-video`、`faceless-explainer`、`pr-to-video` 的 `scripts/audio.mjs` 使用此 hook。接入其他 workflow 前先檢查它的呼叫方式。

以下 PowerShell 範例從 HyperFrames 根目錄執行。`$project` 指向含 SCRIPT.md / STORYBOARD.md 的影片子專案；`$skills` 可指向任意位置的技能集合。

```powershell
$skills = Join-Path (Get-Location) '.agents/skills'
$moss = Join-Path $skills 'moss-tts/scripts/moss-tts.mjs'
$engine = Join-Path $skills 'media-use/audio/scripts/audio.mjs'
$wrapper = Join-Path $skills 'product-launch-video/scripts/audio.mjs'
$project = 'path/to/video-project'

node $moss run-hyperframes --provider moss --default-engine $engine --voice '<account-voice-id>' --transcribe-language zh -- $wrapper --hyperframes $project
node $moss run-hyperframes --provider moss --default-engine $engine -- $wrapper fetch-sfx --hyperframes $project
```

字幕模式預設 `hyperframes`。resolver 尋找影片專案或其祖先 `node_modules/hyperframes/package.json` 的 bin entrypoint；也可明確提供 `--transcribe-cli path/to/hyperframes/cli.js`。它必須是可由 Node 執行的現有 CLI 入口。此方式可在 Windows 正確處理路徑，不需要 shell quoting 或 agent 私有函式庫。缺少 CLI 會在語音付費請求前失敗。

launcher 的 `--transcribe-language auto|en|zh` 只控制語音辨識；`en` 使用 `small.en`，其他值使用 `small`，`auto` 省略 `--language`。轉寫實際執行：

```text
node <hyperframes-cli> transcribe <staged.wav> --model small --language zh --dir <temporary-directory>
```

輸出 `transcript.json` 應為平面 `[{text,start,end}]` 陣列。時間以秒計算，必須非空、數值有效且落在音檔時長內。這是音檔辨識的時間戳，文字可能與原稿有辨識差異。使用者不需要字幕時才明確加 `--alignment none`。

## 引擎契約

直接使用 bridge 時，必須有 `--provider moss`，或 launcher 子程序提供的 `MOSS_TTS_SELECTION=moss`。只有 `MOSS_API_KEY`、`HF_MEDIA_ENGINE` 或 request 的 `provider` 並不足以啟用。

```sh
node <skill>/scripts/hyperframes-engine.mjs --provider moss --request audio_request.json --hyperframes . --out audio_engine_meta.json --only tts --voice <id> --alignment none
```

request:

```json
{
  "provider": "auto",
  "speed": 1,
  "lang": "zh",
  "lines": [{"id": "01", "text": "歡迎使用。", "sfx": ["ui click"]}],
  "bgm": {"mode": "none"}
}
```

output 的 `voices` 為 `[{id,path,duration_s,words:[{id,text,start,end}]}]`，`tts_provider` 為 `moss`，`voice_id` 為所選音色，`total_duration_s` 為旁白總時長，另有 `bgm`、`sfx` 及 `moss` provenance。`path` 使用 `assets/voice/<id>.wav`，相對於影片專案。ID 限英數、底線、連字號，長度 1–80，禁止 Windows 保留檔名和大小寫重複。out 必須在影片專案內。

`--only` 接受 `tts,bgm,sfx` 的任意非重複子集。未選區段從既有 metadata 保留；選 TTS 會重新產生所有行，音檔已存在需 `--force`。不復用舊 provider 的 WAV。每行依序合成及轉寫；全部成功後提交音檔，最後提交 metadata。一般失敗會清理暫存並還原替換檔；程序被強制終止時可能留有 `.moss-*` 暫存或 `.bak`，應人工核對後恢復。避免同時讓多個程序寫同一組輸出。

BGM/SFX 需要明確 `--default-engine`。bridge 將請求副本 provider 設為 `auto` 並移除 voice，只交接選定的 BGM/SFX；子程序移除 Moss 及 engine-selection 環境值。它保留 Moss 的 voice/provider/duration/provenance，只接收所選 BGM/SFX 結果。BGM/SFX 由既有引擎管理，含其資產輸出、第三方服務與背景工作。

launcher 只改本次子程序環境。原 wrapper 會繼續把 neutral metadata 轉為 frame metadata，因此不要跳過這段轉換。`fetch-sfx` 需再次透過 launcher；只跑音效不需要 Moss API key。

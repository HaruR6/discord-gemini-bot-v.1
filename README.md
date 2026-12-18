# Discord Gemini Bot

Discord のテキストチャンネル・ボイスチャンネルで **Gemini AI** と会話できる Bot です。

## 主な機能

### テキストチャット機能
- **メンション / 返信で会話** — `@Bot名 ...` で話しかけるか、Bot のメッセージに返信するとチャンネルごとの会話履歴を踏まえて返答
- **`/chat-channel`** — 実行したチャンネルを専用チャットに設定／解除（メンション不要でそのまま会話可能）
- **`/reset`** — そのチャンネルの会話履歴をリセット
- **画像添付対応** — スクリーンショットや画像を添付して質問可能
- **無料リアルタイム情報取得（Function Calling）**
  - 現在日時（日本時間）
  - 天気予報（Open-Meteo API）
  - 最新ニュース検索（Google ニュース RSS）
  - Wikipedia 検索
  - Web ページ読み取り・要約
- **長文自動分割** — Discord の 2000 文字制限に合わせて自動分割して送信

### ボイスチャット機能（実験的）
- **`/join`** — 今いるボイスチャンネルに Gemini Live API で参加
- **`/leave`** — ボイスチャンネルから退出

## セットアップ手順

### 1. 依存パッケージのインストール
```powershell
npm install
```

### 2. Discord Bot の作成と設定
1. [Discord Developer Portal](https://discord.com/developers/applications) でアプリを作成します。
2. **General Information** から **Application ID** を取得します（`DISCORD_CLIENT_ID`）。
3. **Bot** メニューで以下を設定します：
   - **Reset Token** で Bot Token を取得（`DISCORD_TOKEN`）
   - **Privileged Gateway Intents** の **Message Content Intent** を **ON** にして保存
4. **OAuth2 → URL Generator** で以下を選択し、生成された URL からサーバーに招待します：
   - **SCOPES**: `bot`, `applications.commands`
   - **BOT PERMISSIONS**: `View Channels`, `Send Messages`, `Read Message History`, `Connect`, `Speak`, `Use Voice Activity`

### 3. Gemini API キーの取得
[Google AI Studio](https://aistudio.google.com/apikey) で API キーを作成します（`GEMINI_API_KEY`）。

### 4. 環境変数の設定
`.env.example` をコピーして `.env` を作成し、各値を設定します。

```powershell
Copy-Item .env.example .env
```

### 5. 起動
```powershell
npm start
```
（Windows PowerShell で `npm` が実行ポリシーエラーになる場合は `npm.cmd start` を使用してください）

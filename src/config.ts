import 'dotenv/config';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`環境変数 ${name} が設定されていません。.env ファイルを確認してください。`);
  }
  return value;
}

export interface BotConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId?: string;
  geminiApiKey: string;
  geminiChatModel: string;
  chatSystemInstruction: string;
  chatChannelIds: string[];
  geminiModel: string;
  geminiVoice: string;
  systemInstruction: string;
}

export function loadConfig(): BotConfig {
  const chatChannelIds = (process.env.CHAT_CHANNEL_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  return {
    discordToken: requireEnv('DISCORD_TOKEN'),
    discordClientId: requireEnv('DISCORD_CLIENT_ID'),
    discordGuildId: process.env.DISCORD_GUILD_ID?.trim() || undefined,
    geminiApiKey: requireEnv('GEMINI_API_KEY'),
    geminiChatModel:
      process.env.GEMINI_CHAT_MODEL?.trim() || 'gemini-3.5-flash-lite',
    chatSystemInstruction:
      process.env.CHAT_SYSTEM_INSTRUCTION?.trim() ||
      'あなたはDiscordのテキストチャンネルに参加している親切で頼りになるAIアシスタントです。日本語で分かりやすく回答してください。DiscordのMarkdown記法が使えます。',
    chatChannelIds,
    geminiModel:
      process.env.GEMINI_MODEL?.trim() ||
      'gemini-2.5-flash-native-audio-preview-12-2025',
    geminiVoice: process.env.GEMINI_VOICE?.trim() || 'Kore',
    systemInstruction:
      process.env.SYSTEM_INSTRUCTION?.trim() ||
      'あなたはDiscordのボイスチャットに参加しているフレンドリーなAIアシスタントです。日本語で自然に、簡潔かつテンポよく会話してください。音声会話なので、箇条書きや記号の読み上げは避け、話し言葉で答えてください。',
  };
}

import { GoogleGenAI, type Chat, type Part } from '@google/genai';
import type { BotConfig } from './config.js';
import { chatToolDeclarations, executeChatTool } from './tools.js';

export interface ChatImageAttachment {
  url: string;
  mimeType: string;
}

const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const MAX_TOOL_ROUNDS = 5;

/**
 * テキストチャンネルごとに Gemini のチャットセッション（会話履歴）を管理するクラス。
 * 無料のリアルタイム情報取得ツール（Function Calling）に対応する。
 */
export class GeminiChatManager {
  private readonly ai: GoogleGenAI;
  private readonly config: BotConfig;
  private readonly chats = new Map<string, Chat>();

  constructor(config: BotConfig) {
    this.config = config;
    this.ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }

  private getOrCreateChat(channelId: string): Chat {
    let chat = this.chats.get(channelId);
    if (!chat) {
      chat = this.ai.chats.create({
        model: this.config.geminiChatModel,
        config: {
          systemInstruction: this.config.chatSystemInstruction,
          tools: [{ functionDeclarations: chatToolDeclarations }],
        },
      });
      this.chats.set(channelId, chat);
    }
    return chat;
  }

  async sendMessage(
    channelId: string,
    authorName: string,
    text: string,
    images: ChatImageAttachment[] = [],
  ): Promise<string> {
    const chat = this.getOrCreateChat(channelId);
    const parts: Part[] = [];

    const prompt = text.trim()
      ? `[${authorName}]: ${text.trim()}`
      : `[${authorName}]: この画像について教えてください。`;
    parts.push({ text: prompt });

    for (const img of images) {
      if (!SUPPORTED_IMAGE_MIME_TYPES.has(img.mimeType)) continue;
      try {
        const res = await fetch(img.url);
        if (!res.ok) continue;
        const arrayBuffer = await res.arrayBuffer();
        const base64 = Buffer.from(arrayBuffer).toString('base64');
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: base64,
          },
        });
      } catch (error) {
        console.warn('[Chat] 画像の取得に失敗しました:', error);
      }
    }

    let response = await chat.sendMessage({ message: parts });

    // Gemini からツール呼び出し要求があれば実行して結果を返す
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const calls = response.functionCalls;
      if (!calls || calls.length === 0) {
        break;
      }

      const toolResponseParts: Part[] = await Promise.all(
        calls.map(async (call) => {
          const name = call.name || '';
          const args = (call.args ?? {}) as Record<string, unknown>;
          console.log(`[Tool] ${name} を実行:`, JSON.stringify(args));
          const result = await executeChatTool(name, args);
          return {
            functionResponse: {
              id: call.id,
              name,
              response: result,
            },
          };
        }),
      );

      response = await chat.sendMessage({ message: toolResponseParts });
    }

    return response.text?.trim() || '（応答が空でした）';
  }

  resetChannel(channelId: string): boolean {
    return this.chats.delete(channelId);
  }
}

/**
 * Discord の 2000 文字制限に合わせて長いメッセージを分割するユーティリティ。
 */
export function splitDiscordMessage(
  text: string,
  maxLength = 1950,
): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let splitIdx = remaining.lastIndexOf('\n', maxLength);
    if (splitIdx <= 0 || splitIdx < maxLength * 0.5) {
      splitIdx = maxLength;
    }
    chunks.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).trimStart();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}

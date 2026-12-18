import {
  EndSensitivity,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import type { BotConfig } from './config.js';

export interface GeminiSessionCallbacks {
  onAudioChunk: (pcm24kMono: Buffer) => void;
  onInterrupted: () => void;
  onTranscript?: (role: 'user' | 'model', text: string) => void;
  onClose?: (reason: string) => void;
  onError?: (error: unknown) => void;
}

/**
 * Gemini Live API との双方向リアルタイム音声セッションを管理するクラス。
 */
export class GeminiLiveSession {
  private readonly ai: GoogleGenAI;
  private readonly config: BotConfig;
  private readonly callbacks: GeminiSessionCallbacks;
  private session: Session | null = null;
  private connected = false;
  private closing = false;

  private userTranscriptBuffer = '';
  private modelTranscriptBuffer = '';
  private speechEndSentAt: number | null = null;
  private loggedFirstAudioForTurn = false;

  constructor(config: BotConfig, callbacks: GeminiSessionCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
    this.ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }

  get isConnected(): boolean {
    return this.connected && this.session !== null && !this.closing;
  }

  async connect(): Promise<void> {
    if (this.session) {
      return;
    }

    this.closing = false;
    this.session = await this.ai.live.connect({
      model: this.config.geminiModel,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: this.config.geminiVoice,
            },
          },
        },
        // 音声会話の応答遅延を最小化するため思考トークンをオフにする
        thinkingConfig: {
          thinkingBudget: 0,
        },
        // 発話開始・終了の検知を高速化する
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
            endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
            prefixPaddingMs: 100,
            silenceDurationMs: 300,
          },
        },
        systemInstruction: this.config.systemInstruction,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
      callbacks: {
        onopen: () => {
          this.connected = true;
          console.log('[Gemini] Live API セッションに接続しました');
        },
        onmessage: (message: LiveServerMessage) => {
          this.handleMessage(message);
        },
        onerror: (event) => {
          console.error('[Gemini] Live API エラー:', event);
          this.callbacks.onError?.(event);
        },
        onclose: (event) => {
          const reason = event?.reason || `code=${event?.code ?? 'unknown'}`;
          console.log(`[Gemini] Live API セッションが終了しました (${reason})`);
          this.connected = false;
          this.session = null;
          if (!this.closing) {
            this.callbacks.onClose?.(reason);
          }
        },
      },
    });
  }

  private flushTranscript(role: 'user' | 'model'): void {
    if (role === 'user' && this.userTranscriptBuffer.trim()) {
      this.callbacks.onTranscript?.('user', this.userTranscriptBuffer.trim());
      this.userTranscriptBuffer = '';
    } else if (role === 'model' && this.modelTranscriptBuffer.trim()) {
      this.callbacks.onTranscript?.('model', this.modelTranscriptBuffer.trim());
      this.modelTranscriptBuffer = '';
    }
  }

  private handleMessage(message: LiveServerMessage): void {
    const serverContent = message.serverContent;
    if (serverContent) {
      // ユーザーの発話による割り込み（Barge-in）
      if (serverContent.interrupted) {
        this.flushTranscript('model');
        this.loggedFirstAudioForTurn = false;
        this.callbacks.onInterrupted();
      }

      // ユーザー音声の文字起こしをバッファリング
      const userChunk = serverContent.inputTranscription?.text;
      if (userChunk) {
        this.userTranscriptBuffer += userChunk;
      }

      // モデルからの音声チャンク (24kHz 1ch 16-bit LE PCM)
      const parts = serverContent.modelTurn?.parts;
      if (parts) {
        for (const part of parts) {
          const inlineData = part.inlineData;
          if (
            inlineData?.data &&
            inlineData.mimeType?.startsWith('audio/pcm')
          ) {
            if (!this.loggedFirstAudioForTurn) {
              this.loggedFirstAudioForTurn = true;
              this.flushTranscript('user');
              if (this.speechEndSentAt !== null) {
                const latencyMs = Date.now() - this.speechEndSentAt;
                console.log(`[Gemini] 応答開始までの遅延: ${latencyMs}ms`);
                this.speechEndSentAt = null;
              }
            }
            const pcmBuffer = Buffer.from(inlineData.data, 'base64');
            this.callbacks.onAudioChunk(pcmBuffer);
          }
        }
      }

      // モデル発話の文字起こしをバッファリング
      const modelChunk = serverContent.outputTranscription?.text;
      if (modelChunk) {
        this.modelTranscriptBuffer += modelChunk;
      }

      if (serverContent.turnComplete) {
        this.flushTranscript('user');
        this.flushTranscript('model');
        this.loggedFirstAudioForTurn = false;
      }
    }

    if (message.goAway) {
      console.warn(
        `[Gemini] セッション終了予告 (goAway): 残り時間 ${message.goAway.timeLeft ?? '不明'}`,
      );
    }
  }

  /**
   * 16kHz 1ch 16-bit LE PCM 音声フレームをリアルタイム送信する
   */
  sendAudio(pcm16kMono: Buffer): void {
    if (!this.isConnected || !this.session) return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: pcm16kMono.toString('base64'),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (error) {
      console.error('[Gemini] 音声送信エラー:', error);
    }
  }

  /**
   * 発話終了（無音区間移行）を通知する
   */
  sendAudioStreamEnd(): void {
    if (!this.isConnected || !this.session) return;
    try {
      this.speechEndSentAt = Date.now();
      this.session.sendRealtimeInput({ audioStreamEnd: true });
    } catch (error) {
      console.error('[Gemini] audioStreamEnd 送信エラー:', error);
    }
  }

  /**
   * セッションを閉じる
   */
  close(): void {
    this.closing = true;
    this.connected = false;
    this.userTranscriptBuffer = '';
    this.modelTranscriptBuffer = '';
    this.speechEndSentAt = null;
    this.loggedFirstAudioForTurn = false;
    if (this.session) {
      try {
        this.session.close();
      } catch (error) {
        console.error('[Gemini] セッション終了エラー:', error);
      }
      this.session = null;
    }
  }
}

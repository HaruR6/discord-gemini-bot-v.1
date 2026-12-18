import { PassThrough } from 'node:stream';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import type { VoiceBasedChannel } from 'discord.js';
import prism from 'prism-media';
import {
  AudioMixer,
  downsample48kStereoTo16kMono,
  upsample24kMonoTo48kStereo,
} from './audio.js';
import type { BotConfig } from './config.js';
import { GeminiLiveSession } from './gemini-session.js';

/**
 * 1つの Discord サーバー（ギルド）における VC 接続と Gemini Live API セッションを統合管理するクラス。
 */
export class DiscordVoiceSession {
  readonly guildId: string;
  readonly channelId: string;

  private readonly channel: VoiceBasedChannel;
  private readonly config: BotConfig;
  private readonly onDestroy: () => void;

  private connection: VoiceConnection | null = null;
  private player: AudioPlayer | null = null;
  private outputStream: PassThrough | null = null;
  private upsampleState = { lastSample: 0 };

  private gemini: GeminiLiveSession | null = null;
  private mixer: AudioMixer | null = null;
  private readonly activeSubscriptions = new Set<string>();
  private destroyed = false;
  private reconnecting = false;

  constructor(
    channel: VoiceBasedChannel,
    config: BotConfig,
    onDestroy: () => void,
  ) {
    this.channel = channel;
    this.guildId = channel.guild.id;
    this.channelId = channel.id;
    this.config = config;
    this.onDestroy = onDestroy;
  }

  async start(): Promise<void> {
    // 1. Discord VC に接続（selfDeaf: false が音声受信に必須）
    const connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.channel.guild.id,
      adapterCreator: this.channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection = connection;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      if (this.destroyed) return;
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        console.log(`[Voice:${this.guildId}] VC から切断されました`);
        this.destroy();
      }
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    console.log(
      `[Voice:${this.guildId}] VC「${this.channel.name}」に接続しました`,
    );

    // 2. 音声プレイヤーのセットアップ
    const player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
      },
    });
    player.on('error', (error) => {
      console.error(`[Voice:${this.guildId}] AudioPlayer エラー:`, error);
    });
    player.on(AudioPlayerStatus.Idle, () => {
      if (!this.destroyed) {
        this.resetOutputStream();
      }
    });
    this.player = player;
    connection.subscribe(player);
    this.resetOutputStream();

    // 3. Gemini Live API セッション接続
    await this.connectGemini();

    // 4. 複数人音声ミキサーの起動
    this.mixer = new AudioMixer({
      onAudioFrame: (pcm16kMono) => {
        this.gemini?.sendAudio(pcm16kMono);
      },
      onAudioStreamEnd: () => {
        this.gemini?.sendAudioStreamEnd();
      },
    });
    this.mixer.start();

    // 5. Discord VC の音声受信リスナー登録
    connection.receiver.speaking.on('start', (userId) => {
      this.handleUserSpeakingStart(userId);
    });
  }

  private async connectGemini(): Promise<void> {
    this.gemini?.close();
    this.gemini = new GeminiLiveSession(this.config, {
      onAudioChunk: (pcm24kMono) => {
        this.playGeminiAudio(pcm24kMono);
      },
      onInterrupted: () => {
        // ユーザーが話し始めて割り込みが発生したら即座に再生バッファをクリア
        this.resetOutputStream();
      },
      onTranscript: (role, text) => {
        const label = role === 'user' ? 'User' : 'Gemini';
        console.log(`[Transcript:${this.guildId}] ${label}: ${text}`);
      },
      onClose: (reason) => {
        if (this.destroyed || this.reconnecting) return;
        console.warn(
          `[Voice:${this.guildId}] Gemini セッション切断 (${reason})。再接続を試みます...`,
        );
        void this.reconnectGemini();
      },
      onError: (error) => {
        console.error(`[Voice:${this.guildId}] Gemini エラー:`, error);
      },
    });

    await this.gemini.connect();
  }

  private async reconnectGemini(): Promise<void> {
    if (this.destroyed || this.reconnecting) return;
    this.reconnecting = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (this.destroyed) return;
      await this.connectGemini();
      console.log(`[Voice:${this.guildId}] Gemini セッションに再接続しました`);
    } catch (error) {
      console.error(`[Voice:${this.guildId}] Gemini 再接続失敗:`, error);
    } finally {
      this.reconnecting = false;
    }
  }

  /**
   * 会話履歴をリセットして新しい Gemini セッションを開始する
   */
  async resetConversation(): Promise<void> {
    if (this.destroyed) return;
    this.resetOutputStream();
    await this.connectGemini();
  }

  private resetOutputStream(): void {
    if (!this.player) return;
    if (this.outputStream) {
      this.outputStream.destroy();
    }
    this.upsampleState = { lastSample: 0 };
    const stream = new PassThrough({ highWaterMark: 1024 * 64 });
    this.outputStream = stream;

    const resource = createAudioResource(stream, {
      inputType: StreamType.Raw,
    });
    this.player.play(resource);
  }

  private playGeminiAudio(pcm24kMono: Buffer): void {
    if (this.destroyed || !this.outputStream || this.outputStream.destroyed) {
      return;
    }
    const pcm48kStereo = upsample24kMonoTo48kStereo(
      pcm24kMono,
      this.upsampleState,
    );
    if (pcm48kStereo.length > 0) {
      this.outputStream.write(pcm48kStereo);
    }
  }

  private handleUserSpeakingStart(userId: string): void {
    if (this.destroyed || !this.connection) return;
    if (this.activeSubscriptions.has(userId)) return;

    // Bot 自身や他の Bot の音声は無視する
    const member = this.channel.guild.members.cache.get(userId);
    if (member?.user.bot) return;

    this.activeSubscriptions.add(userId);
    this.mixer?.setActiveSpeakerCount(this.activeSubscriptions.size);

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: 400,
      },
    });

    // Discord の Opus は 48kHz ステレオで届くため 2ch でデコードしてからモノラル化する
    const decoder = new prism.opus.Decoder({
      rate: 48000,
      channels: 2,
      frameSize: 960,
    });

    opusStream.pipe(decoder);

    decoder.on('data', (pcm48kStereo: Buffer) => {
      if (this.destroyed) return;
      const pcm16kMono = downsample48kStereoTo16kMono(pcm48kStereo);
      this.mixer?.pushUserAudio(userId, pcm16kMono);
    });

    const cleanup = () => {
      this.activeSubscriptions.delete(userId);
      this.mixer?.setActiveSpeakerCount(this.activeSubscriptions.size);
      opusStream.unpipe(decoder);
      if (!decoder.destroyed) decoder.destroy();
      if (!opusStream.destroyed) opusStream.destroy();
    };

    opusStream.once('end', cleanup);
    opusStream.once('close', cleanup);
    opusStream.once('error', (err) => {
      console.error(`[Voice:${this.guildId}] 受信ストリームエラー:`, err);
      cleanup();
    });
    decoder.once('error', (err) => {
      console.error(`[Voice:${this.guildId}] Opus デコードエラー:`, err);
      cleanup();
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.mixer?.stop();
    this.mixer = null;

    this.gemini?.close();
    this.gemini = null;

    if (this.outputStream && !this.outputStream.destroyed) {
      this.outputStream.destroy();
    }
    this.outputStream = null;

    this.player?.stop(true);
    this.player = null;

    if (
      this.connection &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      this.connection.destroy();
    }
    this.connection = null;

    this.activeSubscriptions.clear();
    this.onDestroy();
  }
}

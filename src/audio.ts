/**
 * Discord VC (48kHz Stereo PCM) ⇔ Gemini Live API (入力 16kHz Mono / 出力 24kHz Mono)
 * の音声リサンプリングと複数人ミキシングを行うモジュール。
 */

const INT16_MIN = -32768;
const INT16_MAX = 32767;

function clampInt16(value: number): number {
  if (value > INT16_MAX) return INT16_MAX;
  if (value < INT16_MIN) return INT16_MIN;
  return value | 0;
}

/**
 * 48kHz 2ch (stereo) 16-bit LE PCM → 16kHz 1ch (mono) 16-bit LE PCM へダウンサンプリング (3:1)
 * 左右チャンネルを平均してモノラル化し、3サンプルの加重平均 [0.25, 0.5, 0.25] で
 * エイリアシングを抑えたクリアな音声を生成する。
 */
export function downsample48kStereoTo16kMono(pcm48kStereo: Buffer): Buffer {
  // 1ステレオサンプル = 4バイト (L: 2bytes, R: 2bytes)
  const inputStereoSamples = Math.floor(pcm48kStereo.length / 4);
  const outputSamples = Math.floor(inputStereoSamples / 3);
  const output = Buffer.allocUnsafe(outputSamples * 2);

  for (let i = 0; i < outputSamples; i++) {
    const base = i * 12; // 3 stereo samples * 4 bytes

    const m0 =
      (pcm48kStereo.readInt16LE(base) + pcm48kStereo.readInt16LE(base + 2)) *
      0.5;
    const m1 =
      (pcm48kStereo.readInt16LE(base + 4) +
        pcm48kStereo.readInt16LE(base + 6)) *
      0.5;
    const m2 =
      (pcm48kStereo.readInt16LE(base + 8) +
        pcm48kStereo.readInt16LE(base + 10)) *
      0.5;

    const filtered = Math.round(m0 * 0.25 + m1 * 0.5 + m2 * 0.25);
    output.writeInt16LE(clampInt16(filtered), i * 2);
  }

  return output;
}

/**
 * 24kHz 1ch 16-bit LE PCM → 48kHz 2ch (stereo) 16-bit LE PCM へアップサンプリング (1:2)
 * 線形補間によりチャンク境界も含めて滑らかな音声を生成する。
 */
export function upsample24kMonoTo48kStereo(
  pcm24k: Buffer,
  state: { lastSample: number },
): Buffer {
  const inputSamples = Math.floor(pcm24k.length / 2);
  if (inputSamples === 0) {
    return Buffer.alloc(0);
  }

  // 出力: 入力サンプル数の2倍（48kHz） × 2チャンネル（stereo） × 2バイト
  const output = Buffer.allocUnsafe(inputSamples * 8);
  let prev = state.lastSample;

  for (let i = 0; i < inputSamples; i++) {
    const curr = pcm24k.readInt16LE(i * 2);
    const mid = Math.round((prev + curr) / 2);

    const outOffset = i * 8;
    // 補間サンプル (L, R)
    output.writeInt16LE(mid, outOffset);
    output.writeInt16LE(mid, outOffset + 2);
    // 現在サンプル (L, R)
    output.writeInt16LE(curr, outOffset + 4);
    output.writeInt16LE(curr, outOffset + 6);

    prev = curr;
  }

  state.lastSample = prev;
  return output;
}

interface MixerCallbacks {
  onAudioFrame: (pcm16kMono: Buffer) => void;
  onAudioStreamEnd?: () => void;
}

/**
 * 複数ユーザーの 16kHz 1ch 16-bit LE PCM 音声を管理・送信するクラス。
 * - 発話者が1人のときはタイマーを介さず即時パススルー送信し、音飛び・遅延を最小化する。
 * - 複数人が同時に話しているときのみ 40ms フレーム単位で加算ミキシングする。
 * - 発話停止後は短い無音を送ってからストリーム終了を通知する。
 */
export class AudioMixer {
  private static readonly FRAME_MS = 40;
  private static readonly SAMPLES_PER_FRAME = 640; // 16000Hz * 40ms
  private static readonly BYTES_PER_FRAME = 1280; // 640 samples * 2 bytes
  private static readonly SILENCE_GRACE_MS = 120; // ジッター吸収用の猶予時間
  private static readonly TRAILING_SILENCE_FRAMES = 6; // 240ms 分の無音を送ってから区切る

  private readonly userQueues = new Map<string, Buffer[]>();
  private readonly callbacks: MixerCallbacks;
  private timer: NodeJS.Timeout | null = null;
  private active = false;
  private lastAudioReceivedAt = 0;
  private silentFrameCount = 0;
  private activeSpeakerCount = 0;

  constructor(callbacks: MixerCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), AudioMixer.FRAME_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.userQueues.clear();
    this.active = false;
    this.silentFrameCount = 0;
    this.activeSpeakerCount = 0;
  }

  setActiveSpeakerCount(count: number): void {
    this.activeSpeakerCount = count;
  }

  pushUserAudio(userId: string, pcm16kMono: Buffer): void {
    if (pcm16kMono.length === 0) return;

    this.active = true;
    this.silentFrameCount = 0;
    this.lastAudioReceivedAt = Date.now();

    // 単独発話かつ他ユーザーの滞留キューがない場合は即時パススルー送信（ゼロ遅延・音飛びゼロ）
    if (this.activeSpeakerCount <= 1 && this.userQueues.size === 0) {
      this.callbacks.onAudioFrame(pcm16kMono);
      return;
    }

    let queue = this.userQueues.get(userId);
    if (!queue) {
      queue = [];
      this.userQueues.set(userId, queue);
    }
    queue.push(pcm16kMono);
  }

  removeUser(userId: string): void {
    this.userQueues.delete(userId);
  }

  private dequeueUserFrame(userId: string): Buffer | null {
    const queue = this.userQueues.get(userId);
    if (!queue || queue.length === 0) {
      this.userQueues.delete(userId);
      return null;
    }

    let totalBytes = 0;
    for (const chunk of queue) {
      totalBytes += chunk.length;
      if (totalBytes >= AudioMixer.BYTES_PER_FRAME) break;
    }

    if (totalBytes < AudioMixer.BYTES_PER_FRAME) {
      // 話し終わって端数だけ残っている場合はフラッシュする
      if (Date.now() - this.lastAudioReceivedAt > AudioMixer.SILENCE_GRACE_MS) {
        const flushed = Buffer.concat(queue);
        this.userQueues.delete(userId);
        return flushed;
      }
      return null;
    }

    const frame = Buffer.allocUnsafe(AudioMixer.BYTES_PER_FRAME);
    let offset = 0;

    while (offset < AudioMixer.BYTES_PER_FRAME && queue.length > 0) {
      const head = queue[0];
      const needed = AudioMixer.BYTES_PER_FRAME - offset;
      if (head.length <= needed) {
        head.copy(frame, offset);
        offset += head.length;
        queue.shift();
      } else {
        head.copy(frame, offset, 0, needed);
        queue[0] = head.subarray(needed);
        offset += needed;
      }
    }

    if (queue.length === 0) {
      this.userQueues.delete(userId);
    }

    return frame;
  }

  private tick(): void {
    // キューに溜まっている複数人音声をミキシングして送信
    if (this.userQueues.size > 0) {
      const frames: Buffer[] = [];
      for (const userId of [...this.userQueues.keys()]) {
        const frame = this.dequeueUserFrame(userId);
        if (frame) {
          frames.push(frame);
        }
      }

      if (frames.length === 1) {
        this.callbacks.onAudioFrame(frames[0]);
        return;
      }

      if (frames.length > 1) {
        const maxLen = Math.max(...frames.map((f) => f.length));
        const sampleCount = Math.floor(maxLen / 2);
        const mixed = Buffer.allocUnsafe(sampleCount * 2);
        for (let i = 0; i < sampleCount; i++) {
          let sum = 0;
          const byteOffset = i * 2;
          for (const frame of frames) {
            if (byteOffset + 2 <= frame.length) {
              sum += frame.readInt16LE(byteOffset);
            }
          }
          mixed.writeInt16LE(clampInt16(sum), byteOffset);
        }
        this.callbacks.onAudioFrame(mixed);
        return;
      }
    }

    // 発話中のパケット到着ジッターの間は無音を送らない
    if (!this.active) return;
    if (Date.now() - this.lastAudioReceivedAt < AudioMixer.SILENCE_GRACE_MS) {
      return;
    }

    // 発話終了後、短い無音フレームを送ってからストリーム終了を通知する
    this.silentFrameCount++;
    if (this.silentFrameCount <= AudioMixer.TRAILING_SILENCE_FRAMES) {
      this.callbacks.onAudioFrame(Buffer.alloc(AudioMixer.BYTES_PER_FRAME));
    } else {
      this.active = false;
      this.silentFrameCount = 0;
      this.callbacks.onAudioStreamEnd?.();
    }
  }
}

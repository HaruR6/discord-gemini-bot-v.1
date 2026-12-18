import {
  Client,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Message,
} from 'discord.js';
import { loadConfig, type BotConfig } from './config.js';
import {
  GeminiChatManager,
  splitDiscordMessage,
  type ChatImageAttachment,
} from './gemini-chat.js';
import { DiscordVoiceSession } from './voice-session.js';

const commands = [
  new SlashCommandBuilder()
    .setName('chat-channel')
    .setDescription(
      'このチャンネルをGemini専用チャットに設定／解除します（メンション不要で会話可能）',
    ),
  new SlashCommandBuilder()
    .setName('reset')
    .setDescription('このチャンネルのGemini会話履歴をリセットします'),
  new SlashCommandBuilder()
    .setName('join')
    .setDescription('今いるボイスチャンネルにGemini AIを参加させます'),
  new SlashCommandBuilder()
    .setName('leave')
    .setDescription('ボイスチャンネルからGemini AIを退出させます'),
].map((cmd) => cmd.toJSON());

async function registerCommands(config: BotConfig): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);

  if (config.discordGuildId) {
    await rest.put(
      Routes.applicationGuildCommands(
        config.discordClientId,
        config.discordGuildId,
      ),
      { body: commands },
    );
    console.log(
      `[Discord] サーバー (${config.discordGuildId}) にスラッシュコマンドを登録しました`,
    );
  } else {
    await rest.put(Routes.applicationCommands(config.discordClientId), {
      body: commands,
    });
    console.log('[Discord] グローバルにスラッシュコマンドを登録しました');
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  await registerCommands(config);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
    ],
  });

  const chatManager = new GeminiChatManager(config);
  const autoChatChannels = new Set<string>(config.chatChannelIds);
  const voiceSessions = new Map<string, DiscordVoiceSession>();

  client.once(Events.ClientReady, (readyClient) => {
    console.log(`[Discord] ログイン完了: ${readyClient.user.tag}`);
    console.log(`[Gemini] チャットモデル: ${config.geminiChatModel}`);
  });

  // テキストチャンネルでのメッセージ受信 → Gemini チャット応答
  client.on(Events.MessageCreate, async (message) => {
    try {
      await handleChatMessage(message, client, chatManager, autoChatChannels);
    } catch (error) {
      console.error('[Chat] メッセージ処理エラー:', error);
    }
  });

  // VC に人間がいなくなったら自動退出する
  client.on(Events.VoiceStateUpdate, (oldState) => {
    const guildId = oldState.guild.id;
    const session = voiceSessions.get(guildId);
    if (!session) return;

    const channel = oldState.guild.channels.cache.get(session.channelId);
    if (!channel || !channel.isVoiceBased()) return;

    const humanMembers = channel.members.filter((m) => !m.user.bot);
    if (humanMembers.size === 0) {
      console.log(
        `[Voice:${guildId}] VC に参加者がいなくなったため自動退出します`,
      );
      session.destroy();
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    try {
      await handleCommand(
        interaction,
        config,
        chatManager,
        autoChatChannels,
        voiceSessions,
      );
    } catch (error) {
      console.error('[Discord] コマンド処理エラー:', error);
      const message =
        error instanceof Error
          ? error.message
          : '予期しないエラーが発生しました。';
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(`エラーが発生しました: ${message}`);
      } else {
        await interaction.reply({
          content: `エラーが発生しました: ${message}`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  });

  const shutdown = () => {
    console.log('\n[Bot] シャットダウンしています...');
    for (const session of voiceSessions.values()) {
      session.destroy();
    }
    voiceSessions.clear();
    client.destroy();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await client.login(config.discordToken);
}

async function handleChatMessage(
  message: Message,
  client: Client,
  chatManager: GeminiChatManager,
  autoChatChannels: Set<string>,
): Promise<void> {
  if (message.author.bot || !client.user) return;
  if (!message.inGuild()) return;

  const isAutoChannel = autoChatChannels.has(message.channelId);
  const isMentioned = message.mentions.has(client.user.id);
  let isReplyToBot = false;

  if (message.reference?.messageId) {
    try {
      const referenced = await message.fetchReference();
      isReplyToBot = referenced.author.id === client.user.id;
    } catch {
      // 参照先が削除されている場合などは無視
    }
  }

  if (!isAutoChannel && !isMentioned && !isReplyToBot) {
    return;
  }

  // Bot へのメンション表記 (<@123456> / <@!123456>) を取り除く
  const mentionPattern = new RegExp(`<@!?${client.user.id}>`, 'g');
  const cleanedText = message.content.replace(mentionPattern, '').trim();

  // 添付画像があれば抽出
  const images: ChatImageAttachment[] = [];
  for (const attachment of message.attachments.values()) {
    if (attachment.contentType?.startsWith('image/')) {
      images.push({
        url: attachment.url,
        mimeType: attachment.contentType.split(';')[0],
      });
    }
  }

  if (!cleanedText && images.length === 0) {
    await message.reply('何か話しかけてみてください！');
    return;
  }

  // 応答生成中「入力中...」を表示
  await message.channel.sendTyping();
  const typingInterval = setInterval(() => {
    void message.channel.sendTyping().catch(() => {});
  }, 8000);

  try {
    const authorName =
      message.member?.displayName || message.author.displayName || message.author.username;
    const replyText = await chatManager.sendMessage(
      message.channelId,
      authorName,
      cleanedText,
      images,
    );

    const chunks = splitDiscordMessage(replyText);
    for (let i = 0; i < chunks.length; i++) {
      if (i === 0) {
        await message.reply({
          content: chunks[i],
          allowedMentions: { repliedUser: false },
        });
      } else {
        await message.channel.send(chunks[i]);
      }
    }
  } catch (error) {
    console.error('[Chat] Gemini 応答エラー:', error);
    const errMsg =
      error instanceof Error ? error.message : '応答の生成に失敗しました。';
    await message.reply(`エラーが発生しました: ${errMsg}`);
  } finally {
    clearInterval(typingInterval);
  }
}

async function handleCommand(
  interaction: ChatInputCommandInteraction,
  config: BotConfig,
  chatManager: GeminiChatManager,
  autoChatChannels: Set<string>,
  voiceSessions: Map<string, DiscordVoiceSession>,
): Promise<void> {
  if (!interaction.guildId || !(interaction.member instanceof GuildMember)) {
    await interaction.reply({
      content: 'このコマンドはサーバー内でのみ使用できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId;

  if (interaction.commandName === 'chat-channel') {
    const channelId = interaction.channelId;
    if (autoChatChannels.has(channelId)) {
      autoChatChannels.delete(channelId);
      await interaction.reply(
        'このチャンネルの **自動応答モードを解除** しました（今後はメンションまたは返信で反応します）。',
      );
    } else {
      autoChatChannels.add(channelId);
      await interaction.reply(
        'このチャンネルを **Gemini 専用チャットに設定** しました！メンションなしでそのまま話しかけられます。',
      );
    }
    return;
  }

  if (interaction.commandName === 'reset') {
    chatManager.resetChannel(interaction.channelId);

    const voiceSession = voiceSessions.get(guildId);
    if (voiceSession) {
      await interaction.deferReply();
      await voiceSession.resetConversation();
      await interaction.editReply(
        'テキストチャットとボイスチャットの会話履歴をリセットしました！',
      );
      return;
    }

    await interaction.reply('このチャンネルの会話履歴をリセットしました！');
    return;
  }

  if (interaction.commandName === 'join') {
    const voiceChannel = interaction.member.voice.channel;
    if (!voiceChannel) {
      await interaction.reply({
        content: '先にボイスチャンネルに参加してから `/join` を実行してください。',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();

    const existing = voiceSessions.get(guildId);
    if (existing) {
      existing.destroy();
    }

    const session = new DiscordVoiceSession(voiceChannel, config, () => {
      voiceSessions.delete(guildId);
    });
    voiceSessions.set(guildId, session);

    try {
      await session.start();
      await interaction.editReply(
        `ボイスチャンネル「**${voiceChannel.name}**」に参加しました！そのまま話しかけてください。`,
      );
    } catch (error) {
      session.destroy();
      throw error;
    }
    return;
  }

  if (interaction.commandName === 'leave') {
    const session = voiceSessions.get(guildId);
    if (!session) {
      await interaction.reply({
        content: '現在ボイスチャンネルに参加していません。',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    session.destroy();
    await interaction.reply('ボイスチャンネルから退出しました。また話しましょう！');
  }
}

main().catch((error) => {
  console.error('[Bot] 起動に失敗しました:', error);
  process.exit(1);
});

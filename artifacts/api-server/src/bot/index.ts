import { Bot, InlineKeyboard } from "grammy";
import { logger } from "../lib/logger.js";
import {
  getState,
  addToQueue,
  clearQueue,
  shuffleQueue,
  skipTrack,
  getCurrentTrack,
  type Track,
  formatDuration,
} from "./queue.js";
import {
  searchYouTube,
  playNext,
  escMd,
  playingMessages,
} from "./player.js";

const token = process.env["TELEGRAM_BOT_TOKEN"];
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");

export const bot = new Bot(token);

const pendingSearches = new Map<number, Track[]>();

async function resolveUserName(ctx: any): Promise<{ id: string; name: string }> {
  const from = ctx.from;
  const id = String(from?.id ?? "unknown");
  const name = from?.first_name
    ? `${from.first_name}${from.last_name ? " " + from.last_name : ""}`
    : from?.username ?? "Someone";
  return { id, name };
}

async function searchAndPlay(chatId: number, query: string, userId: string, userName: string): Promise<{ added: Track; position: number } | null> {
  const results = await searchYouTube(query);
  if (!results[0]) return null;
  const track: Track = { ...results[0], requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const queuePos = addToQueue(chatId, track);
  if (!state.isPlaying) {
    state.currentIndex = queuePos;
    state.isPlaying = true;
    playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
  }
  return { added: track, position: queuePos };
}

bot.command("start", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot*\n\n` +
      `Just type a song name or paste a YouTube link — I'll find and play it\\!\n\n` +
      `*Controls:*\n` +
      `⏭ /skip — Skip current track\n` +
      `⏹ /stop — Stop & clear queue\n` +
      `📋 /queue — View queue\n` +
      `🔀 /shuffle — Shuffle queue\n` +
      `🔁 /loop — Loop current track\n` +
      `🔂 /loopqueue — Loop entire queue\n` +
      `🎵 /np — Now playing\n` +
      `🗑 /remove \\<number\\> — Remove from queue`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `🎵 *How to use*\n\n` +
      `Just *type a song name* and I'll play it\\!\n\n` +
      `You can also paste a YouTube URL directly\\.\n\n` +
      `*Controls:*\n` +
      `/skip — Skip to next track\n` +
      `/stop — Stop and clear queue\n` +
      `/queue — Show current queue\n` +
      `/shuffle — Shuffle the queue\n` +
      `/loop — Toggle looping current track\n` +
      `/loopqueue — Toggle looping entire queue\n` +
      `/np — Show now playing\n` +
      `/remove \\<n\\> — Remove track by queue number`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command(["skip", "s"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (!state.isPlaying) {
    await ctx.reply("❌ Nothing is playing right now\\.", { parse_mode: "MarkdownV2" });
    return;
  }
  const current = getCurrentTrack(chatId);
  state.isPlaying = false;
  skipTrack(chatId);
  await ctx.reply(`⏭ Skipped: *${escMd(current?.title ?? "current track")}*`, {
    parse_mode: "MarkdownV2",
  });
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
});

bot.command("stop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.isPlaying = false;
  const queueLen = state.queue.length;
  clearQueue(chatId);
  const old = playingMessages.get(chatId);
  if (old) {
    await bot.api.deleteMessage(chatId, old).catch(() => {});
    playingMessages.delete(chatId);
  }
  await ctx.reply(
    `⏹ Stopped\\. Cleared ${queueLen} track${queueLen !== 1 ? "s" : ""} from queue\\.`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command(["queue", "q"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length === 0) {
    await ctx.reply("📋 Queue is empty\\. Just type a song name to start\\!", {
      parse_mode: "MarkdownV2",
    });
    return;
  }
  const maxShow = 10;
  const lines: string[] = [];
  state.queue.forEach((track, i) => {
    if (i > maxShow) return;
    if (i === maxShow) {
      lines.push(`_\\.\\.\\. and ${state.queue.length - maxShow} more_`);
      return;
    }
    const marker = i === state.currentIndex ? "▶️ " : i < state.currentIndex ? "✅ " : `${i + 1}\\. `;
    lines.push(`${marker}*${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`);
  });
  const totalDuration = state.queue
    .slice(state.currentIndex < 0 ? 0 : state.currentIndex)
    .reduce((sum, t) => sum + t.duration, 0);
  const flags: string[] = [];
  if (state.loop) flags.push("🔁 Loop");
  if (state.loopQueue) flags.push("🔂 Loop Queue");
  await ctx.reply(
    `📋 *Queue* — ${state.queue.length} track${state.queue.length !== 1 ? "s" : ""}\n` +
      `⏱ Remaining: ${escMd(formatDuration(totalDuration))}\n` +
      (flags.length ? `${flags.join("  ")}\n` : "") +
      `\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("shuffle", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length < 2) {
    await ctx.reply("❌ Need at least 2 tracks in queue to shuffle\\.", { parse_mode: "MarkdownV2" });
    return;
  }
  shuffleQueue(chatId);
  await ctx.reply("🔀 Queue shuffled\\!", { parse_mode: "MarkdownV2" });
});

bot.command("loop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.reply(
    state.loop ? "🔁 Loop: *ON* — current track repeats" : "🔁 Loop: *OFF*",
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("loopqueue", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.reply(
    state.loopQueue ? "🔂 Loop Queue: *ON* — queue repeats" : "🔂 Loop Queue: *OFF*",
    { parse_mode: "MarkdownV2" }
  );
});

bot.command(["np", "nowplaying"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const track = getCurrentTrack(chatId);
  if (!track || !state.isPlaying) {
    await ctx.reply("❌ Nothing is playing right now\\.", { parse_mode: "MarkdownV2" });
    return;
  }
  await ctx.reply(
    `🎵 *Now Playing*\n\n` +
      `*${escMd(track.title)}*\n` +
      `⏱ ${escMd(track.durationStr)}\n` +
      `👤 ${escMd(track.requestedByName)}\n` +
      `📋 Track ${state.currentIndex + 1}/${state.queue.length}`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("remove", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const pos = parseInt(ctx.match?.trim() ?? "");
  if (isNaN(pos) || pos < 1 || pos > state.queue.length) {
    await ctx.reply(
      `❓ Usage: /remove \\<number\\>\nUse /queue to see track numbers\\.`,
      { parse_mode: "MarkdownV2" }
    );
    return;
  }
  const idx = pos - 1;
  if (idx === state.currentIndex) {
    await ctx.reply("❌ Can't remove the currently playing track\\. Use /skip instead\\.", {
      parse_mode: "MarkdownV2",
    });
    return;
  }
  const [removed] = state.queue.splice(idx, 1);
  if (idx < state.currentIndex) state.currentIndex--;
  await ctx.reply(`🗑 Removed: *${escMd(removed?.title ?? "track")}*`, { parse_mode: "MarkdownV2" });
});

bot.callbackQuery("skip", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery("⏭ Skipped!");
  if (!state.isPlaying) return;
  state.isPlaying = false;
  skipTrack(chatId);
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
});

bot.callbackQuery("stop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.isPlaying = false;
  clearQueue(chatId);
  const old = playingMessages.get(chatId);
  if (old) {
    await bot.api.deleteMessage(chatId, old).catch(() => {});
    playingMessages.delete(chatId);
  }
  await ctx.answerCallbackQuery("⏹ Stopped!");
  await ctx.reply("⏹ Stopped and queue cleared\\.", { parse_mode: "MarkdownV2" });
});

bot.callbackQuery("queue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery();
  if (state.queue.length === 0) {
    await ctx.reply("📋 Queue is empty\\.", { parse_mode: "MarkdownV2" });
    return;
  }
  const lines = state.queue.slice(0, 10).map((track, i) => {
    const marker = i === state.currentIndex ? "▶️ " : `${i + 1}\\. `;
    return `${marker}*${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`;
  });
  await ctx.reply(
    `📋 *Queue* \\(${state.queue.length} tracks\\)\n\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.callbackQuery("shuffle", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  if (state.queue.length < 2) {
    await ctx.answerCallbackQuery("Need at least 2 tracks!");
    return;
  }
  shuffleQueue(chatId);
  await ctx.answerCallbackQuery("🔀 Queue shuffled!");
});

bot.callbackQuery("loop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.answerCallbackQuery(state.loop ? "🔁 Loop ON" : "🔁 Loop OFF");
});

bot.callbackQuery("loopqueue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.answerCallbackQuery(state.loopQueue ? "🔂 Loop Queue ON" : "🔂 Loop Queue OFF");
});

const YOUTUBE_REGEX = /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//;

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  const chatId = ctx.chat.id;
  const { id: userId, name: userName } = await resolveUserName(ctx);

  if (text.startsWith("/")) return;

  const isUrl = YOUTUBE_REGEX.test(text);
  const loadingMsg = await ctx.reply(isUrl ? "⏳ Loading track..." : "🔍 Searching...");

  try {
    const results = await searchYouTube(text);

    if (!results.length || !results[0]) {
      await ctx.api.editMessageText(chatId, loadingMsg.message_id, "❌ Nothing found\\. Try a different name\\.", {
        parse_mode: "MarkdownV2",
      });
      return;
    }

    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

    if (isUrl) {
      const track: Track = { ...results[0], requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const queuePos = addToQueue(chatId, track);
      if (!state.isPlaying) {
        state.currentIndex = queuePos;
        state.isPlaying = true;
        await ctx.reply(`✅ Playing: *${escMd(track.title)}*`, { parse_mode: "MarkdownV2" });
        playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
      } else {
        await ctx.reply(
          `✅ Added: *${escMd(track.title)}* — #${queuePos + 1} in queue`,
          { parse_mode: "MarkdownV2" }
        );
      }
      return;
    }

    if (results.length === 1) {
      const track: Track = { ...results[0]!, requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const queuePos = addToQueue(chatId, track);
      if (!state.isPlaying) {
        state.currentIndex = queuePos;
        state.isPlaying = true;
        playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
      } else {
        await ctx.reply(
          `✅ Added: *${escMd(track.title)}* — #${queuePos + 1} in queue`,
          { parse_mode: "MarkdownV2" }
        );
      }
      return;
    }

    pendingSearches.set(chatId, results);
    const keyboard = new InlineKeyboard();
    results.forEach((_, i) => keyboard.text(`${i + 1}`, `search_pick:${i}`));

    const lines = results
      .map((r, i) => `${i + 1}\\. *${escMd(r.title)}* \\(${escMd(r.durationStr)}\\)`)
      .join("\n");

    await ctx.reply(`🔍 Pick a track:\n\n${lines}`, {
      parse_mode: "MarkdownV2",
      reply_markup: keyboard,
    });
  } catch (err) {
    logger.error({ err }, "message handler error");
    await ctx.api
      .editMessageText(chatId, loadingMsg.message_id, "❌ Something went wrong\\. Please try again\\.", {
        parse_mode: "MarkdownV2",
      })
      .catch(() => {});
  }
});

bot.callbackQuery(/^search_pick:(\d+)$/, async (ctx) => {
  const chatId = ctx.chat!.id;
  const index = parseInt(ctx.match![1]!);
  const { id: userId, name: userName } = await resolveUserName(ctx);

  const results = pendingSearches.get(chatId);
  if (!results?.[index]) {
    await ctx.answerCallbackQuery("Search expired, please try again.");
    return;
  }

  const track: Track = { ...results[index]!, requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const queuePos = addToQueue(chatId, track);

  await ctx.editMessageText(
    `✅ Added: *${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`,
    { parse_mode: "MarkdownV2" }
  );
  await ctx.answerCallbackQuery();
  pendingSearches.delete(chatId);

  if (!state.isPlaying) {
    state.currentIndex = queuePos;
    state.isPlaying = true;
    playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
  } else {
    await ctx.reply(`📋 Position in queue: #${queuePos + 1}`);
  }
});

bot.catch((err) => {
  logger.error({ err: err.error, ctx: err.ctx?.update }, "Bot error");
});

export async function startBot(): Promise<void> {
  logger.info("Starting Telegram music bot...");
  bot.start({
    onStart(info) {
      logger.info({ username: info.username }, "Bot started");
    },
  });
}

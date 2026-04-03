import { Bot, InlineKeyboard } from "grammy";
import { logger } from "../lib/logger.js";
import {
  getState,
  addToQueue,
  clearQueue,
  shuffleQueue,
  skipTrack,
  prevTrack,
  getCurrentTrack,
  type Track,
  formatDuration,
} from "./queue.js";
import {
  searchYouTube,
  playNext,
  escMd,
  playerCards,
  clearPlayerCard,
  stopProgressTimer,
  updatePlayerProgress,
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

bot.command("start", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot*\n\n` +
      `Just type a song name or paste a YouTube link — I'll find and play it\\!\n\n` +
      `*Player controls appear automatically\\.*\n` +
      `⏮ Previous  ·  ⏭ Skip  ·  ⏹ Stop\n` +
      `🔁 Loop  ·  🔂 Loop Queue  ·  🔀 Shuffle\n\n` +
      `*Commands:*\n` +
      `/skip — Skip current track\n` +
      `/stop — Stop \\& clear queue\n` +
      `/queue — Show queue\n` +
      `/np — Now playing\n` +
      `/shuffle — Shuffle queue\n` +
      `/loop — Toggle loop\n` +
      `/remove \\<n\\> — Remove by position`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `🎵 *How to use*\n\n` +
      `*Type any song name* and I'll play it\\!\n` +
      `You can also paste a YouTube URL directly\\.\n\n` +
      `The player card shows up automatically with controls\\.\n\n` +
      `*/skip* — Skip current track\n` +
      `*/stop* — Stop and clear queue\n` +
      `*/queue* — Current queue\n` +
      `*/np* — Now playing info\n` +
      `*/shuffle* — Shuffle upcoming tracks\n` +
      `*/loop* — Loop current track\n` +
      `*/loopqueue* — Loop entire queue\n` +
      `*/remove \\<n\\>* — Remove track by number`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command(["skip", "s"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (!state.isPlaying) {
    await ctx.reply("❌ Nothing is playing right now.");
    return;
  }
  const current = getCurrentTrack(chatId);
  state.isPlaying = false;
  stopProgressTimer(chatId);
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
  stopProgressTimer(chatId);
  const queueLen = state.queue.length;
  clearQueue(chatId);
  await clearPlayerCard(bot, chatId, `⏹ Stopped. Cleared ${queueLen} track${queueLen !== 1 ? "s" : ""} from queue.`);
});

bot.command(["queue", "q"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length === 0) {
    await ctx.reply("📋 Queue is empty. Just type a song name to start!");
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
    .slice(Math.max(0, state.currentIndex))
    .reduce((sum, t) => sum + t.duration, 0);
  const flags: string[] = [];
  if (state.loop) flags.push("🔁 Loop");
  if (state.loopQueue) flags.push("🔂 Loop Queue");
  await ctx.reply(
    `📋 *Queue* — ${state.queue.length} track${state.queue.length !== 1 ? "s" : ""}\n` +
      `⏱ Remaining: ${escMd(formatDuration(totalDuration))}\n` +
      (flags.length ? `${escMd(flags.join("  "))}\n` : "") +
      `\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("shuffle", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length < 2) {
    await ctx.reply("❌ Need at least 2 tracks to shuffle.");
    return;
  }
  shuffleQueue(chatId);
  await ctx.reply("🔀 Queue shuffled!");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.command("loop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.reply(state.loop ? "🔁 Loop: ON — current track will repeat" : "🔁 Loop: OFF");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.command("loopqueue", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.reply(state.loopQueue ? "🔂 Loop Queue: ON — queue will repeat" : "🔂 Loop Queue: OFF");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.command(["np", "nowplaying"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const track = getCurrentTrack(chatId);
  if (!track || !state.isPlaying) {
    await ctx.reply("❌ Nothing is playing right now.");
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
    await ctx.reply(`❓ Usage: /remove <number>  (use /queue to see track numbers)`);
    return;
  }
  const idx = pos - 1;
  if (idx === state.currentIndex) {
    await ctx.reply("❌ Can't remove the currently playing track. Use /skip instead.");
    return;
  }
  const [removed] = state.queue.splice(idx, 1);
  if (idx < state.currentIndex) state.currentIndex--;
  await ctx.reply(`🗑 Removed: *${escMd(removed?.title ?? "track")}*`, { parse_mode: "MarkdownV2" });
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.callbackQuery("noop", async (ctx) => {
  await ctx.answerCallbackQuery();
});

bot.callbackQuery("prev", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery("⏮ Previous");
  if (!state.isPlaying) return;
  state.isPlaying = false;
  stopProgressTimer(chatId);
  const track = prevTrack(chatId);
  if (!track) {
    await ctx.answerCallbackQuery("Already at the first track!");
    return;
  }
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
});

bot.callbackQuery("skip", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery("⏭ Skipped!");
  if (!state.isPlaying) return;
  state.isPlaying = false;
  stopProgressTimer(chatId);
  skipTrack(chatId);
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
});

bot.callbackQuery("stop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery("⏹ Stopped!");
  state.isPlaying = false;
  stopProgressTimer(chatId);
  const queueLen = state.queue.length;
  clearQueue(chatId);
  await clearPlayerCard(bot, chatId, `⏹ Stopped. Cleared ${queueLen} track${queueLen !== 1 ? "s" : ""} from queue.`);
});

bot.callbackQuery("loop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.answerCallbackQuery(state.loop ? "🔁 Loop ON" : "🔁 Loop OFF");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.callbackQuery("loopqueue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.answerCallbackQuery(state.loopQueue ? "🔂 Loop Queue ON" : "🔂 Loop Queue OFF");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.callbackQuery("shuffle", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  if (state.queue.length < 2) {
    await ctx.answerCallbackQuery("Need at least 2 tracks!");
    return;
  }
  shuffleQueue(chatId);
  await ctx.answerCallbackQuery("🔀 Shuffled!");
  await updatePlayerProgress(bot, chatId).catch(() => {});
});

bot.callbackQuery("queue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery();
  if (state.queue.length === 0) {
    await ctx.reply("📋 Queue is empty.");
    return;
  }
  const lines = state.queue.slice(0, 10).map((track, i) => {
    const marker = i === state.currentIndex ? "▶️ " : `${i + 1}\\. `;
    return `${marker}*${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`;
  });
  const extra = state.queue.length > 10 ? `\n_\\.\\.\\. and ${state.queue.length - 10} more_` : "";
  await ctx.reply(
    `📋 *Queue* \\(${state.queue.length} tracks\\)\n\n${lines.join("\n")}${extra}`,
    { parse_mode: "MarkdownV2" }
  );
});

const YOUTUBE_REGEX = /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//;

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  const chatId = ctx.chat.id;
  const { id: userId, name: userName } = await resolveUserName(ctx);

  if (text.startsWith("/")) return;

  const isUrl = YOUTUBE_REGEX.test(text);
  const loadingMsg = await ctx.reply(isUrl ? "⏳ Loading track…" : "🔍 Searching…");

  try {
    const results = await searchYouTube(text);

    if (!results.length || !results[0]) {
      await ctx.api.editMessageText(chatId, loadingMsg.message_id, "❌ Nothing found. Try a different name.");
      return;
    }

    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

    if (isUrl || results.length === 1) {
      const track: Track = { ...results[0]!, requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const queuePos = addToQueue(chatId, track);
      if (!state.isPlaying) {
        state.currentIndex = queuePos;
        state.isPlaying = true;
        playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
      } else {
        await ctx.reply(
          `✅ Added to queue: *${escMd(track.title)}*  \\(#${queuePos + 1}\\)`,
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
      .editMessageText(chatId, loadingMsg.message_id, "❌ Something went wrong. Please try again.")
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
    await ctx.reply(`📋 Added to queue at position #${queuePos + 1}`);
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

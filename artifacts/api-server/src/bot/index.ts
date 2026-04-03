import { Bot, InlineKeyboard } from "grammy";
import { logger } from "../lib/logger.js";
import {
  getState,
  addToQueue,
  clearQueue,
  shuffleQueue,
  getCurrentTrack,
  type Track,
  formatDuration,
  extractVideoId,
} from "./queue.js";
import {
  searchYouTube,
  playNext,
  escMd,
  playerCards,
  clearPlayerCard,
  stopProgressTimer,
  updatePlayerCard,
  buildPlayerCaption,
  buildPlayerKeyboard,
} from "./player.js";
import {
  addLike,
  removeLike,
  getLikes,
  isLiked,
  clearLikes,
} from "./likes.js";

const token = process.env["TELEGRAM_BOT_TOKEN"];
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");

export const bot = new Bot(token);

const pendingSearches = new Map<number, Track[]>();

function resolveUser(ctx: any): { id: string; name: string } {
  const from = ctx.from;
  const id = String(from?.id ?? "unknown");
  const name = from?.first_name
    ? `${from.first_name}${from.last_name ? " " + from.last_name : ""}`
    : from?.username ?? "Someone";
  return { id, name };
}

/** Start playing: set currentIndex and call playNext */
function startPlaying(chatId: number, index: number): void {
  const state = getState(chatId);
  state.currentIndex = index;
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
}

// ─── /start ────────────────────────────────────────────────────────────────────
bot.command("start", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot*\n\n` +
      `Just type a song name and I'll play it\\!\n` +
      `Or paste a YouTube link directly\\.\n\n` +
      `*Player controls appear automatically with every track\\.*\n\n` +
      `*Commands:*\n` +
      `/mylist — Your liked songs\n` +
      `/queue — Current queue\n` +
      `/skip — Skip track\n` +
      `/stop — Stop \\& clear\n` +
      `/np — Now playing\n` +
      `/shuffle — Shuffle queue\n` +
      `/loop — Toggle loop\n` +
      `/remove \\<n\\> — Remove from queue`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `🎵 *How to use*\n\n` +
      `*Type any song name* to search and play\\.\n` +
      `*Paste a YouTube URL* to play directly\\.\n\n` +
      `*Player buttons:*\n` +
      `⏮ Previous  ⏭ Skip  ⏹ Stop\n` +
      `❤️ Like  🔁 Loop  🔂 Loop Queue  🔀 Shuffle\n\n` +
      `*Commands:*\n` +
      `/mylist — View \\& play your liked songs\n` +
      `/queue — Show current queue\n` +
      `/skip — Skip current track\n` +
      `/stop — Stop and clear queue\n` +
      `/np — Show now playing\n` +
      `/shuffle — Shuffle upcoming tracks\n` +
      `/loop — Toggle loop current track\n` +
      `/loopqueue — Toggle loop entire queue\n` +
      `/remove \\<n\\> — Remove track by queue number\n` +
      `/clearlist — Clear your liked songs`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /mylist ───────────────────────────────────────────────────────────────────
bot.command("mylist", async (ctx) => {
  const chatId = ctx.chat.id;
  const { id: userId } = resolveUser(ctx);
  const likes = getLikes(userId);

  if (likes.length === 0) {
    await ctx.reply(
      `💔 Your list is empty\\.\n\nTap ❤️ on the player to save songs here\\.`,
      { parse_mode: "MarkdownV2" }
    );
    return;
  }

  const keyboard = new InlineKeyboard();
  const lines: string[] = [];

  likes.slice(0, 10).forEach((track, i) => {
    lines.push(`${i + 1}\\. *${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`);
    keyboard.text(`▶️ ${i + 1}`, `mylist_play:${i}`);
    if ((i + 1) % 5 === 0) keyboard.row();
  });

  keyboard.row().text("▶️ Play all", "mylist_playall");
  if (likes.length > 10) {
    lines.push(`_\\.\\.\\. and ${likes.length - 10} more_`);
  }

  await ctx.reply(
    `❤️ *My List* — ${likes.length} track${likes.length !== 1 ? "s" : ""}\n\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2", reply_markup: keyboard }
  );
});

bot.callbackQuery(/^mylist_play:(\d+)$/, async (ctx) => {
  const chatId = ctx.chat!.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  const index = parseInt(ctx.match![1]!);
  const likes = getLikes(userId);
  const track = likes[index];
  if (!track) { await ctx.answerCallbackQuery("Track not found."); return; }

  const enriched: Track = { ...track, requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const queuePos = addToQueue(chatId, enriched);
  await ctx.answerCallbackQuery("▶️ Added to queue!");
  await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => {});

  if (!state.isPlaying) {
    startPlaying(chatId, queuePos);
  } else {
    await ctx.reply(
      `✅ Added: *${escMd(track.title)}* — #${queuePos + 1} in queue`,
      { parse_mode: "MarkdownV2" }
    );
  }
});

bot.callbackQuery("mylist_playall", async (ctx) => {
  const chatId = ctx.chat!.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  const likes = getLikes(userId);
  if (likes.length === 0) { await ctx.answerCallbackQuery("List is empty!"); return; }

  const state = getState(chatId);
  const wasPlaying = state.isPlaying;
  const startIndex = state.queue.length;

  likes.forEach((track) => {
    addToQueue(chatId, { ...track, requestedBy: userId, requestedByName: userName });
  });

  await ctx.answerCallbackQuery(`▶️ Added ${likes.length} tracks!`);
  await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => {});
  await ctx.reply(`✅ Added ${likes.length} tracks from My List to queue\\.`, { parse_mode: "MarkdownV2" });

  if (!wasPlaying) {
    startPlaying(chatId, startIndex);
  }
});

bot.command("clearlist", async (ctx) => {
  const { id: userId } = resolveUser(ctx);
  clearLikes(userId);
  await ctx.reply("🗑 Your list has been cleared.");
});

// ─── /skip ─────────────────────────────────────────────────────────────────────
bot.command(["skip", "s"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (!state.isPlaying) { await ctx.reply("❌ Nothing is playing right now."); return; }
  const current = getCurrentTrack(chatId);
  const nextIndex = state.currentIndex + 1;

  state.isPlaying = false;
  stopProgressTimer(chatId);

  if (nextIndex < state.queue.length) {
    await ctx.reply(`⏭ Skipped: *${escMd(current?.title ?? "track")}*`, { parse_mode: "MarkdownV2" });
    startPlaying(chatId, nextIndex);
  } else {
    clearQueue(chatId);
    await clearPlayerCard(bot, chatId, "⏭ Skipped. Queue is now empty.");
  }
});

// ─── /stop ─────────────────────────────────────────────────────────────────────
bot.command("stop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.isPlaying = false;
  stopProgressTimer(chatId);
  const n = state.queue.length;
  clearQueue(chatId);
  await clearPlayerCard(bot, chatId, `⏹ Stopped. Cleared ${n} track${n !== 1 ? "s" : ""} from queue.`);
});

// ─── /queue ────────────────────────────────────────────────────────────────────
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
    if (i >= maxShow) {
      if (i === maxShow) lines.push(`_\\.\\.\\. and ${state.queue.length - maxShow} more_`);
      return;
    }
    const marker = i === state.currentIndex ? "▶️ " : i < state.currentIndex ? "✅ " : `${i + 1}\\. `;
    lines.push(`${marker}*${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`);
  });
  const remaining = state.queue.slice(Math.max(0, state.currentIndex));
  const total = remaining.reduce((s, t) => s + t.duration, 0);
  const flags = [state.loop && "🔁 Loop", state.loopQueue && "🔂 Loop Queue"].filter(Boolean);
  await ctx.reply(
    `📋 *Queue* — ${state.queue.length} track${state.queue.length !== 1 ? "s" : ""}\n` +
      `⏱ Remaining: ${escMd(formatDuration(total))}\n` +
      (flags.length ? `${escMd(flags.join("  "))}\n` : "") +
      `\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /shuffle ──────────────────────────────────────────────────────────────────
bot.command("shuffle", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length < 2) { await ctx.reply("❌ Need at least 2 tracks to shuffle."); return; }
  shuffleQueue(chatId);
  await ctx.reply("🔀 Queue shuffled!");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

// ─── /loop ─────────────────────────────────────────────────────────────────────
bot.command("loop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.reply(state.loop ? "🔁 Loop: ON" : "🔁 Loop: OFF");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

bot.command("loopqueue", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.reply(state.loopQueue ? "🔂 Loop Queue: ON" : "🔂 Loop Queue: OFF");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

// ─── /np ───────────────────────────────────────────────────────────────────────
bot.command(["np", "nowplaying"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const track = getCurrentTrack(chatId);
  if (!track || !state.isPlaying) { await ctx.reply("❌ Nothing is playing right now."); return; }
  await ctx.reply(
    `🎵 *Now Playing*\n\n*${escMd(track.title)}*\n⏱ ${escMd(track.durationStr)}\n` +
      `👤 ${escMd(track.requestedByName)}\n📋 Track ${state.currentIndex + 1}/${state.queue.length}`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /remove ───────────────────────────────────────────────────────────────────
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
  await updatePlayerCard(bot, chatId).catch(() => {});
});

// ─── Inline player buttons ─────────────────────────────────────────────────────
bot.callbackQuery("noop", async (ctx) => { await ctx.answerCallbackQuery(); });

bot.callbackQuery("prev", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  if (state.currentIndex <= 0) { await ctx.answerCallbackQuery("Already at the first track!"); return; }
  await ctx.answerCallbackQuery("⏮ Previous");
  state.isPlaying = false;
  stopProgressTimer(chatId);
  startPlaying(chatId, state.currentIndex - 1);
});

bot.callbackQuery("skip", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  const nextIndex = state.currentIndex + 1;
  await ctx.answerCallbackQuery("⏭ Skipped!");
  state.isPlaying = false;
  stopProgressTimer(chatId);
  if (nextIndex < state.queue.length) {
    startPlaying(chatId, nextIndex);
  } else {
    clearQueue(chatId);
    await clearPlayerCard(bot, chatId, "✅ Queue finished! Just type a song name to play more.");
  }
});

bot.callbackQuery("stop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery("⏹ Stopped!");
  state.isPlaying = false;
  stopProgressTimer(chatId);
  const n = state.queue.length;
  clearQueue(chatId);
  await clearPlayerCard(bot, chatId, `⏹ Stopped. Cleared ${n} track${n !== 1 ? "s" : ""} from queue.`);
});

bot.callbackQuery("like", async (ctx) => {
  const { id: userId } = resolveUser(ctx);
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  const track = state.queue[state.currentIndex];
  if (!track) { await ctx.answerCallbackQuery("❌ Nothing is playing!"); return; }

  if (isLiked(userId, track.url)) {
    removeLike(userId, track.url);
    await ctx.answerCallbackQuery("💔 Removed from My List");
  } else {
    addLike(userId, track);
    await ctx.answerCallbackQuery("❤️ Added to My List!");
  }
});

bot.callbackQuery("loop", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.answerCallbackQuery(state.loop ? "🔁 Loop ON" : "🔁 Loop OFF");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

bot.callbackQuery("loopqueue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.answerCallbackQuery(state.loopQueue ? "🔂 Loop Queue ON" : "🔂 Loop Queue OFF");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

bot.callbackQuery("shuffle", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  if (state.queue.length < 2) { await ctx.answerCallbackQuery("Need at least 2 tracks!"); return; }
  shuffleQueue(chatId);
  await ctx.answerCallbackQuery("🔀 Queue shuffled!");
  await updatePlayerCard(bot, chatId).catch(() => {});
});

bot.callbackQuery("queue", async (ctx) => {
  const chatId = ctx.chat!.id;
  const state = getState(chatId);
  await ctx.answerCallbackQuery();
  if (state.queue.length === 0) { await ctx.reply("📋 Queue is empty."); return; }
  const lines = state.queue.slice(0, 10).map((t, i) => {
    const marker = i === state.currentIndex ? "▶️ " : `${i + 1}\\. `;
    return `${marker}*${escMd(t.title)}* \\(${escMd(t.durationStr)}\\)`;
  });
  const extra = state.queue.length > 10 ? `\n_\\.\\.\\. and ${state.queue.length - 10} more_` : "";
  await ctx.reply(
    `📋 *Queue* \\(${state.queue.length} tracks\\)\n\n${lines.join("\n")}${extra}`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── Search results selection ──────────────────────────────────────────────────
bot.callbackQuery(/^search_pick:(\d+)$/, async (ctx) => {
  const chatId = ctx.chat!.id;
  const idx = parseInt(ctx.match![1]!);
  const { id: userId, name: userName } = resolveUser(ctx);
  const results = pendingSearches.get(chatId);
  if (!results?.[idx]) { await ctx.answerCallbackQuery("Search expired, try again."); return; }

  const track: Track = { ...results[idx]!, requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const queuePos = addToQueue(chatId, track);

  await ctx.editMessageText(
    `✅ *${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`,
    { parse_mode: "MarkdownV2" }
  );
  await ctx.answerCallbackQuery();
  pendingSearches.delete(chatId);

  if (!state.isPlaying) {
    startPlaying(chatId, queuePos);
  } else {
    await ctx.reply(`📋 Added to queue at #${queuePos + 1}`);
  }
});

// ─── Plain text → search & play ───────────────────────────────────────────────
const YOUTUBE_REGEX = /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//;

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  const chatId = ctx.chat.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  if (text.startsWith("/")) return;

  const isUrl = YOUTUBE_REGEX.test(text);
  const loadingMsg = await ctx.reply(isUrl ? "⏳ Loading track…" : "🔍 Searching…");

  try {
    const results = await searchYouTube(text);
    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

    if (!results.length || !results[0]) {
      await ctx.reply("❌ Nothing found. Try a different name.");
      return;
    }

    if (isUrl || results.length === 1) {
      const track: Track = { ...results[0]!, requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const queuePos = addToQueue(chatId, track);
      if (!state.isPlaying) {
        startPlaying(chatId, queuePos);
      } else {
        await ctx.reply(
          `✅ Added: *${escMd(track.title)}*  \\(#${queuePos + 1} in queue\\)`,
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
    await ctx.reply("❌ Something went wrong. Please try again.").catch(() => {});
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

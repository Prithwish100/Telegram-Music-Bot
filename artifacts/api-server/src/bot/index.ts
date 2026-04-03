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
} from "./queue.js";
import { searchYouTube, playNext, escMd, trackByMessage } from "./player.js";
import { addLike, removeLike, getLikes, isLiked, clearLikes } from "./likes.js";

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

function startPlaying(chatId: number, index: number): void {
  const state = getState(chatId);
  state.currentIndex = index;
  state.isPlaying = true;
  playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
}

// ─── /start & /help ────────────────────────────────────────────────────────────
bot.command("start", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot*\n\n` +
      `Just type a song name and I'll play it\\!\n` +
      `Or paste a YouTube link directly\\.\n\n` +
      `*/mylist* — Your liked songs\n` +
      `*/queue* — Current queue\n` +
      `*/skip* — Skip track\n` +
      `*/stop* — Stop \\& clear\n` +
      `*/np* — Now playing\n` +
      `*/like* — Like current track\n` +
      `*/shuffle* — Shuffle queue`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `🎵 *Commands*\n\n` +
      `Type a song name to play\\.\n\n` +
      `/skip — Skip current track\n` +
      `/stop — Stop and clear queue\n` +
      `/queue — Show current queue\n` +
      `/np — Now playing\n` +
      `/like — Like current track\n` +
      `/mylist — Your liked songs\n` +
      `/clearlist — Clear your liked songs\n` +
      `/shuffle — Shuffle queue\n` +
      `/loop — Toggle loop\n` +
      `/loopqueue — Toggle loop queue\n` +
      `/remove \\<n\\> — Remove track by number`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /skip ─────────────────────────────────────────────────────────────────────
bot.command(["skip", "s"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (!state.isPlaying) { await ctx.reply("❌ Nothing is playing."); return; }
  const current = getCurrentTrack(chatId);
  const nextIndex = state.currentIndex + 1;
  state.isPlaying = false;
  if (nextIndex < state.queue.length) {
    await ctx.reply(`⏭ Skipped: *${escMd(current?.title ?? "track")}*`, { parse_mode: "MarkdownV2" });
    startPlaying(chatId, nextIndex);
  } else {
    clearQueue(chatId);
    await ctx.reply("⏭ Skipped. Queue is now empty.");
  }
});

// ─── /stop ─────────────────────────────────────────────────────────────────────
bot.command("stop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.isPlaying = false;
  const n = state.queue.length;
  clearQueue(chatId);
  await ctx.reply(`⏹ Stopped. Cleared ${n} track${n !== 1 ? "s" : ""}.`);
});

// ─── /queue ────────────────────────────────────────────────────────────────────
bot.command(["queue", "q"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length === 0) { await ctx.reply("📋 Queue is empty."); return; }
  const lines: string[] = [];
  state.queue.forEach((t, i) => {
    if (i >= 10) { if (i === 10) lines.push(`_\\.\\.\\. and ${state.queue.length - 10} more_`); return; }
    const marker = i === state.currentIndex ? "▶️ " : i < state.currentIndex ? "✅ " : `${i + 1}\\. `;
    lines.push(`${marker}*${escMd(t.title)}* \\(${escMd(t.durationStr)}\\)`);
  });
  const remaining = state.queue.slice(Math.max(0, state.currentIndex));
  const total = remaining.reduce((s, t) => s + t.duration, 0);
  const flags = [state.loop && "🔁", state.loopQueue && "🔂"].filter(Boolean).join("  ");
  await ctx.reply(
    `📋 *Queue* — ${state.queue.length} tracks  ⏱ ${escMd(formatDuration(total))}${flags ? `  ${escMd(flags)}` : ""}\n\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /np ───────────────────────────────────────────────────────────────────────
bot.command(["np", "nowplaying"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const track = getCurrentTrack(chatId);
  if (!track || !state.isPlaying) { await ctx.reply("❌ Nothing is playing."); return; }
  await ctx.reply(
    `🎵 *${escMd(track.title)}*\n⏱ ${escMd(track.durationStr)}\n👤 ${escMd(track.requestedByName)}\n📋 ${state.currentIndex + 1}/${state.queue.length}`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── /like ─────────────────────────────────────────────────────────────────────
bot.command("like", async (ctx) => {
  const chatId = ctx.chat.id;
  const { id: userId } = resolveUser(ctx);
  const state = getState(chatId);
  const track = getCurrentTrack(chatId);
  if (!track) { await ctx.reply("❌ Nothing is playing."); return; }
  if (isLiked(userId, track.url)) {
    removeLike(userId, track.url);
    await ctx.reply(`💔 Removed from My List: *${escMd(track.title)}*`, { parse_mode: "MarkdownV2" });
  } else {
    addLike(userId, track);
    await ctx.reply(`❤️ Added to My List: *${escMd(track.title)}*`, { parse_mode: "MarkdownV2" });
  }
});

// ❤️ button on audio messages
bot.callbackQuery(/^love:(-?\d+)$/, async (ctx) => {
  const { id: userId } = resolveUser(ctx);
  const chatId = ctx.chat!.id;
  const msgId = ctx.callbackQuery.message?.message_id;
  if (!msgId) { await ctx.answerCallbackQuery("Couldn't find this track."); return; }

  const track = trackByMessage.get(`${chatId}:${msgId}`);
  if (!track) { await ctx.answerCallbackQuery("Track info expired."); return; }

  if (isLiked(userId, track.url)) {
    removeLike(userId, track.url);
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text("🤍", `love:${chatId}`) });
    await ctx.answerCallbackQuery("💔 Removed from My List");
  } else {
    addLike(userId, track);
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text("❤️", `love:${chatId}`) });
    await ctx.answerCallbackQuery("❤️ Added to My List!");
  }
});

// ─── /mylist ───────────────────────────────────────────────────────────────────
bot.command("mylist", async (ctx) => {
  const chatId = ctx.chat.id;
  const { id: userId } = resolveUser(ctx);
  const likes = getLikes(userId);
  if (likes.length === 0) {
    await ctx.reply("💔 Your list is empty\\. Use /like to save songs\\.", { parse_mode: "MarkdownV2" });
    return;
  }
  const keyboard = new InlineKeyboard();
  const lines = likes.slice(0, 10).map((t, i) => {
    keyboard.text(`▶️ ${i + 1}`, `ml:${i}`);
    if ((i + 1) % 5 === 0) keyboard.row();
    return `${i + 1}\\. *${escMd(t.title)}* \\(${escMd(t.durationStr)}\\)`;
  });
  keyboard.row().text("▶️ Play all", "ml:all");
  if (likes.length > 10) lines.push(`_\\.\\.\\. and ${likes.length - 10} more_`);
  await ctx.reply(
    `❤️ *My List* — ${likes.length} track${likes.length !== 1 ? "s" : ""}\n\n${lines.join("\n")}`,
    { parse_mode: "MarkdownV2", reply_markup: keyboard }
  );
});

bot.callbackQuery(/^ml:(\d+)$/, async (ctx) => {
  const chatId = ctx.chat!.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  const likes = getLikes(userId);
  const track = likes[parseInt(ctx.match![1]!)];
  if (!track) { await ctx.answerCallbackQuery("Not found."); return; }
  const enriched: Track = { ...track, requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const pos = addToQueue(chatId, enriched);
  await ctx.answerCallbackQuery("▶️ Added!");
  if (!state.isPlaying) {
    startPlaying(chatId, pos);
  } else {
    await ctx.reply(`✅ Added: *${escMd(track.title)}* — #${pos + 1}`, { parse_mode: "MarkdownV2" });
  }
});

bot.callbackQuery("ml:all", async (ctx) => {
  const chatId = ctx.chat!.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  const likes = getLikes(userId);
  if (!likes.length) { await ctx.answerCallbackQuery("List is empty!"); return; }
  const state = getState(chatId);
  const wasPlaying = state.isPlaying;
  const startIndex = state.queue.length;
  likes.forEach((t) => addToQueue(chatId, { ...t, requestedBy: userId, requestedByName: userName }));
  await ctx.answerCallbackQuery(`▶️ Added ${likes.length} tracks!`);
  await ctx.reply(`✅ Added ${likes.length} tracks from My List.`);
  if (!wasPlaying) startPlaying(chatId, startIndex);
});

// ─── /shuffle /loop /loopqueue /remove /clearlist ──────────────────────────────
bot.command("shuffle", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  if (state.queue.length < 2) { await ctx.reply("❌ Need at least 2 tracks."); return; }
  shuffleQueue(chatId);
  await ctx.reply("🔀 Queue shuffled!");
});

bot.command("loop", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loop = !state.loop;
  if (state.loop) state.loopQueue = false;
  await ctx.reply(state.loop ? "🔁 Loop: ON" : "🔁 Loop: OFF");
});

bot.command("loopqueue", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.reply(state.loopQueue ? "🔂 Loop Queue: ON" : "🔂 Loop Queue: OFF");
});

bot.command("remove", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const pos = parseInt(ctx.match?.trim() ?? "");
  if (isNaN(pos) || pos < 1 || pos > state.queue.length) {
    await ctx.reply("❓ Usage: /remove <number>"); return;
  }
  const idx = pos - 1;
  if (idx === state.currentIndex) { await ctx.reply("❌ Use /skip to remove the current track."); return; }
  const [removed] = state.queue.splice(idx, 1);
  if (idx < state.currentIndex) state.currentIndex--;
  await ctx.reply(`🗑 Removed: *${escMd(removed?.title ?? "track")}*`, { parse_mode: "MarkdownV2" });
});

bot.command("clearlist", async (ctx) => {
  const { id: userId } = resolveUser(ctx);
  clearLikes(userId);
  await ctx.reply("🗑 Your list has been cleared.");
});

// ─── Search pick ────────────────────────────────────────────────────────────────
bot.callbackQuery(/^search_pick:(\d+)$/, async (ctx) => {
  const chatId = ctx.chat!.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  const results = pendingSearches.get(chatId);
  const track = results?.[parseInt(ctx.match![1]!)];
  if (!track) { await ctx.answerCallbackQuery("Search expired."); return; }
  const enriched: Track = { ...track, requestedBy: userId, requestedByName: userName };
  const state = getState(chatId);
  const pos = addToQueue(chatId, enriched);
  await ctx.editMessageText(`✅ *${escMd(track.title)}*`, { parse_mode: "MarkdownV2" });
  await ctx.answerCallbackQuery();
  pendingSearches.delete(chatId);
  if (!state.isPlaying) { startPlaying(chatId, pos); }
  else { await ctx.reply(`📋 Added at #${pos + 1}`); }
});

// ─── Plain text → search & play ───────────────────────────────────────────────
const YOUTUBE_REGEX = /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//;

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  const chatId = ctx.chat.id;
  const { id: userId, name: userName } = resolveUser(ctx);
  if (text.startsWith("/")) return;

  const isUrl = YOUTUBE_REGEX.test(text);
  const loadingMsg = await ctx.reply(isUrl ? "⏳ Loading…" : "🔍 Searching…");

  try {
    const results = await searchYouTube(text);
    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

    if (!results.length || !results[0]) { await ctx.reply("❌ Nothing found."); return; }

    if (isUrl || results.length === 1) {
      const track: Track = { ...results[0]!, requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const pos = addToQueue(chatId, track);
      if (!state.isPlaying) { startPlaying(chatId, pos); }
      else { await ctx.reply(`✅ Added: *${escMd(track.title)}*  \\(#${pos + 1}\\)`, { parse_mode: "MarkdownV2" }); }
      return;
    }

    pendingSearches.set(chatId, results);
    const keyboard = new InlineKeyboard();
    results.forEach((_, i) => keyboard.text(`${i + 1}`, `search_pick:${i}`));
    const lines = results.map((r, i) => `${i + 1}\\. *${escMd(r.title)}* \\(${escMd(r.durationStr)}\\)`).join("\n");
    await ctx.reply(`🔍 Pick a track:\n\n${lines}`, { parse_mode: "MarkdownV2", reply_markup: keyboard });
  } catch (err) {
    logger.error({ err }, "message handler error");
    await ctx.reply("❌ Something went wrong.").catch(() => {});
  }
});

bot.catch((err) => {
  logger.error({ err: err.error, ctx: err.ctx?.update }, "Bot error");
});

export async function startBot(): Promise<void> {
  logger.info("Starting Telegram music bot...");
  bot.start({ onStart(info) { logger.info({ username: info.username }, "Bot started"); } });
}

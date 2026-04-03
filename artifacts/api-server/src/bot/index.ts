import { Bot, InlineKeyboard, session } from "grammy";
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
  downloadTrack,
  startPlayback,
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
  const name =
    from?.first_name
      ? `${from.first_name}${from.last_name ? " " + from.last_name : ""}`
      : from?.username ?? "Someone";
  return { id, name };
}

bot.command("start", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot*\n\n` +
      `Welcome\\! I can search and play music right here in Telegram\\.\n\n` +
      `*Commands:*\n` +
      `/play \\<song\\> — Search and play a song\n` +
      `/search \\<song\\> — Search without playing immediately\n` +
      `/queue — Show the current queue\n` +
      `/skip — Skip current track\n` +
      `/stop — Stop and clear the queue\n` +
      `/shuffle — Shuffle the queue\n` +
      `/loop — Toggle loop current track\n` +
      `/loopqueue — Toggle loop queue\n` +
      `/np — Show now playing\n` +
      `/help — Show this help message`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `🎵 *Music Bot Commands*\n\n` +
      `*/play* \\<song name or URL\\>\n` +
      `Search YouTube and add song to queue\n\n` +
      `*/search* \\<song name\\>\n` +
      `Show search results to pick from\n\n` +
      `*/queue* \\(or /q\\)\n` +
      `Show current queue\n\n` +
      `*/skip* \\(or /s\\)\n` +
      `Skip the current track\n\n` +
      `*/stop*\n` +
      `Stop playback and clear queue\n\n` +
      `*/shuffle*\n` +
      `Shuffle upcoming tracks\n\n` +
      `*/loop*\n` +
      `Toggle looping current track\n\n` +
      `*/loopqueue*\n` +
      `Toggle looping the entire queue\n\n` +
      `*/np*\n` +
      `Show the currently playing track\n\n` +
      `*/remove* \\<number\\>\n` +
      `Remove a track from the queue by position`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command(["play", "p"], async (ctx) => {
  const query = ctx.match?.trim();
  const chatId = ctx.chat.id;
  const { id: userId, name: userName } = await resolveUserName(ctx);

  if (!query) {
    const state = getState(chatId);
    if (!state.isPlaying && state.queue.length > 0) {
      await ctx.reply("▶️ Resuming queue...");
      await startPlayback(bot, chatId);
    } else {
      await ctx.reply("❓ Please provide a song name or YouTube URL\\.\nExample: `/play shape of you`", {
        parse_mode: "MarkdownV2",
      });
    }
    return;
  }

  const loadingMsg = await ctx.reply("🔍 Searching...");

  try {
    const results = await searchYouTube(query);
    if (results.length === 0) {
      await ctx.api.editMessageText(chatId, loadingMsg.message_id, "❌ No results found\\. Try a different search\\.", {
        parse_mode: "MarkdownV2",
      });
      return;
    }

    const track: Track = {
      ...results[0]!,
      requestedBy: userId,
      requestedByName: userName,
    };

    const state = getState(chatId);
    const queuePos = addToQueue(chatId, track);
    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

    if (!state.isPlaying) {
      state.currentIndex = queuePos;
      await ctx.reply(
        `✅ Added to queue: *${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`,
        { parse_mode: "MarkdownV2" }
      );
      state.isPlaying = true;
      playNext(bot, chatId).catch((err) =>
        logger.error({ err }, "playNext error")
      );
    } else {
      await ctx.reply(
        `✅ Added to queue: *${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)\n` +
          `📋 Position: #${queuePos + 1}`,
        { parse_mode: "MarkdownV2" }
      );
    }
  } catch (err) {
    logger.error({ err }, "play command error");
    await ctx.api
      .editMessageText(chatId, loadingMsg.message_id, "❌ Search failed\\. Please try again\\.", {
        parse_mode: "MarkdownV2",
      })
      .catch(() => ctx.reply("❌ Search failed\\. Please try again\\.", { parse_mode: "MarkdownV2" }));
  }
});

bot.command("search", async (ctx) => {
  const query = ctx.match?.trim();
  const chatId = ctx.chat.id;

  if (!query) {
    await ctx.reply("❓ Please provide a search query\\.\nExample: `/search bohemian rhapsody`", {
      parse_mode: "MarkdownV2",
    });
    return;
  }

  const loadingMsg = await ctx.reply("🔍 Searching YouTube...");

  try {
    const results = await searchYouTube(query);
    if (results.length === 0) {
      await ctx.api.editMessageText(chatId, loadingMsg.message_id, "❌ No results found\\.", {
        parse_mode: "MarkdownV2",
      });
      return;
    }

    pendingSearches.set(chatId, results);

    const keyboard = new InlineKeyboard();
    const lines = results
      .map((r, i) => `${i + 1}\\. *${escMd(r.title)}* \\(${escMd(r.durationStr)}\\)`)
      .join("\n");

    results.forEach((_, i) => {
      keyboard.text(`${i + 1}`, `search_pick:${i}`);
    });

    await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});
    await ctx.reply(`🔍 *Search results for:* ${escMd(query)}\n\n${lines}\n\nPick a track:`, {
      parse_mode: "MarkdownV2",
      reply_markup: keyboard,
    });
  } catch (err) {
    logger.error({ err }, "search command error");
    await ctx.api
      .editMessageText(chatId, loadingMsg.message_id, "❌ Search failed\\.", {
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
  if (!results || !results[index]) {
    await ctx.answerCallbackQuery("❌ Search expired, please search again.");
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

bot.command(["queue", "q"], async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);

  if (state.queue.length === 0) {
    await ctx.reply("📋 The queue is empty\\. Use /play to add songs\\!", {
      parse_mode: "MarkdownV2",
    });
    return;
  }

  const lines: string[] = [];
  const maxShow = 10;

  state.queue.forEach((track, i) => {
    const marker =
      i === state.currentIndex ? "▶️ " : i < state.currentIndex ? "✅ " : `${i + 1}\\. `;
    lines.push(`${marker}*${escMd(track.title)}* \\(${escMd(track.durationStr)}\\)`);
    if (i >= maxShow && i < state.queue.length - 1) {
      if (i === maxShow) lines.push(`_\\.\\.\\. and ${state.queue.length - maxShow - 1} more_`);
    }
  });

  const totalDuration = state.queue
    .slice(state.currentIndex < 0 ? 0 : state.currentIndex)
    .reduce((sum, t) => sum + t.duration, 0);

  const flags: string[] = [];
  if (state.loop) flags.push("🔁 Loop on");
  if (state.loopQueue) flags.push("🔂 Loop Queue on");

  const text =
    `📋 *Queue* — ${state.queue.length} tracks\n` +
    `⏱ Total: ${escMd(formatDuration(totalDuration))}\n` +
    (flags.length ? `${flags.join("  ")}\n` : "") +
    `\n` +
    lines.slice(0, maxShow + 1).join("\n");

  await ctx.reply(text, { parse_mode: "MarkdownV2" });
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
  await ctx.reply(`⏭ Skipped: *${escMd(current?.title ?? "current track")}*`, {
    parse_mode: "MarkdownV2",
  });
  skipTrack(chatId);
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

bot.command("shuffle", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);

  if (state.queue.length < 2) {
    await ctx.reply("❌ Need at least 2 tracks in queue to shuffle\\.", {
      parse_mode: "MarkdownV2",
    });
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
    state.loop ? "🔁 Loop mode: *ON* \\(current track repeats\\)" : "🔁 Loop mode: *OFF*",
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("loopqueue", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  state.loopQueue = !state.loopQueue;
  if (state.loopQueue) state.loop = false;
  await ctx.reply(
    state.loopQueue ? "🔂 Loop Queue: *ON* \\(queue repeats\\)" : "🔂 Loop Queue: *OFF*",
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
      `👤 Requested by ${escMd(track.requestedByName)}\n` +
      `📋 Track ${state.currentIndex + 1}/${state.queue.length}`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("remove", async (ctx) => {
  const chatId = ctx.chat.id;
  const state = getState(chatId);
  const arg = ctx.match?.trim();
  const pos = parseInt(arg ?? "");

  if (isNaN(pos) || pos < 1 || pos > state.queue.length) {
    await ctx.reply(
      `❓ Please provide a valid track number \\(1–${state.queue.length}\\)\\.\nUse /queue to see the list\\.`,
      { parse_mode: "MarkdownV2" }
    );
    return;
  }

  const idx = pos - 1;
  if (idx === state.currentIndex) {
    await ctx.reply("❌ Cannot remove the currently playing track\\. Use /skip instead\\.", {
      parse_mode: "MarkdownV2",
    });
    return;
  }

  const [removed] = state.queue.splice(idx, 1);
  if (idx < state.currentIndex) state.currentIndex--;

  await ctx.reply(
    `🗑 Removed: *${escMd(removed?.title ?? "track")}*`,
    { parse_mode: "MarkdownV2" }
  );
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
  await ctx.reply("⏹ Playback stopped and queue cleared\\.", { parse_mode: "MarkdownV2" });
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
    await ctx.answerCallbackQuery("Need at least 2 tracks to shuffle!");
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

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  if (
    text.startsWith("https://www.youtube.com/") ||
    text.startsWith("https://youtu.be/") ||
    text.startsWith("https://music.youtube.com/")
  ) {
    const { id: userId, name: userName } = await resolveUserName(ctx);
    const chatId = ctx.chat.id;
    const loadingMsg = await ctx.reply("🔍 Loading track info...");

    try {
      const results = await searchYouTube(text);
      if (!results[0]) throw new Error("No results");
      const track: Track = { ...results[0], requestedBy: userId, requestedByName: userName };
      const state = getState(chatId);
      const queuePos = addToQueue(chatId, track);
      await ctx.api.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});

      if (!state.isPlaying) {
        state.currentIndex = queuePos;
        state.isPlaying = true;
        await ctx.reply(`✅ Playing: *${escMd(track.title)}*`, { parse_mode: "MarkdownV2" });
        playNext(bot, chatId).catch((err) => logger.error({ err }, "playNext error"));
      } else {
        await ctx.reply(
          `✅ Added to queue: *${escMd(track.title)}* — Position #${queuePos + 1}`,
          { parse_mode: "MarkdownV2" }
        );
      }
    } catch {
      await ctx.api
        .editMessageText(chatId, loadingMsg.message_id, "❌ Could not load that URL\\.", {
          parse_mode: "MarkdownV2",
        })
        .catch(() => {});
    }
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

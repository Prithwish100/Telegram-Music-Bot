import { type Bot, InputFile, InlineKeyboard } from "grammy";
import { exec } from "child_process";
import { promisify } from "util";
import { unlink, existsSync } from "fs";
import path from "path";
import os from "os";
import {
  type Track,
  type ChatState,
  getState,
  getNextTrack,
  formatDuration,
  extractVideoId,
} from "./queue.js";
import { logger } from "../lib/logger.js";

const execAsync = promisify(exec);

interface PlayerCard {
  messageId: number;
  isPhoto: boolean;
}

export const playerCards = new Map<number, PlayerCard>();
const progressTimers = new Map<number, NodeJS.Timeout>();

export const playingMessages = playerCards;

export function escMd(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

function buildProgressBar(current: number, total: number): string {
  const len = 17;
  const filled = total > 0 ? Math.round((current / total) * len) : 0;
  const clipped = Math.min(filled, len);
  return "▬".repeat(clipped) + "🔘" + "▬".repeat(len - clipped);
}

function buildPlayerCaption(track: Track, state: ChatState): string {
  const elapsed = state.playStartTime > 0
    ? Math.min(Math.floor((Date.now() - state.playStartTime) / 1000), track.duration)
    : 0;
  const bar = buildProgressBar(elapsed, track.duration);
  const elapsedStr = formatDuration(elapsed);
  const qPos = state.currentIndex + 1;
  const qTotal = state.queue.length;

  const loopBadge = state.loop ? " 🔁" : state.loopQueue ? " 🔂" : "";

  return (
    `🎵 *Now Playing*${escMd(loopBadge)}\n\n` +
    `*${escMd(track.title)}*\n\n` +
    `${bar}\n` +
    `\`${escMd(elapsedStr)}\` ╱ \`${escMd(track.durationStr)}\`\n\n` +
    `👤 ${escMd(track.requestedByName)}  ·  📋 ${qPos}/${qTotal}`
  );
}

function buildPlayerKeyboard(state: ChatState): InlineKeyboard {
  const hasPrev = state.currentIndex > 0;
  const hasNext = state.currentIndex < state.queue.length - 1 || state.loopQueue;

  return new InlineKeyboard()
    .text(hasPrev ? "⏮" : "·", hasPrev ? "prev" : "noop")
    .text("⏭", "skip")
    .text("⏹", "stop")
    .row()
    .text(state.loop ? "🔁 ON" : "🔁", "loop")
    .text(state.loopQueue ? "🔂 ON" : "🔂", "loopqueue")
    .text("🔀", "shuffle")
    .row()
    .text(`📋 Queue  (${state.queue.length} tracks)`, "queue");
}

function getThumbUrl(track: Track): string {
  const id = track.videoId || extractVideoId(track.url);
  if (id) return `https://img.youtube.com/vi/${id}/hqdefault.jpg`;
  return track.thumbnail;
}

export async function showPlayerCard(
  bot: Bot,
  chatId: number,
  track: Track
): Promise<void> {
  const state = getState(chatId);
  const caption = buildPlayerCaption(track, state);
  const keyboard = buildPlayerKeyboard(state);
  const thumbUrl = getThumbUrl(track);

  const existing = playerCards.get(chatId);

  if (existing) {
    try {
      if (existing.isPhoto) {
        await bot.api.editMessageMedia(
          chatId,
          existing.messageId,
          { type: "photo", media: thumbUrl, caption, parse_mode: "MarkdownV2" },
          { reply_markup: keyboard }
        );
        return;
      }
    } catch {
      await bot.api.deleteMessage(chatId, existing.messageId).catch(() => {});
      playerCards.delete(chatId);
    }
  }

  try {
    const msg = await bot.api.sendPhoto(chatId, thumbUrl, {
      caption,
      parse_mode: "MarkdownV2",
      reply_markup: keyboard,
    });
    playerCards.set(chatId, { messageId: msg.message_id, isPhoto: true });
  } catch {
    const msg = await bot.api.sendMessage(chatId, caption, {
      parse_mode: "MarkdownV2",
      reply_markup: keyboard,
    });
    playerCards.set(chatId, { messageId: msg.message_id, isPhoto: false });
  }
}

export async function updatePlayerProgress(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  if (!state.isPlaying) return;
  const track = state.queue[state.currentIndex];
  if (!track) return;
  const card = playerCards.get(chatId);
  if (!card) return;

  const caption = buildPlayerCaption(track, state);
  const keyboard = buildPlayerKeyboard(state);

  try {
    await bot.api.editMessageCaption(chatId, card.messageId, {
      caption,
      parse_mode: "MarkdownV2",
      reply_markup: keyboard,
    });
  } catch {
  }
}

export function startProgressTimer(bot: Bot, chatId: number): void {
  stopProgressTimer(chatId);
  const timer = setInterval(async () => {
    const state = getState(chatId);
    if (!state.isPlaying) {
      stopProgressTimer(chatId);
      return;
    }
    await updatePlayerProgress(bot, chatId).catch(() => {});
  }, 12000);
  progressTimers.set(chatId, timer);
}

export function stopProgressTimer(chatId: number): void {
  const timer = progressTimers.get(chatId);
  if (timer) {
    clearInterval(timer);
    progressTimers.delete(chatId);
  }
}

export async function clearPlayerCard(bot: Bot, chatId: number, message: string): Promise<void> {
  stopProgressTimer(chatId);
  const card = playerCards.get(chatId);
  if (card) {
    try {
      if (card.isPhoto) {
        await bot.api.editMessageCaption(chatId, card.messageId, {
          caption: message,
          reply_markup: new InlineKeyboard(),
        });
      } else {
        await bot.api.editMessageText(chatId, card.messageId, message, {
          reply_markup: new InlineKeyboard(),
        });
      }
    } catch {
      await bot.api.sendMessage(chatId, message).catch(() => {});
    }
    playerCards.delete(chatId);
  } else {
    await bot.api.sendMessage(chatId, message).catch(() => {});
  }
}

export async function searchYouTube(query: string): Promise<Track[]> {
  const { search } = await import("play-dl");
  const results = await search(query, { source: { youtube: "video" }, limit: 5 });
  return results.map((v) => {
    const url = v.url;
    const videoId = extractVideoId(url);
    const thumbs = v.thumbnails ?? [];
    const thumbnail = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? "";
    return {
      title: v.title ?? "Unknown",
      url,
      videoId,
      duration: v.durationInSec ?? 0,
      durationStr: v.durationRaw ?? "0:00",
      thumbnail,
      requestedBy: "",
      requestedByName: "",
    };
  });
}

async function tryYtDlp(): Promise<boolean> {
  try {
    await execAsync("yt-dlp --version", { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function downloadAudioYtDlp(url: string): Promise<string> {
  const base = path.join(os.tmpdir(), `tg_music_${Date.now()}`);
  const cmd = `yt-dlp -x --audio-format mp3 --audio-quality 128K -o "${base}.%(ext)s" --no-playlist "${url}"`;
  logger.info({ url }, "Downloading via yt-dlp");
  await execAsync(cmd, { timeout: 120000 });
  if (existsSync(`${base}.mp3`)) return `${base}.mp3`;
  throw new Error("yt-dlp output not found");
}

async function downloadAudioFallback(url: string): Promise<string> {
  const { stream: playStream } = await import("play-dl");
  const ffmpeg = (await import("fluent-ffmpeg")).default;
  const tmpFile = path.join(os.tmpdir(), `tg_music_${Date.now()}.mp3`);
  logger.info({ url }, "Downloading via play-dl + ffmpeg");
  const audioStream = await playStream(url, { quality: 2 });
  return new Promise<string>((resolve, reject) => {
    ffmpeg(audioStream.stream)
      .audioCodec("libmp3lame")
      .audioBitrate(128)
      .format("mp3")
      .on("error", reject)
      .on("end", () => resolve(tmpFile))
      .save(tmpFile);
  });
}

export async function downloadTrack(url: string): Promise<string> {
  const hasYtDlp = await tryYtDlp();
  return hasYtDlp ? downloadAudioYtDlp(url) : downloadAudioFallback(url);
}

export async function playNext(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  const track = getNextTrack(chatId);

  if (!track) {
    state.isPlaying = false;
    await clearPlayerCard(bot, chatId, "✅ Queue finished! Just type a song name to play more.");
    return;
  }

  state.isPlaying = true;
  state.playStartTime = 0;

  await showPlayerCard(bot, chatId, track);

  let filePath: string | null = null;
  let statusMsgId: number | null = null;

  try {
    const statusMsg = await bot.api.sendMessage(chatId, "⏳ Fetching track…");
    statusMsgId = statusMsg.message_id;
    filePath = await downloadTrack(track.url);
    await bot.api.deleteMessage(chatId, statusMsgId).catch(() => {});
    statusMsgId = null;

    state.playStartTime = Date.now();
    startProgressTimer(bot, chatId);

    await bot.api.sendAudio(chatId, new InputFile(filePath), {
      title: track.title,
      duration: track.duration,
    });

    stopProgressTimer(chatId);
  } catch (err) {
    logger.error({ err, url: track.url }, "Failed to play track");
    if (statusMsgId) await bot.api.deleteMessage(chatId, statusMsgId).catch(() => {});
    stopProgressTimer(chatId);
    await bot.api
      .sendMessage(chatId, `❌ Could not load "${track.title}" — skipping.`)
      .catch(() => {});
  } finally {
    if (filePath && existsSync(filePath)) {
      unlink(filePath, () => {});
    }
  }

  if (state.isPlaying) {
    await playNext(bot, chatId);
  }
}

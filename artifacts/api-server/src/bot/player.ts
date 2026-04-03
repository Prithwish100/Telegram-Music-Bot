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
  advanceQueue,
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

export function escMd(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

function buildProgressBar(current: number, total: number): string {
  const len = 17;
  const pct = total > 0 ? current / total : 0;
  const filled = Math.min(Math.round(pct * len), len);
  return "▬".repeat(filled) + "🔘" + "▬".repeat(len - filled);
}

export function buildPlayerCaption(track: Track, state: ChatState): string {
  const elapsed =
    state.playStartTime > 0
      ? Math.min(Math.floor((Date.now() - state.playStartTime) / 1000), track.duration)
      : 0;
  const bar = buildProgressBar(elapsed, track.duration);
  const elapsedStr = formatDuration(elapsed);
  const badge = state.loop ? " 🔁" : state.loopQueue ? " 🔂" : "";

  return (
    `🎵 *Now Playing*${escMd(badge)}\n\n` +
    `*${escMd(track.title)}*\n\n` +
    `${bar}\n` +
    `\`${escMd(elapsedStr)}\` ╱ \`${escMd(track.durationStr)}\`\n\n` +
    `👤 ${escMd(track.requestedByName)}  ·  📋 ${state.currentIndex + 1}/${state.queue.length}`
  );
}

export function buildPlayerKeyboard(state: ChatState): InlineKeyboard {
  const hasPrev = state.currentIndex > 0;
  return new InlineKeyboard()
    .text(hasPrev ? "⏮" : "·", hasPrev ? "prev" : "noop")
    .text("⏭", "skip")
    .text("⏹", "stop")
    .row()
    .text("❤️", "like")
    .text(state.loop ? "🔁 ON" : "🔁", "loop")
    .text(state.loopQueue ? "🔂 ON" : "🔂", "loopqueue")
    .text("🔀", "shuffle")
    .row()
    .text(`📋  Queue (${state.queue.length})`, "queue");
}

function getThumbUrl(track: Track): string {
  const id = track.videoId || extractVideoId(track.url);
  return id
    ? `https://img.youtube.com/vi/${id}/hqdefault.jpg`
    : track.thumbnail;
}

export async function showPlayerCard(bot: Bot, chatId: number, track: Track): Promise<void> {
  const state = getState(chatId);
  const caption = buildPlayerCaption(track, state);
  const keyboard = buildPlayerKeyboard(state);
  const thumbUrl = getThumbUrl(track);
  const existing = playerCards.get(chatId);

  if (existing) {
    try {
      await bot.api.editMessageMedia(
        chatId,
        existing.messageId,
        { type: "photo", media: thumbUrl, caption, parse_mode: "MarkdownV2" },
        { reply_markup: keyboard }
      );
      return;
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

export async function updatePlayerCard(bot: Bot, chatId: number): Promise<void> {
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
  } catch {}
}

export function startProgressTimer(bot: Bot, chatId: number): void {
  stopProgressTimer(chatId);
  const timer = setInterval(() => {
    const state = getState(chatId);
    if (!state.isPlaying) { stopProgressTimer(chatId); return; }
    updatePlayerCard(bot, chatId).catch(() => {});
  }, 12000);
  progressTimers.set(chatId, timer);
}

export function stopProgressTimer(chatId: number): void {
  const t = progressTimers.get(chatId);
  if (t) { clearInterval(t); progressTimers.delete(chatId); }
}

export async function clearPlayerCard(bot: Bot, chatId: number, message: string): Promise<void> {
  stopProgressTimer(chatId);
  const card = playerCards.get(chatId);
  if (card) {
    try {
      await bot.api.editMessageCaption(chatId, card.messageId, {
        caption: message,
        reply_markup: new InlineKeyboard(),
      });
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
  try { await execAsync("yt-dlp --version", { timeout: 5000 }); return true; }
  catch { return false; }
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

/**
 * Plays the track at state.currentIndex.
 * Callers must set state.currentIndex before calling this.
 * After the track is sent, automatically advances to next.
 */
export async function playNext(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  const track = state.queue[state.currentIndex];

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
    await bot.api.sendMessage(chatId, `❌ Could not load "${track.title}" — skipping.`).catch(() => {});
  } finally {
    if (filePath && existsSync(filePath)) unlink(filePath, () => {});
  }

  if (!state.isPlaying) return;

  const next = advanceQueue(chatId);
  if (next) {
    await playNext(bot, chatId);
  } else {
    state.isPlaying = false;
    await clearPlayerCard(bot, chatId, "✅ Queue finished! Just type a song name to play more.");
  }
}

import { type Bot, InputFile, InlineKeyboard } from "grammy";
import { exec } from "child_process";
import { promisify } from "util";
import { unlink, existsSync } from "fs";
import path from "path";
import os from "os";
import {
  type Track,
  getState,
  getNextTrack,
  formatDuration,
} from "./queue.js";
import { logger } from "../lib/logger.js";

const execAsync = promisify(exec);

const playingMessages = new Map<number, number>();

export async function searchYouTube(query: string): Promise<Track[]> {
  const { search } = await import("play-dl");
  const results = await search(query, { source: { youtube: "video" }, limit: 5 });
  return results.map((v) => ({
    title: v.title ?? "Unknown",
    url: v.url,
    duration: v.durationInSec ?? 0,
    durationStr: v.durationRaw ?? "0:00",
    thumbnail: v.thumbnails?.[0]?.url ?? "",
    requestedBy: "",
    requestedByName: "",
  }));
}

async function tryYtDlp(): Promise<boolean> {
  try {
    await execAsync("yt-dlp --version");
    return true;
  } catch {
    return false;
  }
}

async function downloadAudioYtDlp(url: string): Promise<string> {
  const base = path.join(os.tmpdir(), `tg_music_${Date.now()}`);
  const cmd = `yt-dlp -x --audio-format mp3 --audio-quality 128K -o "${base}.%(ext)s" --no-playlist "${url}"`;
  logger.info({ url }, "Downloading audio via yt-dlp");
  await execAsync(cmd, { timeout: 120000 });
  if (existsSync(`${base}.mp3`)) return `${base}.mp3`;
  throw new Error("yt-dlp: output file not found");
}

async function downloadAudioFallback(url: string): Promise<string> {
  const { stream: playStream } = await import("play-dl");
  const ffmpeg = (await import("fluent-ffmpeg")).default;
  const tmpFile = path.join(os.tmpdir(), `tg_music_${Date.now()}.mp3`);
  logger.info({ url }, "Downloading audio via play-dl + ffmpeg");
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
  if (hasYtDlp) {
    return downloadAudioYtDlp(url);
  }
  return downloadAudioFallback(url);
}

function playerKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("⏭ Skip", "skip")
    .text("⏹ Stop", "stop")
    .row()
    .text("📋 Queue", "queue")
    .text("🔀 Shuffle", "shuffle")
    .row()
    .text("🔁 Loop", "loop")
    .text("🔂 Loop Queue", "loopqueue");
}

export function escMd(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

function buildProgressBar(current: number, total: number): string {
  const len = 20;
  const filled = total > 0 ? Math.round((current / total) * len) : 0;
  return "▬".repeat(filled) + "🔘" + "▬".repeat(len - filled);
}

export async function sendNowPlaying(
  bot: Bot,
  chatId: number,
  track: Track,
  position: number,
  total: number
): Promise<void> {
  const bar = buildProgressBar(0, track.duration);
  const text =
    `🎵 *Now Playing*\n\n` +
    `*${escMd(track.title)}*\n` +
    `⏱ ${escMd(track.durationStr)}  •  Track ${position + 1}/${total}\n` +
    `👤 Requested by ${escMd(track.requestedByName)}\n\n` +
    `${bar}`;

  try {
    const old = playingMessages.get(chatId);
    if (old) {
      await bot.api.deleteMessage(chatId, old).catch(() => {});
    }
    const msg = await bot.api.sendMessage(chatId, text, {
      parse_mode: "MarkdownV2",
      reply_markup: playerKeyboard(),
    });
    playingMessages.set(chatId, msg.message_id);
  } catch (err) {
    logger.error({ err }, "sendNowPlaying error");
  }
}

export async function sendAudioFile(
  bot: Bot,
  chatId: number,
  track: Track,
  filePath: string
): Promise<void> {
  await bot.api.sendAudio(chatId, new InputFile(filePath), {
    title: track.title,
    duration: track.duration,
    caption: `🎵 ${track.title}`,
  });
}

export async function playNext(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  const track = getNextTrack(chatId);

  if (!track) {
    state.isPlaying = false;
    const old = playingMessages.get(chatId);
    if (old) {
      await bot.api
        .editMessageText(
          chatId,
          old,
          "✅ Queue finished\\! Use /play to add more songs\\.",
          { parse_mode: "MarkdownV2" }
        )
        .catch(() => {});
      playingMessages.delete(chatId);
    } else {
      await bot.api
        .sendMessage(chatId, "✅ Queue finished\\! Use /play to add more songs\\.", {
          parse_mode: "MarkdownV2",
        })
        .catch(() => {});
    }
    return;
  }

  state.isPlaying = true;
  await sendNowPlaying(bot, chatId, track, state.currentIndex, state.queue.length);

  let filePath: string | null = null;
  try {
    const statusMsg = await bot.api.sendMessage(chatId, "⏳ Fetching track, please wait...");
    filePath = await downloadTrack(track.url);
    await bot.api.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
    await sendAudioFile(bot, chatId, track, filePath);
  } catch (err) {
    logger.error({ err, url: track.url }, "Failed to play track");
    await bot.api
      .sendMessage(
        chatId,
        `❌ Failed to load *${escMd(track.title)}*\\. Skipping to next\\.`,
        { parse_mode: "MarkdownV2" }
      )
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

export async function startPlayback(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  if (state.isPlaying) return;
  if (state.queue.length === 0) return;
  if (state.currentIndex < 0) state.currentIndex = 0;
  state.isPlaying = true;
  await playNext(bot, chatId);
}

export { playingMessages };

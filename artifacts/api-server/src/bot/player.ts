import { type Bot, InputFile, InlineKeyboard } from "grammy";
import { exec } from "child_process";
import { promisify } from "util";
import { unlink, existsSync } from "fs";
import path from "path";
import os from "os";
import {
  type Track,
  getState,
  advanceQueue,
  extractVideoId,
} from "./queue.js";
import { logger } from "../lib/logger.js";

const execAsync = promisify(exec);

/** Maps `chatId:messageId` → Track so the ❤️ callback can find the track. */
export const trackByMessage = new Map<string, Track>();

export function escMd(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

function getThumbUrl(track: Track): string {
  const id = track.videoId || extractVideoId(track.url);
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : track.thumbnail;
}

function buildCaption(track: Track, position: number, total: number): string {
  return (
    `🎵 *${escMd(track.title)}*\n` +
    `⏱ ${escMd(track.durationStr)}  ·  ${position + 1}/${total}\n` +
    `👤 ${escMd(track.requestedByName)}`
  );
}

export async function showNowPlaying(bot: Bot, chatId: number, track: Track, position: number, total: number): Promise<void> {
  const caption = buildCaption(track, position, total);
  const thumbUrl = getThumbUrl(track);
  try {
    await bot.api.sendPhoto(chatId, thumbUrl, { caption, parse_mode: "MarkdownV2" });
  } catch {
    await bot.api.sendMessage(chatId, caption, { parse_mode: "MarkdownV2" }).catch(() => {});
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
 * Plays the track at state.currentIndex, then auto-advances.
 * Caller must set state.currentIndex before calling.
 */
export async function playNext(bot: Bot, chatId: number): Promise<void> {
  const state = getState(chatId);
  const track = state.queue[state.currentIndex];

  if (!track) {
    state.isPlaying = false;
    await bot.api.sendMessage(chatId, "✅ Queue finished! Just type a song name to play more.").catch(() => {});
    return;
  }

  state.isPlaying = true;

  await showNowPlaying(bot, chatId, track, state.currentIndex, state.queue.length);

  let filePath: string | null = null;
  let statusMsgId: number | null = null;

  try {
    const statusMsg = await bot.api.sendMessage(chatId, "⏳ Fetching track…");
    statusMsgId = statusMsg.message_id;

    filePath = await downloadTrack(track.url);

    await bot.api.deleteMessage(chatId, statusMsgId).catch(() => {});
    statusMsgId = null;

    const loveKeyboard = new InlineKeyboard().text("❤️", `love:${chatId}`);
    const audioMsg = await bot.api.sendAudio(chatId, new InputFile(filePath), {
      title: track.title,
      duration: track.duration,
      reply_markup: loveKeyboard,
    });
    trackByMessage.set(`${chatId}:${audioMsg.message_id}`, track);
  } catch (err) {
    logger.error({ err, url: track.url }, "Failed to play track");
    if (statusMsgId) await bot.api.deleteMessage(chatId, statusMsgId).catch(() => {});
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
    await bot.api.sendMessage(chatId, "✅ Queue finished! Just type a song name to play more.").catch(() => {});
  }
}

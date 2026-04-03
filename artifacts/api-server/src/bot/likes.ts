import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { Track } from "./queue.js";
import { logger } from "../lib/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");
const LIKES_FILE = path.join(DATA_DIR, "likes.json");

type LikesStore = Record<string, Track[]>;

function loadStore(): LikesStore {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (!existsSync(LIKES_FILE)) return {};
    return JSON.parse(readFileSync(LIKES_FILE, "utf-8")) as LikesStore;
  } catch {
    return {};
  }
}

function saveStore(store: LikesStore): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(LIKES_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    logger.error({ err }, "Failed to save likes");
  }
}

export function getLikes(userId: string): Track[] {
  const store = loadStore();
  return store[userId] ?? [];
}

export function isLiked(userId: string, trackUrl: string): boolean {
  return getLikes(userId).some((t) => t.url === trackUrl);
}

export function addLike(userId: string, track: Track): boolean {
  const store = loadStore();
  const list = store[userId] ?? [];
  if (list.some((t) => t.url === track.url)) return false;
  store[userId] = [{ ...track }, ...list];
  saveStore(store);
  return true;
}

export function removeLike(userId: string, trackUrl: string): boolean {
  const store = loadStore();
  const list = store[userId] ?? [];
  const newList = list.filter((t) => t.url !== trackUrl);
  if (newList.length === list.length) return false;
  store[userId] = newList;
  saveStore(store);
  return true;
}

export function clearLikes(userId: string): void {
  const store = loadStore();
  delete store[userId];
  saveStore(store);
}

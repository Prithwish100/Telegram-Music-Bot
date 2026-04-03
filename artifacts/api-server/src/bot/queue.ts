export interface Track {
  title: string;
  url: string;
  videoId: string;
  duration: number;
  durationStr: string;
  thumbnail: string;
  requestedBy: string;
  requestedByName: string;
}

export interface ChatState {
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  loop: boolean;
  loopQueue: boolean;
  playStartTime: number;
}

const chatStates = new Map<number, ChatState>();

export function getState(chatId: number): ChatState {
  if (!chatStates.has(chatId)) {
    chatStates.set(chatId, {
      queue: [],
      currentIndex: -1,
      isPlaying: false,
      loop: false,
      loopQueue: false,
      playStartTime: 0,
    });
  }
  return chatStates.get(chatId)!;
}

export function addToQueue(chatId: number, track: Track): number {
  const state = getState(chatId);
  state.queue.push(track);
  return state.queue.length - 1;
}

export function getCurrentTrack(chatId: number): Track | null {
  const state = getState(chatId);
  if (state.currentIndex < 0 || state.currentIndex >= state.queue.length) return null;
  return state.queue[state.currentIndex] ?? null;
}

export function getNextTrack(chatId: number): Track | null {
  const state = getState(chatId);
  if (state.loop && state.currentIndex >= 0) {
    return state.queue[state.currentIndex] ?? null;
  }
  const nextIndex = state.currentIndex + 1;
  if (nextIndex < state.queue.length) {
    state.currentIndex = nextIndex;
    return state.queue[nextIndex] ?? null;
  }
  if (state.loopQueue && state.queue.length > 0) {
    state.currentIndex = 0;
    return state.queue[0] ?? null;
  }
  return null;
}

export function skipTrack(chatId: number): void {
  const state = getState(chatId);
  const nextIndex = state.currentIndex + 1;
  if (nextIndex < state.queue.length) {
    state.currentIndex = nextIndex;
  } else {
    state.currentIndex = state.queue.length;
    state.isPlaying = false;
  }
}

export function prevTrack(chatId: number): Track | null {
  const state = getState(chatId);
  const prevIndex = state.currentIndex - 1;
  if (prevIndex >= 0) {
    state.currentIndex = prevIndex;
    return state.queue[prevIndex] ?? null;
  }
  return null;
}

export function clearQueue(chatId: number): void {
  const state = getState(chatId);
  state.queue = [];
  state.currentIndex = -1;
  state.isPlaying = false;
  state.loop = false;
  state.loopQueue = false;
  state.playStartTime = 0;
}

export function shuffleQueue(chatId: number): void {
  const state = getState(chatId);
  const remaining = state.queue.slice(state.currentIndex + 1);
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j]!, remaining[i]!];
  }
  state.queue = [...state.queue.slice(0, state.currentIndex + 1), ...remaining];
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function extractVideoId(url: string): string {
  const match = url.match(/(?:v=|youtu\.be\/|shorts\/)([a-zA-Z0-9_-]{11})/);
  return match?.[1] ?? "";
}

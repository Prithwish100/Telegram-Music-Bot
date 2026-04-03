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

/** Advances currentIndex to the next track and returns it, or null if queue ended. */
export function advanceQueue(chatId: number): Track | null {
  const state = getState(chatId);
  if (state.loop && state.currentIndex >= 0) {
    return state.queue[state.currentIndex] ?? null;
  }
  const next = state.currentIndex + 1;
  if (next < state.queue.length) {
    state.currentIndex = next;
    return state.queue[next] ?? null;
  }
  if (state.loopQueue && state.queue.length > 0) {
    state.currentIndex = 0;
    return state.queue[0] ?? null;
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
  const upcoming = state.queue.slice(state.currentIndex + 1);
  for (let i = upcoming.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [upcoming[i], upcoming[j]] = [upcoming[j]!, upcoming[i]!];
  }
  state.queue = [...state.queue.slice(0, state.currentIndex + 1), ...upcoming];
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

# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Includes an Express API server that also hosts a Telegram music bot (VK Music Bot style).

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **Telegram bot**: grammy
- **Audio**: play-dl + yt-dlp + fluent-ffmpeg

## Telegram Music Bot

The bot runs as part of the API server (`artifacts/api-server`). Token is stored in `TELEGRAM_BOT_TOKEN` secret.

### Bot Files
- `artifacts/api-server/src/bot/index.ts` — Main bot logic, all command handlers
- `artifacts/api-server/src/bot/queue.ts` — Per-chat queue management
- `artifacts/api-server/src/bot/player.ts` — Audio download & send logic

### Bot Commands
- `/play <song>` — Search YouTube and play
- `/search <song>` — Interactive search with inline keyboard
- `/queue` — Show current queue
- `/skip` — Skip current track
- `/stop` — Stop and clear queue
- `/np` — Now playing
- `/shuffle` — Shuffle queue
- `/loop` — Toggle track loop
- `/loopqueue` — Toggle queue loop
- `/remove <n>` — Remove track by position
- `/help` — All commands

### Audio Pipeline
1. yt-dlp downloads audio → converts to MP3 (128kbps)
2. Falls back to play-dl + ffmpeg if yt-dlp unavailable
3. Sends file via Telegram Bot API as audio message

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.

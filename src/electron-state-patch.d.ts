/**
 * 渲染层只借用 `electron/state-patch.mjs` 里的纯函数（applyStatePatch / 常量）。
 * 和 `electron-bot-patch.d.ts` 同一套理由：它不碰 fs / electron，可以安全打包进前端；
 * 补一份最小类型声明，避免为了一个合并函数把整块主进程类型拉进来。
 *
 * 注意：这个文件不能有顶层 import——`declare module` 通配符只在全局脚本文件里才是环境声明。
 */
declare module "*/electron/state-patch.mjs" {
  export const STATE_PATCH_FLUSH_MS: number;
  export const STATE_PATCH_KEYS: string[];
  export const STATE_PATCH_EVENTS_KEEP: number;
  /** 只合并点了名的切片（messages / runs / todos / artifacts / threads / events），别的字段原样 */
  export function applyStatePatch<T>(state: T, patch: unknown): T;
  export function buildStatePatch(input: Record<string, unknown>): Record<string, unknown> | null;
  export function mergeStatePatch(prev: unknown, next: unknown): unknown;
}

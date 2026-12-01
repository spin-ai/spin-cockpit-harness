/**
 * `electron/meeting.mjs` 的类型声明。
 * 为什么同一份逻辑被主进程与渲染层共用：它是纯函数（不碰 node / DOM），
 * 两边都用同一套解析与合并口径，避免「导出格式」和「导入格式」各写一遍然后漂移。
 */
import type { Meeting, MeetingCells, MeetingSection } from "./types";

export declare const CELL_KEYS: readonly ["goal", "progress", "risks", "asks"];
export declare const CELL_LABEL: Record<string, string>;

export declare function normalizeSection(raw?: Partial<MeetingSection> & { overrides?: MeetingCells }, index?: number, now?: number): MeetingSection;
export declare function normalizeMeeting(raw?: Partial<Meeting>, now?: number): Meeting;
export declare function meetingFromProjects(projectIds?: string[], now?: number): Meeting;

export type ResolvedCells = {
  goal: string; progress: string; risks: string; asks: string;
  auto: { goal: string; progress: string; risks: string; asks: string };
  edited: string[];
};
export declare function resolveCells(section: MeetingSection | null, brief: unknown): ResolvedCells;

export declare function parseImport(text: string):
  | { ok: true; meeting: { title?: string; date?: string; sections: MeetingSection[] } }
  | { ok: false; error: string };

export declare function mergeMeeting(current: Meeting | null, incoming: unknown, opts?: { mode?: "replace" | "merge" | "new"; now?: number }): Meeting;
export declare function meetingToJson(meeting: Meeting): string;
export declare function meetingToMarkdown(meeting: Meeting, briefs?: Record<string, { name?: string }>): string;
export declare function blankSection(index?: number, now?: number): MeetingSection;

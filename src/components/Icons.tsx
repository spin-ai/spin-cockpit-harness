import type { CSSProperties, ReactNode } from "react";

type IconProps = { size?: number; className?: string; style?: CSSProperties };

function Svg({ size = 16, className, style, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const GitIcon = (p: IconProps) => (
  <Svg {...p}>
    <g transform="translate(12 12) scale(.95) translate(-12 -12)">
      <circle cx="6" cy="6" r="2.4" /><circle cx="6" cy="18" r="2.4" /><circle cx="18" cy="9" r="2.4" />
      <path d="M6 8.4v7.2M8.3 6h4.3a3 3 0 0 1 3 3v.2" />
    </g>
  </Svg>
);
export const FilesIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.8) translate(-12 -12)"><path d="M15.5 2H8a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V6.5L15.5 2Z" /><path d="M15 2v5h5" /></g></Svg>
);

export const HistoryIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 4h6v6h-6z" /><path d="M4 14h6v6H4z" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></Svg>
);

export const EyeIcon = (p: IconProps) => (
  <Svg {...p}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></Svg>
);

export const EyeOffIcon = (p: IconProps) => (
  <Svg {...p}><path d="m3 3 18 18" /><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2" /><path d="M6.2 6.2C3.4 8 2 12 2 12s3.5 7 10 7c1.3 0 2.5-.2 3.6-.6" /></Svg>
);

export const CollapseIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 6h16M4 12h10M4 18h16" /><path d="m15 9-3 3 3 3" /></Svg>
);

export const RefreshIcon = (p: IconProps) => (
  <Svg {...p}><path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 3v6h-6" /></Svg>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Svg {...p}><path d="m9 18 6-6-6-6" /></Svg>
);

export const ChevronLeftIcon = (p: IconProps) => (
  <Svg {...p}><path d="m15 18-6-6 6-6" /></Svg>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(1.333) translate(-12 -12)"><path d="m6 9 6 6 6-6" /></g></Svg>
);

export const FolderIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></Svg>
);

export const FolderOpenIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1" /><path d="M3 9h18l-2 9a2 2 0 0 1-2 1.7H5.7A2 2 0 0 1 3.7 18L2 9Z" /></Svg>
);

export const FileIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /></Svg>
);

export const FileCodeIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><path d="m10 14-2 2 2 2M14 14l2 2-2 2" /></Svg>
);

export const FileTextIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></Svg>
);

export const FileImageIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><circle cx="10" cy="13" r="1.2" /><path d="m9 18 3-3 2 2 2-2 1 1" /></Svg>
);

/** 音视频：文件 + 播放三角（和图片图标区分开，避免 mp3 显示成图片） */
export const FileMediaIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><path d="m10.5 12.5 4 2.5-4 2.5Z" /></Svg>
);

export const CameraIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.8l1-1.6h5.4l1 1.6h1.8A2.5 2.5 0 0 1 19 8.5v8A2.5 2.5 0 0 1 16.5 19h-11A2.5 2.5 0 0 1 3 16.5Z" /><circle cx="11" cy="12.5" r="3.2" /></Svg>
);

/** 录制：一个实心圆，录制中由 CSS 闪烁 */
export const RecordIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" /></Svg>
);

export const BotIcon = (p: IconProps) => (
  <Svg {...p}><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 4v4" /><circle cx="9" cy="14" r="1" /><circle cx="15" cy="14" r="1" /><path d="M9 18h6" /></Svg>
);

export const UserIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></Svg>
);

export const WrenchIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14.5 6.5a4 4 0 0 0 5 5L21 21l-2.5-1-4.8-4.8a4 4 0 0 0-5-5L3 3l1 2.5 4.7 4.7" /><circle cx="6" cy="6" r="1.2" /></Svg>
);

export const InfoIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></Svg>
);

export const SendIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></Svg>
);

/** 助手：AI 动作的图标（四角星），只用在「配置助手」入口与面板头部 */
export const SparklesIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3.5l1.7 4.4 4.4 1.7-4.4 1.7L12 15.7l-1.7-4.4L5.9 9.6l4.4-1.7L12 3.5Z" />
    <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
  </Svg>
);

export const SearchIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>
);

/** 减号：缩小（不要再拿字符 − 当图标） */
export const MinusIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 12h16" /></Svg>
);

/** 加号：新建 / 添加（不要再拿字符 ＋ 当图标） */
export const PlusIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 4v16M4 12h16" /></Svg>
);

export const XIcon = (p: IconProps) => (
  <Svg {...p}><path d="m6 6 12 12M18 6 6 18" /></Svg>
);

export const ListIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.889) translate(-12 -12)"><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3 6h.01M3 12h.01M3 18h.01" /></g></Svg>
);

/** 看板：三列 */
export const BoardIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.889) translate(-12 -12)"><rect x="3" y="4" width="5" height="16" rx="1.4" /><rect x="9.5" y="4" width="5" height="11" rx="1.4" /><rect x="16" y="4" width="5" height="7" rx="1.4" /></g></Svg>
);

export const ChatIcon = (p: IconProps) => (
  <Svg {...p}><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V6a3 3 0 0 1 3-3h11a4 4 0 0 1 4 4v8Z" /></Svg>
);

export const TerminalIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></Svg>
);

export const PanelCollapseIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.889) translate(-12 -12)"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M14 4v16" /><path d="m10 10-2 2 2 2" /></g></Svg>
);

export const PanelExpandIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.889) translate(-12 -12)"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3" /></g></Svg>
);

export const PanelRestoreIcon = (p: IconProps) => (
  <Svg {...p}><g transform="translate(12 12) scale(.889) translate(-12 -12)"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 9h6v6H9z" /></g></Svg>
);

export const FilePlusIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><path d="M12 12v6M9 15h6" /></Svg>
);

export const FolderPlusIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /><path d="M12 11v6M9 14h6" /></Svg>
);

export const DownloadIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 3v11" /><path d="m7 10 5 5 5-5" /><path d="M4 20h16" /></Svg>
);

export const MailIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 6.5 8.5 6 8.5-6" /></Svg>
);

export const SheetIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 4v16M15 4v16" /></Svg>
);

export const CopyIcon = (p: IconProps) => (
  <Svg {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></Svg>
);

export const ExternalIcon = (p: IconProps) => (
  <Svg {...p}><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" /></Svg>
);

export const DevtoolsIcon = (p: IconProps) => (
  <Svg {...p}><path d="m8 8-4 4 4 4M16 8l4 4-4 4" /><path d="m13 5-2 14" /></Svg>
);

export const RevealIcon = (p: IconProps) => (
  <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /><circle cx="11" cy="13" r="2.2" /><path d="m13 15 2 2" /></Svg>
);

export const SplitRightIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></Svg>
);

export const SplitDownIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 12h18" /></Svg>
);

export const ChevronUpIcon = (p: IconProps) => (
  <Svg {...p}><path d="m6 15 6-6 6 6" /></Svg>
);

/** 筛选 / 视图设置（三滑杆） */
export const SlidersIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h9M17 17h3" /><circle cx="16" cy="7" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="15" cy="17" r="2" /></Svg>
);

export const EllipsisIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></Svg>
);

export const BoltIcon = (p: IconProps) => (
  <Svg {...p}><path d="M13 2 4.5 13.5H10l-1 8.5 8.5-11.5H12l1-8.5Z" /></Svg>
);

export const TrashIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /><path d="M10 11v6M14 11v6" /></Svg>
);

export const SparkleIcon = (p: IconProps) => (
  <Svg {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" /><circle cx="12" cy="12" r="2.2" /></Svg>
);

export const LinkIcon = (p: IconProps) => (
  <Svg {...p}><path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1" /></Svg>
);

export const QuoteIcon = (p: IconProps) => (
  <Svg {...p}><path d="M7 7h4v5H8a2 2 0 0 1-2-2V7M7 12c0 3-1.5 4.5-3 5M17 7h4v5h-4a2 2 0 0 1-2-2V7M17 12c0 3-1.5 4.5-3 5" /></Svg>
);

export const CopyCheckIcon = (p: IconProps) => (
  <Svg {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /><path d="m12.5 14.5 1.6 1.6 3-3" /></Svg>
);

export const UndoIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 9h10a5 5 0 0 1 0 10h-3" /><path d="m8 5-4 4 4 4" /></Svg>
);

export const RedoIcon = (p: IconProps) => (
  <Svg {...p}><path d="M20 9H10a5 5 0 0 0 0 10h3" /><path d="m16 5 4 4-4 4" /></Svg>
);

export const CodeIcon = (p: IconProps) => (
  <Svg {...p}><path d="m9 7-5 5 5 5M15 7l5 5-5 5" /></Svg>
);

export const TableIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M9 10v9" /></Svg>
);

export const RuleIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 12h16" /><path d="M7 7h10M7 17h10" opacity=".35" /></Svg>
);

export const CheckSquareIcon = (p: IconProps) => (
  <Svg {...p}><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="m8 12.5 2.5 2.5L16 9.5" /></Svg>
);

export const PencilIcon = (p: IconProps) => (
  <Svg {...p}><path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></Svg>
);

/* 决策 / 步骤状态：替换 GLYPH 里的字符（? ⏸ ✕ ↗ ↩ · ✓ → !），字符不当图标用 */
export const CheckIcon = (p: IconProps) => (
  <Svg {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></Svg>
);

export const QuestionIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.4" /><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .9-1 1.6v.3" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" /></Svg>
);

export const PauseIcon = (p: IconProps) => (
  <Svg {...p}><rect x="7" y="5" width="3.4" height="14" rx="1" /><rect x="13.6" y="5" width="3.4" height="14" rx="1" /></Svg>
);

export const ArrowUpRightIcon = (p: IconProps) => (
  <Svg {...p}><path d="M7 17 17 7M9 7h8v8" /></Svg>
);

export const ReplyIcon = (p: IconProps) => (
  <Svg {...p}><path d="M9 7 4 12l5 5" /><path d="M4 12h9.5a5.5 5.5 0 0 1 5.5 5.5V19" /></Svg>
);

export const DotIcon = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" /></Svg>
);

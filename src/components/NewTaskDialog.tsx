import { useEffect, useRef, useState } from "react";
import type { State } from "../types";

/**
 * 新建任务：所有入口（⌘⇧N / 命令面板 / 菜单 / 侧栏按钮）共用这一个对话框。
 * 标题在这里填，项目默认当前项目；创建后由 App 负责选中并打开它的会话。
 */
export function NewTaskDialog({
  open,
  state,
  onClose,
  onCreate,
}: {
  open: boolean;
  state: State;
  onClose: () => void;
  onCreate: (title: string, projectId: string | null) => void | Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setProjectId(state.activeProjectId ?? state.projects[0]?.id ?? null);
    setBusy(false);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, state.activeProjectId, state.projects]);

  if (!open) return null;

  const submit = async () => {
    const next = title.trim();
    if (!next || busy) return;
    setBusy(true);
    try {
      await onCreate(next, projectId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        className="modal new-task-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="新建任务"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onClose(); }
        }}
      >
        <h3>新建任务</h3>
        <label>
          任务标题
          <input
            ref={inputRef}
            value={title}
            placeholder="比如：把登录页的错误提示补全"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
        </label>
        {state.projects.length > 0 && (
          <label>
            项目
            <select value={projectId ?? ""} onChange={(event) => setProjectId(event.target.value || null)}>
              {state.projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>
        )}
        <div className="new-task-actions">
          <button type="button" className="btn tiny" onClick={onClose}>取消</button>
          <button type="button" className="btn tiny primary" disabled={!title.trim() || busy} onClick={() => void submit()}>
            {busy ? "创建中…" : "创建任务"}
          </button>
        </div>
      </div>
    </div>
  );
}

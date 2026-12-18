import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "./ConfirmHost";
import type { State } from "../types";
import { STATUS_LABEL, statusTone } from "../ui";
import { RowMenu } from "./RowMenu";

type Commit = { hash: string; subject: string; author: string; when: string };

/**
 * 右侧栏的 Git 迷你面板（和资源管理器 / 会话历史并列）。
 * 日常动作收在这里：切/建分支、暂存、丢弃、看小块 diff、提交（含 Amend）、拉取/推送、最近提交；
 * 全量 diff / 提交历史仍然去 Git 页。
 */
export function GitPanel({ state, notify }: { state: State; notify: (m: string) => void }) {
  const root = state.projectPath;
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({ staged: true, changes: true, commits: false });
  const [openKey, setOpenKey] = useState("");
  const [diff, setDiff] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [branchDraft, setBranchDraft] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const st = await window.harness.gitStatus(root);
      setStatus(st);
      setError("");
      if (st.isRepo) {
        const [br, log] = await Promise.all([window.harness.gitBranches(root), window.harness.gitLog(root)]);
        setBranches(br.branches || []);
        setCommits((log.commits || []).slice(0, 8));
      } else {
        setBranches([]);
        setCommits([]);
      }
    } catch (e) {
      setError(String((e as Error)?.message || e));
    }
  }, [root]);

  useEffect(() => { void refresh(); }, [refresh]);
  // 切回窗口 / 换项目时刷新（写文件后回来能看到变化）
  useEffect(() => {
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  useEffect(() => {
    setOpenKey("");
    setDiff("");
    setBranchDraft(null);
    setAmend(false);
  }, [root]);

  // 展开的行 → 拉这块 diff（暂存区优先）
  useEffect(() => {
    if (!openKey || !status?.isRepo) { setDiff(""); return; }
    const [zone, ...rest] = openKey.split(":");
    const filePath = rest.join(":");
    let alive = true;
    setDiffLoading(true);
    void window.harness.gitDiff(root, filePath, zone === "s").then((r) => {
      if (alive) setDiff(r.diff || "");
    }).catch((e) => {
      if (alive) setDiff(`// ${String((e as Error)?.message || e)}`);
    }).finally(() => { if (alive) setDiffLoading(false); });
    return () => { alive = false; };
  }, [openKey, status, root]);

  const run = async (label: string, fn: () => Promise<{ ok?: boolean; error?: string | null; output?: string } | void>) => {
    setBusy(label);
    try {
      const res = await fn();
      if (res && res.ok === false) { setError(res.error || res.output || "失败"); notify(`${label} 失败`); }
      else setError("");
      await refresh();
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      setError(msg);
      notify(msg);
    } finally {
      setBusy("");
    }
  };

  const files = status?.files ?? [];
  const staged = files.filter((f) => f.staged);
  const changed = files.filter((f) => !f.staged);

  if (!status) return <div className="git-mini-empty">{error || "读取 git 状态…"}</div>;

  if (!status.isRepo) {
    return (
      <div className="git-mini-empty">
        <div>当前项目不是 Git 仓库</div>
        <button className="btn tiny" onClick={() => void run("初始化", () => window.harness.gitInit(root))}>初始化仓库</button>
      </div>
    );
  }

  const checkout = async (branch: string) => {
    if (!branch || branch === "__new__" || branch === status.branch) {
      if (branch === "__new__") setBranchDraft("");
      return;
    }
    if (files.length > 0 && !(await confirmDialog("工作区有改动，切换分支可能失败或带过去。继续？"))) return;
    void run("切换分支", () => window.harness.gitCheckout(root, branch));
  };

  const createBranch = (name: string) => {
    const branch = String(name || "").trim();
    if (!branch) { setBranchDraft(null); return; }
    setBranchDraft(null);
    void run("新建分支", () => window.harness.gitCheckout(root, branch, true));
  };

  const discard = async (paths: string[]) => {
    if (!(await confirmDialog(`丢弃 ${paths.length} 个文件的改动？不可恢复。`))) return;
    void run("丢弃", () => window.harness.gitDiscard(root, paths));
  };

  const commit = () => {
    if (!staged.length) { notify("先暂存文件"); return; }
    if (!message.trim()) { notify("写个提交信息"); return; }
    void run(amend ? "Amend" : "提交", async () => {
      const res = await window.harness.gitCommit(root, message, amend);
      if (res.ok) { setMessage(""); setAmend(false); notify(amend ? "已 Amend" : "已提交"); }
      return res;
    });
  };

  const Row = ({ file }: { file: GitFile }) => {
    const code = file.untracked ? "?" : file.staged ? file.index : file.worktree || file.index;
    const tone = statusTone(code);
    const key = `${file.staged ? "s" : "c"}:${file.path}`;
    const expanded = openKey === key;
    const diffLines = expanded && diff
      ? diff.split("\n").map((line, i) => {
          const cls = line.startsWith("+++") || line.startsWith("---") ? "meta"
            : line.startsWith("@@") ? "hunk"
              : line.startsWith("+") ? "add"
                : line.startsWith("-") ? "del"
                  : "ctx";
          return <span className={`git-diff-line ${cls}`} key={i}>{line || " "}</span>;
        })
      : null;
    return (
      <div className={`git-mini-file-wrap ${expanded ? "open" : ""}`}>
        <div className="git-mini-file" title={file.path}>
          <span className={`git-badge ${tone}`}>{STATUS_LABEL[code] || code || "·"}</span>
          <button
            className="git-mini-file-path ellipsis mono tiny"
            onClick={() => setOpenKey((prev) => (prev === key ? "" : key))}
            title={expanded ? "收起 diff" : "查看 diff"}
            aria-expanded={expanded}
          >{file.path}</button>
          <button
            className="link tiny"
            title={file.staged ? "取消暂存" : "暂存"}
            onClick={() => void (file.staged ? run("取消暂存", () => window.harness.gitUnstage(root, [file.path])) : run("暂存", () => window.harness.gitStage(root, [file.path])))}
          >{file.staged ? "－" : "＋"}</button>
          <RowMenu title="文件操作" triggerClassName="icon-btn git-mini-more" align="right">
            {file.staged
              ? <button onClick={() => void run("取消暂存", () => window.harness.gitUnstage(root, [file.path]))}>取消暂存</button>
              : <button onClick={() => void run("暂存", () => window.harness.gitStage(root, [file.path]))}>暂存</button>}
            {!file.staged && <button className="danger" onClick={() => void discard([file.path])}>丢弃改动</button>}
            <button onClick={() => { void window.harness.clipboardWrite(file.path); notify("已复制路径"); }}>复制路径</button>
            <button onClick={() => window.dispatchEvent(new Event("harness:open-git"))}>在 Git 页打开</button>
          </RowMenu>
        </div>
        {expanded && (
          <pre className="git-mini-diff">
            {diffLoading ? "读取 diff…" : diffLines || "没有可显示的 diff（二进制或内容未变）"}
          </pre>
        )}
      </div>
    );
  };

  return (
    <div className="git-mini">
      <div className="git-mini-head">
        <select
          className="git-mini-branch"
          value={status.branch || ""}
          onChange={(e) => void checkout(e.target.value)}
          title={status.upstream ? `当前分支 · 上游 ${status.upstream}` : "切换分支"}
          aria-label="切换分支"
        >
          {!branches.includes(status.branch || "") && <option value={status.branch || ""}>{status.branch || "(detached)"}</option>}
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          <option value="__new__">＋ 新建分支…</option>
        </select>
        <span className="row gap6">
          {status.ahead ? <span className="tiny faint">↑{status.ahead}</span> : null}
          {status.behind ? <span className="tiny faint">↓{status.behind}</span> : null}
          <button className="link tiny" onClick={() => void refresh()} title="刷新">刷新</button>
          <button className="link tiny" onClick={() => window.dispatchEvent(new Event("harness:open-git"))} title="打开 Git 页看 diff">全屏</button>
        </span>
      </div>

      {branchDraft !== null && (
        <div className="git-mini-newbranch">
          <input
            autoFocus
            value={branchDraft}
            placeholder="新分支名（基于当前 HEAD）"
            onChange={(e) => setBranchDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); createBranch(branchDraft); }
              else if (e.key === "Escape") { e.preventDefault(); setBranchDraft(null); }
            }}
          />
          <button className="link tiny" onClick={() => createBranch(branchDraft)}>建</button>
          <button className="link tiny" onClick={() => setBranchDraft(null)}>取消</button>
        </div>
      )}

      {status.wadeGate && (
        <div className="git-mini-wade">WADE worktree：推送前先在终端运行 <code>wade implementation-session done</code>。</div>
      )}
      {error && <div className="tiny red git-mini-error">{error.slice(0, 200)}</div>}

      <div className="git-mini-scroll">
        <button className="git-mini-group" onClick={() => setOpen((o) => ({ ...o, staged: !o.staged }))}>
          暂存的改动 <em>{staged.length}</em>
          {staged.length > 0 && (
            <span className="link tiny" style={{ marginLeft: "auto" }} onClick={(e) => { e.stopPropagation(); void run("全部取消暂存", () => window.harness.gitUnstage(root, staged.map((f) => f.path))); }}>全部取消</span>
          )}
        </button>
        {open.staged && staged.map((f) => <Row key={`s-${f.path}`} file={f} />)}
        {open.staged && staged.length === 0 && <div className="git-mini-none">暂无</div>}

        <button className="git-mini-group" onClick={() => setOpen((o) => ({ ...o, changes: !o.changes }))}>
          变更 <em>{changed.length}</em>
          {changed.length > 0 && (
            <span className="link tiny" style={{ marginLeft: "auto" }} onClick={(e) => { e.stopPropagation(); void run("暂存全部", () => window.harness.gitStage(root, changed.map((f) => f.path))); }}>全部暂存</span>
          )}
        </button>
        {open.changes && changed.map((f) => <Row key={`c-${f.path}`} file={f} />)}
        {open.changes && changed.length === 0 && <div className="git-mini-none">工作区干净</div>}

        <button className="git-mini-group" onClick={() => setOpen((o) => ({ ...o, commits: !o.commits }))}>
          最近提交 <em>{commits.length}</em>
        </button>
        {open.commits && commits.map((c) => (
          <div className="git-mini-commit" key={c.hash} title={`${c.author} · ${c.when}`}>
            <span className="mono tiny faint">{c.hash}</span>
            <span className="ellipsis tiny">{c.subject}</span>
            <span className="tiny faint">{c.when}</span>
          </div>
        ))}
        {open.commits && commits.length === 0 && <div className="git-mini-none">还没有提交</div>}
      </div>

      <textarea
        className="git-mini-msg"
        rows={2}
        value={message}
        placeholder="提交信息（⌘Enter）"
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); commit(); }
        }}
      />
      <div className="git-mini-commit-row">
        <label className="git-mini-amend" title="用 --amend 改写上一条提交">
          <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} /> Amend
        </label>
        <button className="link tiny" disabled={Boolean(busy)} onClick={() => void run("拉取", () => window.harness.gitPull(root))}>拉取</button>
        <button className="link tiny" disabled={Boolean(busy)} onClick={() => void run("推送", () => window.harness.gitPush(root))}>推送</button>
        <button
          className="btn tiny primary"
          disabled={!staged.length || Boolean(busy)}
          onClick={commit}
        >{busy === "提交" || busy === "Amend" ? "提交中…" : amend ? `Amend ${staged.length || ""}`.trim() : `提交 ${staged.length || ""}`.trim()}</button>
      </div>
    </div>
  );
}

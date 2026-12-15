/**
 * DeepDive 插件（utilityProcess 内运行）。
 *
 * 真正的工作由插件包里的 `skills/deepdive/SKILL.md` 与
 * `extensions/deepdive-tools.ts` 交给 pi：宿主会把它们分别转成
 * `pi --skill <dir>` / `pi --extension <file>`。
 * 这里只负责命令入口（往 Chat 输入框塞一条调研提示）和状态查询。
 */
let ctxRef = null;

export function activate(ctx) {
  ctxRef = ctx;

  ctx.commands.register("deepdive.start", async () => {
    // 只填草稿、不自动发送：调研问题由用户补全并决定发不发
    await ctx.chat.draft({ text: "用 deepdive 做一次深度调研：" });
    return { ok: true, mode: "draft" };
  });

  ctx.api.handle("deepdive.info", async () => ({
    skill: "skills/deepdive",
    extension: "extensions/deepdive-tools.ts",
    tools: ["web_search", "web_fetch"],
    modes: ["shallow", "medium", "deep"],
  }));

  ctx.log.info("deepdive plugin activated");
}

export function deactivate() {
  ctxRef = null;
}

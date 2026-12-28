# pcb_samples 派生样例（ORIGIN_H3）

本目录的 LLD / CheckList 由脚本从只读样本 `third-part/pcb_samples/Project_ORIGIN_H3-main/1_Hardware` 构造，**不修改 third-part 原始文件**。

- `ORIGIN_H3_LLD.xlsx`：6 个 Sheet
  - Overview（6 个原理图页面/模块）
  - Components（261 个器件：位号/类别/型号值/符号封装/PCB 封装/页面）
  - PowerRails（23 条电源/地网络：电压/电源域/页面）
  - Pins（526 条已命名网络引脚：位号/引脚/网络/封装/页面）
  - Interfaces（175 条网络按接口归类）
  - Nets（175 条命名网络汇总）
- `ORIGIN_H3_Checklists.xlsx`：按阶段分 Sheet（LLD / SCH / BRD），共 17 条检查项；含自动规则（ref_exist / net_exist / pin_net / decoupling / board_outline）与人工确认项（来自项目 README 的硬件优化记录）。
- `ORIGIN_H3_Checklists.md`：同内容的 Markdown 可读版。

重新生成：

```bash
node scripts/gen-boardviewcraft-pcb-samples.mjs
```

已知口径说明：
- U1 在 OrCAD 中是多 Part 符号（9 个 Part，符号名 ALLWINNER_H3A..I），当前解析按合并口径处理，LLD 中标注了备注；PCB 封装采用 BOM 的 BGA347P0_65B14X14（放在“PCB封装”列，避免与当前符号封装口径冲突）。
- 当前 BRD 解析样本只覆盖 53 个器件；与完整 SCH/LLD（261 个器件）比对时出现缺件属于样本/解析覆盖差异，可作为后续对标 Allegro 的改进输入。

# ORIGIN_H3 硬件设计 CheckList

> 基于 `pcb_samples/Project_ORIGIN_H3-main` 的 ORIGIN_H3 设计构造；按 **① LLD → ② SCH（原理图）→ ③ BRD（版图）** 分阶段，每个阶段都伴随 CheckList。

## LLD 阶段

| ID | 分类 | 检查项 | 规则 | 目标 | 期望 | 级别 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C01 | LLD | LLD 核心器件清单完整 | ref_exist | U1,CAM1,LCD1,ANT1,U13,U14 |  | error | 来自 ORIGIN_H3 原理图/BOM 提取 |
| C02 | LLD | LLD 电源轨清单完整 | net_exist | GND,HDMI-5V,VCC_5V,VCC_DRAM_1V5,VDD_CPUX_1V3,VDD_SYS_1V2 |  | error | 电源轨需在 LLD 明确 |
| C03 | LLD | LLD 接口网络存在 | net_exist | USB_DM0,USB_DP0,CSI_D0,LCD_SCL,I2C0_SDA,HTX0P |  | warn |  |
| C04 | LLD | 人工复核电源树电压/上电时序 | manual |  | VCC_5V→VCC_SYS_3V3→VCC_DRAM_1V5→VDD_CPUX_1V3 | warn | 结合原理图 03 POWER 人工确认 |

## SCH 阶段

| ID | 分类 | 检查项 | 规则 | 目标 | 期望 | 级别 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C10 | 原理图 | 原理图核心器件与 LLD 一致 | ref_exist | U1,CAM1,LCD1,ANT1,U13,U14 |  | error |  |
| C11 | 原理图 | 关键引脚网络与 LLD 一致 | pin_net | U1.49,CAM1.3,LCD1.3,U13.1,C1.1 | U1.49=SA3; CAM1.3=VCC_SDC_3V3; LCD1.3=MICIN1N; U13.1=USB_HOST2; C1.1=PL4/RECOVERY | error | 从 ORIGIN_H3 实际引脚网络提取 |
| C12 | 原理图 | 电源网络在原理图存在 | net_exist | GND,HDMI-5V,VCC_5V,VCC_DRAM_1V5,VDD_CPUX_1V3,VDD_SYS_1V2 |  | error |  |
| C13 | 原理图 | 每个电源引脚附近有去耦电容 | decoupling |  | 按 LLD 电源网络查找 SCH 电容 | warn |  |
| C14 | 原理图 | USB 封装与接口电路复核 | manual |  | USB 封装有误（项目 README 已知问题） | warn | 参考 README 硬件优化记录 |
| C15 | 原理图 | 摄像头接口电路复核 | manual |  | MIPI 摄像头接口电路有误（README 已知问题） | warn | 参考 README 硬件优化记录 |

## BRD 阶段

| ID | 分类 | 检查项 | 规则 | 目标 | 期望 | 级别 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C20 | 版图 | 板框已解析 | board_outline |  |  | error |  |
| C21 | 版图 | 版图关键器件存在 | ref_exist | CAM1,U2,U21,U24,U25,U26,Q5,R9 |  | error |  |
| C22 | 版图 | 版图关键网络存在 | net_exist | GND,VCC_5V,VCC_DRAM_1V5,LCD_SCL,LCD_MOSI,CSI_D0,USB_DM0 |  | warn |  |
| C23 | 版图 | 电源引脚去耦电容距离 | decoupling |  | 默认阈值 4000 板单位（约 0.04 in） | warn |  |
| C24 | 版图 | 四层板 HDMI 等长/阻抗复核 | manual |  | README：HDMI 未进行等长布线 | warn | 需 Allegro 等长/约束检查 |
| C25 | 版图 | MIC/音频走线包地复核 | manual |  | README：MIC/音频输出走线未包地处理 | warn | 建议六层板改进 |
| C26 | 版图 | 丝印 C44/C41 间距复核 | manual |  | README：丝印 C44 和 C41 电容接触过近 | warn | 人工确认丝印间距 |

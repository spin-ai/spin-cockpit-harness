#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
YieldMind figure (.ymfig) helper —— 在 Python 里生成 chartkit 能直接渲染的图表规格。

.ymfig 是语言无关的 JSON 契约（与 spin-yieldmind-ide 的 yieldmind-compute 扩展同一份格式）：
    { "version": 1, "kind": "figure",
      "recipe":  { "type": "bar", "x": "lot", "y": "良率", "agg": "avg" },
      "dataRef": { "kind": "inline", "head": [...], "keys": [...], "rows": [[...] ] },
      "view": {}, "meta": { "title": "各批良率" } }

Python 侧只负责「写 JSON」；渲染交给 chartkit（YieldMind IDE 的 .ymfig 查看器 / Cockpit 插件
「导入 .ymfig」）。组件本身是 React/SVG，没法在 Python 进程里直接跑，但 spec 可以跨语言复现。

用法（不需要 pandas；装了会自动识别 DataFrame / numpy 标量）：
    from ymfig import figure
    fig = figure(df, type="bar", x="lot", y="良率", agg="avg", title="各批良率")
    fig.save("out/lot_yield.ymfig")
    # 或 figure("yield.csv", type="wafermap", x="die_x", y="die_y", value="bin", notchDeg=90)

命令行：
    python3 scripts/ymfig.py --csv yield.csv --type bar --x lot --y 良率 --agg avg \\
        --title 各批良率 -o out.ymfig
    python3 scripts/ymfig.py --csv yield.csv --type wafermap --x die_x --y die_y \\
        --value bin --set colorMode=bin --set notchDeg=90 --set showGrid=true -o wafer.ymfig
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from pathlib import Path

__all__ = ["figure", "Figure", "load_table"]


def _cell(value):
    """把 numpy / pandas / NaN 标量归一成 JSON 能装的值（NaN → None）"""
    if value is None:
        return None
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, float):
        return None if math.isnan(value) or math.isinf(value) else value
    # numpy 标量有 .item()
    item = getattr(value, "item", None)
    if callable(item) and getattr(value, "shape", None) == ():
        try:
            return _cell(item())
        except Exception:
            pass
    if isinstance(value, (int, str)):
        return value
    # pandas NA / NaT / Timestamp 等
    try:
        if value != value:  # NaN 类
            return None
    except Exception:
        pass
    return str(value)


def _from_pandas(df):
    cols = [str(c) for c in list(df.columns)]
    rows = []
    try:
        it = df.itertuples(index=False, name=None)
    except Exception:
        it = (tuple(r) for r in df.values)
    for row in it:
        rows.append([_cell(v) for v in row])
    return cols, cols, rows


def _from_csv(path):
    with open(path, "r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.reader(fh)
        all_rows = [r for r in reader if any(str(c).strip() for c in r)]
    if not all_rows:
        raise ValueError(f"CSV 是空的：{path}")
    head = [str(h).strip() or f"col{i + 1}" for i, h in enumerate(all_rows[0])]
    rows = []
    for raw in all_rows[1:]:
        cells = []
        for i in range(len(head)):
            text = str(raw[i]).strip() if i < len(raw) else ""
            if not text:
                cells.append(None)
                continue
            try:
                num = float(text.replace("%", "")) if text.endswith("%") or text.replace(".", "", 1).replace("-", "", 1).replace("+", "", 1).isdigit() else None
            except Exception:
                num = None
            if num is not None:
                cells.append(_cell(num))
            else:
                try:
                    cells.append(int(text))
                except Exception:
                    cells.append(text)
        rows.append(cells)
    return head, head, rows


def load_table(data):
    """数据 → (head, keys, rows)。支持 DataFrame、CSV/JSON/Parquet 路径、dict、list[dict]。"""
    if isinstance(data, (str, os.PathLike)):
        p = Path(data)
        suffix = p.suffix.lower()
        if suffix in (".parquet", ".pq"):
            try:
                import pandas as pd  # type: ignore
            except Exception as err:  # pragma: no cover
                raise RuntimeError("读 parquet 需要 pandas / pyarrow；或先导出 CSV") from err
            return _from_pandas(pd.read_parquet(p))
        if suffix == ".json":
            return load_table(json.loads(p.read_text(encoding="utf-8")))
        return _from_csv(p)
    # pandas DataFrame / 类似对象
    if hasattr(data, "columns") and (hasattr(data, "itertuples") or hasattr(data, "values")):
        return _from_pandas(data)
    if isinstance(data, dict):
        if "rows" in data and "head" in data:
            head = [str(h) for h in data["head"]]
            keys = [str(k) for k in data.get("keys") or head]
            rows = [[_cell(v) for v in row] for row in data["rows"]]
            return head, keys, rows
        # 列字典：{"lot": [...], "良率": [...]}
        keys = [str(k) for k in data.keys()]
        cols = [list(data[k]) for k in data.keys()]
        n = max((len(c) for c in cols), default=0)
        rows = [[_cell(cols[ci][ri]) if ri < len(cols[ci]) else None for ci in range(len(cols))] for ri in range(n)]
        return keys, keys, rows
    if isinstance(data, (list, tuple)):
        if not data:
            raise ValueError("数据是空的")
        if isinstance(data[0], dict):
            keys = []
            for item in data:
                for k in item.keys():
                    if str(k) not in keys:
                        keys.append(str(k))
            rows = [[_cell(item.get(k)) for k in keys] for item in data]
            return keys, keys, rows
        # (head, rows) 或 [[...]] 行列表
        if len(data) == 2 and isinstance(data[0], (list, tuple)) and isinstance(data[1], (list, tuple)) and data[1] and isinstance(data[1][0], (list, tuple)):
            head = [str(h) for h in data[0]]
            rows = [[_cell(v) for v in r] for r in data[1]]
            return head, head, rows
        head = [f"col{i + 1}" for i in range(len(data[0]))]
        rows = [[_cell(v) for v in r] for r in data]
        return head, head, rows
    raise TypeError(f"不认识的数据类型：{type(data)!r}（支持 DataFrame / CSV / JSON / dict / list[dict]）")


class Figure:
    """.ymfig 文档对象：to_dict / dumps / save"""

    def __init__(self, recipe, head, keys, rows, meta=None, view=None, version=1):
        self.recipe = dict(recipe)
        self.head = list(head)
        self.keys = list(keys)
        self.rows = rows
        self.meta = dict(meta or {})
        self.view = dict(view or {})
        self.version = version

    def to_dict(self):
        return {
            "version": self.version,
            "kind": "figure",
            "recipe": self.recipe,
            "dataRef": {
                "kind": "inline",
                "head": self.head,
                "keys": self.keys,
                "rows": self.rows,
            },
            "view": self.view,
            "meta": self.meta,
        }

    def dumps(self, indent=2):
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent) + "\n"

    def save(self, path):
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(self.dumps(), encoding="utf-8")
        return str(target)


def figure(data, type="bar", x=None, y=None, title=None, options=None, **kwargs):
    """用一张表 + chartkit recipe 生成 .ymfig 文档。

    - data：DataFrame / CSV/JSON/Parquet 路径 / dict（列字典或 head+rows）/ list[dict]
    - type：chartkit 图表类型（bar / line / scatter / pareto / heatmap / box / histogram /
      wafermap / trellis / ...，见 chartkit recipeSchema）
    - x / y / value / colorBy / agg / topN 等：直接作为 recipe 字段传入（扁平，chartkit 口径）；
      也接受 options={...} 或 chartkit 风格的口语别名（top → topN）
    - title：写进 meta.title（面板/IDE 显示的名字）
    """
    head, keys, rows = load_table(data)
    if not rows:
        raise ValueError("表里没有数据行")
    recipe = {"type": str(type)}
    alias = {"top": "topN", "top_n": "topN", "maxItems": "topN", "maxPoints": "limit", "numBins": "bins", "color": "yColor"}
    merged = {}
    if options:
        merged.update(options)
    merged.update(kwargs)
    if x is not None:
        merged["x"] = x
    if y is not None:
        merged["y"] = y
    for k, v in merged.items():
        if v is None:
            continue
        recipe[alias.get(k, k)] = v
    # x/y 缺省：第一列 / 第二列（能推断出数值列时优先数值列）
    if "x" not in recipe and head:
        recipe["x"] = keys[0]
    if "y" not in recipe and len(head) > 1:
        recipe["y"] = keys[1]
    meta = {"title": str(title)} if title else {}
    return Figure(recipe, head, keys, rows, meta=meta)


def _parse_set(pairs):
    out = {}
    for pair in pairs or []:
        if "=" not in pair:
            raise SystemExit(f"--set 需要 key=value：{pair}")
        key, raw = pair.split("=", 1)
        try:
            out[key] = json.loads(raw)
        except Exception:
            out[key] = raw
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(description="CSV/JSON/Parquet → .ymfig（chartkit 图表规格）")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--csv", help="输入 CSV 文件")
    src.add_argument("--json", help="输入 JSON（list[dict] / {head,rows} / 列字典）")
    src.add_argument("--parquet", help="输入 Parquet 文件（需要 pandas + pyarrow）")
    parser.add_argument("--type", required=True, help="chartkit 图表类型（bar / line / scatter / pareto / wafermap / ...）")
    parser.add_argument("--x")
    parser.add_argument("--y")
    parser.add_argument("--title")
    parser.add_argument("--set", action="append", help="额外 recipe 字段，如 --set agg=avg --set colorBy=lot --set notchDeg=90")
    parser.add_argument("-o", "--out", required=True, help="输出 .ymfig 路径")
    args = parser.parse_args(argv)
    data = args.csv or args.json or args.parquet
    opts = _parse_set(args.set)
    fig = figure(data, type=args.type, x=args.x, y=args.y, title=args.title, options=opts)
    path = fig.save(args.out)
    doc = fig.to_dict()
    print(f"[ymfig] {path} · {len(doc['dataRef']['rows'])} 行 × {len(doc['dataRef']['head'])} 列 · recipe={json.dumps(doc['recipe'], ensure_ascii=False)}")


if __name__ == "__main__":
    main()

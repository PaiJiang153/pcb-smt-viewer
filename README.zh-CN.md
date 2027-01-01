# PCB → 贴片定位图（`pcb-smt-viewer`）

把 PCB 设计文件一键转成**单文件、可离线打开的「SMT 贴片定位图」网页**：板子图形 + 位号搜索定位
+ 顶层/底层镜像切换 + 贴片勾选清单 + CSV 导出。

它同时是一个 [DeepSeek Harness](https://github.com/deepseek-ai) **skill**，但所有脚本就是普通 Python CLI，
没有 harness 也能用。

<p align="center">
  <img src="examples/screenshot-top.webp" width="880" alt="顶层视图">
</p>

**一条命令，自动识别格式：**

```bash
python3 scripts/pcb2viewer.py <文件/工程目录/zip> [输出目录]
```

| 后端 | 认什么文件 | 元件/位号来自 |
| --- | --- | --- |
| `altium` | Altium `.PcbDoc`（+ 同名 `.SchDoc`）、工程 `.zip` | Components6 / Pads6 |
| `kicad` | KiCad `.kicad_pcb`、工程 `.zip` | footprint + pad |
| `easyeda_pro` | 嘉立创EDA 专业版 `.epro` / 工程 `.zip` / `.eprj3` 文件夹 / `.eprj` | COMPONENT / PAD |
| `easyeda_std` | 嘉立创EDA 标准版 PCB `.json` | FOOTPRINT / PAD |
| `gerber` | Gerber(RS-274X) + Excellon 钻孔 + **坐标文件 CSV** | 坐标文件（Pick&Place） |

**任何其它 EDA**（PADS / Allegro / Eagle / 立创下单页…）都能走 `gerber` 后端：导出 Gerber +
钻孔 + 坐标文件即可 —— 这也正是嘉立创 SMT 下单要求的那套文件。

## 输出

```
<板名>_贴片定位图.html        ← 交付物：单文件（约 0.9 MB），双击打开
<板名>_贴片定位图.README.md    ← 板尺寸 + 元件清单表（位号/层/值/型号/封装/坐标/角度）
pcb_data.json                 ← 归一化后的中间数据（可再喂给 build_html.py 换样式重打包）
source/…                      ← 输入是 zip 时解出来的原始工程
```

<p align="center">
  <img src="examples/screenshot-select.webp" width="880" alt="选中元件">
</p>

### 网页里有什么

- **顶层/底层切换**：底层是镜像翻转（和把板翻过来贴片的方向一致），可开「对侧透视」辅助定位。
- **手机操作**：竖屏上方看板、下方滚动清单。拖动平移，点加减缩放，用「图层」切换显示。选中后可展开详情或连续贴装。
- **搜索**：用空格组合位号、值、型号或封装，例如 `10k 0805`。支持 `u` 和 `µ`，精确位号优先。开始搜索时查两面，可再选「当前面」或「仅未贴」。回车定位首项。
- **元件信息卡**：封装预览、值/型号、焊盘数、板内坐标（从板左下角起）、原始坐标、旋转角。
- **1 脚标记**：1 号焊盘上的青色小点，用来确认方向。
- **进度**：空格或勾选标记已贴，选中时自动跳到下一颗。浏览器按板名、边界和器件数据保存，旧版同名记录需确认后迁移。移动 HTML、切换设备或本地存储受限时，用「备份 / 恢复」保存 JSON，在同一板图中导入并确认覆盖。
- **导出**：选择全板、当前列表或全板未贴，核对数量后下载 UTF-8 BOM CSV。以公式符号开头的文本会加单引号。
- **快捷键**：`/` 搜索、`↑↓` 切换、`T`/`B` 层面、`F` 适配、`+`/`-` 缩放、`空格` 标记、`Esc` 取消。

### BOM 分组贴装

- 按 G 切换 BOM 和位号列表，共享进度，每页最多 60 行。按值、封装、型号（优先 MPN，缺失时用备注）和板面分组。源数据缺失可能使不同器件归入同组，请核对原板资料。
- 拼板重复位号按板面、位置排序，在清单中区分为 R1、R1#2 等。旧进度中的 R1 只计入第一颗，请人工核对旧拼板记录。贴片 CSV 保留原位号和坐标。
- 搜索位号或规格，命中任一成员就显示全组的总数、已贴和剩余数。「仅未贴」隐藏完成组。点组名查看板图中的同组高亮，点「下一颗」或按 N 定位组内未贴器件。用 Tab 和 Enter 操作按钮，每次只标记一颗。
- BOM CSV 和 HTML 报告汇总全板，列出每组未贴位号。离线打开报告即可打印或另存 PDF。恢复进度请用 JSON。普通贴片 CSV 的「当前列表」覆盖所有匹配页，按匹配组和未贴筛选导出。

## 安装

### 装成 DeepSeek Harness skill（推荐）

```bash
git clone https://github.com/PaiJiang153/pcb-smt-viewer.git
./pcb-smt-viewer/install.sh          # 复制到 ~/.agents/skills/pcb-smt-viewer
```

`install.sh` 默认装进 `~/.agents/skills/<name>/`（harness 会自动扫描并热加载）；加 `--dsh`
则装进 `~/.dsh/skills/<name>/`。装好后在对话里说「用 pcb-smt-viewer 把 xxx.zip 做成贴片图」即可。

### 当普通命令行工具用

```bash
python3 -m pip install --user olefile      # 只有 Altium 后端需要
python3 scripts/pcb2viewer.py 我的板子.zip
```

依赖：Python 3.7+；可选 Node + Playwright 用于浏览器自检（`scripts/verify.mjs`）。

## 用法

```bash
# 自动识别（Altium / KiCad / 嘉立创标准版+专业版 / Gerber）
python3 scripts/pcb2viewer.py 板子.zip out/

# 强制指定后端
python3 scripts/pcb2viewer.py --format kicad my.kicad_pcb out/

# Gerber 套件 + 坐标文件
python3 scripts/pcb2viewer.py --format gerber gerbers.zip --centroid 坐标文件.csv

# 看后端列表 / 单后端调试
python3 scripts/pcb2viewer.py --list-formats
python3 scripts/test_backend.py kicad my.kicad_pcb --build out/ --verify

# 改完 CSS/JS 只重新打包网页（不必重新解析）
python3 scripts/build_html.py pcb_data.json out.html --title "板名"
```

各 EDA 怎么导出：

| 你的 EDA | 导出方式 |
| --- | --- |
| 嘉立创EDA 专业版 | 文件 → 导出 → **EasyEDA Pro 工程**（`.epro`）；或 导出 → **Altium** 后走 `altium` 后端 |
| 嘉立创EDA 标准版 | PCB 文档里 文件 → **另存为/导出 → EasyEDA 文件 (.json)** |
| KiCad | 直接给 `.kicad_pcb`（或整个工程 zip） |
| Altium Designer | 直接给 `.PcbDoc`（同名 `.SchDoc` 放在一起，型号/值才完整）；或工程 zip |
| 其它 | 导出 **Gerber**（板框+铜层+丝印）+ **钻孔** + **坐标文件 CSV** |

没有坐标文件时：板子/铜皮/丝印照样画，但没有位号（脚本会警告）。

## 工作原理

```
PCB 文件 ──► scripts/parsers/<格式>.py ──► pcb_data.json ──► scripts/build_html.py ──► 单个 HTML
            (sniff + parse，mm，Y 轴向上)    (统一 schema)      (把 css/js/data 内联)
```

`scripts/parsers/common.py` 是统一契约：图层常量、`finalize()`（板框包围盒、元件焊盘框、1 脚、
统计、合理性警告）和公共几何工具（圆弧打散、板框毛刺清理、点在多边形内）。

### 新增一种格式

1. 新建 `scripts/parsers/myfmt.py`：

```python
FORMAT = "myfmt"
LABEL  = "我的 EDA (.xxx)"
def sniff(root) -> bool: ...                    # 文件或目录，不能抛异常
def parse(root, out_dir=None, **opts) -> dict:  # 返回原始 canonical dict
    ...
```

2. 只需填你有的字段，剩下的交给 `common.finalize()`。
3. 把 `"myfmt"` 加到 `scripts/pcb2viewer.py` 的 `BACKEND_ORDER`。
4. 放样例到 `tests/fixtures/myfmt/`，跑
   `python3 scripts/test_backend.py myfmt tests/fixtures/myfmt/x --build`。

## 测试

```bash
npm install --no-save --no-package-lock playwright@1.56.1
./node_modules/.bin/playwright install --only-shell chromium
python3 tests/test_cli.py          # CLI + olefile
./tests/run_all.sh                 # 构建随附的 6 个样例，覆盖四种后端
./tests/run_all.sh --verify        # Node + Playwright Chromium (desktop + mobile)
./tests/fetch_fixtures.sh          # 下载第三方测试板/gerber（见各 PROVENANCE.md）
```

仓库里自带的夹具要么是本项目合成的，要么是 MIT 许可的
（[`Daaga1.3V.epro`](https://github.com/enkhbold470/epro2kicad)）。GPL / 无许可的真实板子**不随仓库分发**，
由 `fetch_fixtures.sh` 按需下载，来源/commit/许可证都记在各目录的 `PROVENANCE.md` 里。

[真实开源板验收](tests/real/README.md)记录了 KiCad、Altium 和 Gerber 的固定提交、许可和原作者，以及源数据对照与离线浏览器复测命令。

### 大板基准

CI 在 Python 3.9/3.12 矩阵外另设 Chromium 离线回归和大板检查。在仓库根目录对比第一轮提交和当前版本。合成板包含 5000 个电阻、10000 个焊盘和 100 组。1440×900 无头 Chromium 从 100k 切到全匹配的 0603，交替点击 R2 和 R3。预热 2 轮后取 9 轮中位数，含同步布局，不含后续绘制。CI 断言分页、计数和定位，耗时仅记录。

```bash
base=$(mktemp -d)
git archive ddb364b scripts/build_html.py scripts/assets | tar -x -C "$base"
node tests/benchmark.mjs "$base"
node tests/benchmark.mjs
```

## 已知限制

- **Gerber 后端**：本身没有元件信息，位号完全依赖坐标文件；光圈宏按外接矩形近似；负片、
  内层、阻焊层不渲染；拼板当成一整块。
- **嘉立创EDA 标准版**：覆铜按轮廓画实心（不还原网格/热焊盘）；文字图元不画。
- **嘉立创EDA 专业版**：旧 `.eprj`（SQLite）取决于内部表结构，失败时用 `.epro` 或导出 Altium。
- **KiCad**：自定义/梯形焊盘按矩形近似；焊盘和丝印文字不画（位号由网页自己画）。
- **Altium**：自定义形状焊盘按矩形近似；内层铜只做淡显。
- 4 层以上板子只看顶/底两面（手工贴片通常只看外层）；板框里的细长毛刺会自动剔除
  （`--no-spur-trim` 可关闭）。

## 许可证

代码使用 [MIT](LICENSE)。第三方测试数据保持其原始许可证，见 `tests/fixtures/*/PROVENANCE.md`。

`examples/` 里的截图是作者本人的板子，已获授权发布。

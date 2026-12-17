# 灵初精灵角色池（BP 候选资产包）

本目录是从项目现有资源中提取的 **灵初时代** 精灵数据、头像资产与一个本地预览页。
仅提供角色范围与素材，**不含任何 BP 规则**（规则待定）。

## 范围定义

按精灵 ID 与名称前缀确定时代边界：

| 时代 | ID 范围 | 说明 |
|------|---------|------|
| 星迹 | 4240–5193 | 早于神运，未纳入 |
| 神运 | 5201–6469 | 已按要求移除 |
| 灵初 | 6471–9998 | **唯一纳入范围** |
| 炫彩 / 无前缀 | 散布 | 皮肤或变体，未纳入主池 |

主池口径：`[灵初]` 前缀、基础 ID < 10000、排除「（旧）」形态、同名取最大 ID，
另以 `altIds` 保留同名的其他形态 ID。

## 统计

- 原始条目：259（全部为灵初，含旧版/重复形态）
- 正式候选池：195
- 有本地头像的候选：190（其余 5 只在资源包中无对应头像文件）
- 头像文件：247 个（含旧版/同形态 ID），共约 0.9 MB

部分精灵在游戏资源包中没有对应的头像文件，卡片以名称末字占位；`hasIcon: false` 可据此过滤。

## 文件结构

```
bp-system/
├── README.md                     本说明
├── index.html                    角色池预览页（双击即可打开，无需服务器）
├── data/
│   ├── characters.json           正式候选池（BP 系统直接读取）
│   ├── characters_all.json       全部 259 条灵初条目（含旧版/重复形态，带 isOld 标记）
│   └── pool.js                   预览页用的数据包装（window.BP_POOL）
├── assets/icons/                 头像文件，按 {raceId}.webp / {raceId}.png 命名
└── tools/build_pool.py           可重复执行的提取脚本
```

## 数据字段

`characters.json` 每条：

| 字段 | 说明 |
|------|------|
| id | 精灵 raceId |
| name / displayName | 原始名 / 去掉「（旧）」后缀的显示名 |
| era | 固定为 灵初 |
| element / elementRaw / subElement | 主属性 / 原始属性串 / 副属性 |
| position | 前排 / 后排 |
| rarity | 稀有度（SS、SP 等，部分为空） |
| roleText | 游戏内定位/技能解析 |
| description | 精灵背景描述 |
| tags | 机制标签（灵初较全） |
| skills | 普攻 / 超杀 / 天命技，含清洗后的描述 |
| hasIcon / icon | 是否有头像 / 头像文件名 |
| altIds | 同名其他形态 ID |

## 重新生成

```bash
python bp-system/tools/build_pool.py
```

脚本只读取项目内已有文件，不联网、不改动原项目代码。

## 注意

- 时代判定依据：ID 顺序 星迹 → 神运 → 灵初，且灵初技能文本中出现「获得契约精灵的神运技效果」。
- 「炫彩」为皮肤变体、神运已按要求移除，均未纳入主池；如需重新纳入，可在脚本的 `ERA_PREFIXES` 与前缀判断处扩展。
- 1v1 BP 系统已实现（见下节），`characters.json` 是其角色池数据源。

## 1v1 BP 系统

入口：`bp/index.html`。需通过本地 HTTP 服务打开，保证导播端与选手端共享 localStorage：

```bash
cd bp-system
python -m http.server 8765
```

- 导播端：`http://127.0.0.1:8765/bp/index.html?view=director`
- 选手 A：`http://127.0.0.1:8765/bp/index.html?view=A`
- 选手 B：`http://127.0.0.1:8765/bp/index.html?view=B`

**规则**
- Ban：A/B 交替各 5 次（共 10 步）
- Pick：蛇形 A→B→B→A→A→B… 各 7 次（共 14 步）
- BP 阶段全局 120s 倒计时，超时自动选取未用精灵
- 双方选择完成后进入布阵：120s 内各自把 7 只精灵放入 3×3 九宫格，支持拖拽或「点击选中→点击格子」放置/交换，超时自动填入
- 同一精灵全场只能被禁用或选择一次

**两端职责**
- 导播端：开始 / 暂停 / 继续 / 强制下一步 / 直接进布阵 / 重置，实时查看双方禁用、选择、布阵与操作日志
- 选手端：选择池只显示图标、ID、属性（附小字名称便于识别），仅在己方回合可拖拽或点击卡片，非己方回合锁定

**文件**：`bp/rules.js`（纯规则引擎）、`bp/app.js`（界面与同步）、`bp/index.html`、`bp/style.css`、`bp/tests/rules.test.js`（运行 `node bp/tests/rules.test.js`）。
多端通过 localStorage + storage 事件 + 400ms 轮询同步，同一浏览器不同标签页可同时使用。

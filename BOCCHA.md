# boccha — 多游戏社交推理平台(WIP)

> **Work in progress.** 基于 [oil-oil/wolfcha](https://github.com/oil-oil/wolfcha)(AI 狼人杀)扩展的多游戏实验:同一个 base(LLM 层、流式对话、TTS、人设生成、设计系统)上并行实现多个社交推理游戏。

## 上游 / Reference

- **上游仓库**: [oil-oil/wolfcha](https://github.com/oil-oil/wolfcha) — 原版 AI 狼人杀,本仓库的 `main` 追踪它(remote 名 `upstream`)
- 狼人杀本体代码保持零改动可玩(`/` 路由),所有新游戏是平行新增

## 新增游戏模式

| 游戏 | 路由 | 状态 |
|---|---|---|
| 阿瓦隆(标准局:梅林/派西维尔/刺客/莫甘娜,5–8 人) | `/avalon` | ✅ 可玩 |
| 血染钟楼(Trouble Brewing 精简 12 角色,LLM 说书人,5–8 人) | `/clocktower` | ✅ 可玩,调优中 |

每个游戏一套平行文件,不碰狼人杀耦合层:

```
src/types/<game>.ts           类型 + 静态规则表
src/game/<game>/              纯规则 / prompt 构建 / AI 决策(钟楼多一个 storyteller.ts)
src/store/<game>-machine.ts   jotai atom + localStorage 持久化
src/hooks/use<Game>GameLogic.ts  线性 async 主循环 + 单 pendingHuman Promise
src/app/<game>/page.tsx       UI(复用 wc-panel/PlayerCardCompact/TalkingAvatar)
```

## 本地免费游玩(不花 API 钱)

LLM 全部走本地 Claude Code / Codex CLI 订阅:

```bash
# 1. 本地网关(OpenAI 兼容 → claude -p)
node scripts/local-llm-gateway.mjs          # GATEWAY_MODEL=sonnet 换模型;GATEWAY_BACKEND=codex 走 codex

# 2. dev server(:3000 常被占,用 3100)
PORT=3100 pnpm dev
```

`.env.local` 关键项:

```bash
TOKENDANCE_BASE_URL=http://127.0.0.1:8788/v1   # 指到本地网关
TOKENDANCE_API_KEY=local
NEXT_PUBLIC_GENERATOR_MODEL=deepseek-v4-pro     # 角色生成也走网关
WOLFCHA_LOCAL_MODE=1                            # 跳过 Supabase auth/credits(勿在生产设)
CHAT_TIMEOUT_MS=300000                          # 本地 CLI 慢,放宽超时
NEXT_PUBLIC_SUPABASE_URL=https://placeholder.supabase.co   # 占位即可
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY=placeholder
SUPABASE_SERVICE_ROLE_KEY=placeholder
```

## CLI 测试路线(不开浏览器)

```bash
npx tsx scripts/avalon-selfcheck.ts                     # 阿瓦隆规则断言
npx tsx scripts/clocktower-selfcheck.ts                 # 钟楼规则断言
npx tsx scripts/clocktower-cli.ts --sim 300             # 无头随机代理整局 + 不变量(秒级)
npx tsx scripts/clocktower-cli.ts --sim 20 -v           # 打印事件流
npx tsx scripts/clocktower-cli.ts --llm --players 5     # 真 LLM 整局(需 dev server)
```

## TODO(下一步)

- [ ] 钟楼 AI prompt 调优(自我提名、投票策略)
- [ ] 阿瓦隆/钟楼战后复盘
- [ ] 游戏 variant 抽象层(现在是三份平行实现,跑通后再抽)
- [ ] 更多角色(莫德雷德/奥伯伦;渡鸦看守/市长/男爵)
- [ ] 首页游戏选择入口(现在是 WelcomeScreen 右上角链接)

# Orca-CJK 上游基线与验证记录

个人桌面开发版以 [stablyai/orca v1.4.323](https://github.com/stablyai/orca/tree/v1.4.323) 为基线。上游提交 `d0ea8932dcc60124d16507afa9c7b3b31a541d27`，源树 `37adfc3635876102bd3a5daba5c2838649613cb1`。仓库根提交 `18139b1b34ca0017088efa047168290b7e744526` 导入同一源树，保留上游 MIT 许可证。升级时按旧标签到新标签的差异在独立分支移植，再复核下列改动。

## 上游文件改动

| 位置                                                                                                                                                                                                         | 原因                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `.github/workflows/`、`.github/dependabot.yml`、`.github/CODEOWNERS`                                                                                                                                         | 归档至 `.github/upstream-workflows/`。个人版另行配置构建、签名、发布、审查与定时任务。 |
| `package.json`、`config/scripts/development/{electron-bundle-cache/dev-electron-bundle-identity,instance-isolation/dev-instance-isolation}.mjs`、`src/main/startup/profile-startup/dev-instance-identity.ts` | 新增 `dev:cjk`，独立数据目录和应用身份，正常启动关闭自动调试端口。开发版关闭遥测上传。 |
| `src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts`、`src/preload/{api-types,index}.ts`                                                                                                          | 按需加载本机主进程处理器，向桌面提供连接管理、运行、进度和停止接口。                   |
| `src/renderer/src/app-shell/{AppRootSurfaces,chrome/TitlebarLeftControls}.tsx`、`src/renderer/src/components/onboarding/{OnboardingFlow,landing/Landing}.tsx`                                                | 从主窗口和引导页打开个人模型面板。                                                     |
| `src/renderer/src/i18n/locales/{en,zh}.json`、`src/shared/plugins/languages/protected-copy-keys.json`                                                                                                        | 中英文文案与受保护词条。                                                               |
| `config/scripts/ci/unit-selection/check-test-file-runners.mjs`、`mobile/README.md`                                                                                                                           | 更新归档工作流的引用，保留上游测试分组检查。                                           |
| `README.md`                                                                                                                                                                                                  | 个人版启动与操作说明。                                                                 |

## 如何复核

1. 在 macOS 上执行 `pnpm dev:cjk`。自动验证时设置 `ORCA_BACKGROUND_LAUNCH=1`，从 `out/dev-instance.json` 读取本地 CDP 地址。可用 `ORCA_CJK_USER_DATA_PATH` 指向独立测试目录。
2. 从「模型与 Skills」添加两个兼容网关，在两个 Key 下分别选择模型。每名成员可勾选多个文本 Skill。审阅者只接收其他成员的回答，定稿人收到原题、匿名候选与评审意见。核验依赖业务规则时，将相关 Skill 也勾选给定稿人。
3. 选择两名成员的「Orca 和鸣」并输入合成任务。检查两路独立作答、两次交叉评审和一次定稿。展开记录，核对网关返回的模型 ID、请求标识和用量。并发设置控制同时进行的请求数，每轮上限控制模型请求次数，客户端沿用模型默认的输出长度。
4. 修改输入或撤销连接后重新预检。缺少必需的 Key、Skill 或请求额度会阻止执行。单独停止一名成员后检查其他结果仍可读，缺少必需成员时不会自动定稿。运行 `pnpm test src/main/runtime/harness/collaboration.test.ts --maxWorkers=2` 复核凭据路由、技能隔离、互审与取消。
5. 重新启动应用。勾选加密保存的连接和角色配置可复用，运行中断时打开工作台，核对已发出的请求与费用未知的步骤，确认网关没有收到自动重发。配置文件位于当前应用配置目录的 `orca-cjk.json`，系统保护不可用时 Key 只保留在内存。

## 如何判断互审有没有帮助

单模型对照时，让每个模型独立接收相同的完整材料、规则和任务。和鸣模式下把材料按角色分开，给定稿人分配适用的业务规则。初稿按各自当时可见的信息评估，区分合理待补、条件推算和确实有误的主张。

复核评审时，检查它能否用具体证据或反例指出会改变结论的问题，并给出可验证的修正。复核定稿时，确认关键结论有依据、相互转述没有被当作独立证据、未核实的解释仍保留不确定性。对照时分别记录准确性、端到端耗时、网关用量和实际扣费。单轮结果只说明该次表现。

## 已验证范围

Apple Silicon Mac 上先启动了隔离的原版工作区并打开终端与 Agent 菜单，再使用独立的 Orca-CJK 入口验证真实双 Key、多模型和逐成员 Skills。两位成员的互审链路包含五次推理。按分工配置定稿所需依据后，合成用量样例的有效量、超额量和金额通过独立复算。模拟测试另覆盖了三成员互审、失败、取消和错序回执。

本阶段为个人桌面的文本协作预览。自有模型接入原生工作区工具、工作流画布、自动续跑、其他平台和完整原生回归仍待验证。

## v1.5 使用说明

在「配置」选择单模型、经济合成、经济互审或旗舰收尾。新配置默认两人批量互审，已有配置保留原模式。旗舰收尾需另选定稿 Key。逐份互审时，三人各评两份初稿，共 10 次请求。互审会重新编号并打乱候选顺序，少量成员仍可能从内容中认出彼此。未勾选必需的成员缺席时，定稿人会收到缺失提示。

- 每把 Key 绑定独立地址。首次加载旧版配置会先备份为 `orca-cjk.json.v1.bak`。成功获取的模型列表可缓存 24 小时。未持久化的凭据仅在本次进程有效。401、403 只暂停对应 Key，429 可按 Retry-After 等待，原失败步骤不会自动重发。
- 只允许本机回环地址使用 HTTP，其他地址需要 HTTPS。请求禁止重定向。模型返回的 URL 和工具调用不会执行。启用流式输出时可接收 SSE 或同一响应中的普通 JSON。损坏的流不会触发第二次请求。
- 客户端不发送输出 Token 限制字段，也不设累计 Token 预算。配置中的上限按请求次数计算。预览按每份初稿或定稿 1,200 个输出 Token、每份被评初稿 500 个输出 Token 估算。实际长度由网关和模型决定。每次响应保留 4 MiB 的网络读取保护。
- 单价按每百万 Token 填写。运行开始时记录费率版本，按网关回报的输入、缓存命中和输出量估算。缺失数据或币种不一致时不合计。估算费用与网关是否已实际扣费分别显示。导出 CSV 后用请求 ID 对账。
- 「历史」可筛选、固定、导出或删除。当前配置目录下的 `orca-cjk/runs/` 每轮使用独立 JSONL 日志和摘要索引。发送前先写入发送意图，意外退出后再次打开工作台时恢复最后一条完整记录。记录发送意图后若无法确认请求结果，保守标为计费未知。恢复只读，不会自行补发。
- 仅重跑某步会生成一条新记录，只发一次请求。修复评审可再推进一次定稿，确认前会显示额外用量。原连接已替换、所需 Skill 版本不可用、正文已过期或被内容过滤时，不会默默换用其他输入。
- 默认保留正文 30 天，未固定的元数据保留 90 天。固定只保留元数据。数据在打开工作台或访问历史时清理。「敏感」仍会把内容发送给所选网关，跳过本轮正文留存和自动保存配置。手动保存的配置、Skill 文件和自行导出的文件独立保留。
- 个人 Skill 位于 `~/.orca-cjk/skills/<name>/SKILL.md`，本机项目可从 `.agents/skills/<name>/SKILL.md` 只读加载，同名时优先个人库。正文统一为 UTF-8 无 BOM、LF、末尾一个换行，再计算 SHA-256。运行快照保留摘要。模板默认省略 Skill 正文。导出会过滤常见凭据与路径格式，分享前仍须检查自由文本是否包含个人信息。

## 运行可复现的对照评测

`node scripts/smoke/cjk-headless.mjs` 在回环地址创建模拟网关，覆盖三人逐份互审和 10 题 × 3 种配置的对照与评委轮换。无需 Key。模拟结果只能验证流程和记账。独立的 `.github/workflows/orca-cjk.yml` 运行相关测试、冒烟与主进程和渲染层类型检查，上游归档工作流保持关闭。

自定义题集每行一个 JSON 对象，例如下面两道题。

```jsonl
{"id":"sum","prompt":"20 + 22 等于多少？只输出数字。","score":"numeric","expected":42,"tolerance":0}
{"id":"word","prompt":"把 blue 翻译为中文，只写一个字。","score":"exact","expected":"蓝"}
```

在 `setup.json` 里按下例配置已运行的本地兼容网关。可以在 `configs` 里添加更多配置，第一组作为配对差值的基准。真实网关的连接只写环境变量名 `keyEnv`，运行时每个变量需显式加一次 `--key-env 变量名`。非回环网关还需 `--allow-remote`，会产生真实请求和潜在费用。

```json
{
  "connections": { "default": { "baseUrl": "http://127.0.0.1:8080/v1" } },
  "judgeRotation": false,
  "configs": [
    {
      "name": "baseline",
      "config": {
        "mode": "single",
        "members": [{ "id": "a", "model": "model-a", "role": "", "skillIds": [] }],
        "editor": { "id": "final", "model": "model-a", "role": "", "skillIds": [] },
        "skills": [],
        "concurrency": 1,
        "maxCalls": 1
      }
    }
  ],
  "prices": []
}
```

```sh
node scripts/eval/run.mjs --cases tasks.jsonl --configs setup.json --out report.json
```

报告包含逐题结果、调用数、用量、估算费用、通过率、配对差值的 95% bootstrap 区间、每次成功成本和 p95 耗时。开启 `judgeRotation` 会额外调用评委，分别列出基础、轮换与合并开销。只有定稿与唯一候选完全一致时才归属，改写或多份相同答案无法据此判断偏好。工作台「评测」展示最近一次摘要，完整报告还会写入 `~/.orca-cjk/eval/latest.json`。评测报告独立于工作台历史，请按需清理。

- `score: "command"` 需显式传入可信的本地 Node 评分脚本 `--grader grader.mjs`。它从标准输入接收包含题目和答案的 JSON，正常退出码 0 表示通过，静默退出码 1 表示不通过。不要运行来自模型输出的脚本。
- `score: "manual"` 需保留答案。在 `ratings.jsonl` 中每行填写一个评分，例如 `{"runId":"原报告中该题的运行 ID","passed":true}`。对已保存报告执行 `node scripts/eval/run.mjs --rescore report.json --ratings ratings.jsonl --out graded.json` 即可离线重算。

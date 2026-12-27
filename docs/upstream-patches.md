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
2. 从「模型与 Skills」连接同一个兼容网关，在两个 Key 下分别选择模型。每名成员可勾选多个文本 Skill。审阅者只接收其他成员的回答，定稿人收到原题、匿名候选与评审意见。核验依赖业务规则时，将相关 Skill 也勾选给定稿人。
3. 选择两名成员的「Orca 和鸣」并输入合成任务。检查两路独立作答、两次交叉评审和一次定稿。展开记录，核对网关返回的模型 ID、请求标识和用量。并发设置控制同时进行的请求数，每轮上限控制模型请求次数，客户端沿用模型默认的输出长度。
4. 修改输入或撤销连接后重新预检。缺少必需的 Key、Skill 或请求额度会阻止执行。单独停止一名成员后检查其他结果仍可读，缺少必需成员时不会自动定稿。运行 `pnpm test src/main/runtime/harness/collaboration.test.ts --maxWorkers=2` 复核凭据路由、技能隔离、互审与取消。
5. 重新启动应用。勾选加密保存的连接和角色配置可复用，运行结果仅在当前应用进程内保留。配置文件位于当前应用配置目录的 `orca-cjk.json`，系统保护不可用时 Key 只保留在内存。

## 如何判断互审有没有帮助

单模型对照时，让每个模型独立接收相同的完整材料、规则和任务。和鸣模式下把材料按角色分开，给定稿人分配适用的业务规则。初稿按各自当时可见的信息评估，区分合理待补、条件推算和确实有误的主张。

复核评审时，检查它能否用具体证据或反例指出会改变结论的问题，并给出可验证的修正。复核定稿时，确认关键结论有依据、相互转述没有被当作独立证据、未核实的解释仍保留不确定性。对照时分别记录准确性、端到端耗时、网关用量和实际扣费。单轮结果只说明该次表现。

## 已验证范围

Apple Silicon Mac 上先启动了隔离的原版工作区并打开终端与 Agent 菜单，再使用独立的 Orca-CJK 入口验证真实双 Key、多模型和逐成员 Skills。两位成员的互审链路包含五次推理。按分工配置定稿所需依据后，合成用量样例的有效量、超额量和金额通过独立复算。模拟测试另覆盖了三成员互审、失败、取消和错序回执。

本阶段为个人桌面的文本协作预览。自有模型接入原生工作区工具、工作流画布、跨进程任务恢复、其他平台和完整原生回归仍待验证。

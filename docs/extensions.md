# 扩展中心：审计插件与技能生态

> 仓库根 `plugins/` 下每个目录是一个可独立加载的审计插件（`plugin.json` + `index.mjs`），`skills/` 下每张 `SKILL.md` 是一张技能卡；编排器负责发现、校验、持久化并按需执行。
> 扩展中心同时把 **审计插件**、**技能库（skills）**、**MCP 服务池** 与 **API 预设目录** 收进同一个工作台视图与命令行入口。

## 1 · 概览

| 项 | 数值 |
| --- | --- |
| 内置插件 | **89 个**（plugins/<id>/plugin.json + index.mjs） |
| 插件分类 | **5 类**：验证 31 · 质量 35 · 文档 8 · 流程 14 · 集成 1 |
| 声明规则 | **97 条**（finding.rule） |
| 启用状态 | SQLite `extension_states` 表（`id` / `enabled` / `updated_at`），重启后保持 |
| 技能库 | **204 条** = 内置 4 条 + `skills/` 技能卡 200 张（`skills` 表，`/api/skills`、`bpq skills`） |
| MCP 服务池 | 2 个内置 MCP 服务（`mcp_servers` 表，`/api/mcp-servers`） |
| API 预设 | 36 个多供应商预设 / 4 种协议 / 89 个候选模型（见 [`api-presets.md`](api-presets.md)） |
| 脚手架库 | 15 个可运行项目模板（cli / library / service / web / extension / docs，见 [`scaffolds.md`](scaffolds.md)） |
| 案例库 | 29 个复杂案例规格模板（24 个领域，可被规格解析器直接解析，见 [`cases.md`](cases.md)） |

## 2 · 快速开始（CLI）

```powershell
# 列出插件与启用状态（需要工作台在跑）
bpq extensions
bpq extensions --json

# 对某个目录运行已启用插件（默认目录为当前目录，可用 --dir 指定）
bpq extensions run --dir 送审/04-验收材料/unzipped-product
bpq extensions run --dir workflow-orchestrator --json

# 只运行指定插件（即使它已被停用）
bpq extensions run secret-scan debugger-guard --dir <dir>

# 技能库 / API 预设
bpq skills
bpq presets
```

- 命令别名：`bpq plugins` 等价于 `bpq extensions`。
- 退出码：`0` = 判定 **PASS**（无阻断、无严重、无失败）；`1` = **WARN**（存在严重发现）或 **BLOCKED**（存在阻断发现或插件执行失败）；`2` = 用法错误。
- `--json` 输出完整 `ExtensionRunPayload`：`{ dir, ranAt, results, summary }`。

## 3 · 内置插件目录（89 个）

| 分类 | id | 名称 | 说明 | 规则 |
| --- | --- | --- | --- | --- |
| 验证 verification | `test-presence-guard` | 测试资产存在性 | 项目含代码文件但没有任何测试文件（*.test.* / tests/ / verify/）时给出阻断信号。 | `tests-present` |
| 验证 verification | `debugger-guard` | 调试断点拦截 | 检查业务代码中遗留的 debugger 语句，避免交付物在浏览器里意外暂停。 | `no-debugger` |
| 验证 verification | `no-eval-guard` | 动态代码执行检查 | 扫描源码中的 eval( 与 new Function( 调用，提示改用安全解析或显式函数。 | `no-eval` |
| 验证 verification | `empty-catch-guard` | 空异常吞咽检查 | 定位空的 catch 块（catch {} / catch (e) {}），这类写法会静默吞掉真实错误。 | `no-empty-catch` |
| 验证 verification | `type-suppression-guard` | 类型抑制注释检查 | 扫描 TypeScript 源码中的 @ts-ignore / @ts-nocheck / @ts-expect-error，避免用注释掩盖类型错误。 | `no-type-suppression` |
| 验证 verification | `secret-scan` | 密钥与凭据扫描 | 扫描交付目录中疑似泄露的私钥、云访问密钥、API Key、GitHub Token 与硬编码口令，命中即阻断。 | `secret.private-key` `secret.aws-access-key` `secret.api-key-sk` `secret.github-token` `secret.hardcoded-credential` |
| 验证 verification | `secret-fallback-guard` | 敏感配置默认值兜底检查 | 扫描 KEY / TOKEN / SECRET / PASSWORD 环境变量使用 || 或 ?? 回退到硬编码字面量的写法。 | `secret-fallback` |
| 验证 verification | `shell-injection-guard` | 命令注入面检查 | 扫描 exec / execSync / execFileSync 中拼接变量或模板字符串的调用。 | `shell-injection` |
| 验证 verification | `weak-hash-guard` | 弱哈希算法检查 | 扫描 createHash/createHmac 使用 md5 或 sha1 的调用。 | `weak-hash` |
| 验证 verification | `dependency-pin-guard` | 依赖版本固定检查 | 扫描 package.json，依赖声明为 * / latest / 空串等未固定写法时给出告警。 | `pinned-dependencies` |
| 验证 verification | `compose-privileged` | Compose 特权模式检查 | 检查 docker-compose 中的 privileged: true。 | `compose-privileged` |
| 验证 verification | `go-panic` | Go panic 使用检查 | 扫描业务代码中的 panic( 调用。 | `go-panic` |
| 验证 verification | `go-sql-concat` | Go SQL 拼接注入面 | 检查 Query/Exec 调用中拼接变量或模板字符串的 SQL。 | `go-sql-concat` |
| 验证 verification | `go-insecure-tls` | Go TLS 校验关闭检查 | 检查 tls.Config 中 InsecureSkipVerify: true。 | `go-insecure-tls` |
| 验证 verification | `no-innerhtml-guard` | innerHTML 注入面检查 | 扫描 innerHTML / outerHTML 赋值与 dangerouslySetInnerHTML，提示改用文本节点或净化。 | `no-innerhtml` |
| 验证 verification | `java-empty-catch` | Java 空 catch 块检查 | 检查 Java 中的空 catch 块。 | `java-empty-catch` |
| 验证 verification | `js-document-write` | JS document.write 检查 | 检查 document.write( 调用（阻塞解析且易被注入）。 | `js-document-write` |
| 验证 verification | `js-localstorage-secret` | JS localStorage 敏感值检查 | 检查把 token 写入 localStorage 的调用。 | `js-localstorage-secret` |
| 验证 verification | `py-eval-exec` | Python 动态执行检查 | 扫描 Python 源码中的 eval( / exec( 调用。 | `py-eval-exec` |
| 验证 verification | `py-bare-except` | Python 裸 except 检查 | 检查 Python 代码中的裸 except:，它会吞掉包括 KeyboardInterrupt 在内的所有异常。 | `py-bare-except` |
| 验证 verification | `py-os-system` | Python os.system 调用检查 | 扫描 os.system( 直接执行 shell 命令。 | `py-os-system` |
| 验证 verification | `py-shell-true` | Python shell=True 检查 | 扫描 subprocess 调用中 shell=True 的写法。 | `py-shell-true` |
| 验证 verification | `py-sql-fstring` | Python SQL f-string 注入面 | 检查 execute(f"...") 形式的 SQL 字符串拼接。 | `py-sql-fstring` |
| 验证 verification | `py-verify-false` | Python TLS 校验关闭检查 | 扫描 requests 等调用中 verify=False 关闭证书校验的写法。 | `py-verify-false` |
| 验证 verification | `shell-rm-rf-var` | Shell 变量递归删除检查 | 检查 rm -rf 后直接引用变量（路径为空时风险极大）。 | `shell-rm-rf-var` |
| 验证 verification | `shell-curl-pipe-sh` | Shell 远程脚本直管检查 | 检查 curl/wget 管道到 sh/bash 的写法。 | `shell-curl-pipe-sh` |
| 验证 verification | `shell-eval-cmd` | Shell eval 使用检查 | 扫描 shell 脚本中的 eval 命令拼接。 | `shell-eval-cmd` |
| 验证 verification | `sql-update-without-where` | SQL 无 WHERE 更新检查 | 检查没有 WHERE 条件的 UPDATE 语句。 | `sql-update-without-where` |
| 验证 verification | `sql-delete-without-where` | SQL 无 WHERE 删除检查 | 检查没有 WHERE 条件的 DELETE 语句。 | `sql-delete-without-where` |
| 验证 verification | `sql-drop-table` | SQL DROP TABLE 检查 | 检查 SQL/迁移脚本中的 DROP TABLE。 | `sql-drop-table` |
| 验证 verification | `terraform-open-cidr` | Terraform 全开放 CIDR 检查 | 扫描 Terraform 配置中的 0.0.0.0/0 全开放网段。 | `terraform-open-cidr` |
| 质量 quality | `html-button-type-guard` | 按钮 type 属性检查 | 检查 <button> 是否声明 type，避免表单内按钮默认触发提交。 | `html-button-type` |
| 质量 quality | `large-file-guard` | 大文件与单文件规模检查 | 标记超过 120 KB 的文本/源码文件（排除锁文件与压缩产物），提示拆分或外置资产。 | `large-file` |
| 质量 quality | `http-url-guard` | 明文 HTTP 地址检查 | 扫描业务代码中硬编码的非本机 http:// 地址，提醒改用 HTTPS 或配置注入。 | `no-insecure-http` |
| 质量 quality | `console-guard` | 生产日志调用检查 | 检查业务源码中直接调用的 console.log / console.debug（跳过脚本、CLI 与测试）。 | `no-console-log` |
| 质量 quality | `html-img-alt-guard` | 图片 alt 属性检查 | 检查 <img> 标签是否缺少 alt 属性。 | `html-img-alt` |
| 质量 quality | `html-viewport-guard` | 响应式 viewport 检查 | 检查 HTML 是否声明 viewport meta，保证移动端按设备宽度渲染。 | `html-viewport` |
| 质量 quality | `anchor-blank-rel-guard` | 新窗口链接安全属性 | 检查 target="_blank" 的外链是否带 rel="noopener"，防止反向标签劫持。 | `anchor-blank-rel` |
| 质量 quality | `todo-guard` | 遗留 TODO 注释统计 | 统计代码里遗留的 TODO / FIXME / HACK / XXX 注释，提醒把欠账显式化。 | `no-todo` |
| 质量 quality | `hardcoded-ip-guard` | 硬编码公网 IP 检查 | 扫描源码中硬编码的公网 IPv4 地址（排除回环/内网/保留网段）。 | `hardcoded-ip` |
| 质量 quality | `ci-action-tag` | CI Action 版本固定检查 | 检查 GitHub Actions 中 uses: owner/action@tag 未固定到 commit SHA。 | `ci-action-tag` |
| 质量 quality | `cookie-flags-guard` | Cookie 安全属性检查 | 扫描 Set-Cookie 响应头是否缺少 HttpOnly 或 SameSite 属性。 | `cookie-flags` |
| 质量 quality | `cors-wildcard-guard` | CORS 通配来源检查 | 扫描 Access-Control-Allow-Origin 或 cors 配置被设为 * 的写法。 | `cors-wildcard` |
| 质量 quality | `css-important` | CSS !important 检查 | 扫描样式表中的 !important 覆盖。 | `css-important` |
| 质量 quality | `css-outline-none` | CSS 移除焦点轮廓检查 | 检查 CSS 中的 outline: none / 0（破坏键盘焦点可见性）。 | `css-outline-none` |
| 质量 quality | `dockerfile-add` | Dockerfile ADD 指令检查 | 检查 Dockerfile 中的 ADD 指令（优先 COPY）。 | `dockerfile-add` |
| 质量 quality | `dockerfile-apt-recommends` | Dockerfile apt 冗余包检查 | 检查 apt-get install 未加 --no-install-recommends。 | `dockerfile-apt-recommends` |
| 质量 quality | `go-fmt-print` | Go 调试输出检查 | 扫描 Go 源码中的 fmt.Print/Println/Printf 调试输出。 | `go-fmt-print` |
| 质量 quality | `go-context-todo` | Go context.TODO 遗留检查 | 检查遗留的 context.TODO() 占位调用。 | `go-context-todo` |
| 质量 quality | `go-http-no-timeout` | Go HTTP Client 超时缺失 | 检查 &http.Client{} 空结构体（默认无超时）。 | `go-http-no-timeout` |
| 质量 quality | `html-title-guard` | HTML 标题检查 | 检查 HTML 是否包含非空 <title>，缺失时给出告警。 | `html-title` |
| 质量 quality | `html-empty-href` | HTML 空链接检查 | 检查 <a href="#"> / href="" / javascript:void(0) 形式的空链接。 | `html-empty-href` |
| 质量 quality | `html-doctype-guard` | HTML 文档类型声明 | 检查每个 HTML 文件首行是否为 <!DOCTYPE html>，避免怪异模式渲染。 | `html-doctype` |
| 质量 quality | `html-lang-guard` | HTML 语言属性检查 | 检查 <html> 标签是否声明 lang 属性。 | `html-lang` |
| 质量 quality | `html-tabindex-positive` | HTML 正 tabindex 检查 | 检查 tabindex="1..9" 正数（打乱自然焦点顺序）。 | `html-tabindex-positive` |
| 质量 quality | `duplicate-id-guard` | HTML 重复 id 检查 | 检查单个 HTML 文件内是否存在重复的 id 属性。 | `html-duplicate-id` |
| 质量 quality | `java-system-out` | Java 标准输出调试检查 | 扫描 Java 源码中的 System.out.println 调试输出。 | `java-system-out` |
| 质量 quality | `java-print-stack-trace` | Java 堆栈直出检查 | 检查 printStackTrace() 直接打印堆栈的写法。 | `java-print-stack-trace` |
| 质量 quality | `java-thread-sleep` | Java Thread.sleep 检查 | 扫描 Java 源码中的 Thread.sleep( 调用。 | `java-thread-sleep` |
| 质量 quality | `js-alert-call` | JS alert 弹窗检查 | 扫描前端代码中的 alert( 弹窗调用。 | `js-alert-call` |
| 质量 quality | `js-var-declaration` | JS var 声明检查 | 扫描 JS/TS 代码中的 var 声明，提示改用 let/const。 | `js-var-declaration` |
| 质量 quality | `nginx-server-tokens` | Nginx 版本号暴露检查 | 检查 nginx.conf 中 server_tokens on。 | `nginx-server-tokens` |
| 质量 quality | `py-debug-print` | Python 调试输出检查 | 扫描 Python 源码中的 print( 调试输出（跳过测试）。 | `py-debug-print` |
| 质量 quality | `py-wildcard-import` | Python 通配导入检查 | 检查 from ... import * 通配导入。 | `py-wildcard-import` |
| 质量 quality | `sql-select-star` | SQL SELECT * 检查 | 扫描 SQL 中的 SELECT *（宽表与索引失效风险）。 | `sql-select-star` |
| 质量 quality | `yaml-debug-flag` | YAML 调试开关检查 | 扫描 YAML 配置中的 debug: true。 | `yaml-debug-flag` |
| 文档 documentation | `editorconfig-missing` | .editorconfig 缺失检查 | 存在 package.json 但根目录缺少 .editorconfig 时提醒统一缩进与换行风格。 | `editorconfig-missing` |
| 文档 documentation | `changelog-guard` | 变更日志检查 | 提醒维护 CHANGELOG.md：缺失或内容少于 200 字符时给出轻微告警。 | `changelog-present` |
| 文档 documentation | `license-guard` | 许可证文件检查 | 检查项目根目录是否存在 LICENSE / LICENSE.md 且内容非空。 | `license-present` |
| 文档 documentation | `file-header-guard` | 源文件头注释检查 | 检查源码文件前两行是否有用途/职责说明注释，最多报告 10 个缺失文件。 | `file-header` |
| 文档 documentation | `json-placeholder-value` | JSON 占位值检查 | 扫描 JSON 中的 changeme / TODO / placeholder 占位值。 | `json-placeholder-value` |
| 文档 documentation | `markdown-unclosed-fence` | Markdown 代码块闭合检查 | 统计 Markdown 中 ``` 围栏数量，数量为奇数说明存在未闭合代码块。 | `markdown-unclosed-fence` |
| 文档 documentation | `readme-usage-guard` | README 使用说明检查 | 检查 README 是否包含安装与运行/使用说明（关键词：install/安装、run/start/使用）。 | `readme-usage` |
| 文档 documentation | `readme-guard` | README 完整性检查 | 检查根目录是否存在 README.md 且内容达到最小可读长度（200 字符）。 | `readme-present` `readme-substantial` |
| 流程 workflow | `dockerignore-missing` | .dockerignore 缺失检查 | 存在 Dockerfile 但缺少 .dockerignore 时提醒，避免把 node_modules / .env 打进构建上下文。 | `dockerignore-missing` |
| 流程 workflow | `gitignore-guard` | .gitignore 覆盖检查 | 检查项目是否提供 .gitignore；存在 .env 时进一步核对 .env 已被忽略。 | `gitignore-present` `gitignore-env` |
| 流程 workflow | `lockfile-presence-guard` | 锁文件存在性检查 | 存在 package.json 但缺少任何锁文件时提醒补充，保证依赖可复现。 | `lockfile-present` |
| 流程 workflow | `placeholder-test-script-guard` | 占位测试脚本检查 | 识别 package.json 中仍为 "no test specified" 之类占位命令的 test 脚本。 | `placeholder-test-script` |
| 流程 workflow | `workflow-permissions` | CI 工作流权限声明检查 | 检查 .github/workflows/*.yml 是否缺少显式 permissions 声明。 | `workflow-permissions` |
| 流程 workflow | `dockerfile-root-user` | Dockerfile 非 root 用户检查 | 检查存在 Dockerfile 但未通过 USER 指令切换到非 root 用户。 | `dockerfile-root-user` |
| 流程 workflow | `dockerfile-latest-tag` | Dockerfile latest 标签检查 | 检查 Dockerfile 中 FROM ...:latest 的不固定基础镜像。 | `dockerfile-latest-tag` |
| 流程 workflow | `json-validity-guard` | JSON 文件可解析性 | 逐个解析仓库内的 .json 文件，报告语法错误的 JSON。 | `valid-json` |
| 流程 workflow | `k8s-latest-image` | K8s latest 镜像标签检查 | 扫描 YAML 中 image: ...:latest 的不固定镜像。 | `k8s-latest-image` |
| 流程 workflow | `package-engines-guard` | Node 运行时声明检查 | 检查 package.json 是否声明 engines.node，明确支持的 Node 版本。 | `engines-field` |
| 流程 workflow | `package-script-guard` | package.json 脚本检查 | 校验 package.json 是否为合法 JSON，以及是否声明 test 与 start/dev/serve 入口脚本。 | `package-json-valid` `package-scripts` |
| 流程 workflow | `package-meta-guard` | package.json 元信息检查 | 检查 package.json 是否声明 name / version / description / license 四项基础元信息。 | `package-meta` |
| 流程 workflow | `shell-strict-mode` | Shell 严格模式检查 | 检查 shell 脚本是否缺少 set -e / set -euo pipefail 严格模式。 | `shell-strict-mode` |
| 流程 workflow | `tsconfig-strict-guard` | TypeScript strict 检查 | 存在 tsconfig.json 且未开启 strict 时给出告警。 | `tsconfig-strict` |
| 集成 integration | `env-example-guard` | 环境变量模板检查 | 存在 .env 但缺少 .env.example 时告警，并对比两份文件的配置项是否齐全。 | `env-example` `env-example-keys` |

严重度约定：`blocker` 阻断（如疑似密钥泄露）· `major` 严重（安全/类型/测试资产/依赖固定等）· `minor` 轻微（技术债、文档、体积、Web 语义等）· `info` 提示。未知严重度在归一化时兜底为 `minor`。

## 4 · 插件清单规范（`plugin.json`）

```json
{
  "id": "secret-scan",
  "name": "密钥与凭据扫描",
  "version": "1.0.0",
  "category": "verification",
  "description": "扫描交付目录中疑似泄露的私钥、云访问密钥、API Key、GitHub Token 与硬编码口令，命中即阻断。",
  "entry": "index.mjs",
  "defaultEnabled": true,
  "tags": ["安全", "密钥", "阻断"],
  "rules": ["secret.private-key", "secret.aws-access-key", "secret.api-key-sk", "secret.github-token", "secret.hardcoded-credential"]
}
```

| 字段 | 约束 |
| --- | --- |
| `id` | `^[a-z0-9][a-z0-9-]{2,47}$`，且必须与目录名一致 |
| `name` | 非空，≤ 60 字符 |
| `version` | 语义化版本 `x.y.z`（可带预发布/构建后缀） |
| `category` | `verification` / `quality` / `documentation` / `workflow` / `integration` |
| `description` | 2–400 字符 |
| `entry` | 默认 `index.mjs`，仅允许同目录 `.mjs` / `.js` 文件名（不允许路径分隔符） |
| `defaultEnabled` | 布尔，默认 `true` |
| `tags` | 字符串数组（每项 ≤ 24 字符） |
| `rules` | 可选，声明的规则 id 列表（用于展示与自检） |

非法清单不会让服务崩溃：`discoverExtensions()` 把它记入 `issues`（`{ dir, error }`），其余插件照常加载。

## 5 · 钩子契约（`index.mjs`）

```js
/** 插件职责与规则说明（文件头）。 */
export function run(ctx) {
  // ctx.rootDir：待审计目录（绝对路径）；ctx.now：ISO 时间
  return [
    { rule: 'no-debugger', severity: 'major', message: '发现 debugger 语句', path: 'src/app.mjs', line: 7, hint: '删除断点' },
  ];
}
```

- `run(ctx)` 可以是同步或异步函数，返回 finding 数组；每个 finding 的 `rule` / `message` 必填，`severity` 缺省或非法时兜底为 `minor`，`path` / `line` / `hint` 可选。
- 插件只读扫描目标目录，不得写盘；实现为纯 ESM、零第三方依赖。
- 单个插件加载或执行抛错只影响它自己：`{ ok: false, error, findings: [], durationMs }`，其他插件结果照常返回。
- 单个插件最多保留 **200 条** finding；目标目录不存在时该插件返回 `ok: false`（错误「目标目录不存在」）。
- 插件目录解析顺序：显式参数 → 环境变量 `BPQ_PLUGINS_DIR` → `<cwd>/plugins` → `<cwd>/../plugins` → 仓库根 `plugins/`。

## 6 · 启用状态与 HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/extensions` | 插件列表：`{ pluginsDir, extensions[], issues[], summary{ total, enabled, categories } }`；`extensions` 每项含清单字段 + `enabled` / `path` / `updatedAt` |
| POST | `/api/extensions/:id/toggle` | 体 `{ enabled: boolean }`（缺省取反）；写入 `extension_states` 并返回 `{ state, ...列表 }`；未知 id → 404 |
| POST | `/api/extensions/run` | 体 `{ dir?: string, ids?: string[] }`；缺省运行**已启用**插件，`ids` 显式指定时忽略启用状态；返回 `ExtensionRunPayload` 并写一条审计台账；目录不存在或未知 id → 404 |
| GET | `/api/api-presets` | API 预设目录：`{ presets[], summary{ total, protocols, local, models } }` |

与既有能力的关系：技能库走 `/api/skills`（`bpq skills`，共 204 条），MCP 服务池走 `/api/mcp-servers`，二者与扩展中心视图并列展示。

## 7 · 工作台视图

左侧导航新增 **扩展中心**（`renderer/src/views/ExtensionsView.tsx`，路由 hash 无侵入）：

- 顶部概览：插件数 / 启用数 / 分类数 / API 预设数 / 技能与 MCP 数；
- **审计插件**：按分类筛选（全部 / 验证 / 质量 / 文档 / 流程 / 集成）、每卡展示清单字段与启用开关（即点即存）；
- **运行审计**：输入目录 → 运行已启用插件 → 汇总标签（成功 / 失败 / 阻断 / 严重 / 轻微 / 提示）与逐插件发现列表（含文件:行号与修复提示）；
- **模型供应商 API 预设**：关键词搜索 + 协议筛选 + 卡片（协议、区域、Base URL、默认模型、候选模型、密钥环境变量、说明）；
- **技能库** 与 **MCP 服务池**：展示已有条目（技能库含技能卡全文）。

## 8 · 回归门禁

| 门禁 | 覆盖 |
| --- | --- |
| `verify/extension-registry.verify.ts` | 清单校验（9 类非法拒绝）· 目录发现与 issues · finding 归一化与异常隔离 · 真实 89 个插件 / 5 分类（验证 31 / 质量 35 / 文档 8 / 流程 14 / 集成 1）· 缺陷夹具 89/89 命中（94 条：阻断 1 / 严重 40 / 轻微 53）· 干净夹具 0 发现 · SQLite 状态持久化 · HTTP 端到端（列表 / toggle / run / 404 / API 预设 / 审计台账） |
| `verify/api-presets.verify.ts` | 36 预设字段约束 · 4 协议覆盖 · 远端 HTTPS / 本地回环 · 默认模型在候选列表 · 环境变量格式 · 汇总 / 查询 / 搜索 / payload 一致 |
| `verify/skill-library.verify.ts` | 技能卡解析（7 类非法拒绝）· 目录发现 · 仓库 200 张卡 / 5 分类 / 标题唯一 · SQLite 幂等写入（内置 4 + 200 = 204，id 不变）· HTTP `/api/skills` 204 条 |
| `verify/bpq-cli.verify.ts` | **14 组**：新增 extensions 列表 / 审计退出码 / 别名 / 404 / 未知子命令、presets 列表 / 详情 / 未知 id、skills |

## 9 · 新增一个插件

1. 新建 `plugins/<id>/plugin.json`（字段见 §4）与 `plugins/<id>/index.mjs`（导出 `run(ctx)`）；
2. 运行 `node workflow-orchestrator/node_modules/tsx/dist/cli.mjs verify/extension-registry.verify.ts` 与 `bpq extensions` 确认清单可发现；
3. 如修改 `src/` 或 `verify/`，同步 `docs/reference-manifest.json` 的 sha256 与 reason，并跑 `node scripts/verify-reference.mjs` 与 `node scripts/check.mjs`。

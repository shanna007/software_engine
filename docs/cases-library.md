# 复杂案例库（29 个可解析规格模板 · 24 个领域）

> 仓库根 `cases/<slug>/` 下每个目录是一份可复用的复杂案例规格：`meta.json` 声明规模与领域，`case.md` 是标准设计规格 Markdown（目标 / 模块 / 需求 / 验收标准 / 假设），可直接交给 `parseRequirementsMarkdown` 解析与编排器试运行。
> 代码：`workflow-orchestrator/src/engines/case-library.ts`；回归：`verify/case-library.verify.ts`。

## 1 · 概览

| 项 | 数值 |
| --- | --- |
| 案例模板 | **29** 个（24 个领域） |
| 单案例规模 | 需求 8 条（6 FR + 2 NFR）· 验收标准 4 条（均带可执行命令）· 模块 4 个 |
| 元数据 `meta.json` | `id` / `title` / `domain` / `summary` / `scale{requirements, acceptance, modules}` / `tags` / `specFile` |
| 校验 | 元数据字段（7 类非法拒绝）· 目录发现 issues · 与 `parseRequirementsMarkdown` 逐案例核对 需求/验收/模块 计数一致 · 编号唯一 · 每条 AC 带可执行命令 |

## 2 · 案例目录（29 个）

| slug | 名称 | 领域 |
| --- | --- | --- |
| `campus-secondhand` | 校园二手交易平台 | 电商交易 |
| `smart-ticket-triage` | 智能工单分诊系统 | 研发效能 |
| `online-course-exam` | 在线课程与考试平台 | 教育 |
| `hospital-appointment` | 医院预约挂号系统 | 医疗健康 |
| `library-lending` | 图书馆借阅管理系统 | 文化服务 |
| `job-board` | 校园招聘与实习平台 | 人力资源 |
| `logistics-tracking` | 校园快递驿站管理系统 | 物流 |
| `food-delivery` | 校园外卖与到店自取 | 本地生活 |
| `hotel-booking` | 民宿与酒店预订系统 | 旅游住宿 |
| `fitness-booking` | 健身房团课预约系统 | 运动健康 |
| `personal-ledger` | 个人记账与预算应用 | 财务工具 |
| `textbook-market` | 二手教材循环平台 | 校园交易 |
| `club-activity` | 社团活动报名与签到 | 校园文化 |
| `parking-reservation` | 校园停车位预约系统 | 交通 |
| `parcel-pickup` | 校园代取快递与跑腿 | 校园服务 |
| `carpool-matching` | 校区间拼车匹配 | 交通出行 |
| `lab-equipment` | 实验室设备预约系统 | 科研教学 |
| `contest-registration` | 学科竞赛报名与作品提交 | 竞赛管理 |
| `dorm-repair` | 宿舍报修与维修派单系统 | 后勤服务 |
| `lost-and-found` | 校园失物招领平台 | 校园服务 |
| `event-registration` | 大型活动报名与票务 | 活动管理 |
| `survey-builder` | 问卷与调研工具 | 数据工具 |
| `study-room` | 自习室与研讨间预约 | 校园服务 |
| `alumni-network` | 校友信息与活动网络 | 社交 |
| `canteen-review` | 食堂菜品评价与排行 | 校园生活 |
| `course-evaluation` | 课程评价与选课助手 | 教育 |
| `internship-tracker` | 实习进度跟踪与鉴定 | 教务 |
| `community-groupbuy` | 社区团购与自提点 | 电商交易 |
| `rental-market` | 校园物品租赁平台 | 校园交易 |

## 3 · 使用方式

```powershell
# 查看任意案例规格
Get-Content cases\hospital-appointment\case.md

# 回归门禁（29 个案例逐条用 parseRequirementsMarkdown 解析并核对规模）
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs workflow-orchestrator\verify\case-library.verify.ts
```

## 4 · 新增一个案例

1. 新建 `cases/<slug>/meta.json`（字段见上表）与 `cases/<slug>/case.md`；
2. `case.md` 按「# 设计规格：标题 / ## 目标 / ## 模块 / ## 需求（FR-xx、NFR-xx）/ ## 验收标准（AC-xx 带 \`node --test …\`）/ ## 假设」书写；
3. 运行 `verify/case-library.verify.ts` 确认 `meta.scale` 与解析结果一致；
4. 可选：更新本文件目录表。

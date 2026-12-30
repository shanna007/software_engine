import type {
  BuiltinDesignSpecPreset,
  WorkflowCustomization,
} from '../shared/types.ts';

export const DEFAULT_WORKFLOW_CUSTOMIZATION: WorkflowCustomization = {
  templatePreset: 'fullstack_se',
  includeHumanGate: true,
  includeSecurityPass: true,
  includeQaAudit: true,
  maxParallelWorkers: 3,
  dddStrictCheck: true,
  pmAgentMode: 'hybrid_llm',
  budgetUsdLimit: 2.5,
  routerPolicy: 'baseline',
};

export const BUILTIN_DESIGN_SPEC_PRESETS: readonly BuiltinDesignSpecPreset[] = [
  {
    id: 'preset-se-orchestrator',
    nameZh: '案例一：通用多智能体 SE 工作流编排台',
    nameEn: 'Case 1: Multi-Agent SE Workflow Workbench',
    categoryZh: '研发效能 · 系统测试案例',
    categoryEn: 'SE Tooling · Reference Case',
    recommendedTemplate: 'fullstack_se',
    markdown: `# 设计规格：多智能体软件工程工作流编排台

## 目标
构建通用、可定制的软件工程工作流编排引擎，支持导入任意产品的设计规格，由项目管理智能体拆解模块化开发任务，编译并校验孪生图有向无环图，实时展示执行过程，并提供可确定恢复的检查点。

## 模块
- **规格解析与项目管理任务拆解（SpecParser）** (\`src/core/**\`): 解析设计规格章节，提取架构模块，生成可并行的工作分解任务切片，并保留追踪引用。
- **编排与交付认证** (\`src/engines/**\`): 调度当前已就绪节点，执行确定性命令门禁，检查不变量，并在限定次数内通过检查点进行失败回退。
- **SQLite 持久化与治理** (\`src/store/**\`): 持久化工作流、领域驱动设计统一术语表（Ubiquitous Glossary）、基于艾宾浩斯遗忘曲线的认知回灌胶囊，以及工程宪法约束。
- **DirectUI 交互式拓扑工作台** (\`renderer/src/**\`): 展示阶段容器、实时执行有向无环图、词元与费用遥测，支持一键导出工作分解结构和 Mermaid 计划图。

## 需求
- **FR-01**: 导入 Markdown 设计规格，自动提取目标、模块、功能需求、约束和验收标准。
- **FR-02**: 项目管理智能体按架构模块动态拆解开发任务，为各任务切片分配互不重叠的文件范围。
- **FR-03**: 支持可定制的软件工程工作流模板（全栈标准研发、高可用微服务加固、敏捷前后端原型，以及人工门禁、安全审计、质量审校的自定义开关）。
- **FR-04**: 完成前必须通过确定性命令门禁、自动自检及领域驱动设计术语漂移校验。
- **FR-05**: 将生成的工作分解计划导出为 Markdown 文档和 Mermaid 流程图。

## 约束
- 门禁验证失败时必须阻断后续执行，返工次数限定为 1..20。
- 防止阶段 2 中并行任务切片的文件范围发生冲突。
- 阻止工程宪法中登记的破坏性命令。

## 验收标准
- **AC-01**: \`echo Typecheck and unit verification gate passed\`
- **AC-02**: 每项功能需求至少映射到一个孪生图任务节点，并出现在导出的工作分解计划 Markdown 文档中。
- **AC-03**: 启用领域驱动设计严格校验后，术语检查器能够指出禁用的别名。

## 领域规则
- 启用人工门禁时，必须先获得人工签核，才能开始并行修改隔离工作目录。
- 每条质量审校失败边都必须先触发限定次数的恢复回退，再重新启用下游执行。
`,
  },
  {
    id: 'preset-course-enrollment',
    nameZh: '案例二：智慧校园高并发选课与排课系统',
    nameEn: 'Case 2: Smart Campus Course Enrollment System',
    categoryZh: '教务系统 · 高并发案例',
    categoryEn: 'Campus SaaS · High-Concurrency Case',
    recommendedTemplate: 'microservice_hardened',
    markdown: `# 设计规格：智慧校园选课与排课平台

## 目标
交付无竞态的选课服务和智能课表求解器，支持 20,000 名学生并发登录、先修课程校验、候补递补，以及教务特批审计。

## 模块
- **选课名额锁定服务** (\`src/enrollment/**\`): 通过乐观锁原子预占名额，按先进先出顺序递补候补学生，并使用幂等令牌处理退选与补选。
- **课表冲突引擎** (\`src/scheduler/**\`): 检查学分上限、课程时间冲突矩阵，以及先修课程（prerequisite）有向无环图。
- **校园单点登录与教务审计接口** (\`src/auth/**\`): 为学生、导师和教务管理员提供基于角色的 JWT 声明，并记录不可变的特批台账。
- **学生选课门户** (\`renderer/src/portal/**\`): 提供实时选课清单、周课表预览和即时更新的候补状态。

## 需求
- **FR-01**: 实现幂等的名额预占事务，防止突发并发流量下超额录取。
- **FR-02**: 确认选课前，校验学生的先修课程、共修课程及每周上课时间冲突。
- **FR-03**: 已确认名额被释放后，自动递补符合条件的候补学生，并发出通知事件。
- **FR-04**: 提供教务管理员手动调整容量的接口，实施严格的角色访问控制，并记录不可变审计日志。
- **FR-05**: 在学生选课门户实时展示课表冲突提醒。

## 约束
- 突发批量请求下，名额预占接口的 p99 延迟低于 120ms。
- SQLite/Postgres 事务必须保证剩余名额始终不为负数。
- 学生记录的角色访问权限必须严格符合 FERPA 要求。

## 验收标准
- **AC-01**: \`echo Enrollment concurrency and timetable verification passed\`
- **AC-02**: 模拟 500 个并发请求争抢 50 个名额，结果必须恰好为 50 人确认、450 人候补，且无超额录取。
- **AC-03**: 安全评审确认，仅允许教务管理员访问的路由会拒绝学生令牌，并返回 HTTP 403。

## 领域规则
- 统一使用领域术语 \`EnrollmentTicket\`，避免使用含义模糊的 \`Booking\` 或 \`Reservation\`。
- 候补递补时必须重新确认学生满足先修课程要求。
`,
  },
  {
    id: 'preset-ledger-settlement',
    nameZh: '案例三：多币种实时清算账本微服务',
    nameEn: 'Case 3: Multi-Currency Settlement Ledger Service',
    categoryZh: '金融账务 · 对账闭环案例',
    categoryEn: 'FinTech · Double-Entry Ledger Case',
    recommendedTemplate: 'rapid_ui_api',
    markdown: `# 设计规格：多币种清算与结算账本

## 目标
构建复式记账清算服务，支持 USD/EUR/CNY/HKD 账户、不可变汇率快照、幂等付款结算，以及自动生成每日 T+1 对账报告。

## 模块
- **复式记账过账内核** (\`src/ledger/**\`): 使用整数最小货币单位记录多币种分录，确保借贷合计始终为零。
- **汇率快照与换算引擎** (\`src/fx/**\`): 按清算批次冻结买入与卖出汇率报价，并校验有效期。
- **结算回调与对账接口** (\`src/reconcile/**\`): 接收带 HMAC 签名的回调通知，并自动标记账目差异。

## 需求
- **FR-01**: 每笔转账均记为借贷平衡的会计分录，金额以分或其他最小货币单位的整数存储，禁止使用浮点数进行货币计算。
- **FR-02**: 每笔跨币种过账必须绑定不可变的汇率报价 ID，并检查有效期。
- **FR-03**: 验证清算机构回调通知的签名，并按幂等键去除重复投递的结算回调。
- **FR-04**: 生成可下载的每日对账摘要，突出显示未匹配的外部账目。

## 约束
- 货币余额绝不使用 IEEE-754 浮点类型。
- 所有账本分录只允许追加；更正时必须追加冲销分录。

## 验收标准
- **AC-01**: \`echo Ledger double-entry zero-sum and FX test passed\`
- **AC-02**: 完成 1,000 笔随机过账后，所有账户的试算余额合计为零。
- **AC-03**: 必须拒绝过期汇率报价并返回确定的错误码，不得继续处理。

## 领域规则
- 统一使用规范术语 \`JournalEntry\` 和 \`PostingLeg\`，避免使用 \`TransactionRow\` 或 \`MoneyFloat\`。
`,
  },
];

# 信息架构、数据库与技术架构

## 1. 信息架构

一级导航：

- 经营驾驶舱：关键指标、资金概览、利润概览、风险提示、待办。
- 账套初始化：公司信息、账套参数、纳税人类型、启用期间、期初余额。
- 会计科目：科目表、辅助核算维度、科目启停用。
- 凭证管理：凭证列表、新增凭证、审核/反审核/作废、附件和来源追溯。
- 资金管理：银行日记账、现金日记账、平台资金、对账和余额调节。
- 发票管理：销项发票、进项发票、红字发票、无票支出、认证抵扣。
- 供应商管理：供应商、客户、平台、员工、股东、应收应付、预收预付、保证金、押金、股东借款。
- 采购销售电商：采购、销售、电商平台流水、费用、退款、售后。
- 存货与成本：物料、库存商品、生产领料、完工入库、销售出库、成本结转。
- 固定资产：资产卡片、折旧、处置。
- 工资报销：员工、工资、社保公积金、个税、报销。
- 税费管理：增值税、附加税、所得税、印花税、个税代扣。
- 财务报表：余额表、总账、明细账、资产负债表、利润表、现金流、账龄、库存、税费。
- 数据导入：银行/现金/发票/平台 CSV 导入、字段映射、清洗规则、异常。
- 风控检查：月末结账检查、重复数据、负库存、无票支出、未审核凭证。
- 权限审计：用户角色、权限、操作日志、修改历史、备份恢复。

## 2. 页面结构

MVP 页面：

- `/login`：本地登录。
- `/dashboard`：经营驾驶舱。
- `/setup`：账套初始化。
- `/accounts`：会计科目 CRUD。
- `/vouchers`：凭证列表、录入、审核、反审核、作废。
- `/cash`：资金账户和流水。
- `/invoices`：发票台账。
- `/partners`：供应商、客户、平台与业务对象余额。
- `/inventory`：存货卡片和收发存。
- `/assets`：固定资产卡片。
- `/payroll`：员工与工资。
- `/tax`：税费测算与申报辅助。
- `/reports`：财务报表。
- `/imports`：CSV 导入框架。
- `/risk`：风控检查。
- `/admin`：用户、审计日志、备份恢复。

## 3. 数据库表结构

核心表：

- `companies`：公司信息。
- `accounting_sets`：账套参数。
- `users`、`roles`、`role_permissions`：用户与权限。
- `audit_logs`：操作审计。
- `accounts`：会计科目。
- `dimensions`、`dimension_values`：辅助核算维度。
- `opening_balances`：期初余额。
- `vouchers`、`voucher_lines`：记账凭证。
- `attachments`：附件元数据。
- `bank_accounts`、`cash_entries`：资金账户与流水。
- `cash_categories`：资金流水大类、关键词和默认科目。
- `business_partners`：客户、供应商、平台、员工、股东。
- `invoices`：发票台账。
- `business_documents`、`document_lines`：采购、销售、电商、报销等业务单据预留。
- `inventory_items`、`inventory_movements`：存货卡片和移动。
- `fixed_assets`：固定资产。
- `employees`、`payroll_runs`、`payroll_lines`、`reimbursements`：员工、工资和报销。
- `tax_rules`、`tax_calculations`：税费规则和测算。
- `import_batches`、`import_rows`：导入批次和原始行。
- `data_backups`：备份记录。

扩展策略：

- 单账套 MVP 通过 `company_id` 预留多账套。
- 所有业务表保留 `source_type`、`source_id` 或 `voucher_id` 追溯链路。
- 统一使用 `created_at`、`updated_at`，关键变更写入 `audit_logs`。
- 金额以 SQLite `REAL` 存储用于 MVP，正式商用应迁移为整数分或 PostgreSQL `numeric(18,2)`。

## 4. 核心业务流程图

### 4.1 凭证审核流程

```mermaid
flowchart LR
  A["录入凭证"] --> B["借贷平衡校验"]
  B -->|不平| C["拒绝保存并提示差额"]
  B -->|平衡| D["保存草稿"]
  D --> E["财务负责人审核"]
  E -->|通过| F["状态: 已审核"]
  E -->|退回| D
  F --> G["进入总账和报表"]
  F --> H["反审核申请"]
  H --> I["写入审计日志"]
  I --> D
```

### 4.2 银行流水导入到凭证

```mermaid
flowchart LR
  A["上传 CSV"] --> B["字段识别"]
  B --> C["保留原始行"]
  C --> D["关键词分类"]
  D --> E["异常提示"]
  E --> F["确认导入资金流水"]
  F --> G["生成凭证建议"]
  G --> H["人工确认生成凭证"]
```

### 4.3 采购入库与应付

```mermaid
flowchart LR
  A["采购订单"] --> B["采购入库"]
  B --> C["库存增加"]
  C --> D["进项发票"]
  D --> E["确认应付账款"]
  E --> F["付款"]
  F --> G["核销应付"]
  D --> H["生成或关联凭证"]
```

### 4.4 销售出库与收入

```mermaid
flowchart LR
  A["销售订单"] --> B["销售出库"]
  B --> C["库存减少"]
  C --> D["成本结转"]
  A --> E["销项发票"]
  E --> F["确认收入和应收"]
  F --> G["收款"]
  G --> H["核销应收"]
```

### 4.5 月末结账检查

```mermaid
flowchart LR
  A["发起月末检查"] --> B["未审核凭证"]
  A --> C["负库存"]
  A --> D["重复流水/发票"]
  A --> E["长期未核销往来"]
  A --> F["税率和无票支出"]
  B --> G["形成问题清单"]
  C --> G
  D --> G
  E --> G
  F --> G
  G --> H["处理后允许结账"]
```

## 5. 技术架构

前端：

- React + Vite。
- 单页应用，专业财务 SaaS 风格。
- 使用原生 CSS 和 lucide-react 图标。
- API 封装统一处理本地 token。

后端：

- Node.js + Express。
- REST API。
- SQLite + better-sqlite3。
- JWT 登录、角色字段、审计日志。
- CSV 导入使用 `csv-parse`。

部署：

- 本地开发：`npm run dev`。
- 生产本地：`npm run build && npm start`。
- Docker：`docker compose up --build`。
- 数据持久化：`./data` 目录挂载。

备份恢复：

- 备份为 SQLite 文件拷贝。
- 恢复仅允许从 `data/backups` 目录选择文件。
- 恢复后建议重启服务。

## 6. API 概览

- `POST /api/auth/login`
- `GET /api/meta`
- `GET/PUT /api/company`
- `GET/POST/PUT /api/accounts`
- `GET/POST/PUT /api/vouchers`
- `POST /api/vouchers/:id/actions`
- `GET/POST /api/cash-entries`
- `GET/POST/PUT /api/invoices`
- `GET/POST/PUT /api/partners`
- `GET/POST /api/inventory/movements`
- `GET/POST/PUT /api/fixed-assets`
- `GET/POST /api/payroll`
- `GET /api/reports/*`
- `POST /api/imports/preview`
- `POST /api/imports/commit`
- `GET /api/risk-checks`
- `GET /api/audit-logs`
- `GET/POST /api/backups`

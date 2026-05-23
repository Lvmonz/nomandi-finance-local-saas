# Nomandi Finance Local SaaS

面向中国微型制造、销售、电商一体化企业的本地财务 SaaS MVP。项目使用 React + Vite + Express + SQLite 构建，默认本地部署，不依赖云服务。

当前种子账套以“杭州诺漫迪户外科技有限公司”为样例，覆盖账套初始化、科目、凭证、资金、发票、供应商/客户、库存、固定资产、工资、税费、报表、导入、风控、权限审计和数据库备份恢复。

AI 开发代理请先读 [AGENTS.md](./AGENTS.md)。

## 功能范围

- 经营驾驶舱：资金、收入、利润、应收、应付、存货和风险指标。
- 账务基础：账套、会计科目、辅助核算、期初余额、凭证录入和审核。
- 业务台账：资金流水、发票、供应商/客户、库存、固定资产、员工工资和报销。
- 财务报表：科目余额表、资产负债表、利润表、现金流量简表、账龄和库存报表。
- 数据导入：CSV 预览、字段识别、关键词分类、异常行保留和提交入库。
- 内控能力：角色权限、审计日志、风控检查、SQLite 备份和恢复。

## 技术栈

- 前端：React 19、Vite、原生 CSS、lucide-react。
- 后端：Node.js、Express 5、better-sqlite3、JWT、bcryptjs。
- 数据：SQLite，本地文件默认写入 `data/nomandi-finance.db`。
- 测试：Node.js 内置 `node:test`，覆盖核心 API 和业务约束。

## 本地启动

```bash
npm install
npm run dev
```

开发地址：

- Web: <http://localhost:5173>
- API: <http://localhost:8787/api>

默认演示账号：

| 用户名 | 密码 | 说明 |
| --- | --- | --- |
| `admin` | `NMD2026!` | 管理员 |
| `owner` | `NMD2026!` | 老板只读 |

## 常用命令

```bash
npm run dev        # 同时启动 API 和 Vite
npm run dev:api    # 只启动 Express API
npm run dev:web    # 只启动 Vite 前端
npm run build      # 生产构建
npm start          # 生产模式启动，需先 npm run build
npm test           # API 自动化测试
npm run seed:reset # 重置本地 SQLite 种子数据
```

## Docker

```bash
docker compose up --build
```

生产模式访问：<http://localhost:8787>

`docker-compose.yml` 会把宿主机 `./data` 挂载到容器 `/app/data`，用于持久化 SQLite 数据库和备份文件。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `8787` | Express 服务端口 |
| `DB_PATH` | `data/nomandi-finance.db` | SQLite 数据库路径 |
| `JWT_SECRET` | 本地开发 fallback | JWT 签名密钥 |

公开或生产部署时必须显式设置 `JWT_SECRET`，并更换默认演示账号密码。本项目当前定位是本地 MVP，不建议直接暴露到公网。

## 数据与公开仓库注意事项

仓库不会提交本地运行数据：

- `node_modules/`
- `dist/`
- `data/*.db`
- `data/*.db-shm`
- `data/*.db-wal`
- `data/backups/*.db`
- `.env`
- `test/.tmp/`

首次启动会自动创建数据库并写入样例账套。需要清空本地样例数据时运行：

```bash
npm run seed:reset
```

## 文档

- [产品 PRD](./docs/PRD.md)
- [完整产品 PRD](./docs/FULL_PRODUCT_PRD.md)
- [棕地开发标准化流程](./docs/BROWNFIELD_DEV_PROCESS.md)
- [信息架构、数据库与技术架构](./docs/ARCHITECTURE.md)
- [模块交付 TODO 与 TDD 验收清单](./docs/DELIVERY_TODO.md)
- [金蝶对标完整版本规划](./docs/KINGDEE_BENCHMARK_ROADMAP.md)

## 目录结构

```text
.
├── src/              # React 前端
├── server/           # Express API、SQLite schema、种子数据
├── test/             # node:test API 测试
├── docs/             # 产品、架构和交付文档
├── artifacts/        # 浏览器验收截图
├── Dockerfile
├── docker-compose.yml
├── package.json
└── vite.config.js
```

## 贡献和开发约束

- 保持本地优先，不引入云服务依赖作为默认运行路径。
- 关键财务状态变更必须保留审计日志。
- 已审核凭证进入正式报表，草稿和作废凭证不能污染报表。
- 涉及数据库 schema、报表、权限或导入逻辑的改动需要补充或更新测试。
- 本仓库暂未声明开源许可证，公开访问不代表自动授予复用或再分发许可。

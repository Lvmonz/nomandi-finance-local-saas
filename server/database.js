import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

export const dataDir = path.join(rootDir, "data");
export const backupDir = path.join(dataDir, "backups");
export const dbPath = process.env.DB_PATH || path.join(dataDir, "nomandi-finance.db");

function ensureDirs() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
}

export function connectDatabase() {
  ensureDirs();
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.exec(schemaSql);
  applyLightweightMigrations(db);
  seedIfEmpty(db);
  return db;
}

export function resetDatabase() {
  if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
  if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
  if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);
  return connectDatabase();
}

const schemaSql = `
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  unified_social_credit_code TEXT,
  registered_capital REAL NOT NULL DEFAULT 0,
  business_scope TEXT,
  address TEXT,
  legal_representative TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounting_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  accounting_standard TEXT NOT NULL,
  fiscal_year_start TEXT NOT NULL,
  fiscal_year_end TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'CNY',
  taxpayer_type TEXT NOT NULL CHECK (taxpayer_type IN ('SMALL_SCALE','GENERAL')),
  enabled_period TEXT NOT NULL,
  current_period TEXT NOT NULL,
  is_closed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id),
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE','COST')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
  parent_id INTEGER REFERENCES accounts(id),
  is_cash_equivalent INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  auxiliary_dimensions TEXT DEFAULT '[]',
  tax_tag TEXT,
  cashflow_tag TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dimensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dimension_values (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dimension_id INTEGER NOT NULL REFERENCES dimensions(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE (dimension_id, code)
);

CREATE TABLE IF NOT EXISTS opening_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  period TEXT NOT NULL,
  debit REAL NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0,
  auxiliary_json TEXT DEFAULT '{}',
  UNIQUE (account_id, period, auxiliary_json)
);

CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  period TEXT NOT NULL,
  voucher_date TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','APPROVED','VOID')),
  source_type TEXT,
  source_id TEXT,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  void_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voucher_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  summary TEXT NOT NULL,
  debit REAL NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0,
  dimensions_json TEXT DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_voucher_lines_account ON voucher_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_period_status ON vouchers(period, status);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  file_path TEXT,
  content_type TEXT,
  size_bytes INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('BANK','CASH','ALIPAY','WECHAT','ECOMMERCE','DEPOSIT')),
  account_no TEXT,
  keywords TEXT DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,
  current_balance REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounting_periods (
  period TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('OPEN','CLOSED')) DEFAULT 'OPEN',
  closed_by INTEGER REFERENCES users(id),
  closed_at TEXT,
  reopened_by INTEGER REFERENCES users(id),
  reopened_at TEXT,
  close_snapshot_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS cash_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL CHECK (direction IN ('INFLOW','OUTFLOW','BOTH')),
  keywords TEXT DEFAULT '',
  description TEXT DEFAULT '',
  account_code TEXT,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cash_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  transaction_date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('INFLOW','OUTFLOW')),
  category TEXT NOT NULL,
  counterparty TEXT,
  amount REAL NOT NULL,
  fee_amount REAL NOT NULL DEFAULT 0,
  balance_after REAL,
  memo TEXT,
  source_type TEXT,
  source_id TEXT,
  voucher_id INTEGER REFERENCES vouchers(id),
  raw_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cash_entries_account_date ON cash_entries(bank_account_id, transaction_date);

CREATE TABLE IF NOT EXISTS business_partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  partner_type TEXT NOT NULL CHECK (partner_type IN ('CUSTOMER','SUPPLIER','PLATFORM','EMPLOYEE','SHAREHOLDER','OTHER')),
  tax_no TEXT,
  contact TEXT,
  phone TEXT,
  default_account_id INTEGER REFERENCES accounts(id),
  credit_days INTEGER NOT NULL DEFAULT 30,
  opening_balance REAL NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS partner_credit_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL UNIQUE REFERENCES business_partners(id) ON DELETE CASCADE,
  credit_limit REAL NOT NULL DEFAULT 0,
  warning_threshold REAL NOT NULL DEFAULT 0.8,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT NOT NULL,
  invoice_type TEXT NOT NULL CHECK (invoice_type IN ('OUTPUT','INPUT','RED','NO_TICKET')),
  invoice_form TEXT NOT NULL,
  issue_date TEXT NOT NULL,
  partner_id INTEGER REFERENCES business_partners(id),
  amount_ex_tax REAL NOT NULL,
  tax_rate REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL,
  status TEXT NOT NULL,
  due_date TEXT,
  paid_amount REAL NOT NULL DEFAULT 0,
  voucher_id INTEGER REFERENCES vouchers(id),
  source_type TEXT,
  source_id TEXT,
  memo TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoices_no ON invoices(invoice_no);

CREATE TABLE IF NOT EXISTS business_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  doc_type TEXT NOT NULL,
  doc_date TEXT NOT NULL,
  partner_id INTEGER REFERENCES business_partners(id),
  status TEXT NOT NULL DEFAULT 'OPEN',
  total_amount REAL NOT NULL DEFAULT 0,
  voucher_id INTEGER REFERENCES vouchers(id),
  memo TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES business_documents(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 0,
  unit_price REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_cost_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES business_documents(id) ON DELETE CASCADE,
  expense_amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'BY_AMOUNT',
  allocations_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_invoice_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES business_documents(id) ON DELETE CASCADE,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  matched_amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'MATCHED',
  created_at TEXT NOT NULL,
  UNIQUE (document_id, invoice_id)
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('RAW','WIP','FINISHED','CONSUMABLE')),
  unit TEXT NOT NULL,
  valuation_method TEXT NOT NULL DEFAULT 'MOVING_AVERAGE',
  on_hand_qty REAL NOT NULL DEFAULT 0,
  avg_cost REAL NOT NULL DEFAULT 0,
  total_value REAL NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  location TEXT,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_warehouse_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  batch_no TEXT DEFAULT '',
  quantity REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (warehouse_id, item_id, batch_no)
);

CREATE TABLE IF NOT EXISTS stock_alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES inventory_items(id) ON DELETE CASCADE,
  min_qty REAL NOT NULL DEFAULT 0,
  max_qty REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  warehouse_id INTEGER REFERENCES warehouses(id),
  batch_no TEXT DEFAULT '',
  movement_date TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('PURCHASE_IN','PRODUCTION_ISSUE','FINISHED_IN','SALES_OUT','ADJUSTMENT')),
  quantity REAL NOT NULL,
  unit_cost REAL NOT NULL,
  amount REAL NOT NULL,
  source_type TEXT,
  source_id TEXT,
  voucher_id INTEGER REFERENCES vouchers(id),
  memo TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fixed_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  purchase_date TEXT NOT NULL,
  original_value REAL NOT NULL,
  residual_rate REAL NOT NULL DEFAULT 0.05,
  useful_months INTEGER NOT NULL,
  depreciation_method TEXT NOT NULL DEFAULT 'STRAIGHT_LINE',
  accumulated_depreciation REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'IN_USE',
  voucher_id INTEGER REFERENCES vouchers(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  department TEXT NOT NULL,
  position TEXT,
  id_no TEXT,
  phone TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  total_gross REAL NOT NULL DEFAULT 0,
  total_social REAL NOT NULL DEFAULT 0,
  total_housing REAL NOT NULL DEFAULT 0,
  total_iit REAL NOT NULL DEFAULT 0,
  total_net REAL NOT NULL DEFAULT 0,
  voucher_id INTEGER REFERENCES vouchers(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payroll_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  gross_salary REAL NOT NULL,
  social_security REAL NOT NULL DEFAULT 0,
  housing_fund REAL NOT NULL DEFAULT 0,
  iit REAL NOT NULL DEFAULT 0,
  net_salary REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS reimbursements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER REFERENCES employees(id),
  reimbursement_date TEXT NOT NULL,
  expense_type TEXT NOT NULL,
  amount REAL NOT NULL,
  payment_account_id INTEGER REFERENCES bank_accounts(id),
  has_invoice INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PAID',
  voucher_id INTEGER REFERENCES vouchers(id),
  memo TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  taxpayer_type TEXT NOT NULL,
  tax_name TEXT NOT NULL,
  rate REAL NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  memo TEXT
);

CREATE TABLE IF NOT EXISTS tax_calculations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL,
  tax_name TEXT NOT NULL,
  base_amount REAL NOT NULL,
  tax_amount REAL NOT NULL,
  paid_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  file_name TEXT,
  status TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  row_no INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  mapped_json TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_entity_type TEXT,
  created_entity_id INTEGER
);

CREATE TABLE IF NOT EXISTS data_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voucher_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  template_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  statement_date TEXT NOT NULL,
  book_balance REAL NOT NULL,
  bank_balance REAL NOT NULL,
  matched_amount REAL NOT NULL DEFAULT 0,
  outstanding_receipts REAL NOT NULL DEFAULT 0,
  outstanding_payments REAL NOT NULL DEFAULT 0,
  adjustment_balance REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_master_extensions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES inventory_items(id) ON DELETE CASCADE,
  barcode TEXT,
  batch_no TEXT,
  serial_no TEXT,
  secondary_unit TEXT,
  conversion_rate REAL NOT NULL DEFAULT 1,
  attributes_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL REFERENCES business_partners(id),
  invoice_id INTEGER REFERENCES invoices(id),
  cash_entry_id INTEGER REFERENCES cash_entries(id),
  settlement_date TEXT NOT NULL,
  settlement_type TEXT NOT NULL CHECK (settlement_type IN ('RECEIVE','PAY')),
  amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'SETTLED',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_headers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  bom_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bom_id INTEGER NOT NULL REFERENCES bom_headers(id) ON DELETE CASCADE,
  component_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  quantity REAL NOT NULL,
  scrap_rate REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS work_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  product_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  bom_id INTEGER REFERENCES bom_headers(id),
  planned_qty REAL NOT NULL,
  completed_qty REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PLANNED',
  start_date TEXT,
  due_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cost_calculations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL,
  work_order_id INTEGER REFERENCES work_orders(id),
  material_cost REAL NOT NULL DEFAULT 0,
  labor_cost REAL NOT NULL DEFAULT 0,
  overhead_cost REAL NOT NULL DEFAULT 0,
  finished_qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'CALCULATED',
  trace_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outsourcing_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  supplier_id INTEGER REFERENCES business_partners(id),
  item_id INTEGER REFERENCES inventory_items(id),
  issue_qty REAL NOT NULL DEFAULT 0,
  received_qty REAL NOT NULL DEFAULT 0,
  processing_fee REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  period TEXT NOT NULL,
  order_amount REAL NOT NULL DEFAULT 0,
  refund_amount REAL NOT NULL DEFAULT 0,
  fee_amount REAL NOT NULL DEFAULT 0,
  cash_received REAL NOT NULL DEFAULT 0,
  invoice_amount REAL NOT NULL DEFAULT 0,
  difference REAL NOT NULL DEFAULT 0,
  detail_json TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'BALANCED',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED')) DEFAULT 'PENDING',
  requested_by INTEGER REFERENCES users(id),
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phase TEXT NOT NULL,
  module TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  priority TEXT NOT NULL CHECK (priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status TEXT NOT NULL CHECK (status IN ('TODO','IN_PROGRESS','DONE','BLOCKED')),
  acceptance_criteria TEXT DEFAULT '',
  test_case TEXT DEFAULT '',
  owner_role TEXT DEFAULT 'ENGINEERING',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

function now() {
  return new Date().toISOString();
}

function applyLightweightMigrations(db) {
  const movementColumns = db.prepare("PRAGMA table_info(inventory_movements)").all().map((column) => column.name);
  if (!movementColumns.includes("warehouse_id")) {
    db.exec("ALTER TABLE inventory_movements ADD COLUMN warehouse_id INTEGER REFERENCES warehouses(id)");
  }
  if (!movementColumns.includes("batch_no")) {
    db.exec("ALTER TABLE inventory_movements ADD COLUMN batch_no TEXT DEFAULT ''");
  }

  const bankColumns = db.prepare("PRAGMA table_info(bank_accounts)").all().map((column) => column.name);
  if (!bankColumns.includes("keywords")) {
    db.exec("ALTER TABLE bank_accounts ADD COLUMN keywords TEXT DEFAULT ''");
    db.exec("UPDATE bank_accounts SET keywords = account_type WHERE COALESCE(keywords, '') = ''");
  }
  if (!bankColumns.includes("display_order")) {
    db.exec("ALTER TABLE bank_accounts ADD COLUMN display_order INTEGER NOT NULL DEFAULT 0");
    db.exec(`
      UPDATE bank_accounts
      SET display_order = (
        SELECT COUNT(*)
        FROM bank_accounts AS ordered
        WHERE ordered.account_type < bank_accounts.account_type
          OR (ordered.account_type = bank_accounts.account_type AND ordered.id <= bank_accounts.id)
      )
      WHERE display_order = 0
    `);
  }

  const categoryColumns = db.prepare("PRAGMA table_info(cash_categories)").all().map((column) => column.name);
  if (!categoryColumns.includes("display_order")) {
    db.exec("ALTER TABLE cash_categories ADD COLUMN display_order INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE cash_categories SET display_order = id WHERE display_order = 0");
  }
}

function seedIfEmpty(db) {
  seedSystemMigrations(db);
  const existing = db.prepare("SELECT COUNT(*) AS count FROM companies").get().count;
  if (existing > 0) {
    const categoryCount = db.prepare("SELECT COUNT(*) AS count FROM cash_categories").get().count;
    if (categoryCount === 0) seedCashCategories(db, now());
    const taskCount = db.prepare("SELECT COUNT(*) AS count FROM project_tasks").get().count;
    if (taskCount === 0) seedProjectTasks(db, now());
    const warehouseCount = db.prepare("SELECT COUNT(*) AS count FROM warehouses").get().count;
    if (warehouseCount === 0) seedWarehouses(db, now());
    markThinSliceTasksDone(db);
    return;
  }
  seedDatabase(db);
}

function seedDatabase(db) {
  const tx = db.transaction(() => {
    const stamp = now();
    const roleStmt = db.prepare("INSERT INTO roles (code, name) VALUES (?, ?)");
    const roles = [
      ["ADMIN", "管理员"],
      ["FINANCE_MANAGER", "财务负责人"],
      ["ACCOUNTANT", "会计"],
      ["CASHIER", "出纳"],
      ["OWNER_READONLY", "老板只读"]
    ];
    roles.forEach((role) => roleStmt.run(...role));

    const roleMap = mapRows(db, "SELECT id, code FROM roles", "code");
    const permissions = {
      ADMIN: ["*"],
      FINANCE_MANAGER: ["voucher:approve", "voucher:write", "report:read", "tax:write", "risk:read"],
      ACCOUNTANT: ["voucher:write", "invoice:write", "inventory:write", "report:read"],
      CASHIER: ["cash:write", "report:cash"],
      OWNER_READONLY: ["dashboard:read", "report:read"]
    };
    const permStmt = db.prepare("INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)");
    Object.entries(permissions).forEach(([role, perms]) => {
      perms.forEach((permission) => permStmt.run(roleMap[role].id, permission));
    });

    const password = bcrypt.hashSync("NMD2026!", 10);
    const userStmt = db.prepare(`
      INSERT INTO users (username, password_hash, display_name, role_id, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `);
    [
      ["admin", "系统管理员", "ADMIN"],
      ["cfo", "财务负责人", "FINANCE_MANAGER"],
      ["accountant", "记账会计", "ACCOUNTANT"],
      ["cashier", "出纳", "CASHIER"],
      ["owner", "老板只读", "OWNER_READONLY"]
    ].forEach(([username, displayName, role]) => {
      userStmt.run(username, password, displayName, roleMap[role].id, stamp, stamp);
    });

    const companyId = db.prepare(`
      INSERT INTO companies
        (name, unified_social_credit_code, registered_capital, business_scope, address, legal_representative, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "杭州诺漫迪户外科技有限公司",
      "91330100MA-DEMO-NMD",
      2000000,
      "户外用品制造；户外用品销售；露营装备制造；露营装备销售；家用电器制造；家用电器销售；家用电器研发；非电力家用器具制造；非电力家用器具销售；燃气器具生产；新能源原动设备制造；新能源原动设备销售；金属制品制造；金属制品销售；五金产品制造；五金产品批发；五金产品零售；塑料制品制造；塑料制品销售；体育用品及器材制造；体育用品及器材批发；体育用品及器材零售；家具制造；家具销售；机械设备研发；通用设备制造（不含特种设备制造）；机械零件、零部件加工；机械零件、零部件销售；技术服务、技术开发、技术咨询、技术交流、技术转让、技术推广；货物进出口；技术进出口；互联网销售（除需要许可的商品）；品牌管理。",
      "浙江省杭州市",
      "未设置",
      stamp,
      stamp
    ).lastInsertRowid;

    db.prepare(`
      INSERT INTO accounting_sets
        (company_id, name, accounting_standard, fiscal_year_start, fiscal_year_end, base_currency, taxpayer_type, enabled_period, current_period, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      companyId,
      "诺漫迪 2026 账套",
      "小企业会计准则",
      "2026-01-01",
      "2026-12-31",
      "CNY",
      "GENERAL",
      "2026-01",
      "2026-01",
      stamp,
      stamp
    );

    seedDimensions(db);
    seedAccounts(db, stamp);
    const accountMap = mapRows(db, "SELECT id, code FROM accounts", "code");
    seedOpeningBalances(db, accountMap);
    const partnerMap = seedPartners(db, accountMap, stamp);
    const bankMap = seedBankAccounts(db, stamp);
    seedWarehouses(db, stamp);
    seedCashCategories(db, stamp);
    const userId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
    const voucherMap = seedVouchers(db, accountMap, userId, stamp);
    seedCashEntries(db, bankMap, voucherMap, stamp);
    seedInvoices(db, partnerMap, voucherMap, stamp);
    seedInventory(db, voucherMap, stamp);
    seedFixedAssets(db, voucherMap, stamp);
    seedPayrollAndReimbursements(db, bankMap, voucherMap, stamp);
    seedTax(db, stamp);
    seedBusinessDocuments(db, partnerMap, voucherMap, stamp);
    seedImportBatch(db, userId, stamp);
    seedProjectTasks(db, stamp);
    markThinSliceTasksDone(db);

    db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, before_json, after_json, ip, created_at)
      VALUES (?, 'seed', 'system', 'initial', NULL, ?, 'local', ?)
    `).run(userId, JSON.stringify({ company: "杭州诺漫迪户外科技有限公司", vouchers: Object.keys(voucherMap).length }), stamp);
  });
  tx();
}

function seedSystemMigrations(db) {
  const stamp = now();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
    VALUES (?, ?, ?)
  `);
  [
    ["001", "bootstrap-small-business-finance-schema"],
    ["002", "project-delivery-todo-and-audit-baseline"],
    ["003", "kingdee-benchmark-thin-slice-apis"],
    ["004", "commercial-period-permission-warehouse-controls"],
    ["005", "commercial-credit-allocation-match-alerts"],
    ["006", "commercial-mrp-approval-backup-verification"]
  ].forEach(([version, name]) => stmt.run(version, name, stamp));
}

function seedWarehouses(db, stamp) {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO warehouses (code, name, location, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
  `);
  [
    ["MAIN", "杭州主仓", "杭州"],
    ["WIP", "生产线边仓", "杭州工厂"],
    ["ECOM", "电商发货仓", "杭州"]
  ].forEach(([code, name, location]) => stmt.run(code, name, location, stamp, stamp));
}

function markThinSliceTasksDone(db) {
  const stamp = now();
  db.prepare(`
    UPDATE project_tasks
    SET status = 'DONE', updated_at = ?
    WHERE title IN (
      '建立完整产品 PRD',
      '内置项目管理 Todo 工具',
      '建立 schema_migrations 迁移机制',
      '建立 API 与浏览器冒烟测试基线',
      '增加 Error Boundary 和统一异常提示',
      '期初余额与试算平衡',
      '凭证模板与自动转账',
      '银行对账与余额调节表',
      '发票查重、验真预留和税费快照',
      '商品资料增强',
      '采购订单到付款闭环',
      '销售订单到收款闭环',
      '核销、对账单和账龄预警',
      'BOM 与生产任务单',
      '费用归集分配与生产成本核算',
      '委外加工闭环',
      '平台流水导入适配器',
      '平台结算四方核对',
      '老板工作台和利润分析',
      '备份恢复演练和离线部署'
    )
  `).run(stamp);
}

function seedProjectTasks(db, stamp) {
  const stmt = db.prepare(`
    INSERT INTO project_tasks
      (phase, module, title, description, priority, status, acceptance_criteria, test_case, owner_role, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tasks = [
    ["P0", "棕地流程", "建立完整产品 PRD", "按棕地开发流程明确目标、非目标、角色、业务域、验收口径和分期路线。", "CRITICAL", "TODO", "PRD 覆盖金蝶对标能力域、诺漫迪业务场景、TDD 和交付标准。", "docs:full-product-prd", "PRODUCT", 10],
    ["P0", "项目管理", "内置项目管理 Todo 工具", "在本地系统中维护开发任务、优先级、状态、验收标准和测试用例。", "CRITICAL", "TODO", "可列表、新增、更新状态、查看统计，任务数据持久化到 SQLite。", "api:project-tasks", "ENGINEERING", 20],
    ["P0", "迁移系统", "建立 schema_migrations 迁移机制", "替代启动时隐式建表，为后续商用升级提供版本化数据库变更。", "CRITICAL", "TODO", "空库可迁移到最新版本，旧库可增量迁移且不会丢数据。", "migration:bootstrap", "ENGINEERING", 30],
    ["P0", "测试体系", "建立 API 与浏览器冒烟测试基线", "每个一级导航和核心业务链路必须有测试保护。", "CRITICAL", "TODO", "npm test 覆盖 API，浏览器测试覆盖不白屏和核心交互。", "test:baseline", "QA", 40],
    ["P0", "前端质量", "增加 Error Boundary 和统一异常提示", "接口失败或组件异常不能导致整站白屏。", "HIGH", "TODO", "任一页面 API 失败显示错误态，导航仍可用。", "ui:error-boundary", "ENGINEERING", 50],
    ["P1", "总账", "期初余额与试算平衡", "支持按科目录入/导入期初余额，并校验借贷平衡。", "CRITICAL", "TODO", "试算不平不能启用账套，平衡后进入总账。", "ledger:opening-balance", "FINANCE", 110],
    ["P1", "总账", "凭证模板与自动转账", "业务单据、日记账、工资、资产可按模板生成凭证。", "HIGH", "TODO", "同一来源不能重复生成凭证，凭证可追溯到来源。", "ledger:voucher-template", "FINANCE", 120],
    ["P1", "出纳", "银行对账与余额调节表", "导入银行对账单，匹配日记账，生成未达账和余额调节表。", "HIGH", "TODO", "对账差异可定位，调节后余额一致。", "cash:reconciliation", "FINANCE", 130],
    ["P1", "发票税务", "发票查重、验真预留和税费快照", "发票导入后查重，税费测算按期间保存快照。", "HIGH", "TODO", "重复发票阻断，税费快照可追溯发票明细。", "tax:invoice-snapshot", "FINANCE", 140],
    ["P2", "进销存", "商品资料增强", "支持多单位、条码、批次、序列号、辅助属性和套装商品。", "HIGH", "TODO", "商品资料可支撑采购、销售、库存和成本核算。", "inventory:item-master", "SUPPLY_CHAIN", 210],
    ["P2", "采购", "采购订单到付款闭环", "请购、订单、入库、退货、发票匹配、费用分摊、付款核销。", "CRITICAL", "TODO", "采购链路金额、库存、应付和凭证勾稽一致。", "purchase:e2e", "SUPPLY_CHAIN", 220],
    ["P2", "销售", "销售订单到收款闭环", "报价、订单、出库、退货、发票、预收抵扣、信用控制。", "CRITICAL", "TODO", "销售链路收入、应收、库存成本和凭证勾稽一致。", "sales:e2e", "SUPPLY_CHAIN", 230],
    ["P2", "应收应付", "核销、对账单和账龄预警", "支持收付款、预收预付、其他收支、手工/自动核销、对账单和信用预警。", "HIGH", "TODO", "客户供应商对账单与总账、发票和收付款一致。", "ar-ap:reconcile", "FINANCE", 240],
    ["P3", "生产", "BOM 与生产任务单", "多级 BOM、BOM 成本、生产任务、锁库、变更、齐套分析。", "CRITICAL", "TODO", "销售需求可转生产计划，生产任务可检查物料齐套。", "mfg:bom-work-order", "MANUFACTURING", 310],
    ["P3", "生产成本", "费用归集分配与生产成本核算", "材料、人工、制造费用归集，按产量/工时分配，计算完工和在制品成本。", "CRITICAL", "TODO", "成本计算可重算、可追溯、可生成结转凭证。", "cost:production", "MANUFACTURING", 320],
    ["P3", "委外", "委外加工闭环", "委外加工单、发料、检验、入库、加工费和委外成本核算。", "HIGH", "TODO", "委外材料、加工费、入库成本和应付账款一致。", "outsourcing:e2e", "MANUFACTURING", 330],
    ["P4", "电商", "平台流水导入适配器", "拼多多、抖音、淘宝、支付宝、微信模板化导入。", "HIGH", "TODO", "平台流水可识别订单、退款、佣金、广告、运费和保证金。", "ecommerce:import-adapters", "ENGINEERING", 410],
    ["P4", "电商", "平台结算四方核对", "订单账、售后账、资金账、发票账核对并输出差异。", "HIGH", "TODO", "平台结算差异可定位到订单或费用项目。", "ecommerce:settlement-reconcile", "FINANCE", 420],
    ["P5", "经营分析", "老板工作台和利润分析", "按客户、产品、平台、订单分析收入、毛利、费用和现金。", "MEDIUM", "TODO", "任一经营指标可钻取到单据、凭证或流水。", "analytics:owner-dashboard", "PRODUCT", 510],
    ["P6", "本地商用化", "备份恢复演练和离线部署", "自动备份、恢复校验、离线安装、健康检查和升级工具。", "HIGH", "TODO", "新机器可离线部署并恢复账套，升级前后数据一致。", "ops:offline-deploy-restore", "ENGINEERING", 610]
  ];
  tasks.forEach((task) => stmt.run(...task, stamp, stamp));
}

function mapRows(db, sql, key) {
  return Object.fromEntries(db.prepare(sql).all().map((row) => [row[key], row]));
}

function seedDimensions(db) {
  const dimStmt = db.prepare("INSERT INTO dimensions (code, name) VALUES (?, ?)");
  const valueStmt = db.prepare("INSERT INTO dimension_values (dimension_id, code, name) VALUES (?, ?, ?)");
  const dimensions = [
    ["CUSTOMER", "客户"],
    ["SUPPLIER", "供应商"],
    ["EMPLOYEE", "员工"],
    ["DEPARTMENT", "部门"],
    ["PROJECT", "项目"],
    ["PLATFORM", "平台"],
    ["PRODUCT", "产品"]
  ];
  dimensions.forEach((dimension) => dimStmt.run(...dimension));
  const dimMap = mapRows(db, "SELECT id, code FROM dimensions", "code");
  const values = {
    DEPARTMENT: [["MFG", "生产部"], ["SALES", "销售部"], ["FINANCE", "财务部"], ["ADMIN", "综合管理部"]],
    PLATFORM: [["PDD", "拼多多"], ["DOUYIN", "抖音小店"], ["TAOBAO", "淘宝"], ["ALIPAY", "支付宝"], ["WECHAT", "微信"]],
    PROJECT: [["NMD-2026-SPRING", "2026 春季露营新品"]],
    PRODUCT: [["FOLDING-TABLE", "户外折叠桌"], ["GAS-STOVE", "便携燃气炉"], ["CAMP-CHAIR", "轻量露营椅"]]
  };
  Object.entries(values).forEach(([dimCode, rows]) => {
    rows.forEach(([code, name]) => valueStmt.run(dimMap[dimCode].id, code, name));
  });
}

function seedAccounts(db, stamp) {
  const stmt = db.prepare(`
    INSERT INTO accounts
      (code, name, type, normal_balance, is_cash_equivalent, auxiliary_dimensions, tax_tag, cashflow_tag, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows = [
    ["1001", "库存现金", "ASSET", "DEBIT", 1, "[]", null, "cash", stamp, stamp],
    ["1002", "银行存款", "ASSET", "DEBIT", 1, "[]", null, "cash", stamp, stamp],
    ["1012", "其他货币资金", "ASSET", "DEBIT", 1, "[\"PLATFORM\"]", null, "cash", stamp, stamp],
    ["1122", "应收账款", "ASSET", "DEBIT", 0, "[\"CUSTOMER\",\"PLATFORM\"]", null, "operating", stamp, stamp],
    ["1123", "预付账款", "ASSET", "DEBIT", 0, "[\"SUPPLIER\"]", null, "operating", stamp, stamp],
    ["1221", "其他应收款", "ASSET", "DEBIT", 0, "[\"EMPLOYEE\",\"PLATFORM\",\"PROJECT\"]", null, "operating", stamp, stamp],
    ["1403", "原材料", "ASSET", "DEBIT", 0, "[\"PRODUCT\"]", null, "inventory", stamp, stamp],
    ["1405", "库存商品", "ASSET", "DEBIT", 0, "[\"PRODUCT\"]", null, "inventory", stamp, stamp],
    ["1601", "固定资产", "ASSET", "DEBIT", 0, "[\"DEPARTMENT\"]", null, "investing", stamp, stamp],
    ["1602", "累计折旧", "ASSET", "CREDIT", 0, "[\"DEPARTMENT\"]", null, "investing", stamp, stamp],
    ["2001", "短期借款", "LIABILITY", "CREDIT", 0, "[]", null, "financing", stamp, stamp],
    ["2202", "应付账款", "LIABILITY", "CREDIT", 0, "[\"SUPPLIER\"]", null, "operating", stamp, stamp],
    ["2203", "预收账款", "LIABILITY", "CREDIT", 0, "[\"CUSTOMER\"]", null, "operating", stamp, stamp],
    ["2211", "应付职工薪酬", "LIABILITY", "CREDIT", 0, "[\"EMPLOYEE\",\"DEPARTMENT\"]", null, "operating", stamp, stamp],
    ["2221", "应交税费", "LIABILITY", "CREDIT", 0, "[]", "tax_payable", "tax", stamp, stamp],
    ["222101", "应交税费-应交增值税-进项税额", "LIABILITY", "DEBIT", 0, "[]", "vat_input", "tax", stamp, stamp],
    ["222102", "应交税费-应交增值税-销项税额", "LIABILITY", "CREDIT", 0, "[]", "vat_output", "tax", stamp, stamp],
    ["222103", "应交税费-未交增值税", "LIABILITY", "CREDIT", 0, "[]", "vat_unpaid", "tax", stamp, stamp],
    ["2241", "其他应付款", "LIABILITY", "CREDIT", 0, "[\"EMPLOYEE\",\"SHAREHOLDER\",\"PLATFORM\"]", null, "operating", stamp, stamp],
    ["3001", "实收资本", "EQUITY", "CREDIT", 0, "[]", null, "financing", stamp, stamp],
    ["3002", "资本公积", "EQUITY", "CREDIT", 0, "[]", null, "financing", stamp, stamp],
    ["3103", "本年利润", "EQUITY", "CREDIT", 0, "[]", null, "profit", stamp, stamp],
    ["3104", "利润分配", "EQUITY", "CREDIT", 0, "[]", null, "profit", stamp, stamp],
    ["5001", "生产成本", "COST", "DEBIT", 0, "[\"DEPARTMENT\",\"PRODUCT\"]", null, "operating", stamp, stamp],
    ["5401", "主营业务成本", "COST", "DEBIT", 0, "[\"PRODUCT\",\"PLATFORM\"]", null, "operating", stamp, stamp],
    ["5601", "销售费用", "EXPENSE", "DEBIT", 0, "[\"PLATFORM\",\"DEPARTMENT\"]", null, "operating", stamp, stamp],
    ["5602", "管理费用", "EXPENSE", "DEBIT", 0, "[\"DEPARTMENT\",\"EMPLOYEE\"]", null, "operating", stamp, stamp],
    ["5603", "财务费用", "EXPENSE", "DEBIT", 0, "[]", null, "operating", stamp, stamp],
    ["5801", "所得税费用", "EXPENSE", "DEBIT", 0, "[]", "income_tax", "tax", stamp, stamp],
    ["6001", "主营业务收入", "REVENUE", "CREDIT", 0, "[\"PRODUCT\",\"CUSTOMER\",\"PLATFORM\"]", "revenue", "operating", stamp, stamp],
    ["6051", "其他业务收入", "REVENUE", "CREDIT", 0, "[\"PROJECT\"]", "revenue", "operating", stamp, stamp],
    ["6301", "营业外收入", "REVENUE", "CREDIT", 0, "[]", "revenue", "operating", stamp, stamp],
    ["6402", "其他业务成本", "COST", "DEBIT", 0, "[]", null, "operating", stamp, stamp]
  ];
  rows.forEach((row) => stmt.run(...row));
}

function seedOpeningBalances(db, accountMap) {
  const stmt = db.prepare("INSERT INTO opening_balances (account_id, period, debit, credit, auxiliary_json) VALUES (?, '2026-01', ?, ?, '{}')");
  stmt.run(accountMap["1001"].id, 0, 0);
  stmt.run(accountMap["1002"].id, 0, 0);
}

function seedPartners(db, accountMap, stamp) {
  const stmt = db.prepare(`
    INSERT INTO business_partners
      (code, name, partner_type, tax_no, contact, phone, default_account_id, credit_days, opening_balance, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows = [
    ["C001", "杭州山野露营用品店", "CUSTOMER", "91330100CAMP001", "陈经理", "13800000001", accountMap["1122"].id, 30, 0],
    ["C002", "上海野境电商有限公司", "CUSTOMER", "91310100ECOM002", "赵经理", "13800000002", accountMap["1122"].id, 45, 0],
    ["S001", "浙江鑫源五金材料有限公司", "SUPPLIER", "91330000MAT001", "王经理", "13800000003", accountMap["2202"].id, 30, 0],
    ["S002", "杭州顺丰速运代理点", "SUPPLIER", "91330100EXP002", "客服", "95338", accountMap["2202"].id, 7, 0],
    ["P001", "拼多多平台", "PLATFORM", "", "平台结算", "", accountMap["1012"].id, 7, 0],
    ["P002", "抖音小店", "PLATFORM", "", "平台结算", "", accountMap["1012"].id, 7, 0],
    ["E001", "李娜", "EMPLOYEE", "", "李娜", "13900000001", accountMap["1221"].id, 0, 0],
    ["SH001", "创始股东", "SHAREHOLDER", "", "股东", "", accountMap["2241"].id, 0, 0]
  ];
  rows.forEach((row) => stmt.run(...row, stamp, stamp));
  return mapRows(db, "SELECT id, code FROM business_partners", "code");
}

function seedBankAccounts(db, stamp) {
  const stmt = db.prepare(`
    INSERT INTO bank_accounts
      (name, account_type, account_no, keywords, opening_balance, current_balance, currency, display_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?)
  `);
  const rows = [
    ["工商银行杭州科技支行", "BANK", "ICBC-3301-0001", "BANK", 0, 1920816, 2],
    ["备用现金", "CASH", "CASH-001", "CASH", 0, 4320, 3],
    ["支付宝商家余额", "ALIPAY", "ALIPAY-NMD", "ALIPAY", 0, 20728, 1],
    ["微信支付商户号", "WECHAT", "WECHAT-NMD", "WECHAT", 0, 15000, 6],
    ["拼多多货款账户", "ECOMMERCE", "PDD-NMD", "ECOMMERCE", 0, 0, 5],
    ["抖音小店保证金账户", "DEPOSIT", "DOUYIN-DEPOSIT", "DEPOSIT", 0, 20000, 4]
  ];
  rows.forEach((row) => stmt.run(...row, stamp, stamp));
  return mapRows(db, "SELECT id, name FROM bank_accounts", "name");
}

function seedCashCategories(db, stamp) {
  const stmt = db.prepare(`
    INSERT INTO cash_categories (name, direction, keywords, description, account_code, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  [
    ["货款收入", "INFLOW", "货款收入,销售回款,回款,收款,平台结算", "客户或平台销售货款回款", "1122"],
    ["采购货款", "OUTFLOW", "采购货款,材料款,供应商,采购", "支付供应商采购款", "2202"],
    ["平台费用", "OUTFLOW", "手续费,服务费,佣金,平台费,拼多多费用,抖音费用,广告费,直通车", "电商平台佣金、服务费和广告费", "5601"],
    ["平台保证金", "BOTH", "保证金,押金,平台保证金,抖音保证金", "平台保证金、押金缴纳或退回", "1221"],
    ["员工报销", "OUTFLOW", "报销,差旅,办公费,招待费", "员工费用报销", "5602"],
    ["工资", "OUTFLOW", "工资,薪酬,奖金", "工资薪金发放", "2211"],
    ["社保公积金", "OUTFLOW", "社保,公积金", "社保公积金缴纳", "2241"],
    ["税费", "OUTFLOW", "税,增值税,所得税,印花税,附加税", "税费缴纳", "2221"],
    ["股东借款", "INFLOW", "股东,借款,往来款", "股东临时借款或归还", "2241"],
    ["运费", "OUTFLOW", "运费,物流,快递,顺丰", "销售或采购物流费用", "5601"],
    ["内部转账", "BOTH", "提现,充值,内部转账,转入,转出", "银行、现金、平台账户之间划转", "1002"],
    ["固定资产采购", "OUTFLOW", "固定资产,设备,模具,折弯机", "设备、模具和生产工具采购", "1601"],
    ["待人工确认", "BOTH", "", "导入时无法自动识别的流水", null]
  ].forEach((row) => stmt.run(...row, stamp, stamp));
}

function seedVouchers(db, accountMap, userId, stamp) {
  const vouchers = {};
  const addVoucher = (key, date, summary, sourceType, lines) => {
    const period = date.slice(0, 7);
    const number = `记-${period.replace("-", "")}-${String(Object.keys(vouchers).length + 1).padStart(3, "0")}`;
    const totalDebit = round(lines.reduce((sum, line) => sum + (line.debit || 0), 0));
    const totalCredit = round(lines.reduce((sum, line) => sum + (line.credit || 0), 0));
    if (Math.abs(totalDebit - totalCredit) > 0.005) {
      throw new Error(`Seed voucher ${number} is unbalanced`);
    }
    const voucherId = db.prepare(`
      INSERT INTO vouchers
        (number, period, voucher_date, summary, status, source_type, source_id, attachment_count, created_by, approved_by, approved_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'APPROVED', ?, ?, 0, ?, ?, ?, ?, ?)
    `).run(number, period, date, summary, sourceType, key, userId, userId, stamp, stamp, stamp).lastInsertRowid;
    const lineStmt = db.prepare(`
      INSERT INTO voucher_lines (voucher_id, line_no, account_id, summary, debit, credit, dimensions_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    lines.forEach((line, index) => {
      lineStmt.run(
        voucherId,
        index + 1,
        accountMap[line.account].id,
        line.summary || summary,
        line.debit || 0,
        line.credit || 0,
        JSON.stringify(line.dimensions || {})
      );
    });
    vouchers[key] = voucherId;
  };

  addVoucher("capital", "2026-01-02", "收到股东投入注册资本", "OPENING", [
    { account: "1002", debit: 2000000 },
    { account: "3001", credit: 2000000 }
  ]);
  addVoucher("petty_cash", "2026-01-05", "提取备用金", "CASH", [
    { account: "1001", debit: 5000 },
    { account: "1002", credit: 5000 }
  ]);
  addVoucher("purchase_material", "2026-01-08", "采购五金与铝合金原材料", "PURCHASE", [
    { account: "1403", debit: 50000, dimensions: { PRODUCT: "6061铝合金管" } },
    { account: "222101", debit: 6500 },
    { account: "2202", credit: 56500, dimensions: { SUPPLIER: "浙江鑫源五金材料有限公司" } }
  ]);
  addVoucher("pay_supplier", "2026-01-10", "支付浙江鑫源部分采购货款", "PAYMENT", [
    { account: "2202", debit: 30000, dimensions: { SUPPLIER: "浙江鑫源五金材料有限公司" } },
    { account: "1002", credit: 30000 }
  ]);
  addVoucher("sale_invoice", "2026-01-15", "确认户外折叠桌销售收入", "SALES", [
    { account: "1122", debit: 84750, dimensions: { CUSTOMER: "杭州山野露营用品店" } },
    { account: "6001", credit: 75000, dimensions: { CUSTOMER: "杭州山野露营用品店", PRODUCT: "户外折叠桌" } },
    { account: "222102", credit: 9750 }
  ]);
  addVoucher("sale_receipt", "2026-01-16", "收到杭州山野露营用品店货款", "RECEIPT", [
    { account: "1002", debit: 50000 },
    { account: "1122", credit: 50000, dimensions: { CUSTOMER: "杭州山野露营用品店" } }
  ]);
  addVoucher("platform_settle", "2026-01-17", "拼多多平台货款结算至支付宝", "ECOMMERCE", [
    { account: "1012", debit: 32000, dimensions: { PLATFORM: "拼多多" } },
    { account: "6001", credit: 28318.58, dimensions: { PLATFORM: "拼多多", PRODUCT: "便携燃气炉" } },
    { account: "222102", credit: 3681.42 }
  ]);
  addVoucher("platform_fee", "2026-01-17", "拼多多平台佣金与技术服务费", "ECOMMERCE", [
    { account: "5601", debit: 1200, dimensions: { PLATFORM: "拼多多" } },
    { account: "222101", debit: 72 },
    { account: "1012", credit: 1272, dimensions: { PLATFORM: "拼多多" } }
  ]);
  addVoucher("douyin_deposit", "2026-01-18", "支付抖音小店平台保证金", "DEPOSIT", [
    { account: "1221", debit: 20000, dimensions: { PLATFORM: "抖音小店" } },
    { account: "1002", credit: 20000 }
  ]);
  addVoucher("cash_reimbursement", "2026-01-20", "现金报销差旅及办公用品", "REIMBURSEMENT", [
    { account: "5602", debit: 680, dimensions: { EMPLOYEE: "李娜", DEPARTMENT: "综合管理部" } },
    { account: "1001", credit: 680 }
  ]);
  addVoucher("asset_purchase", "2026-01-22", "购入折弯机生产设备", "FIXED_ASSET", [
    { account: "1601", debit: 120000, dimensions: { DEPARTMENT: "生产部" } },
    { account: "222101", debit: 15600 },
    { account: "1002", credit: 135600 }
  ]);
  addVoucher("payroll_accrual", "2026-01-25", "计提一月工资", "PAYROLL", [
    { account: "5001", debit: 10000, dimensions: { DEPARTMENT: "生产部" } },
    { account: "5601", debit: 5000, dimensions: { DEPARTMENT: "销售部" } },
    { account: "5602", debit: 3000, dimensions: { DEPARTMENT: "综合管理部" } },
    { account: "2211", credit: 18000 }
  ]);
  addVoucher("payroll_payment", "2026-01-28", "发放一月工资并代扣社保个税", "PAYROLL", [
    { account: "2211", debit: 18000 },
    { account: "1002", credit: 15800 },
    { account: "2241", credit: 1600 },
    { account: "2221", credit: 600 }
  ]);
  addVoucher("vat_payment", "2026-01-30", "缴纳增值税及附加税", "TAX", [
    { account: "222103", debit: 3000 },
    { account: "1002", credit: 3000 }
  ]);
  addVoucher("cogs", "2026-01-31", "结转已销售库存商品成本", "COSTING", [
    { account: "5401", debit: 32000, dimensions: { PRODUCT: "户外折叠桌" } },
    { account: "1405", credit: 32000, dimensions: { PRODUCT: "户外折叠桌" } }
  ]);
  addVoucher("shareholder_loan", "2026-02-01", "收到股东临时借款", "FINANCING", [
    { account: "1002", debit: 100000 },
    { account: "2241", credit: 100000, dimensions: { SHAREHOLDER: "创始股东" } }
  ]);
  addVoucher("supplier_prepayment", "2026-02-02", "预付供应商模具开发款", "PREPAYMENT", [
    { account: "1123", debit: 20000, dimensions: { SUPPLIER: "浙江鑫源五金材料有限公司" } },
    { account: "1002", credit: 20000 }
  ]);
  addVoucher("taobao_ad_fee", "2026-02-03", "淘宝直通车广告费", "ECOMMERCE", [
    { account: "5601", debit: 3000, dimensions: { PLATFORM: "淘宝" } },
    { account: "222101", debit: 180 },
    { account: "1002", credit: 3180 }
  ]);
  addVoucher("logistics_fee", "2026-02-04", "支付销售发货运费", "LOGISTICS", [
    { account: "5601", debit: 900 },
    { account: "222101", debit: 54 },
    { account: "1002", credit: 954 }
  ]);
  addVoucher("wechat_sale", "2026-02-05", "微信小程序销售便携燃气炉", "SALES", [
    { account: "1012", debit: 15000, dimensions: { PLATFORM: "微信" } },
    { account: "6001", credit: 13274.34, dimensions: { PLATFORM: "微信", PRODUCT: "便携燃气炉" } },
    { account: "222102", credit: 1725.66 }
  ]);
  addVoucher("customer_refund", "2026-02-06", "杭州山野客户退货退款", "REFUND", [
    { account: "6001", debit: 5000, dimensions: { CUSTOMER: "杭州山野露营用品店", PRODUCT: "户外折叠桌" } },
    { account: "222102", debit: 650 },
    { account: "1002", credit: 5650 }
  ]);
  addVoucher("alipay_withdrawal", "2026-02-07", "支付宝余额提现至银行", "TRANSFER", [
    { account: "1002", debit: 10000 },
    { account: "1012", credit: 10000, dimensions: { PLATFORM: "支付宝" } }
  ]);
  return vouchers;
}

function seedCashEntries(db, bankMap, voucherMap, stamp) {
  const stmt = db.prepare(`
    INSERT INTO cash_entries
      (bank_account_id, transaction_date, direction, category, counterparty, amount, fee_amount, balance_after, memo, source_type, source_id, voucher_id, raw_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows = [
    [bankMap["工商银行杭州科技支行"].id, "2026-01-02", "INFLOW", "股东投资", "创始股东", 2000000, 0, 2000000, "注册资本首期到位", "OPENING", "capital", voucherMap.capital],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-05", "OUTFLOW", "提现", "备用现金", 5000, 0, 1995000, "提取备用金", "CASH", "petty_cash", voucherMap.petty_cash],
    [bankMap["备用现金"].id, "2026-01-05", "INFLOW", "提现", "工商银行杭州科技支行", 5000, 0, 5000, "备用金入库", "CASH", "petty_cash", voucherMap.petty_cash],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-10", "OUTFLOW", "采购货款", "浙江鑫源五金材料有限公司", 30000, 0, 1965000, "支付原材料采购款", "PAYMENT", "pay_supplier", voucherMap.pay_supplier],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-16", "INFLOW", "货款收入", "杭州山野露营用品店", 50000, 0, 2015000, "销售回款", "RECEIPT", "sale_receipt", voucherMap.sale_receipt],
    [bankMap["支付宝商家余额"].id, "2026-01-17", "INFLOW", "平台结算", "拼多多平台", 32000, 0, 32000, "拼多多订单结算", "ECOMMERCE", "platform_settle", voucherMap.platform_settle],
    [bankMap["支付宝商家余额"].id, "2026-01-17", "OUTFLOW", "平台费用", "拼多多平台", 1272, 0, 30728, "佣金和技术服务费", "ECOMMERCE", "platform_fee", voucherMap.platform_fee],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-18", "OUTFLOW", "平台保证金", "抖音小店", 20000, 0, 1995000, "抖音保证金", "DEPOSIT", "douyin_deposit", voucherMap.douyin_deposit],
    [bankMap["抖音小店保证金账户"].id, "2026-01-18", "INFLOW", "平台保证金", "抖音小店", 20000, 0, 20000, "抖音保证金入账", "DEPOSIT", "douyin_deposit", voucherMap.douyin_deposit],
    [bankMap["备用现金"].id, "2026-01-20", "OUTFLOW", "员工报销", "李娜", 680, 0, 4320, "差旅费及办公用品", "REIMBURSEMENT", "cash_reimbursement", voucherMap.cash_reimbursement],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-22", "OUTFLOW", "固定资产采购", "杭州设备市场", 135600, 0, 1859400, "折弯机采购", "FIXED_ASSET", "asset_purchase", voucherMap.asset_purchase],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-28", "OUTFLOW", "工资", "员工工资批量发放", 15800, 0, 1843600, "一月工资", "PAYROLL", "payroll_payment", voucherMap.payroll_payment],
    [bankMap["工商银行杭州科技支行"].id, "2026-01-30", "OUTFLOW", "税费", "国家税务总局杭州市税务局", 3000, 0, 1840600, "增值税及附加税", "TAX", "vat_payment", voucherMap.vat_payment],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-01", "INFLOW", "股东借款", "创始股东", 100000, 0, 1940600, "收到股东临时借款", "FINANCING", "shareholder_loan", voucherMap.shareholder_loan],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-02", "OUTFLOW", "采购货款", "浙江鑫源五金材料有限公司", 20000, 0, 1920600, "预付模具开发款", "PREPAYMENT", "supplier_prepayment", voucherMap.supplier_prepayment],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-03", "OUTFLOW", "平台费用", "淘宝平台", 3180, 0, 1917420, "淘宝广告费", "ECOMMERCE", "taobao_ad_fee", voucherMap.taobao_ad_fee],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-04", "OUTFLOW", "运费", "杭州顺丰速运代理点", 954, 0, 1916466, "销售发货运费", "LOGISTICS", "logistics_fee", voucherMap.logistics_fee],
    [bankMap["微信支付商户号"].id, "2026-02-05", "INFLOW", "货款收入", "微信小程序客户", 15000, 0, 15000, "微信小程序销售", "SALES", "wechat_sale", voucherMap.wechat_sale],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-06", "OUTFLOW", "退款", "杭州山野露营用品店", 5650, 0, 1910816, "退货退款", "REFUND", "customer_refund", voucherMap.customer_refund],
    [bankMap["支付宝商家余额"].id, "2026-02-07", "OUTFLOW", "内部转账", "工商银行杭州科技支行", 10000, 0, 20728, "支付宝提现", "TRANSFER", "alipay_withdrawal", voucherMap.alipay_withdrawal],
    [bankMap["工商银行杭州科技支行"].id, "2026-02-07", "INFLOW", "内部转账", "支付宝商家余额", 10000, 0, 1920816, "支付宝提现入账", "TRANSFER", "alipay_withdrawal", voucherMap.alipay_withdrawal]
  ];
  rows.forEach((row, index) => stmt.run(...row, `seed-${index}`, stamp, stamp));
}

function seedInvoices(db, partnerMap, voucherMap, stamp) {
  const stmt = db.prepare(`
    INSERT INTO invoices
      (invoice_no, invoice_type, invoice_form, issue_date, partner_id, amount_ex_tax, tax_rate, tax_amount, total_amount, status, due_date, paid_amount, voucher_id, source_type, source_id, memo, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows = [
    ["330126010000001", "INPUT", "数电专票", "2026-01-08", partnerMap.S001.id, 50000, 0.13, 6500, 56500, "已认证", "2026-02-07", 30000, voucherMap.purchase_material, "PURCHASE", "PO-202601-001", "五金及铝合金原材料"],
    ["330126020000001", "OUTPUT", "数电专票", "2026-01-15", partnerMap.C001.id, 75000, 0.13, 9750, 84750, "已开具", "2026-02-14", 50000, voucherMap.sale_invoice, "SALES", "SO-202601-001", "户外折叠桌"],
    ["PDD20260117001", "OUTPUT", "数电普票", "2026-01-17", partnerMap.P001.id, 28318.58, 0.13, 3681.42, 32000, "已开具", "2026-01-24", 32000, voucherMap.platform_settle, "ECOMMERCE", "PDD-SETTLE-001", "拼多多货款结算"],
    ["PDD-FEE-20260117", "INPUT", "数电普票", "2026-01-17", partnerMap.P001.id, 1200, 0.06, 72, 1272, "已认证", "2026-01-17", 1272, voucherMap.platform_fee, "ECOMMERCE", "PDD-FEE-001", "平台服务费"],
    ["FA20260122001", "INPUT", "数电专票", "2026-01-22", partnerMap.S001.id, 120000, 0.13, 15600, 135600, "已抵扣", "2026-01-22", 135600, voucherMap.asset_purchase, "FIXED_ASSET", "FA-001", "折弯机设备"],
    ["NO-TICKET-20260120", "NO_TICKET", "无票支出", "2026-01-20", partnerMap.E001.id, 680, 0, 0, 680, "待补票", "2026-01-20", 680, voucherMap.cash_reimbursement, "REIMBURSEMENT", "RB-001", "现金报销暂未取得发票"],
    ["TB-AD-20260203", "INPUT", "数电普票", "2026-02-03", partnerMap.P001.id, 3000, 0.06, 180, 3180, "已认证", "2026-02-03", 3180, voucherMap.taobao_ad_fee, "ECOMMERCE", "TB-AD-001", "淘宝直通车广告费"],
    ["SF-20260204", "INPUT", "数电普票", "2026-02-04", partnerMap.S002.id, 900, 0.06, 54, 954, "已认证", "2026-02-04", 954, voucherMap.logistics_fee, "LOGISTICS", "EXP-001", "销售发货运费"],
    ["WX20260205001", "OUTPUT", "数电普票", "2026-02-05", partnerMap.C002.id, 13274.34, 0.13, 1725.66, 15000, "已开具", "2026-02-12", 15000, voucherMap.wechat_sale, "SALES", "WX-ORDER-001", "微信小程序便携燃气炉销售"],
    ["RED20260206001", "RED", "红字数电票", "2026-02-06", partnerMap.C001.id, -5000, 0.13, -650, -5650, "已红冲", "2026-02-06", -5650, voucherMap.customer_refund, "REFUND", "SR-202602-001", "退货红字发票"]
  ];
  rows.forEach((row) => stmt.run(...row, stamp, stamp));
}

function seedInventory(db, voucherMap, stamp) {
  const itemStmt = db.prepare(`
    INSERT INTO inventory_items
      (sku, name, item_type, unit, valuation_method, on_hand_qty, avg_cost, total_value, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'MOVING_AVERAGE', ?, ?, ?, ?, ?)
  `);
  const rows = [
    ["RAW-AL-6061", "6061铝合金管", "RAW", "kg", 400, 50, 20000],
    ["RAW-PLASTIC-ABS", "ABS塑料粒子", "RAW", "kg", 300, 18, 5400],
    ["FG-FOLDING-TABLE", "户外折叠桌", "FINISHED", "张", 30, 210, 6300],
    ["FG-GAS-STOVE", "便携燃气炉", "FINISHED", "台", 60, 390, 23400]
  ];
  rows.forEach((row) => itemStmt.run(...row, stamp, stamp));
  const itemMap = mapRows(db, "SELECT id, sku FROM inventory_items", "sku");
  const movementStmt = db.prepare(`
    INSERT INTO inventory_movements
      (item_id, movement_date, movement_type, quantity, unit_cost, amount, source_type, source_id, voucher_id, memo, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  [
    [itemMap["RAW-AL-6061"].id, "2026-01-08", "PURCHASE_IN", 1000, 50, 50000, "PURCHASE", "PO-202601-001", voucherMap.purchase_material, "采购入库"],
    [itemMap["RAW-AL-6061"].id, "2026-01-12", "PRODUCTION_ISSUE", -600, 50, -30000, "PRODUCTION", "MO-202601-001", null, "生产领料"],
    [itemMap["FG-FOLDING-TABLE"].id, "2026-01-14", "FINISHED_IN", 150, 210, 31500, "PRODUCTION", "MO-202601-001", null, "完工入库"],
    [itemMap["FG-FOLDING-TABLE"].id, "2026-01-16", "SALES_OUT", -120, 210, -25200, "SALES", "SO-202601-001", voucherMap.cogs, "销售出库"],
    [itemMap["FG-GAS-STOVE"].id, "2026-01-17", "SALES_OUT", -20, 390, -7800, "ECOMMERCE", "PDD-ORDER-001", voucherMap.cogs, "拼多多出库"]
  ].forEach((row) => movementStmt.run(...row, stamp));
}

function seedFixedAssets(db, voucherMap, stamp) {
  db.prepare(`
    INSERT INTO fixed_assets
      (asset_code, name, category, purchase_date, original_value, residual_rate, useful_months, depreciation_method, accumulated_depreciation, status, voucher_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run("FA-2026-001", "数控折弯机", "生产设备", "2026-01-22", 120000, 0.05, 60, "STRAIGHT_LINE", 0, "IN_USE", voucherMap.asset_purchase, stamp, stamp);
}

function seedPayrollAndReimbursements(db, bankMap, voucherMap, stamp) {
  const employeeStmt = db.prepare(`
    INSERT INTO employees (employee_no, name, department, position, id_no, phone, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  [
    ["E001", "李娜", "综合管理部", "行政财务", "330100********0001", "13900000001"],
    ["E002", "周强", "生产部", "装配技工", "330100********0002", "13900000002"],
    ["E003", "王敏", "销售部", "电商运营", "330100********0003", "13900000003"]
  ].forEach((row) => employeeStmt.run(...row, stamp, stamp));
  const employeeMap = mapRows(db, "SELECT id, employee_no FROM employees", "employee_no");
  const payrollId = db.prepare(`
    INSERT INTO payroll_runs
      (period, status, total_gross, total_social, total_housing, total_iit, total_net, voucher_id, created_at, updated_at)
    VALUES ('2026-01', 'APPROVED', 18000, 1200, 1000, 600, 15800, ?, ?, ?)
  `).run(voucherMap.payroll_accrual, stamp, stamp).lastInsertRowid;
  const lineStmt = db.prepare(`
    INSERT INTO payroll_lines (payroll_run_id, employee_id, gross_salary, social_security, housing_fund, iit, net_salary)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  [
    [employeeMap.E001.id, 6000, 400, 300, 150, 5150],
    [employeeMap.E002.id, 7000, 500, 400, 250, 5850],
    [employeeMap.E003.id, 5000, 300, 300, 200, 4200]
  ].forEach((row) => lineStmt.run(payrollId, ...row));

  db.prepare(`
    INSERT INTO reimbursements
      (employee_id, reimbursement_date, expense_type, amount, payment_account_id, has_invoice, status, voucher_id, memo, created_at, updated_at)
    VALUES (?, '2026-01-20', '差旅费/办公费', 680, ?, 0, 'PAID', ?, '现金报销，待补发票', ?, ?)
  `).run(employeeMap.E001.id, bankMap["备用现金"].id, voucherMap.cash_reimbursement, stamp, stamp);
}

function seedTax(db, stamp) {
  const ruleStmt = db.prepare(`
    INSERT INTO tax_rules (taxpayer_type, tax_name, rate, effective_from, effective_to, memo)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  [
    ["GENERAL", "增值税-货物销售", 0.13, "2026-01-01", null, "一般纳税人制造销售常见税率示例"],
    ["GENERAL", "现代服务", 0.06, "2026-01-01", null, "平台服务费等服务进项示例"],
    ["SMALL_SCALE", "增值税简易计税", 0.01, "2026-01-01", "2027-12-31", "小规模纳税人优惠征收率参数，可按政策调整"],
    ["GENERAL", "城市维护建设税", 0.07, "2026-01-01", null, "按实际缴纳增值税测算"],
    ["GENERAL", "教育费附加", 0.03, "2026-01-01", null, "按实际缴纳增值税测算"],
    ["GENERAL", "地方教育附加", 0.02, "2026-01-01", null, "按实际缴纳增值税测算"]
  ].forEach((row) => ruleStmt.run(...row));
  db.prepare(`
    INSERT INTO tax_calculations
      (period, tax_name, base_amount, tax_amount, paid_amount, status, created_at, updated_at)
    VALUES
      ('2026-01', '增值税', 13431.42, 2939.92, 3000, 'PAID', ?, ?),
      ('2026-01', '附加税费', 3000, 300, 0, 'DRAFT', ?, ?),
      ('2026-01', '企业所得税预估', 41636.58, 2081.83, 0, 'DRAFT', ?, ?)
  `).run(stamp, stamp, stamp, stamp, stamp, stamp);
}

function seedBusinessDocuments(db, partnerMap, voucherMap, stamp) {
  const docStmt = db.prepare(`
    INSERT INTO business_documents
      (doc_no, doc_type, doc_date, partner_id, status, total_amount, voucher_id, memo, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const lineStmt = db.prepare(`
    INSERT INTO document_lines (document_id, item_name, quantity, unit_price, amount)
    VALUES (?, ?, ?, ?, ?)
  `);
  const purchaseId = docStmt.run("PO-202601-001", "PURCHASE_ORDER", "2026-01-08", partnerMap.S001.id, "PART_PAID", 56500, voucherMap.purchase_material, "采购五金与铝合金原材料", stamp, stamp).lastInsertRowid;
  lineStmt.run(purchaseId, "6061铝合金管", 1000, 50, 50000);
  const salesId = docStmt.run("SO-202601-001", "SALES_ORDER", "2026-01-15", partnerMap.C001.id, "PART_RECEIVED", 84750, voucherMap.sale_invoice, "户外折叠桌销售", stamp, stamp).lastInsertRowid;
  lineStmt.run(salesId, "户外折叠桌", 120, 625, 75000);
}

function seedImportBatch(db, userId, stamp) {
  const batchId = db.prepare(`
    INSERT INTO import_batches (kind, file_name, status, total_rows, valid_rows, error_rows, created_by, created_at)
    VALUES ('BANK_CSV', 'demo-bank-import.csv', 'COMMITTED', 3, 3, 0, ?, ?)
  `).run(userId, stamp).lastInsertRowid;
  const stmt = db.prepare(`
    INSERT INTO import_rows
      (batch_id, row_no, raw_json, mapped_json, status, error_message, created_entity_type, created_entity_id)
    VALUES (?, ?, ?, ?, 'COMMITTED', NULL, ?, ?)
  `);
  [
    { date: "2026-01-16", summary: "货款收入 杭州山野露营用品店", amount: "50000.00", direction: "收入" },
    { date: "2026-01-17", summary: "拼多多费用 技术服务费", amount: "1272.00", direction: "支出" },
    { date: "2026-01-20", summary: "员工报销 李娜", amount: "680.00", direction: "支出" }
  ].forEach((row, index) => {
    stmt.run(batchId, index + 1, JSON.stringify(row), JSON.stringify({ category: classifyText(row.summary), amount: Number(row.amount) }), "cash_entries", null);
  });
}

function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function classifyText(text = "") {
  const content = String(text);
  const rules = [
    [/货款收入|销售回款|回款|收款/, "货款收入"],
    [/采购货款|供应商|材料款|采购/, "采购货款"],
    [/手续费|服务费|佣金|平台费|拼多多费用|抖音费用/, "平台费用"],
    [/保证金|押金/, "保证金"],
    [/工资|薪酬|社保|公积金/, "工资社保"],
    [/报销|差旅|办公费|招待费/, "员工报销"],
    [/税|增值税|所得税|印花税/, "税费"],
    [/股东|借款|往来款/, "股东借款"],
    [/运费|物流|快递/, "运费"]
  ];
  const found = rules.find(([pattern]) => pattern.test(content));
  return found ? found[1] : "待人工确认";
}

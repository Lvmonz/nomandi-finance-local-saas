import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { parse } from "csv-parse/sync";
import { connectDatabase, classifyText, dbPath, backupDir } from "./database.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const port = Number(process.env.PORT || 8787);
const jwtSecret = process.env.JWT_SECRET || "local-nomandi-finance-secret";

const db = connectDatabase();
const app = express();

app.use(cors());
app.use(express.json({ limit: "10mb" }));

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare(`
    SELECT u.*, r.code AS role_code, r.name AS role_name
    FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE u.username = ? AND u.is_active = 1
  `).get(username);
  if (!user || !bcrypt.compareSync(password || "", user.password_hash)) {
    return res.status(401).json({ error: "用户名或密码错误" });
  }
  const token = jwt.sign({ sub: user.id, username: user.username, role: user.role_code }, jwtSecret, { expiresIn: "12h" });
  logAudit({ id: user.id }, "login", "users", user.id, null, { username: user.username }, req);
  res.json({
    token,
    user: publicUser(user)
  });
});

app.get("/docs/:file", (req, res) => {
  const file = req.params.file;
  if (!/^[A-Z0-9_ -]+\.md$/i.test(file)) return res.status(400).send("Invalid document name");
  const docPath = path.join(rootDir, "docs", file);
  if (!fs.existsSync(docPath)) return res.status(404).send("Document not found");
  res.type("text/markdown; charset=utf-8").send(fs.readFileSync(docPath, "utf8"));
});

app.use("/api", requireAuth);
app.use("/api", enforceWritePermissions);

app.get("/api/health", (req, res) => {
  res.json({ ok: true, dbPath });
});

app.get("/api/meta", (req, res) => {
  const company = db.prepare("SELECT * FROM companies LIMIT 1").get();
  const accountingSet = db.prepare("SELECT * FROM accounting_sets LIMIT 1").get();
  const user = publicUser(req.user);
  const roles = db.prepare("SELECT * FROM roles ORDER BY id").all();
  res.json({ company, accountingSet, user, roles });
});

app.get("/api/dashboard", (req, res) => {
  const cash = db.prepare("SELECT COALESCE(SUM(current_balance), 0) AS amount FROM bank_accounts WHERE is_enabled = 1").get().amount;
  const trial = computeTrialBalance();
  const income = computeIncomeStatement();
  const receivable = accountBalanceByCode(trial, "1122");
  const payable = accountBalanceByCode(trial, "2202");
  const inventory = db.prepare("SELECT COALESCE(SUM(total_value), 0) AS amount FROM inventory_items WHERE is_enabled = 1").get().amount;
  const risks = computeRiskChecks().filter((risk) => risk.severity !== "INFO");
  const latestCash = db.prepare(`
    SELECT ce.*, ba.name AS account_name
    FROM cash_entries ce
    JOIN bank_accounts ba ON ba.id = ce.bank_account_id
    ORDER BY ce.transaction_date DESC, ce.id DESC
    LIMIT 8
  `).all();
  const latestVouchers = db.prepare("SELECT * FROM vouchers ORDER BY voucher_date DESC, id DESC LIMIT 8").all();
  res.json({
    kpis: {
      cash,
      revenue: income.revenue,
      profit: income.netProfit,
      receivable,
      payable,
      inventory,
      riskCount: risks.length
    },
    latestCash,
    latestVouchers,
    risks: risks.slice(0, 8)
  });
});

app.get("/api/periods", (req, res) => {
  const rows = db.prepare("SELECT * FROM accounting_periods ORDER BY period DESC").all().map(parseJsonFields(["close_snapshot_json"]));
  res.json(rows);
});

app.post("/api/periods/:period/close", (req, res) => {
  try {
    const period = closeAccountingPeriod(req.params.period, req.user, req);
    res.json(period);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/periods/:period/reopen", (req, res) => {
  try {
    const period = reopenAccountingPeriod(req.params.period, req.user, req, req.body?.reason);
    res.json(period);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/owner-dashboard", (req, res) => {
  const dashboard = computeOwnerDashboard();
  res.json(dashboard);
});

app.get("/api/company", (req, res) => {
  const company = db.prepare("SELECT * FROM companies LIMIT 1").get();
  const accountingSet = db.prepare("SELECT * FROM accounting_sets LIMIT 1").get();
  res.json({ company, accountingSet });
});

app.put("/api/company", (req, res) => {
  const before = db.prepare("SELECT * FROM companies LIMIT 1").get();
  const beforeSet = db.prepare("SELECT * FROM accounting_sets LIMIT 1").get();
  const { company = {}, accountingSet = {} } = req.body || {};
  const stamp = now();
  db.prepare(`
    UPDATE companies
    SET name = ?, unified_social_credit_code = ?, registered_capital = ?, business_scope = ?, address = ?, legal_representative = ?, updated_at = ?
    WHERE id = ?
  `).run(
    company.name ?? before.name,
    company.unified_social_credit_code ?? before.unified_social_credit_code,
    toNumber(company.registered_capital, before.registered_capital),
    company.business_scope ?? before.business_scope,
    company.address ?? before.address,
    company.legal_representative ?? before.legal_representative,
    stamp,
    before.id
  );
  db.prepare(`
    UPDATE accounting_sets
    SET accounting_standard = ?, fiscal_year_start = ?, fiscal_year_end = ?, base_currency = ?, taxpayer_type = ?, enabled_period = ?, current_period = ?, updated_at = ?
    WHERE id = ?
  `).run(
    accountingSet.accounting_standard ?? beforeSet.accounting_standard,
    accountingSet.fiscal_year_start ?? beforeSet.fiscal_year_start,
    accountingSet.fiscal_year_end ?? beforeSet.fiscal_year_end,
    accountingSet.base_currency ?? beforeSet.base_currency,
    accountingSet.taxpayer_type ?? beforeSet.taxpayer_type,
    accountingSet.enabled_period ?? beforeSet.enabled_period,
    accountingSet.current_period ?? beforeSet.current_period,
    stamp,
    beforeSet.id
  );
  const after = { company: db.prepare("SELECT * FROM companies WHERE id = ?").get(before.id), accountingSet: db.prepare("SELECT * FROM accounting_sets WHERE id = ?").get(beforeSet.id) };
  logAudit(req.user, "update", "company", before.id, { company: before, accountingSet: beforeSet }, after, req);
  res.json(after);
});

app.get("/api/accounts", (req, res) => {
  res.json(db.prepare("SELECT * FROM accounts ORDER BY code").all().map(parseJsonFields(["auxiliary_dimensions"])));
});

app.post("/api/accounts", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO accounts
      (code, name, type, normal_balance, is_cash_equivalent, auxiliary_dimensions, tax_tag, cashflow_tag, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.code,
    body.name,
    body.type,
    body.normal_balance,
    body.is_cash_equivalent ? 1 : 0,
    JSON.stringify(body.auxiliary_dimensions || []),
    body.tax_tag || null,
    body.cashflow_tag || null,
    stamp,
    stamp
  );
  const account = db.prepare("SELECT * FROM accounts WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "accounts", account.id, null, account, req);
  res.status(201).json(parseJsonFields(["auxiliary_dimensions"])(account));
});

app.put("/api/accounts/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM accounts WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "科目不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    UPDATE accounts
    SET code = ?, name = ?, type = ?, normal_balance = ?, is_cash_equivalent = ?, is_enabled = ?,
        auxiliary_dimensions = ?, tax_tag = ?, cashflow_tag = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.code ?? before.code,
    body.name ?? before.name,
    body.type ?? before.type,
    body.normal_balance ?? before.normal_balance,
    body.is_cash_equivalent === undefined ? before.is_cash_equivalent : body.is_cash_equivalent ? 1 : 0,
    body.is_enabled === undefined ? before.is_enabled : body.is_enabled ? 1 : 0,
    JSON.stringify(body.auxiliary_dimensions ?? JSON.parse(before.auxiliary_dimensions || "[]")),
    body.tax_tag ?? before.tax_tag,
    body.cashflow_tag ?? before.cashflow_tag,
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM accounts WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "accounts", before.id, before, after, req);
  res.json(parseJsonFields(["auxiliary_dimensions"])(after));
});

app.get("/api/opening-balances", (req, res) => {
  const rows = db.prepare(`
    SELECT ob.*, a.code AS account_code, a.name AS account_name
    FROM opening_balances ob
    JOIN accounts a ON a.id = ob.account_id
    ORDER BY a.code, ob.period
  `).all().map(parseJsonFields(["auxiliary_json"]));
  res.json(rows);
});

app.put("/api/opening-balances", (req, res) => {
  const body = req.body || {};
  const account = db.prepare("SELECT * FROM accounts WHERE id = ?").get(body.account_id);
  if (!account) return res.status(404).json({ error: "科目不存在" });
  const auxiliary = body.auxiliary_json || {};
  db.prepare(`
    INSERT INTO opening_balances (account_id, period, debit, credit, auxiliary_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(account_id, period, auxiliary_json)
    DO UPDATE SET debit = excluded.debit, credit = excluded.credit
  `).run(
    account.id,
    body.period || "2026-01",
    toNumber(body.debit, 0),
    toNumber(body.credit, 0),
    JSON.stringify(auxiliary)
  );
  const row = db.prepare("SELECT * FROM opening_balances WHERE account_id = ? AND period = ? AND auxiliary_json = ?")
    .get(account.id, body.period || "2026-01", JSON.stringify(auxiliary));
  logAudit(req.user, "upsert", "opening_balances", row.id, null, row, req);
  res.json(parseJsonFields(["auxiliary_json"])(row));
});

app.get("/api/opening-balances/check", (req, res) => {
  res.json(computeOpeningBalanceCheck());
});

app.get("/api/dimensions", (req, res) => {
  const dimensions = db.prepare("SELECT * FROM dimensions ORDER BY id").all();
  const values = db.prepare("SELECT * FROM dimension_values ORDER BY dimension_id, code").all();
  res.json(dimensions.map((dimension) => ({
    ...dimension,
    values: values.filter((value) => value.dimension_id === dimension.id)
  })));
});

app.get("/api/partners", (req, res) => {
  const rows = db.prepare(`
    SELECT bp.*, a.code AS account_code, a.name AS account_name
    FROM business_partners bp
    LEFT JOIN accounts a ON a.id = bp.default_account_id
    ORDER BY bp.partner_type, bp.code
  `).all();
  res.json(rows);
});

app.post("/api/partners", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO business_partners
      (code, name, partner_type, tax_no, contact, phone, default_account_id, credit_days, opening_balance, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.code,
    body.name,
    body.partner_type,
    body.tax_no || "",
    body.contact || "",
    body.phone || "",
    nullableNumber(body.default_account_id),
    toNumber(body.credit_days, 30),
    toNumber(body.opening_balance, 0),
    stamp,
    stamp
  );
  const partner = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "business_partners", partner.id, null, partner, req);
  res.status(201).json(partner);
});

app.put("/api/partners/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "往来单位不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    UPDATE business_partners
    SET code = ?, name = ?, partner_type = ?, tax_no = ?, contact = ?, phone = ?, default_account_id = ?,
        credit_days = ?, opening_balance = ?, is_enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.code ?? before.code,
    body.name ?? before.name,
    body.partner_type ?? before.partner_type,
    body.tax_no ?? before.tax_no,
    body.contact ?? before.contact,
    body.phone ?? before.phone,
    body.default_account_id === undefined ? before.default_account_id : nullableNumber(body.default_account_id),
    toNumber(body.credit_days, before.credit_days),
    toNumber(body.opening_balance, before.opening_balance),
    body.is_enabled === undefined ? before.is_enabled : body.is_enabled ? 1 : 0,
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "business_partners", before.id, before, after, req);
  res.json(after);
});

app.post("/api/partners/:id/credit-policy", (req, res) => {
  const partner = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(req.params.id);
  if (!partner) return res.status(404).json({ error: "往来单位不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    INSERT INTO partner_credit_policies (partner_id, credit_limit, warning_threshold, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(partner_id)
    DO UPDATE SET credit_limit = excluded.credit_limit, warning_threshold = excluded.warning_threshold, updated_at = excluded.updated_at
  `).run(partner.id, toNumber(body.credit_limit, 0), toNumber(body.warning_threshold, 0.8), stamp, stamp);
  const policy = db.prepare("SELECT * FROM partner_credit_policies WHERE partner_id = ?").get(partner.id);
  logAudit(req.user, "upsert", "partner_credit_policies", policy.id, null, policy, req);
  res.json(policy);
});

app.get("/api/partners/:id/credit-status", (req, res) => {
  const partner = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(req.params.id);
  if (!partner) return res.status(404).json({ error: "往来单位不存在" });
  res.json(computeCreditStatus(partner.id));
});

app.get("/api/vouchers", (req, res) => {
  const status = req.query.status;
  const rows = status
    ? db.prepare("SELECT * FROM vouchers WHERE status = ? ORDER BY voucher_date DESC, id DESC").all(status)
    : db.prepare("SELECT * FROM vouchers ORDER BY voucher_date DESC, id DESC").all();
  res.json(rows.map((voucher) => getVoucher(voucher.id)));
});

app.get("/api/vouchers/:id", (req, res) => {
  const voucher = getVoucher(req.params.id);
  if (!voucher) return res.status(404).json({ error: "凭证不存在" });
  res.json(voucher);
});

app.post("/api/vouchers", (req, res) => {
  try {
    assertPeriodOpen(req.body?.voucher_date);
    const voucher = createVoucher(req.body, req.user, req);
    res.status(201).json(voucher);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.put("/api/vouchers/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "凭证不存在" });
  if (existing.status === "APPROVED") return res.status(409).json({ error: "已审核凭证需要先撤销审核" });
  try {
    assertPeriodOpen(req.body?.voucher_date || existing.voucher_date);
    const voucher = updateVoucher(req.params.id, req.body, req.user, req);
    res.json(voucher);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/vouchers/:id/actions", (req, res) => {
  const voucher = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(req.params.id);
  if (!voucher) return res.status(404).json({ error: "凭证不存在" });
  const { action, reason } = req.body || {};
  const before = getVoucher(voucher.id);
  const stamp = now();
  try {
    assertPeriodOpen(voucher.voucher_date);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  if (action === "approve") {
    try {
      validateVoucherLines(before.lines, { requireBalanced: true });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    db.prepare("UPDATE vouchers SET status = 'APPROVED', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?")
      .run(req.user.id, stamp, stamp, voucher.id);
  } else if (action === "unapprove") {
    db.prepare("UPDATE vouchers SET status = 'DRAFT', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?")
      .run(stamp, voucher.id);
  } else if (action === "void") {
    db.prepare("UPDATE vouchers SET status = 'VOID', void_reason = ?, updated_at = ? WHERE id = ?")
      .run(reason || "用户作废", stamp, voucher.id);
  } else {
    return res.status(400).json({ error: "未知凭证动作" });
  }
  const after = getVoucher(voucher.id);
  logAudit(req.user, action, "vouchers", voucher.id, before, after, req);
  res.json(after);
});

app.get("/api/voucher-templates", (req, res) => {
  const rows = db.prepare("SELECT * FROM voucher_templates ORDER BY source_type, code").all().map(parseJsonFields(["template_json"]));
  res.json(rows);
});

app.post("/api/voucher-templates", (req, res) => {
  const body = req.body || {};
  if (!body.code || !body.name) return res.status(400).json({ error: "模板编码和名称不能为空" });
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO voucher_templates (code, name, source_type, template_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(body.code, body.name, body.source_type || "MANUAL", JSON.stringify(body.template || { lines: [] }), stamp, stamp);
  const row = db.prepare("SELECT * FROM voucher_templates WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "voucher_templates", row.id, null, row, req);
  res.status(201).json(parseJsonFields(["template_json"])(row));
});

app.post("/api/voucher-templates/:id/generate", (req, res) => {
  try {
    const voucher = generateVoucherFromTemplate(req.params.id, req.body, req.user, req);
    res.status(201).json(voucher);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/bank-accounts", (req, res) => {
  res.json(db.prepare(`
    SELECT *
    FROM bank_accounts
    WHERE is_enabled = 1
    ORDER BY CASE WHEN display_order = 0 THEN id ELSE display_order END, id
  `).all());
});

app.post("/api/bank-accounts", (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim();
  const accountType = body.account_type || "BANK";
  if (!name) return res.status(400).json({ error: "资金账户名称不能为空" });
  if (!["BANK", "CASH", "ALIPAY", "WECHAT", "ECOMMERCE", "DEPOSIT"].includes(accountType)) return res.status(400).json({ error: "资金账户类型无效" });
  const duplicate = db.prepare("SELECT id FROM bank_accounts WHERE is_enabled = 1 AND lower(name) = lower(?)").get(name);
  if (duplicate) return res.status(400).json({ error: "资金账户已存在" });
  const stamp = now();
  const nextOrder = db.prepare("SELECT COALESCE(MAX(display_order), 0) + 1 AS value FROM bank_accounts").get().value;
  const result = db.prepare(`
    INSERT INTO bank_accounts
      (name, account_type, account_no, keywords, opening_balance, current_balance, currency, display_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    accountType,
    body.account_no || "",
    String(body.keywords || accountType).trim(),
    toNumber(body.opening_balance, 0),
    toNumber(body.current_balance, toNumber(body.opening_balance, 0)),
    body.currency || "CNY",
    nextOrder,
    stamp,
    stamp
  );
  const account = db.prepare("SELECT * FROM bank_accounts WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "bank_accounts", account.id, null, account, req);
  res.status(201).json(account);
});

app.put("/api/bank-accounts/reorder", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
  const accounts = db.prepare("SELECT id FROM bank_accounts WHERE is_enabled = 1").all();
  const existingIds = new Set(accounts.map((account) => account.id));
  if (ids.length !== existingIds.size || ids.some((id) => !existingIds.has(id))) {
    return res.status(400).json({ error: "账户排序数据不完整" });
  }
  const before = db.prepare("SELECT * FROM bank_accounts WHERE is_enabled = 1 ORDER BY display_order, id").all();
  const stamp = now();
  const update = db.prepare("UPDATE bank_accounts SET display_order = ?, updated_at = ? WHERE id = ?");
  db.transaction(() => {
    ids.forEach((id, index) => update.run(index + 1, stamp, id));
  })();
  const after = db.prepare("SELECT * FROM bank_accounts WHERE is_enabled = 1 ORDER BY display_order, id").all();
  logAudit(req.user, "reorder", "bank_accounts", "all", before, after, req);
  res.json(after);
});

app.put("/api/bank-accounts/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM bank_accounts WHERE id = ? AND is_enabled = 1").get(req.params.id);
  if (!before) return res.status(404).json({ error: "资金账户不存在" });
  const body = req.body || {};
  const name = String(body.name ?? before.name).trim();
  if (!name) return res.status(400).json({ error: "资金账户名称不能为空" });
  const duplicate = db.prepare("SELECT id FROM bank_accounts WHERE is_enabled = 1 AND lower(name) = lower(?) AND id <> ?").get(name, before.id);
  if (duplicate) return res.status(400).json({ error: "资金账户已存在" });
  const stamp = now();
  db.prepare(`
    UPDATE bank_accounts
    SET name = ?, keywords = ?, updated_at = ?
    WHERE id = ?
  `).run(
    name,
    String(body.keywords ?? before.keywords ?? "").trim(),
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM bank_accounts WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "bank_accounts", before.id, before, after, req);
  res.json(after);
});

app.get("/api/cash-categories", (req, res) => {
  res.json(db.prepare(`
    SELECT *
    FROM cash_categories
    WHERE is_enabled = 1
    ORDER BY CASE WHEN display_order = 0 THEN id ELSE display_order END, id
  `).all());
});

app.post("/api/cash-categories", (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim();
  if (!name) return res.status(400).json({ error: "大类名称不能为空" });
  if (!["INFLOW", "OUTFLOW", "BOTH"].includes(body.direction || "BOTH")) return res.status(400).json({ error: "大类收支方向无效" });
  const stamp = now();
  const nextOrder = db.prepare("SELECT COALESCE(MAX(display_order), 0) + 1 AS value FROM cash_categories").get().value;
  try {
    const result = db.prepare(`
      INSERT INTO cash_categories (name, direction, keywords, description, account_code, is_enabled, display_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      body.direction || "BOTH",
      body.keywords || "",
      body.description || "",
      body.account_code || null,
      body.is_enabled === undefined ? 1 : body.is_enabled ? 1 : 0,
      nextOrder,
      stamp,
      stamp
    );
    const category = db.prepare("SELECT * FROM cash_categories WHERE id = ?").get(result.lastInsertRowid);
    logAudit(req.user, "create", "cash_categories", category.id, null, category, req);
    res.status(201).json(category);
  } catch (error) {
    res.status(400).json({ error: error.message.includes("UNIQUE") ? "资金大类已存在" : error.message });
  }
});

app.put("/api/cash-categories/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM cash_categories WHERE id = ? AND is_enabled = 1").get(req.params.id);
  if (!before) return res.status(404).json({ error: "资金大类不存在" });
  const body = req.body || {};
  const name = String(body.name ?? before.name).trim();
  const direction = body.direction ?? before.direction;
  if (!name) return res.status(400).json({ error: "大类名称不能为空" });
  if (!["INFLOW", "OUTFLOW", "BOTH"].includes(direction)) return res.status(400).json({ error: "大类收支方向无效" });
  const duplicate = db.prepare("SELECT id FROM cash_categories WHERE is_enabled = 1 AND name = ? AND id <> ?").get(name, before.id);
  if (duplicate) return res.status(400).json({ error: "资金大类已存在" });
  const stamp = now();
  try {
    const after = db.transaction(() => {
      db.prepare(`
        UPDATE cash_categories
        SET name = ?, direction = ?, keywords = ?, description = ?, account_code = ?, updated_at = ?
        WHERE id = ?
      `).run(
        name,
        direction,
        body.keywords ?? before.keywords ?? "",
        body.description ?? before.description ?? "",
        body.account_code ?? before.account_code,
        stamp,
        before.id
      );
      if (name !== before.name) {
        db.prepare("UPDATE cash_entries SET category = ?, updated_at = ? WHERE category = ?").run(name, stamp, before.name);
      }
      return db.prepare("SELECT * FROM cash_categories WHERE id = ?").get(before.id);
    })();
    logAudit(req.user, "update", "cash_categories", before.id, before, after, req);
    res.json(after);
  } catch (error) {
    res.status(400).json({ error: error.message.includes("UNIQUE") ? "资金大类已存在" : error.message });
  }
});

app.delete("/api/cash-categories/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM cash_categories WHERE id = ? AND is_enabled = 1").get(req.params.id);
  if (!before) return res.status(404).json({ error: "资金大类不存在" });
  if (before.name === "待人工确认") return res.status(400).json({ error: "默认待确认大类不能删除" });
  const fallback = db.prepare("SELECT * FROM cash_categories WHERE name = '待人工确认' AND is_enabled = 1").get();
  if (!fallback) return res.status(400).json({ error: "缺少默认待确认大类" });
  const stamp = now();
  const after = db.transaction(() => {
    db.prepare("UPDATE cash_entries SET category = ?, updated_at = ? WHERE category = ?").run(fallback.name, stamp, before.name);
    db.prepare("DELETE FROM cash_categories WHERE id = ?").run(before.id);
    return { deleted: before.id, fallback_category: fallback.name };
  })();
  logAudit(req.user, "delete", "cash_categories", before.id, before, after, req);
  res.json(after);
});

app.get("/api/cash-entries", (req, res) => {
  const rows = db.prepare(`
    SELECT ce.*, ba.name AS account_name, ba.account_type
    FROM cash_entries ce
    JOIN bank_accounts ba ON ba.id = ce.bank_account_id
    ORDER BY ce.transaction_date DESC, ce.id DESC
  `).all();
  res.json(rows);
});

app.post("/api/cash-entries", (req, res) => {
  try {
    const entry = createCashEntry(req.body, req.user, req);
    res.status(201).json(entry);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/cash-entries/:id/voucher-suggestion", (req, res) => {
  const entry = db.prepare(`
    SELECT ce.*, ba.name AS account_name, ba.account_type
    FROM cash_entries ce
    JOIN bank_accounts ba ON ba.id = ce.bank_account_id
    WHERE ce.id = ?
  `).get(req.params.id);
  if (!entry) return res.status(404).json({ error: "资金流水不存在" });
  res.json(suggestVoucherFromCash(entry));
});

app.post("/api/reconciliations/bank", (req, res) => {
  const body = req.body || {};
  const account = db.prepare("SELECT * FROM bank_accounts WHERE id = ?").get(body.account_id);
  if (!account) return res.status(404).json({ error: "资金账户不存在" });
  const bookBalance = body.book_balance === undefined ? account.current_balance : toNumber(body.book_balance, account.current_balance);
  const bankBalance = toNumber(body.bank_balance, bookBalance);
  const outstandingReceipts = toNumber(body.outstanding_receipts, 0);
  const outstandingPayments = toNumber(body.outstanding_payments, 0);
  const adjustmentBalance = round(bookBalance + outstandingReceipts - outstandingPayments);
  const result = db.prepare(`
    INSERT INTO bank_reconciliations
      (account_id, statement_date, book_balance, bank_balance, matched_amount, outstanding_receipts, outstanding_payments, adjustment_balance, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    account.id,
    body.statement_date || todayDate(),
    bookBalance,
    bankBalance,
    toNumber(body.matched_amount, 0),
    outstandingReceipts,
    outstandingPayments,
    adjustmentBalance,
    Math.abs(bankBalance - adjustmentBalance) <= 0.01 ? "BALANCED" : "OPEN",
    now()
  );
  const reconciliation = db.prepare("SELECT * FROM bank_reconciliations WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "bank_reconciliations", reconciliation.id, null, reconciliation, req);
  res.status(201).json(reconciliation);
});

app.get("/api/reconciliations/:id/adjustment", (req, res) => {
  const row = db.prepare(`
    SELECT br.*, ba.name AS account_name
    FROM bank_reconciliations br
    JOIN bank_accounts ba ON ba.id = br.account_id
    WHERE br.id = ?
  `).get(req.params.id);
  if (!row) return res.status(404).json({ error: "对账单不存在" });
  res.json({
    ...row,
    difference: round(row.bank_balance - row.adjustment_balance),
    formula: "银行余额 - (账面余额 + 企业已收银行未收 - 企业已付银行未付)"
  });
});

app.get("/api/invoices", (req, res) => {
  const rows = db.prepare(`
    SELECT i.*, bp.name AS partner_name, bp.partner_type, v.number AS voucher_number
    FROM invoices i
    LEFT JOIN business_partners bp ON bp.id = i.partner_id
    LEFT JOIN vouchers v ON v.id = i.voucher_id
    ORDER BY i.issue_date DESC, i.id DESC
  `).all();
  res.json(rows);
});

app.post("/api/invoices", (req, res) => {
  const body = req.body || {};
  const duplicate = db.prepare("SELECT id FROM invoices WHERE invoice_no = ? AND status != '已作废'").get(body.invoice_no);
  if (duplicate) return res.status(409).json({ error: "发票号码已存在，疑似重复发票", duplicate_id: duplicate.id });
  const stamp = now();
  const amountExTax = toNumber(body.amount_ex_tax, 0);
  const taxRate = toNumber(body.tax_rate, 0);
  const taxAmount = body.tax_amount === undefined ? round(amountExTax * taxRate) : toNumber(body.tax_amount, 0);
  const totalAmount = body.total_amount === undefined ? round(amountExTax + taxAmount) : toNumber(body.total_amount, 0);
  const result = db.prepare(`
    INSERT INTO invoices
      (invoice_no, invoice_type, invoice_form, issue_date, partner_id, amount_ex_tax, tax_rate, tax_amount, total_amount, status, due_date, paid_amount, voucher_id, source_type, source_id, memo, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.invoice_no,
    body.invoice_type,
    body.invoice_form || "数电票",
    body.issue_date,
    nullableNumber(body.partner_id),
    amountExTax,
    taxRate,
    taxAmount,
    totalAmount,
    body.status || "待认证",
    body.due_date || null,
    toNumber(body.paid_amount, 0),
    nullableNumber(body.voucher_id),
    body.source_type || null,
    body.source_id || null,
    body.memo || "",
    stamp,
    stamp
  );
  const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "invoices", invoice.id, null, invoice, req);
  res.status(201).json(invoice);
});

app.post("/api/tax/snapshots", (req, res) => {
  const body = req.body || {};
  const period = body.period || db.prepare("SELECT current_period FROM accounting_sets LIMIT 1").get()?.current_period || todayDate().slice(0, 7);
  const snapshot = computeTaxSummary();
  const result = db.prepare(`
    INSERT INTO tax_snapshots (period, snapshot_json, created_by, created_at)
    VALUES (?, ?, ?, ?)
  `).run(period, JSON.stringify(snapshot), req.user.id, now());
  const row = db.prepare("SELECT * FROM tax_snapshots WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "tax_snapshots", row.id, null, row, req);
  res.status(201).json({ ...row, snapshot });
});

app.put("/api/invoices/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM invoices WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "发票不存在" });
  const body = req.body || {};
  const stamp = now();
  const amountExTax = toNumber(body.amount_ex_tax, before.amount_ex_tax);
  const taxRate = toNumber(body.tax_rate, before.tax_rate);
  const taxAmount = body.tax_amount === undefined ? round(amountExTax * taxRate) : toNumber(body.tax_amount, before.tax_amount);
  const totalAmount = body.total_amount === undefined ? round(amountExTax + taxAmount) : toNumber(body.total_amount, before.total_amount);
  db.prepare(`
    UPDATE invoices
    SET invoice_no = ?, invoice_type = ?, invoice_form = ?, issue_date = ?, partner_id = ?, amount_ex_tax = ?, tax_rate = ?,
        tax_amount = ?, total_amount = ?, status = ?, due_date = ?, paid_amount = ?, voucher_id = ?, source_type = ?, source_id = ?, memo = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.invoice_no ?? before.invoice_no,
    body.invoice_type ?? before.invoice_type,
    body.invoice_form ?? before.invoice_form,
    body.issue_date ?? before.issue_date,
    body.partner_id === undefined ? before.partner_id : nullableNumber(body.partner_id),
    amountExTax,
    taxRate,
    taxAmount,
    totalAmount,
    body.status ?? before.status,
    body.due_date ?? before.due_date,
    toNumber(body.paid_amount, before.paid_amount),
    body.voucher_id === undefined ? before.voucher_id : nullableNumber(body.voucher_id),
    body.source_type ?? before.source_type,
    body.source_id ?? before.source_id,
    body.memo ?? before.memo,
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM invoices WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "invoices", before.id, before, after, req);
  res.json(after);
});

app.get("/api/inventory/items", (req, res) => {
  res.json(db.prepare(`
    SELECT ii.*, ime.barcode, ime.batch_no, ime.serial_no, ime.secondary_unit, ime.conversion_rate, ime.attributes_json
    FROM inventory_items ii
    LEFT JOIN item_master_extensions ime ON ime.item_id = ii.id
    ORDER BY ii.item_type, ii.sku
  `).all().map((row) => ({
    ...parseJsonFields(["attributes_json"])(row),
    extension: {
      barcode: row.barcode,
      batch_no: row.batch_no,
      serial_no: row.serial_no,
      secondary_unit: row.secondary_unit,
      conversion_rate: row.conversion_rate || 1,
      attributes: parseMaybeJson(row.attributes_json) || {}
    }
  })));
});

app.get("/api/warehouses", (req, res) => {
  const rows = db.prepare("SELECT * FROM warehouses ORDER BY code").all();
  res.json(rows);
});

app.post("/api/warehouses", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO warehouses (code, name, location, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
  `).run(body.code, body.name, body.location || "", stamp, stamp);
  const warehouse = db.prepare("SELECT * FROM warehouses WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "warehouses", warehouse.id, null, warehouse, req);
  res.status(201).json(warehouse);
});

app.get("/api/inventory/warehouse-balances", (req, res) => {
  const params = [];
  const where = [];
  if (req.query.warehouse_id) {
    where.push("iwb.warehouse_id = ?");
    params.push(Number(req.query.warehouse_id));
  }
  const rows = db.prepare(`
    SELECT iwb.*, w.code AS warehouse_code, w.name AS warehouse_name, ii.sku, ii.name AS item_name
    FROM inventory_warehouse_balances iwb
    JOIN warehouses w ON w.id = iwb.warehouse_id
    JOIN inventory_items ii ON ii.id = iwb.item_id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY w.code, ii.sku, iwb.batch_no
  `).all(...params);
  res.json(rows);
});

app.post("/api/inventory/items/:id/alert-rule", (req, res) => {
  const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(req.params.id);
  if (!item) return res.status(404).json({ error: "存货不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    INSERT INTO stock_alert_rules (item_id, min_qty, max_qty, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(item_id)
    DO UPDATE SET min_qty = excluded.min_qty, max_qty = excluded.max_qty, updated_at = excluded.updated_at
  `).run(item.id, toNumber(body.min_qty, 0), body.max_qty === undefined ? null : toNumber(body.max_qty, 0), stamp, stamp);
  const rule = db.prepare("SELECT * FROM stock_alert_rules WHERE item_id = ?").get(item.id);
  logAudit(req.user, "upsert", "stock_alert_rules", rule.id, null, rule, req);
  res.json(rule);
});

app.get("/api/inventory/alerts", (req, res) => {
  const rows = computeStockAlerts();
  res.json(rows);
});

app.post("/api/inventory/items", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const qty = toNumber(body.on_hand_qty, 0);
  const avg = toNumber(body.avg_cost, 0);
  const result = db.prepare(`
    INSERT INTO inventory_items
      (sku, name, item_type, unit, valuation_method, on_hand_qty, avg_cost, total_value, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(body.sku, body.name, body.item_type, body.unit, body.valuation_method || "MOVING_AVERAGE", qty, avg, round(qty * avg), stamp, stamp);
  const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(result.lastInsertRowid);
  upsertItemExtension(item.id, body);
  const fullItem = getInventoryItem(item.id);
  logAudit(req.user, "create", "inventory_items", item.id, null, fullItem, req);
  res.status(201).json(fullItem);
});

app.get("/api/inventory/movements", (req, res) => {
  const rows = db.prepare(`
    SELECT im.*, ii.sku, ii.name AS item_name
    FROM inventory_movements im
    JOIN inventory_items ii ON ii.id = im.item_id
    ORDER BY im.movement_date DESC, im.id DESC
  `).all();
  res.json(rows);
});

app.post("/api/inventory/movements", (req, res) => {
  try {
    const movement = createInventoryMovement(req.body, req.user, req);
    res.status(201).json(movement);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/business-flows/purchase", (req, res) => {
  try {
    const flow = createPurchaseFlow(req.body, req.user, req);
    res.status(201).json(flow);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/purchase-documents/:id/expense-allocation", (req, res) => {
  try {
    const allocation = allocatePurchaseExpense(req.params.id, req.body, req.user, req);
    res.status(201).json(allocation);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/document-invoice-matches", (req, res) => {
  try {
    const match = matchDocumentInvoice(req.body, req.user, req);
    res.status(201).json(match);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/business-flows/sales", (req, res) => {
  try {
    const flow = createSalesFlow(req.body, req.user, req);
    res.status(201).json(flow);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/manufacturing/boms", (req, res) => {
  try {
    const bom = createBom(req.body, req.user, req);
    res.status(201).json(bom);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/manufacturing/work-orders", (req, res) => {
  try {
    const workOrder = createWorkOrder(req.body, req.user, req);
    res.status(201).json(workOrder);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/manufacturing/work-orders/:id/material-requirements", (req, res) => {
  try {
    res.json(computeMaterialRequirements(req.params.id));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/manufacturing/work-orders/:id/complete", (req, res) => {
  try {
    const result = completeWorkOrder(req.params.id, req.body, req.user, req);
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/costing/production-runs", (req, res) => {
  try {
    const cost = createProductionCostCalculation(req.body, req.user, req);
    res.status(201).json(cost);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/outsourcing/orders", (req, res) => {
  try {
    const order = createOutsourcingOrder(req.body, req.user, req);
    res.status(201).json(order);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/fixed-assets", (req, res) => {
  res.json(db.prepare("SELECT * FROM fixed_assets ORDER BY purchase_date DESC, id DESC").all().map((asset) => ({
    ...asset,
    monthly_depreciation: round((asset.original_value * (1 - asset.residual_rate)) / asset.useful_months)
  })));
});

app.post("/api/fixed-assets/depreciation-vouchers", (req, res) => {
  try {
    const result = createDepreciationVoucher(req.body, req.user, req);
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/fixed-assets", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO fixed_assets
      (asset_code, name, category, purchase_date, original_value, residual_rate, useful_months, depreciation_method, accumulated_depreciation, status, voucher_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.asset_code,
    body.name,
    body.category,
    body.purchase_date,
    toNumber(body.original_value, 0),
    toNumber(body.residual_rate, 0.05),
    toNumber(body.useful_months, 60),
    body.depreciation_method || "STRAIGHT_LINE",
    toNumber(body.accumulated_depreciation, 0),
    body.status || "IN_USE",
    nullableNumber(body.voucher_id),
    stamp,
    stamp
  );
  const asset = db.prepare("SELECT * FROM fixed_assets WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "fixed_assets", asset.id, null, asset, req);
  res.status(201).json(asset);
});

app.put("/api/fixed-assets/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM fixed_assets WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "固定资产不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    UPDATE fixed_assets
    SET asset_code = ?, name = ?, category = ?, purchase_date = ?, original_value = ?, residual_rate = ?,
        useful_months = ?, depreciation_method = ?, accumulated_depreciation = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.asset_code ?? before.asset_code,
    body.name ?? before.name,
    body.category ?? before.category,
    body.purchase_date ?? before.purchase_date,
    toNumber(body.original_value, before.original_value),
    toNumber(body.residual_rate, before.residual_rate),
    toNumber(body.useful_months, before.useful_months),
    body.depreciation_method ?? before.depreciation_method,
    toNumber(body.accumulated_depreciation, before.accumulated_depreciation),
    body.status ?? before.status,
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM fixed_assets WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "fixed_assets", before.id, before, after, req);
  res.json(after);
});

app.get("/api/payroll", (req, res) => {
  const runs = db.prepare("SELECT * FROM payroll_runs ORDER BY period DESC").all();
  const employees = db.prepare("SELECT * FROM employees ORDER BY employee_no").all();
  const lines = db.prepare(`
    SELECT pl.*, e.name AS employee_name, e.department
    FROM payroll_lines pl
    JOIN employees e ON e.id = pl.employee_id
    ORDER BY pl.id
  `).all();
  res.json({ runs, employees, lines });
});

app.post("/api/payroll/:runId/accrual-voucher", (req, res) => {
  try {
    const result = createPayrollAccrualVoucher(req.params.runId, req.user, req);
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/employees", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO employees (employee_no, name, department, position, id_no, phone, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(body.employee_no, body.name, body.department, body.position || "", body.id_no || "", body.phone || "", stamp, stamp);
  const employee = db.prepare("SELECT * FROM employees WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "employees", employee.id, null, employee, req);
  res.status(201).json(employee);
});

app.get("/api/tax", (req, res) => {
  res.json(computeTaxSummary());
});

app.get("/api/reports/period-options", (req, res) => {
  res.json(reportPeriodOptions());
});

app.get("/api/reports/trial-balance", (req, res) => {
  respondReport(req, res, computeTrialBalance);
});

app.get("/api/reports/general-ledger", (req, res) => {
  const accountId = req.query.account_id ? Number(req.query.account_id) : null;
  const params = [];
  let where = "WHERE v.status = 'APPROVED'";
  if (accountId) {
    where += " AND vl.account_id = ?";
    params.push(accountId);
  }
  const rows = db.prepare(`
    SELECT v.voucher_date, v.period, v.number, v.summary AS voucher_summary, vl.summary, vl.debit, vl.credit,
           a.code AS account_code, a.name AS account_name, vl.dimensions_json
    FROM voucher_lines vl
    JOIN vouchers v ON v.id = vl.voucher_id
    JOIN accounts a ON a.id = vl.account_id
    ${where}
    ORDER BY v.voucher_date, v.number, vl.line_no
  `).all(...params).map(parseJsonFields(["dimensions_json"]));
  res.json(rows);
});

app.get("/api/reports/balance-sheet", (req, res) => {
  respondReport(req, res, computeBalanceSheet);
});

app.get("/api/reports/income-statement", (req, res) => {
  respondReport(req, res, computeIncomeStatement);
});

app.get("/api/reports/cashflow", (req, res) => {
  respondReport(req, res, computeCashflowReport);
});

app.get("/api/reports/inventory", (req, res) => {
  respondReport(req, res, computeInventoryReport);
});

app.get("/api/reports/aging", (req, res) => {
  respondReport(req, res, (range) => computeAging(range?.endDate));
});

app.post("/api/ar-ap/settlements", (req, res) => {
  try {
    const settlement = createSettlement(req.body, req.user, req);
    res.status(201).json(settlement);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/ar-ap/statements/:partnerId", (req, res) => {
  const partner = db.prepare("SELECT * FROM business_partners WHERE id = ?").get(req.params.partnerId);
  if (!partner) return res.status(404).json({ error: "往来单位不存在" });
  const rows = db.prepare(`
    SELECT i.id AS invoice_id, i.invoice_no, i.invoice_type, i.issue_date, i.total_amount, i.paid_amount,
           COALESCE(SUM(s.amount), 0) AS settled_amount
    FROM invoices i
    LEFT JOIN settlements s ON s.invoice_id = i.id
    WHERE i.partner_id = ?
    GROUP BY i.id
    ORDER BY i.issue_date, i.id
  `).all(partner.id).map((row) => ({
    ...row,
    open_amount: round(row.total_amount - row.paid_amount)
  }));
  res.json({
    partner,
    rows,
    balance: round(rows.reduce((sum, row) => {
      const direction = row.invoice_type === "INPUT" ? -1 : 1;
      return sum + direction * row.open_amount;
    }, 0))
  });
});

app.get("/api/risk-checks", (req, res) => {
  res.json(computeRiskChecks());
});

app.post("/api/ecommerce/imports/preview", (req, res) => {
  const body = req.body || {};
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const mapped = rows.map((row, index) => {
    const typeText = String(row.type || row.类型 || row.summary || row.摘要 || "");
    const amount = Math.abs(toNumber(row.amount ?? row.金额, 0));
    const category = /退款|售后/.test(typeText)
      ? "REFUND"
      : /佣金|服务费|技术服务|广告|运费|平台费/.test(typeText)
        ? "FEE"
        : /保证金|押金/.test(typeText)
          ? "DEPOSIT"
          : "ORDER";
    return { rowNo: index + 1, platform: body.platform || "UNKNOWN", category, amount, raw: row };
  });
  const summary = mapped.reduce((acc, row) => {
    if (row.category === "ORDER") acc.orderAmount += row.amount;
    if (row.category === "REFUND") acc.refundAmount += row.amount;
    if (row.category === "FEE") acc.feeAmount += row.amount;
    if (row.category === "DEPOSIT") acc.depositAmount += row.amount;
    return acc;
  }, { orderAmount: 0, refundAmount: 0, feeAmount: 0, depositAmount: 0 });
  Object.keys(summary).forEach((key) => { summary[key] = round(summary[key]); });
  res.json({ platform: body.platform || "UNKNOWN", totalRows: rows.length, rows: mapped, summary });
});

app.post("/api/ecommerce/reconciliations", (req, res) => {
  const body = req.body || {};
  const orderAmount = toNumber(body.order_amount, 0);
  const refundAmount = toNumber(body.refund_amount, 0);
  const feeAmount = toNumber(body.fee_amount, 0);
  const cashReceived = toNumber(body.cash_received, 0);
  const invoiceAmount = toNumber(body.invoice_amount, 0);
  const expectedCash = round(orderAmount - refundAmount - feeAmount);
  const difference = round(expectedCash - cashReceived);
  const detail = { expectedCash, invoiceDifference: round(orderAmount - invoiceAmount), formula: "订单金额 - 退款 - 平台费用 - 实收资金" };
  const result = db.prepare(`
    INSERT INTO platform_reconciliations
      (platform, period, order_amount, refund_amount, fee_amount, cash_received, invoice_amount, difference, detail_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.platform || "UNKNOWN",
    body.period || todayDate().slice(0, 7),
    orderAmount,
    refundAmount,
    feeAmount,
    cashReceived,
    invoiceAmount,
    difference,
    JSON.stringify(detail),
    Math.abs(difference) <= 0.01 ? "BALANCED" : "DIFFERENCE",
    now()
  );
  const row = db.prepare("SELECT * FROM platform_reconciliations WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "platform_reconciliations", row.id, null, row, req);
  res.status(201).json({ ...row, detail });
});

app.post("/api/imports/preview", (req, res) => {
  try {
    const { csvText, kind = "BANK_CSV" } = req.body || {};
    const rows = parseCsv(csvText);
    const mapped = rows.map((row, index) => mapImportRow(row, index + 1, kind));
    res.json({
      kind,
      totalRows: mapped.length,
      validRows: mapped.filter((row) => row.status === "VALID").length,
      errorRows: mapped.filter((row) => row.status === "ERROR").length,
      rows: mapped
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/imports/commit", (req, res) => {
  try {
    const batch = commitImport(req.body, req.user, req);
    res.status(201).json(batch);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/imports", (req, res) => {
  const batches = db.prepare("SELECT * FROM import_batches ORDER BY created_at DESC, id DESC").all();
  res.json(batches);
});

app.get("/api/audit-logs", (req, res) => {
  const rows = db.prepare(`
    SELECT al.*, u.display_name AS user_name
    FROM audit_logs al
    LEFT JOIN users u ON u.id = al.user_id
    ORDER BY al.created_at DESC, al.id DESC
    LIMIT 300
  `).all().map(parseJsonFields(["before_json", "after_json"]));
  res.json(rows);
});

app.get("/api/users", (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.is_active, u.created_at, u.updated_at, r.code AS role_code, r.name AS role_name
    FROM users u
    JOIN roles r ON r.id = u.role_id
    ORDER BY u.id
  `).all();
  res.json(users);
});

app.get("/api/approval-requests", (req, res) => {
  const rows = db.prepare(`
    SELECT ar.*, u.display_name AS requested_by_name, d.display_name AS decided_by_name
    FROM approval_requests ar
    LEFT JOIN users u ON u.id = ar.requested_by
    LEFT JOIN users d ON d.id = ar.decided_by
    ORDER BY ar.created_at DESC, ar.id DESC
  `).all();
  res.json(rows);
});

app.post("/api/approval-requests", (req, res) => {
  const body = req.body || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO approval_requests
      (request_type, entity_type, entity_id, reason, status, requested_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?)
  `).run(body.request_type, body.entity_type, String(body.entity_id ?? ""), body.reason || "", req.user.id, stamp, stamp);
  const approval = db.prepare("SELECT * FROM approval_requests WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "approval_requests", approval.id, null, approval, req);
  res.status(201).json(approval);
});

app.post("/api/approval-requests/:id/actions", (req, res) => {
  const before = db.prepare("SELECT * FROM approval_requests WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "审批不存在" });
  const action = req.body?.action;
  if (!["approve", "reject"].includes(action)) return res.status(400).json({ error: "审批动作无效" });
  const status = action === "approve" ? "APPROVED" : "REJECTED";
  db.prepare("UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?")
    .run(status, req.user.id, now(), now(), before.id);
  const after = db.prepare("SELECT * FROM approval_requests WHERE id = ?").get(before.id);
  logAudit(req.user, action, "approval_requests", before.id, before, after, req);
  res.json(after);
});

app.get("/api/system/migrations", (req, res) => {
  const rows = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  res.json(rows);
});

app.get("/api/system/offline-readiness", (req, res) => {
  const backups = db.prepare("SELECT COUNT(*) AS count FROM data_backups").get().count;
  const migrations = db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count;
  const checks = [
    { key: "databaseFile", ok: fs.existsSync(dbPath), detail: dbPath },
    { key: "backupDirectory", ok: fs.existsSync(backupDir), detail: backupDir },
    { key: "migrations", ok: migrations >= 3, detail: `${migrations} applied` },
    { key: "seedCompany", ok: Boolean(db.prepare("SELECT id FROM companies LIMIT 1").get()), detail: "杭州诺漫迪户外科技有限公司" },
    { key: "backupHistory", ok: backups >= 0, detail: `${backups} backups recorded` }
  ];
  res.json({
    ok: checks.every((check) => check.ok),
    dbPath,
    backupDir,
    checks,
    features: ["SQLite 本地账套", "CSV 导入导出", "审计日志", "备份恢复", "迁移记录"]
  });
});

app.get("/api/project/tasks", (req, res) => {
  const where = [];
  const params = [];
  if (req.query.status) {
    where.push("status = ?");
    params.push(req.query.status);
  }
  if (req.query.phase) {
    where.push("phase = ?");
    params.push(req.query.phase);
  }
  const sql = `
    SELECT *
    FROM project_tasks
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY phase, sort_order, id
  `;
  res.json(db.prepare(sql).all(...params));
});

app.post("/api/project/tasks", (req, res) => {
  const body = req.body || {};
  if (!body.title || !String(body.title).trim()) return res.status(400).json({ error: "任务标题不能为空" });
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO project_tasks
      (phase, module, title, description, priority, status, acceptance_criteria, test_case, owner_role, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.phase || "P0",
    body.module || "未归类",
    String(body.title).trim(),
    body.description || "",
    body.priority || "MEDIUM",
    body.status || "TODO",
    body.acceptance_criteria || "",
    body.test_case || "",
    body.owner_role || "ENGINEERING",
    toNumber(body.sort_order, 999),
    stamp,
    stamp
  );
  const task = db.prepare("SELECT * FROM project_tasks WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "project_tasks", task.id, null, task, req);
  res.status(201).json(task);
});

app.patch("/api/project/tasks/:id", (req, res) => {
  const before = db.prepare("SELECT * FROM project_tasks WHERE id = ?").get(req.params.id);
  if (!before) return res.status(404).json({ error: "任务不存在" });
  const body = req.body || {};
  const stamp = now();
  db.prepare(`
    UPDATE project_tasks
    SET phase = ?, module = ?, title = ?, description = ?, priority = ?, status = ?,
        acceptance_criteria = ?, test_case = ?, owner_role = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(
    body.phase ?? before.phase,
    body.module ?? before.module,
    body.title ?? before.title,
    body.description ?? before.description,
    body.priority ?? before.priority,
    body.status ?? before.status,
    body.acceptance_criteria ?? before.acceptance_criteria,
    body.test_case ?? before.test_case,
    body.owner_role ?? before.owner_role,
    body.sort_order === undefined ? before.sort_order : toNumber(body.sort_order, before.sort_order),
    stamp,
    before.id
  );
  const after = db.prepare("SELECT * FROM project_tasks WHERE id = ?").get(before.id);
  logAudit(req.user, "update", "project_tasks", before.id, before, after, req);
  res.json(after);
});

app.get("/api/project/stats", (req, res) => {
  res.json(projectTaskStats());
});

app.post("/api/backups", (req, res) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `nomandi-finance-${stamp}.db`;
  const target = path.join(backupDir, fileName);
  db.pragma("wal_checkpoint(TRUNCATE)");
  fs.copyFileSync(dbPath, target);
  const stat = fs.statSync(target);
  const result = db.prepare(`
    INSERT INTO data_backups (file_name, file_path, size_bytes, created_by, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(fileName, target, stat.size, req.user.id, now());
  const backup = db.prepare("SELECT * FROM data_backups WHERE id = ?").get(result.lastInsertRowid);
  logAudit(req.user, "create", "data_backups", backup.id, null, { file_name: fileName, size_bytes: stat.size }, req);
  res.status(201).json(backup);
});

app.get("/api/backups", (req, res) => {
  const rows = db.prepare("SELECT * FROM data_backups ORDER BY created_at DESC, id DESC").all();
  res.json(rows);
});

app.get("/api/backups/:id/verify", (req, res) => {
  const backup = db.prepare("SELECT * FROM data_backups WHERE id = ?").get(req.params.id);
  if (!backup) return res.status(404).json({ error: "备份不存在" });
  const exists = fs.existsSync(backup.file_path);
  const sha256 = exists ? crypto.createHash("sha256").update(fs.readFileSync(backup.file_path)).digest("hex") : "";
  res.json({
    id: backup.id,
    file_name: backup.file_name,
    exists,
    size_bytes: exists ? fs.statSync(backup.file_path).size : 0,
    sha256,
    verified_at: now()
  });
});

app.post("/api/backups/restore", (req, res) => {
  const { file_name } = req.body || {};
  if (!file_name || file_name.includes("/") || file_name.includes("..")) return res.status(400).json({ error: "备份文件名非法" });
  const source = path.join(backupDir, file_name);
  if (!fs.existsSync(source)) return res.status(404).json({ error: "备份文件不存在" });
  db.pragma("wal_checkpoint(TRUNCATE)");
  fs.copyFileSync(source, dbPath);
  logAudit(req.user, "restore", "data_backups", file_name, null, { restored: file_name }, req);
  res.json({ ok: true, message: "已复制备份文件，请重启服务使恢复完全生效。" });
});

app.get("/api/export/:entity", (req, res) => {
  const entity = req.params.entity;
  const allowed = {
    accounts: "SELECT * FROM accounts ORDER BY code",
    vouchers: "SELECT * FROM vouchers ORDER BY voucher_date, number",
    cash: `SELECT ce.*, ba.name AS account_name FROM cash_entries ce JOIN bank_accounts ba ON ba.id = ce.bank_account_id ORDER BY ce.transaction_date, ce.id`,
    invoices: `SELECT i.*, bp.name AS partner_name FROM invoices i LEFT JOIN business_partners bp ON bp.id = i.partner_id ORDER BY i.issue_date, i.id`,
    partners: "SELECT * FROM business_partners ORDER BY partner_type, code",
    inventory: "SELECT * FROM inventory_items ORDER BY item_type, sku",
    assets: "SELECT * FROM fixed_assets ORDER BY asset_code"
  };
  if (!allowed[entity]) return res.status(404).json({ error: "不支持的导出对象" });
  const rows = db.prepare(allowed[entity]).all();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${entity}.csv"`);
  res.send(`\uFEFF${toCsv(rows)}`);
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^\/(?!api).*/, (req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(port, () => {
  console.log(`Nomandi finance app listening on http://localhost:${port}`);
});

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "未登录" });
  try {
    const payload = jwt.verify(token, jwtSecret);
    const user = db.prepare(`
      SELECT u.*, r.code AS role_code, r.name AS role_name
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = ? AND u.is_active = 1
    `).get(payload.sub);
    if (!user) return res.status(401).json({ error: "用户不可用" });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: "登录已过期" });
  }
}

function enforceWritePermissions(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.user?.role_code === "OWNER_READONLY") {
    return res.status(403).json({ error: "老板只读角色不能修改数据" });
  }
  return next();
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role_code: user.role_code,
    role_name: user.role_name
  };
}

function createVoucher(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const date = body.voucher_date || new Date().toISOString().slice(0, 10);
    const period = date.slice(0, 7);
    const lines = normalizeVoucherLines(body.lines);
    const status = body.status || "DRAFT";
    validateVoucherLines(lines, { requireBalanced: status === "APPROVED" });
    const stamp = now();
    const number = body.number || nextVoucherNumber(period);
    const result = db.prepare(`
      INSERT INTO vouchers
        (number, period, voucher_date, summary, status, source_type, source_id, attachment_count, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      number,
      period,
      date,
      body.summary || "未命名凭证",
      status,
      body.source_type || "MANUAL",
      body.source_id || null,
      toNumber(body.attachment_count, 0),
      user.id,
      stamp,
      stamp
    );
    writeVoucherLines(result.lastInsertRowid, lines);
    const voucher = getVoucher(result.lastInsertRowid);
    logAudit(user, "create", "vouchers", result.lastInsertRowid, null, voucher, req);
    return voucher;
  })();
}

function updateVoucher(id, payload, user, req) {
  return db.transaction(() => {
    const before = getVoucher(id);
    const body = payload || {};
    const date = body.voucher_date || before.voucher_date;
    const period = date.slice(0, 7);
    const lines = normalizeVoucherLines(body.lines || before.lines);
    validateVoucherLines(lines, { requireBalanced: (body.status ?? before.status) === "APPROVED" });
    const stamp = now();
    db.prepare(`
      UPDATE vouchers
      SET period = ?, voucher_date = ?, summary = ?, source_type = ?, source_id = ?, attachment_count = ?, updated_at = ?
      WHERE id = ?
    `).run(
      period,
      date,
      body.summary ?? before.summary,
      body.source_type ?? before.source_type,
      body.source_id ?? before.source_id,
      toNumber(body.attachment_count, before.attachment_count),
      stamp,
      id
    );
    db.prepare("DELETE FROM voucher_lines WHERE voucher_id = ?").run(id);
    writeVoucherLines(id, lines);
    const after = getVoucher(id);
    logAudit(user, "update", "vouchers", id, before, after, req);
    return after;
  })();
}

function normalizeVoucherLines(lines) {
  if (!Array.isArray(lines) || lines.length < 1) throw new Error("凭证至少需要一条录入");
  return lines.map((line) => ({
    account_id: Number(line.account_id),
    summary: line.summary || "",
    debit: round(toNumber(line.debit, 0)),
    credit: round(toNumber(line.credit, 0)),
    dimensions_json: line.dimensions_json || line.dimensions || {}
  }));
}

function validateVoucherLines(lines, options = {}) {
  const { requireBalanced = false } = options;
  const accounts = db.prepare("SELECT id, code, name, is_enabled FROM accounts").all();
  const accountMap = new Map(accounts.map((account) => [account.id, account]));
  let debit = 0;
  let credit = 0;
  lines.forEach((line, index) => {
    const account = accountMap.get(line.account_id);
    if (!account) throw new Error(`第 ${index + 1} 行科目不存在`);
    if (!account.is_enabled) throw new Error(`第 ${index + 1} 行科目已禁用`);
    if (line.debit < 0 || line.credit < 0) throw new Error("借贷金额不能为负数");
    if (line.debit > 0 && line.credit > 0) throw new Error(`第 ${index + 1} 行不能同时有借方和贷方金额`);
    if (line.debit <= 0 && line.credit <= 0) throw new Error(`第 ${index + 1} 行请填写借方或贷方金额`);
    debit += line.debit;
    credit += line.credit;
  });
  if (!requireBalanced) return;
  debit = round(debit);
  credit = round(credit);
  if (lines.length < 2) throw new Error("审核通过至少需要两条录入");
  if (debit <= 0 || credit <= 0) throw new Error("借贷金额不能为空");
  if (Math.abs(debit - credit) > 0.005) throw new Error(`借贷不平，差额 ${round(debit - credit)}`);
}

function writeVoucherLines(voucherId, lines) {
  const stmt = db.prepare(`
    INSERT INTO voucher_lines (voucher_id, line_no, account_id, summary, debit, credit, dimensions_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  lines.forEach((line, index) => {
    stmt.run(voucherId, index + 1, line.account_id, line.summary, line.debit, line.credit, JSON.stringify(line.dimensions_json || {}));
  });
}

function nextVoucherNumber(period) {
  const prefix = `记-${period.replace("-", "")}-`;
  const row = db.prepare("SELECT number FROM vouchers WHERE number LIKE ? ORDER BY number DESC LIMIT 1").get(`${prefix}%`);
  const next = row ? Number(row.number.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(next).padStart(3, "0")}`;
}

function getVoucher(id) {
  const voucher = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(id);
  if (!voucher) return null;
  const lines = db.prepare(`
    SELECT vl.*, a.code AS account_code, a.name AS account_name, a.type AS account_type
    FROM voucher_lines vl
    JOIN accounts a ON a.id = vl.account_id
    WHERE vl.voucher_id = ?
    ORDER BY vl.line_no
  `).all(id).map(parseJsonFields(["dimensions_json"]));
  return {
    ...voucher,
    lines,
    totals: voucherTotals(id)
  };
}

function voucherTotals(id) {
  const row = db.prepare("SELECT COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit FROM voucher_lines WHERE voucher_id = ?").get(id);
  return { debit: round(row.debit), credit: round(row.credit), difference: round(row.debit - row.credit) };
}

function createCashEntry(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const account = db.prepare("SELECT * FROM bank_accounts WHERE id = ?").get(body.bank_account_id);
    if (!account) throw new Error("资金账户不存在");
    const amount = toNumber(body.amount, 0);
    if (amount <= 0) throw new Error("金额必须大于 0");
    const direction = body.direction;
    if (!["INFLOW", "OUTFLOW"].includes(direction)) throw new Error("收支方向无效");
    const categoryName = body.category || classifyFromCategories(body.memo || body.counterparty || "");
    const category = db.prepare("SELECT * FROM cash_categories WHERE name = ? AND is_enabled = 1").get(categoryName);
    if (body.category && !category) throw new Error("资金大类不存在");
    if (category && category.direction !== "BOTH" && category.direction !== direction) {
      throw new Error("资金大类与收支方向不匹配");
    }
    const balanceAfter = body.balance_after === undefined
      ? round(account.current_balance + (direction === "INFLOW" ? amount : -amount))
      : toNumber(body.balance_after, 0);
    const stamp = now();
    const rawHash = hash([body.transaction_date, direction, amount, body.counterparty, body.memo].join("|"));
    const result = db.prepare(`
      INSERT INTO cash_entries
        (bank_account_id, transaction_date, direction, category, counterparty, amount, fee_amount, balance_after, memo, source_type, source_id, voucher_id, raw_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      account.id,
      body.transaction_date,
      direction,
      categoryName,
      body.counterparty || "",
      amount,
      toNumber(body.fee_amount, 0),
      balanceAfter,
      body.memo || "",
      body.source_type || "MANUAL",
      body.source_id || null,
      nullableNumber(body.voucher_id),
      rawHash,
      stamp,
      stamp
    );
    db.prepare("UPDATE bank_accounts SET current_balance = ?, updated_at = ? WHERE id = ?").run(balanceAfter, stamp, account.id);
    const entry = db.prepare("SELECT * FROM cash_entries WHERE id = ?").get(result.lastInsertRowid);
    logAudit(user, "create", "cash_entries", entry.id, null, entry, req);
    return entry;
  })();
}

function suggestVoucherFromCash(entry) {
  const accounts = Object.fromEntries(db.prepare("SELECT id, code, name FROM accounts").all().map((account) => [account.code, account]));
  const cashAccountCode = entry.account_type === "CASH" ? "1001" : entry.account_type === "BANK" ? "1002" : "1012";
  const category = entry.category || classifyFromCategories(entry.memo);
  const amount = entry.amount;
  const debitCash = { account_id: accounts[cashAccountCode].id, account_code: cashAccountCode, summary: entry.memo, debit: amount, credit: 0 };
  const creditCash = { account_id: accounts[cashAccountCode].id, account_code: cashAccountCode, summary: entry.memo, debit: 0, credit: amount };
  const byCategory = {
    货款收入: [debitCash, { account_id: accounts["1122"].id, account_code: "1122", summary: "核销应收账款", debit: 0, credit: amount }],
    采购货款: [{ account_id: accounts["2202"].id, account_code: "2202", summary: "支付供应商货款", debit: amount, credit: 0 }, creditCash],
    平台费用: [{ account_id: accounts["5601"].id, account_code: "5601", summary: "平台费用", debit: amount, credit: 0 }, creditCash],
    平台保证金: [{ account_id: accounts["1221"].id, account_code: "1221", summary: "平台保证金", debit: amount, credit: 0 }, creditCash],
    保证金: [{ account_id: accounts["1221"].id, account_code: "1221", summary: "保证金", debit: amount, credit: 0 }, creditCash],
    工资: [{ account_id: accounts["2211"].id, account_code: "2211", summary: "支付工资", debit: amount, credit: 0 }, creditCash],
    工资社保: [{ account_id: accounts["2211"].id, account_code: "2211", summary: "支付工资社保", debit: amount, credit: 0 }, creditCash],
    社保公积金: [{ account_id: accounts["2241"].id, account_code: "2241", summary: "缴纳社保公积金", debit: amount, credit: 0 }, creditCash],
    员工报销: [{ account_id: accounts["5602"].id, account_code: "5602", summary: "员工报销", debit: amount, credit: 0 }, creditCash],
    税费: [{ account_id: accounts["2221"].id, account_code: "2221", summary: "缴纳税费", debit: amount, credit: 0 }, creditCash],
    股东借款: [debitCash, { account_id: accounts["2241"].id, account_code: "2241", summary: "股东借款", debit: 0, credit: amount }],
    运费: [{ account_id: accounts["5601"].id, account_code: "5601", summary: "运费", debit: amount, credit: 0 }, creditCash],
    退款: [{ account_id: accounts["6001"].id, account_code: "6001", summary: "销售退款", debit: amount, credit: 0 }, creditCash],
    内部转账: entry.direction === "INFLOW"
      ? [debitCash, { account_id: accounts["1012"].id, account_code: "1012", summary: "内部转账转出", debit: 0, credit: amount }]
      : [{ account_id: accounts["1002"].id, account_code: "1002", summary: "内部转账转入", debit: amount, credit: 0 }, creditCash]
  };
  return {
    summary: entry.memo || category,
    voucher_date: entry.transaction_date,
    source_type: "CASH_ENTRY",
    source_id: String(entry.id),
    category,
    lines: byCategory[category] || [entry.direction === "INFLOW" ? debitCash : { account_id: accounts["5602"].id, account_code: "5602", summary: "待分类支出", debit: amount, credit: 0 }, entry.direction === "INFLOW" ? { account_id: accounts["6301"].id, account_code: "6301", summary: "待分类收入", debit: 0, credit: amount } : creditCash]
  };
}

function createInventoryMovement(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    assertPeriodOpen(body.movement_date);
    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(body.item_id);
    if (!item) throw new Error("存货不存在");
    const warehouseId = nullableNumber(body.warehouse_id);
    const warehouse = warehouseId ? db.prepare("SELECT * FROM warehouses WHERE id = ? AND is_enabled = 1").get(warehouseId) : null;
    if (warehouseId && !warehouse) throw new Error("仓库不存在或已禁用");
    const quantity = toNumber(body.quantity, 0);
    if (quantity === 0) throw new Error("数量不能为 0");
    const unitCost = body.unit_cost === undefined ? item.avg_cost : toNumber(body.unit_cost, item.avg_cost);
    const amount = body.amount === undefined ? round(quantity * unitCost) : toNumber(body.amount, round(quantity * unitCost));
    const newQty = round(item.on_hand_qty + quantity);
    const newValue = round(item.total_value + amount);
    const newAvg = newQty > 0 ? round(newValue / newQty) : item.avg_cost;
    const stamp = now();
    const result = db.prepare(`
      INSERT INTO inventory_movements
        (item_id, warehouse_id, batch_no, movement_date, movement_type, quantity, unit_cost, amount, source_type, source_id, voucher_id, memo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id,
      warehouseId,
      body.batch_no || "",
      body.movement_date,
      body.movement_type,
      quantity,
      unitCost,
      amount,
      body.source_type || "MANUAL",
      body.source_id || null,
      nullableNumber(body.voucher_id),
      body.memo || "",
      stamp
    );
    if (warehouseId) updateWarehouseBalance(warehouseId, item.id, body.batch_no || "", quantity, amount, stamp);
    db.prepare("UPDATE inventory_items SET on_hand_qty = ?, avg_cost = ?, total_value = ?, updated_at = ? WHERE id = ?")
      .run(newQty, newAvg, newValue, stamp, item.id);
    const movement = db.prepare("SELECT * FROM inventory_movements WHERE id = ?").get(result.lastInsertRowid);
    logAudit(user, "create", "inventory_movements", movement.id, item, { movement, item: db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(item.id) }, req);
    return movement;
  })();
}

function updateWarehouseBalance(warehouseId, itemId, batchNo, quantity, amount, stamp) {
  const existing = db.prepare(`
    SELECT * FROM inventory_warehouse_balances
    WHERE warehouse_id = ? AND item_id = ? AND batch_no = ?
  `).get(warehouseId, itemId, batchNo);
  if (existing) {
    db.prepare(`
      UPDATE inventory_warehouse_balances
      SET quantity = ?, amount = ?, updated_at = ?
      WHERE id = ?
    `).run(round(existing.quantity + quantity), round(existing.amount + amount), stamp, existing.id);
  } else {
    db.prepare(`
      INSERT INTO inventory_warehouse_balances (warehouse_id, item_id, batch_no, quantity, amount, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(warehouseId, itemId, batchNo, round(quantity), round(amount), stamp);
  }
}

function computeOpeningBalanceCheck() {
  const row = db.prepare(`
    SELECT COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit
    FROM opening_balances
  `).get();
  return {
    totalDebit: round(row.debit),
    totalCredit: round(row.credit),
    difference: round(row.debit - row.credit),
    isBalanced: Math.abs(row.debit - row.credit) <= 0.005
  };
}

function closeAccountingPeriod(period, user, req) {
  if (!/^\d{4}-\d{2}$/.test(period)) throw new Error("期间格式应为 YYYY-MM");
  const existing = db.prepare("SELECT * FROM accounting_periods WHERE period = ?").get(period);
  if (existing?.status === "CLOSED") return { ...existing, close_snapshot_json: parseMaybeJson(existing.close_snapshot_json), snapshot: parseMaybeJson(existing.close_snapshot_json) || {} };
  const risks = computeRiskChecks();
  const blockingCount = countPeriodBlockingRisks(period);
  if (blockingCount > 0) throw new Error(`存在 ${blockingCount} 项阻断结账风险`);
  const snapshot = {
    period,
    closedAt: now(),
    trialBalance: computeTrialBalance().length,
    riskCount: risks.filter((riskItem) => riskItem.severity !== "INFO").length,
    income: computeIncomeStatement(),
    tax: computeTaxSummary()
  };
  db.prepare(`
    INSERT INTO accounting_periods (period, status, closed_by, closed_at, close_snapshot_json)
    VALUES (?, 'CLOSED', ?, ?, ?)
    ON CONFLICT(period)
    DO UPDATE SET status = 'CLOSED', closed_by = excluded.closed_by, closed_at = excluded.closed_at, close_snapshot_json = excluded.close_snapshot_json
  `).run(period, user.id, now(), JSON.stringify(snapshot));
  const row = db.prepare("SELECT * FROM accounting_periods WHERE period = ?").get(period);
  logAudit(user, "close", "accounting_periods", period, null, row, req);
  return { ...row, close_snapshot_json: snapshot, snapshot };
}

function countPeriodBlockingRisks(period) {
  const draft = db.prepare("SELECT COUNT(*) AS count FROM vouchers WHERE period = ? AND status = 'DRAFT'").get(period).count;
  const unbalanced = db.prepare(`
    SELECT COUNT(*) AS count
    FROM (
      SELECT v.id, ROUND(SUM(vl.debit) - SUM(vl.credit), 2) AS difference
      FROM vouchers v
      JOIN voucher_lines vl ON vl.voucher_id = v.id
      WHERE v.period = ? AND v.status != 'VOID'
      GROUP BY v.id
      HAVING ABS(difference) > 0.005
    )
  `).get(period).count;
  return draft + unbalanced;
}

function reopenAccountingPeriod(period, user, req, reason = "") {
  const before = db.prepare("SELECT * FROM accounting_periods WHERE period = ?").get(period);
  db.prepare(`
    INSERT INTO accounting_periods (period, status, reopened_by, reopened_at, close_snapshot_json)
    VALUES (?, 'OPEN', ?, ?, '{}')
    ON CONFLICT(period)
    DO UPDATE SET status = 'OPEN', reopened_by = excluded.reopened_by, reopened_at = excluded.reopened_at
  `).run(period, user.id, now());
  const after = db.prepare("SELECT * FROM accounting_periods WHERE period = ?").get(period);
  logAudit(user, "reopen", "accounting_periods", period, before, { ...after, reason }, req);
  return { ...after, close_snapshot_json: parseMaybeJson(after.close_snapshot_json), snapshot: parseMaybeJson(after.close_snapshot_json) || {} };
}

function assertPeriodOpen(dateOrPeriod) {
  const period = String(dateOrPeriod || todayDate()).slice(0, 7);
  const row = db.prepare("SELECT * FROM accounting_periods WHERE period = ?").get(period);
  if (row?.status === "CLOSED") throw new Error(`${period} 已关账，不能修改该期间业务数据`);
}

function generateVoucherFromTemplate(templateId, payload, user, req) {
  const row = db.prepare("SELECT * FROM voucher_templates WHERE id = ?").get(templateId);
  if (!row) throw new Error("凭证模板不存在");
  const template = JSON.parse(row.template_json || "{}");
  const accountMap = Object.fromEntries(db.prepare("SELECT id, code FROM accounts").all().map((account) => [account.code, account]));
  const variables = payload || {};
  const amountValue = (value) => {
    if (typeof value === "number") return value;
    if (typeof value === "string" && value in variables) return toNumber(variables[value], 0);
    return toNumber(value, 0);
  };
  const lines = (template.lines || []).map((line) => {
    const account = accountMap[line.account_code];
    if (!account) throw new Error(`模板科目不存在：${line.account_code}`);
    return {
      account_id: account.id,
      summary: line.summary || variables.summary || row.name,
      debit: amountValue(line.debit),
      credit: amountValue(line.credit)
    };
  });
  return createVoucher({
    voucher_date: variables.voucher_date || todayDate(),
    summary: variables.summary || row.name,
    source_type: row.source_type,
    source_id: variables.source_id || `template:${row.id}`,
    lines
  }, user, req);
}

function upsertItemExtension(itemId, body = {}) {
  const hasExtension = ["barcode", "batch_no", "serial_no", "secondary_unit", "conversion_rate", "attributes"].some((key) => body[key] !== undefined);
  if (!hasExtension) return;
  db.prepare(`
    INSERT INTO item_master_extensions
      (item_id, barcode, batch_no, serial_no, secondary_unit, conversion_rate, attributes_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id)
    DO UPDATE SET barcode = excluded.barcode, batch_no = excluded.batch_no, serial_no = excluded.serial_no,
      secondary_unit = excluded.secondary_unit, conversion_rate = excluded.conversion_rate, attributes_json = excluded.attributes_json
  `).run(
    itemId,
    body.barcode || null,
    body.batch_no || null,
    body.serial_no || null,
    body.secondary_unit || null,
    toNumber(body.conversion_rate, 1),
    JSON.stringify(body.attributes || {})
  );
}

function getInventoryItem(itemId) {
  const row = db.prepare(`
    SELECT ii.*, ime.barcode, ime.batch_no, ime.serial_no, ime.secondary_unit, ime.conversion_rate, ime.attributes_json
    FROM inventory_items ii
    LEFT JOIN item_master_extensions ime ON ime.item_id = ii.id
    WHERE ii.id = ?
  `).get(itemId);
  if (!row) return null;
  return {
    ...row,
    extension: {
      barcode: row.barcode,
      batch_no: row.batch_no,
      serial_no: row.serial_no,
      secondary_unit: row.secondary_unit,
      conversion_rate: row.conversion_rate || 1,
      attributes: parseMaybeJson(row.attributes_json) || {}
    }
  };
}

function createPurchaseFlow(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const partner = getPartnerByCode(body.partner_code) || db.prepare("SELECT * FROM business_partners WHERE id = ?").get(body.partner_id);
    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(body.item_id);
    if (!partner || !item) throw new Error("采购供应商或商品不存在");
    const quantity = toNumber(body.quantity, 0);
    const unitPrice = toNumber(body.unit_price, 0);
    const amount = round(quantity * unitPrice);
    const stamp = now();
    const docNo = body.doc_no || nextBusinessDocNo("PO");
    const documentId = db.prepare(`
      INSERT INTO business_documents (doc_no, doc_type, doc_date, partner_id, status, total_amount, memo, created_at, updated_at)
      VALUES (?, 'PURCHASE_ORDER', ?, ?, 'INVOICED', ?, ?, ?, ?)
    `).run(docNo, body.doc_date || todayDate(), partner.id, amount, body.memo || "采购闭环自动生成", stamp, stamp).lastInsertRowid;
    db.prepare("INSERT INTO document_lines (document_id, item_name, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)")
      .run(documentId, item.name, quantity, unitPrice, amount);
    const movement = createInventoryMovement({
      item_id: item.id,
      movement_date: body.doc_date || todayDate(),
      movement_type: "PURCHASE_IN",
      quantity,
      unit_cost: unitPrice,
      source_type: "PURCHASE_ORDER",
      source_id: String(documentId),
      memo: `采购入库 ${docNo}`
    }, user, req);
    const invoice = createInvoiceRecord({
      invoice_no: body.invoice_no || `PINV-${docNo}`,
      invoice_type: "INPUT",
      invoice_form: "专票",
      issue_date: body.doc_date || todayDate(),
      partner_id: partner.id,
      amount_ex_tax: amount,
      tax_rate: toNumber(body.tax_rate, 0.13),
      status: "已认证",
      source_type: "PURCHASE_ORDER",
      source_id: String(documentId)
    }, user, req);
    const document = db.prepare("SELECT * FROM business_documents WHERE id = ?").get(documentId);
    return { document, inventoryMovement: movement, invoice };
  })();
}

function createSalesFlow(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const partner = getPartnerByCode(body.partner_code) || db.prepare("SELECT * FROM business_partners WHERE id = ?").get(body.partner_id);
    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(body.item_id);
    if (!partner || !item) throw new Error("销售客户或商品不存在");
    const quantity = toNumber(body.quantity, 0);
    const unitPrice = toNumber(body.unit_price, 0);
    const amount = round(quantity * unitPrice);
    enforceCreditPolicy(partner.id, amount);
    const stamp = now();
    const docNo = body.doc_no || nextBusinessDocNo("SO");
    const documentId = db.prepare(`
      INSERT INTO business_documents (doc_no, doc_type, doc_date, partner_id, status, total_amount, memo, created_at, updated_at)
      VALUES (?, 'SALES_ORDER', ?, ?, 'INVOICED', ?, ?, ?, ?)
    `).run(docNo, body.doc_date || todayDate(), partner.id, amount, body.memo || "销售闭环自动生成", stamp, stamp).lastInsertRowid;
    db.prepare("INSERT INTO document_lines (document_id, item_name, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)")
      .run(documentId, item.name, quantity, unitPrice, amount);
    const movement = createInventoryMovement({
      item_id: item.id,
      movement_date: body.doc_date || todayDate(),
      movement_type: "SALES_OUT",
      quantity: -quantity,
      unit_cost: item.avg_cost,
      source_type: "SALES_ORDER",
      source_id: String(documentId),
      memo: `销售出库 ${docNo}`
    }, user, req);
    const invoice = createInvoiceRecord({
      invoice_no: body.invoice_no || `SINV-${docNo}`,
      invoice_type: "OUTPUT",
      invoice_form: "数电票",
      issue_date: body.doc_date || todayDate(),
      partner_id: partner.id,
      amount_ex_tax: amount,
      tax_rate: toNumber(body.tax_rate, 0.13),
      status: "已开具",
      source_type: "SALES_ORDER",
      source_id: String(documentId)
    }, user, req);
    const document = db.prepare("SELECT * FROM business_documents WHERE id = ?").get(documentId);
    return { document, inventoryMovement: movement, invoice };
  })();
}

function enforceCreditPolicy(partnerId, newAmount) {
  const status = computeCreditStatus(partnerId, newAmount);
  if (!status.allowed) {
    throw new Error(`超过客户信用额度：额度 ${status.creditLimit}，占用后 ${status.projectedExposure}`);
  }
}

function computeCreditStatus(partnerId, newAmount = 0) {
  const policy = db.prepare("SELECT * FROM partner_credit_policies WHERE partner_id = ?").get(partnerId) || { credit_limit: 0, warning_threshold: 0.8 };
  const row = db.prepare(`
    SELECT COALESCE(SUM(total_amount - paid_amount), 0) AS exposure
    FROM invoices
    WHERE partner_id = ? AND invoice_type IN ('OUTPUT','RED') AND status != '已作废'
  `).get(partnerId);
  const currentExposure = round(row.exposure || 0);
  const projectedExposure = round(currentExposure + toNumber(newAmount, 0));
  const creditLimit = round(policy.credit_limit || 0);
  const usageRate = creditLimit > 0 ? round(projectedExposure / creditLimit) : 0;
  return {
    partner_id: Number(partnerId),
    creditLimit,
    currentExposure,
    projectedExposure,
    warningThreshold: policy.warning_threshold || 0.8,
    usageRate,
    allowed: creditLimit <= 0 ? true : projectedExposure <= creditLimit,
    warning: creditLimit > 0 && usageRate >= (policy.warning_threshold || 0.8)
  };
}

function allocatePurchaseExpense(documentId, payload, user, req) {
  const document = db.prepare("SELECT * FROM business_documents WHERE id = ?").get(documentId);
  if (!document) throw new Error("采购单据不存在");
  const lines = db.prepare("SELECT * FROM document_lines WHERE document_id = ? ORDER BY id").all(document.id);
  if (!lines.length) throw new Error("采购单据没有明细");
  const expenseAmount = toNumber(payload?.expense_amount, 0);
  if (expenseAmount <= 0) throw new Error("分摊费用必须大于 0");
  const method = payload?.method || "BY_AMOUNT";
  const baseTotal = lines.reduce((sum, line) => sum + (method === "BY_QTY" ? Math.abs(line.quantity) : Math.abs(line.amount)), 0);
  if (baseTotal <= 0) throw new Error("无法计算分摊基数");
  let allocated = 0;
  const allocations = lines.map((line, index) => {
    const base = method === "BY_QTY" ? Math.abs(line.quantity) : Math.abs(line.amount);
    const amount = index === lines.length - 1 ? round(expenseAmount - allocated) : round(expenseAmount * base / baseTotal);
    allocated = round(allocated + amount);
    return {
      line_id: line.id,
      item_name: line.item_name,
      base,
      allocated_amount: amount,
      adjusted_amount: round(line.amount + amount),
      adjusted_unit_cost: line.quantity ? round((line.amount + amount) / line.quantity) : 0
    };
  });
  const result = db.prepare(`
    INSERT INTO purchase_cost_allocations (document_id, expense_amount, method, allocations_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(document.id, expenseAmount, method, JSON.stringify(allocations), now());
  const row = db.prepare("SELECT * FROM purchase_cost_allocations WHERE id = ?").get(result.lastInsertRowid);
  logAudit(user, "create", "purchase_cost_allocations", row.id, null, row, req);
  return { ...row, allocations_json: allocations, lines: allocations, totalAllocated: round(allocated) };
}

function matchDocumentInvoice(payload, user, req) {
  const document = db.prepare("SELECT * FROM business_documents WHERE id = ?").get(payload?.document_id);
  const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get(payload?.invoice_id);
  if (!document || !invoice) throw new Error("单据或发票不存在");
  const matchedAmount = toNumber(payload.matched_amount, Math.min(document.total_amount, invoice.total_amount));
  const invoiceDifference = round(invoice.total_amount - matchedAmount);
  const status = Math.abs(invoiceDifference) <= 0.01 ? "MATCHED" : "PARTIAL";
  const result = db.prepare(`
    INSERT INTO document_invoice_matches (document_id, invoice_id, matched_amount, status, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(document_id, invoice_id)
    DO UPDATE SET matched_amount = excluded.matched_amount, status = excluded.status
  `).run(document.id, invoice.id, matchedAmount, status, now());
  const row = db.prepare("SELECT * FROM document_invoice_matches WHERE document_id = ? AND invoice_id = ?").get(document.id, invoice.id);
  logAudit(user, "upsert", "document_invoice_matches", row.id || result.lastInsertRowid, null, row, req);
  return row;
}

function computeStockAlerts() {
  return db.prepare(`
    SELECT sar.*, ii.sku, ii.name AS item_name, ii.on_hand_qty,
      CASE
        WHEN ii.on_hand_qty < sar.min_qty THEN 'LOW_STOCK'
        WHEN sar.max_qty IS NOT NULL AND ii.on_hand_qty > sar.max_qty THEN 'OVER_STOCK'
        ELSE 'OK'
      END AS alert_type
    FROM stock_alert_rules sar
    JOIN inventory_items ii ON ii.id = sar.item_id
    WHERE ii.on_hand_qty < sar.min_qty OR (sar.max_qty IS NOT NULL AND ii.on_hand_qty > sar.max_qty)
    ORDER BY alert_type, ii.sku
  `).all();
}

function createInvoiceRecord(body, user, req) {
  const existing = db.prepare("SELECT id FROM invoices WHERE invoice_no = ? AND status != '已作废'").get(body.invoice_no);
  if (existing) throw new Error(`发票号码已存在：${body.invoice_no}`);
  const stamp = now();
  const amountExTax = toNumber(body.amount_ex_tax, 0);
  const taxRate = toNumber(body.tax_rate, 0);
  const taxAmount = body.tax_amount === undefined ? round(amountExTax * taxRate) : toNumber(body.tax_amount, 0);
  const totalAmount = body.total_amount === undefined ? round(amountExTax + taxAmount) : toNumber(body.total_amount, 0);
  const result = db.prepare(`
    INSERT INTO invoices
      (invoice_no, invoice_type, invoice_form, issue_date, partner_id, amount_ex_tax, tax_rate, tax_amount, total_amount, status, due_date, paid_amount, voucher_id, source_type, source_id, memo, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.invoice_no,
    body.invoice_type,
    body.invoice_form || "数电票",
    body.issue_date || todayDate(),
    nullableNumber(body.partner_id),
    amountExTax,
    taxRate,
    taxAmount,
    totalAmount,
    body.status || "待认证",
    body.due_date || null,
    toNumber(body.paid_amount, 0),
    nullableNumber(body.voucher_id),
    body.source_type || null,
    body.source_id || null,
    body.memo || "",
    stamp,
    stamp
  );
  const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get(result.lastInsertRowid);
  logAudit(user, "create", "invoices", invoice.id, null, invoice, req);
  return invoice;
}

function createSettlement(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const invoice = body.invoice_id ? db.prepare("SELECT * FROM invoices WHERE id = ?").get(body.invoice_id) : null;
    const partnerId = nullableNumber(body.partner_id) || invoice?.partner_id;
    if (!partnerId) throw new Error("核销对象不能为空");
    const amount = toNumber(body.amount, 0);
    if (amount <= 0) throw new Error("核销金额必须大于 0");
    const result = db.prepare(`
      INSERT INTO settlements (partner_id, invoice_id, cash_entry_id, settlement_date, settlement_type, amount, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'SETTLED', ?)
    `).run(partnerId, nullableNumber(body.invoice_id), nullableNumber(body.cash_entry_id), body.settlement_date || todayDate(), body.settlement_type || "RECEIVE", amount, now());
    if (invoice) {
      db.prepare("UPDATE invoices SET paid_amount = ?, updated_at = ? WHERE id = ?").run(round(invoice.paid_amount + amount), now(), invoice.id);
    }
    const settlement = db.prepare("SELECT * FROM settlements WHERE id = ?").get(result.lastInsertRowid);
    logAudit(user, "create", "settlements", settlement.id, null, settlement, req);
    return settlement;
  })();
}

function createBom(payload, user, req) {
  return db.transaction(() => {
    const body = payload || {};
    const product = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(body.product_item_id);
    if (!product) throw new Error("BOM 成品不存在");
    const stamp = now();
    const result = db.prepare(`
      INSERT INTO bom_headers (product_item_id, bom_no, name, version, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(product.id, body.bom_no, body.name || `${product.name} BOM`, body.version || "1.0", body.status || "ACTIVE", stamp, stamp);
    const lineStmt = db.prepare("INSERT INTO bom_lines (bom_id, component_item_id, quantity, scrap_rate) VALUES (?, ?, ?, ?)");
    (body.lines || []).forEach((line) => lineStmt.run(result.lastInsertRowid, line.component_item_id, toNumber(line.quantity, 0), toNumber(line.scrap_rate, 0)));
    const bom = getBom(result.lastInsertRowid);
    logAudit(user, "create", "bom_headers", bom.id, null, bom, req);
    return bom;
  })();
}

function getBom(id) {
  const header = db.prepare("SELECT * FROM bom_headers WHERE id = ?").get(id);
  if (!header) return null;
  const lines = db.prepare(`
    SELECT bl.*, ii.sku, ii.name AS component_name
    FROM bom_lines bl
    JOIN inventory_items ii ON ii.id = bl.component_item_id
    WHERE bl.bom_id = ?
    ORDER BY bl.id
  `).all(id);
  return { ...header, lines };
}

function createWorkOrder(payload, user, req) {
  const body = payload || {};
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO work_orders (order_no, product_item_id, bom_id, planned_qty, completed_qty, status, start_date, due_date, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    body.order_no,
    body.product_item_id,
    nullableNumber(body.bom_id),
    toNumber(body.planned_qty, 0),
    toNumber(body.completed_qty, 0),
    body.status || "PLANNED",
    body.start_date || null,
    body.due_date || null,
    stamp,
    stamp
  );
  const workOrder = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(result.lastInsertRowid);
  logAudit(user, "create", "work_orders", workOrder.id, null, workOrder, req);
  return workOrder;
}

function computeMaterialRequirements(workOrderId) {
  const workOrder = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(workOrderId);
  if (!workOrder) throw new Error("生产任务不存在");
  const bom = workOrder.bom_id ? getBom(workOrder.bom_id) : null;
  if (!bom) throw new Error("生产任务未关联 BOM");
  const lines = bom.lines.map((line) => {
    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ?").get(line.component_item_id);
    const requiredQty = round(workOrder.planned_qty * line.quantity * (1 + line.scrap_rate));
    const availableQty = round(item?.on_hand_qty || 0);
    return {
      component_item_id: line.component_item_id,
      sku: line.sku,
      component_name: line.component_name,
      required_qty: requiredQty,
      available_qty: availableQty,
      shortage_qty: round(Math.max(requiredQty - availableQty, 0)),
      is_available: availableQty >= requiredQty
    };
  });
  return {
    workOrder,
    bom,
    isComplete: lines.every((line) => line.is_available),
    lines
  };
}

function completeWorkOrder(workOrderId, payload, user, req) {
  return db.transaction(() => {
    const before = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(workOrderId);
    if (!before) throw new Error("生产任务不存在");
    const completedQty = toNumber(payload?.completed_qty, before.planned_qty);
    if (completedQty <= 0) throw new Error("完工数量必须大于 0");
    const completionDate = payload?.completion_date || todayDate();
    assertPeriodOpen(completionDate);
    const unitCost = payload?.unit_cost === undefined
      ? toNumber(db.prepare("SELECT avg_cost FROM inventory_items WHERE id = ?").get(before.product_item_id)?.avg_cost, 0)
      : toNumber(payload.unit_cost, 0);
    const movement = createInventoryMovement({
      item_id: before.product_item_id,
      movement_date: completionDate,
      movement_type: "FINISHED_IN",
      quantity: completedQty,
      unit_cost: unitCost,
      source_type: "WORK_ORDER",
      source_id: String(before.id),
      memo: `生产完工 ${before.order_no}`
    }, user, req);
    db.prepare("UPDATE work_orders SET completed_qty = ?, status = 'COMPLETED', updated_at = ? WHERE id = ?")
      .run(completedQty, now(), before.id);
    const workOrder = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(before.id);
    logAudit(user, "complete", "work_orders", before.id, before, workOrder, req);
    return { workOrder, finishedMovement: movement };
  })();
}

function createProductionCostCalculation(payload, user, req) {
  const body = payload || {};
  const materialCost = toNumber(body.material_cost, 0);
  const laborCost = toNumber(body.labor_cost, 0);
  const overheadCost = toNumber(body.overhead_cost, 0);
  const finishedQty = toNumber(body.finished_qty, 0);
  if (finishedQty <= 0) throw new Error("完工数量必须大于 0");
  const unitCost = round((materialCost + laborCost + overheadCost) / finishedQty);
  const trace = { materialCost, laborCost, overheadCost, finishedQty, formula: "(材料 + 人工 + 制造费用) / 完工数量" };
  const result = db.prepare(`
    INSERT INTO cost_calculations
      (period, work_order_id, material_cost, labor_cost, overhead_cost, finished_qty, unit_cost, status, trace_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'CALCULATED', ?, ?)
  `).run(body.period || todayDate().slice(0, 7), nullableNumber(body.work_order_id), materialCost, laborCost, overheadCost, finishedQty, unitCost, JSON.stringify(trace), now());
  const cost = db.prepare("SELECT * FROM cost_calculations WHERE id = ?").get(result.lastInsertRowid);
  logAudit(user, "create", "cost_calculations", cost.id, null, cost, req);
  return { ...cost, trace };
}

function createOutsourcingOrder(payload, user, req) {
  const body = payload || {};
  const supplier = getPartnerByCode(body.supplier_code) || db.prepare("SELECT * FROM business_partners WHERE id = ?").get(body.supplier_id);
  if (!supplier) throw new Error("委外供应商不存在");
  const stamp = now();
  const status = toNumber(body.received_qty, 0) >= toNumber(body.issue_qty, 0) ? "RECEIVED" : "OPEN";
  const result = db.prepare(`
    INSERT INTO outsourcing_orders (order_no, supplier_id, item_id, issue_qty, received_qty, processing_fee, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(body.order_no, supplier.id, nullableNumber(body.item_id), toNumber(body.issue_qty, 0), toNumber(body.received_qty, 0), toNumber(body.processing_fee, 0), status, stamp, stamp);
  const order = db.prepare("SELECT * FROM outsourcing_orders WHERE id = ?").get(result.lastInsertRowid);
  logAudit(user, "create", "outsourcing_orders", order.id, null, order, req);
  return order;
}

function createDepreciationVoucher(payload, user, req) {
  const period = payload?.period || todayDate().slice(0, 7);
  assertPeriodOpen(`${period}-01`);
  const assets = db.prepare("SELECT * FROM fixed_assets WHERE status = 'IN_USE'").all();
  const totalDepreciation = round(assets.reduce((sum, asset) => {
    const monthly = (asset.original_value * (1 - asset.residual_rate)) / asset.useful_months;
    return sum + Math.max(monthly, 0);
  }, 0));
  if (totalDepreciation <= 0) throw new Error("没有可计提折旧的固定资产");
  const accounts = accountMapByCode();
  const voucher = createVoucher({
    voucher_date: `${period}-28`,
    summary: `${period} 固定资产折旧计提`,
    source_type: "FIXED_ASSET_DEPRECIATION",
    source_id: period,
    lines: [
      { account_id: accounts["5602"].id, summary: "计提固定资产折旧", debit: totalDepreciation, credit: 0 },
      { account_id: accounts["1602"].id, summary: "累计折旧", debit: 0, credit: totalDepreciation }
    ]
  }, user, req);
  const update = db.prepare("UPDATE fixed_assets SET accumulated_depreciation = ?, updated_at = ? WHERE id = ?");
  assets.forEach((asset) => {
    const monthly = round((asset.original_value * (1 - asset.residual_rate)) / asset.useful_months);
    update.run(round(asset.accumulated_depreciation + monthly), now(), asset.id);
  });
  return { period, totalDepreciation, assetCount: assets.length, voucher };
}

function createPayrollAccrualVoucher(runId, user, req) {
  const run = db.prepare("SELECT * FROM payroll_runs WHERE id = ?").get(runId);
  if (!run) throw new Error("工资表不存在");
  assertPeriodOpen(`${run.period}-01`);
  const accounts = accountMapByCode();
  const totalGross = round(run.total_gross || db.prepare("SELECT COALESCE(SUM(gross_salary), 0) AS amount FROM payroll_lines WHERE payroll_run_id = ?").get(run.id).amount);
  const totalSocialHousing = round((run.total_social || 0) + (run.total_housing || 0));
  const total = round(totalGross + totalSocialHousing);
  if (total <= 0) throw new Error("工资表金额为空");
  const voucher = createVoucher({
    voucher_date: `${run.period}-28`,
    summary: `${run.period} 工资社保计提`,
    source_type: "PAYROLL_ACCRUAL",
    source_id: String(run.id),
    lines: [
      { account_id: accounts["5602"].id, summary: "计提工资社保", debit: total, credit: 0 },
      { account_id: accounts["2211"].id, summary: "应付职工薪酬", debit: 0, credit: total }
    ]
  }, user, req);
  db.prepare("UPDATE payroll_runs SET voucher_id = ?, status = 'ACCRUED', updated_at = ? WHERE id = ?").run(voucher.id, now(), run.id);
  return { runId: run.id, period: run.period, totalGross, totalSocialHousing, voucher };
}

function accountMapByCode() {
  return Object.fromEntries(db.prepare("SELECT * FROM accounts").all().map((account) => [account.code, account]));
}

function computeOwnerDashboard() {
  const dashboard = db.prepare("SELECT * FROM bank_accounts").all();
  const income = computeIncomeStatement();
  const aging = computeAging();
  const inventory = db.prepare("SELECT COALESCE(SUM(total_value), 0) AS amount FROM inventory_items").get().amount;
  const platform = db.prepare("SELECT * FROM platform_reconciliations ORDER BY created_at DESC, id DESC LIMIT 5").all().map(parseJsonFields(["detail_json"]));
  return {
    kpis: {
      cash: round(dashboard.reduce((sum, account) => sum + account.current_balance, 0)),
      revenue: income.revenue,
      grossProfit: income.grossProfit,
      netProfit: income.netProfit,
      receivable: aging.receivable,
      payable: aging.payable,
      inventory: round(inventory)
    },
    drilldowns: [
      { metric: "收入", target: "/api/reports/income-statement" },
      { metric: "应收账龄", target: "/api/reports/aging" },
      { metric: "存货", target: "/api/reports/inventory" },
      { metric: "平台对账", target: "/api/ecommerce/reconciliations" }
    ],
    platform
  };
}

function getPartnerByCode(code) {
  if (!code) return null;
  return db.prepare("SELECT * FROM business_partners WHERE code = ?").get(code);
}

function nextBusinessDocNo(prefix) {
  const date = todayDate().replaceAll("-", "");
  const like = `${prefix}-${date}-%`;
  const row = db.prepare("SELECT doc_no FROM business_documents WHERE doc_no LIKE ? ORDER BY doc_no DESC LIMIT 1").get(like);
  const next = row ? Number(row.doc_no.split("-").pop()) + 1 : 1;
  return `${prefix}-${date}-${String(next).padStart(3, "0")}`;
}

function respondReport(req, res, compute) {
  try {
    res.json(compute(reportRangeFromQuery(req.query)));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
}

function reportPeriodOptions() {
  const currentPeriod = db.prepare("SELECT current_period FROM accounting_sets LIMIT 1").get()?.current_period || todayDate().slice(0, 7);
  const monthValues = new Set([currentPeriod]);
  [
    "SELECT DISTINCT period AS period FROM vouchers",
    "SELECT DISTINCT substr(transaction_date, 1, 7) AS period FROM cash_entries",
    "SELECT DISTINCT substr(issue_date, 1, 7) AS period FROM invoices",
    "SELECT DISTINCT substr(movement_date, 1, 7) AS period FROM inventory_movements"
  ].forEach((sql) => {
    db.prepare(sql).all().forEach((row) => {
      if (/^\d{4}-\d{2}$/.test(row.period || "")) monthValues.add(row.period);
    });
  });
  const months = [...monthValues].sort((a, b) => b.localeCompare(a)).map((value) => ({
    value,
    label: monthLabel(value)
  }));
  const quarters = [...new Set(months.map((item) => quarterValue(item.value)))]
    .sort((a, b) => b.localeCompare(a))
    .map((value) => ({ value, label: quarterLabel(value) }));
  return {
    currentPeriod,
    currentQuarter: quarterValue(currentPeriod),
    months,
    quarters
  };
}

function reportRangeFromQuery(query = {}) {
  if (!query.period_type && !query.period) return null;
  const periodType = query.period_type === "quarter" ? "quarter" : "month";
  const fallback = periodType === "quarter" ? quarterValue(defaultReportMonth()) : defaultReportMonth();
  const rawPeriod = String(query.period || fallback);
  return periodType === "quarter" ? quarterRange(rawPeriod) : monthRange(rawPeriod);
}

function defaultReportMonth() {
  return db.prepare("SELECT current_period FROM accounting_sets LIMIT 1").get()?.current_period || todayDate().slice(0, 7);
}

function monthRange(value) {
  const match = String(value).match(/^(\d{4})-(\d{1,2})$/);
  if (!match) throw new Error("月度报表期间格式应为 YYYY-MM");
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error("月度报表月份应在 1-12 之间");
  const normalized = `${year}-${String(month).padStart(2, "0")}`;
  return {
    periodType: "month",
    period: normalized,
    startDate: `${normalized}-01`,
    endDate: `${normalized}-${String(lastDayOfMonth(year, month)).padStart(2, "0")}`,
    label: monthLabel(normalized)
  };
}

function quarterRange(value) {
  const text = String(value).toUpperCase();
  const quarterMatch = text.match(/^(\d{4})-?Q([1-4])$/);
  const monthMatch = text.match(/^(\d{4})-(\d{1,2})$/);
  if (!quarterMatch && !monthMatch) throw new Error("季度报表期间格式应为 YYYY-Q1");
  const year = Number((quarterMatch || monthMatch)[1]);
  const quarter = quarterMatch ? Number(quarterMatch[2]) : Math.floor((Number(monthMatch[2]) - 1) / 3) + 1;
  const startMonth = (quarter - 1) * 3 + 1;
  const endMonth = startMonth + 2;
  const normalized = `${year}-Q${quarter}`;
  return {
    periodType: "quarter",
    period: normalized,
    startDate: `${year}-${String(startMonth).padStart(2, "0")}-01`,
    endDate: `${year}-${String(endMonth).padStart(2, "0")}-${String(lastDayOfMonth(year, endMonth)).padStart(2, "0")}`,
    label: quarterLabel(normalized)
  };
}

function cumulativeRange(range) {
  return range ? { ...range, startDate: null, label: `截至${range.label}` } : null;
}

function monthLabel(value) {
  const [year, month] = value.split("-");
  return `${year}年${Number(month)}月`;
}

function quarterValue(monthValue) {
  const [year, month] = String(monthValue).split("-");
  const quarter = Math.floor((Number(month) - 1) / 3) + 1;
  return `${year}-Q${quarter || 1}`;
}

function quarterLabel(value) {
  const [year, quarter] = value.split("-Q");
  return `${year}年第${quarter}季度`;
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function reportPeriodPayload(range) {
  return range ? {
    period_type: range.periodType,
    period: range.period,
    start_date: range.startDate,
    end_date: range.endDate,
    label: range.label
  } : null;
}

function computeTrialBalance(range) {
  if (range) return computeTrialBalanceForRange(range);
  const rows = db.prepare(`
    SELECT a.id, a.code, a.name, a.type, a.normal_balance,
      COALESCE(ob.debit, 0) AS opening_debit,
      COALESCE(ob.credit, 0) AS opening_credit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' THEN vl.debit ELSE 0 END), 0) AS period_debit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' THEN vl.credit ELSE 0 END), 0) AS period_credit
    FROM accounts a
    LEFT JOIN opening_balances ob ON ob.account_id = a.id
    LEFT JOIN voucher_lines vl ON vl.account_id = a.id
    LEFT JOIN vouchers v ON v.id = vl.voucher_id
    GROUP BY a.id
    ORDER BY a.code
  `).all();
  return rows.map((row) => {
    const rawBalance = row.opening_debit - row.opening_credit + row.period_debit - row.period_credit;
    return {
      ...row,
      ending_debit: rawBalance >= 0 ? round(rawBalance) : 0,
      ending_credit: rawBalance < 0 ? round(Math.abs(rawBalance)) : 0,
      net_balance: round(rawBalance)
    };
  });
}

function computeTrialBalanceForRange(range) {
  const rows = db.prepare(`
    SELECT a.id, a.code, a.name, a.type, a.normal_balance,
      COALESCE(ob.debit, 0) AS base_debit,
      COALESCE(ob.credit, 0) AS base_credit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' AND ? IS NOT NULL AND v.voucher_date < ? THEN vl.debit ELSE 0 END), 0) AS prior_debit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' AND ? IS NOT NULL AND v.voucher_date < ? THEN vl.credit ELSE 0 END), 0) AS prior_credit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' AND (? IS NULL OR v.voucher_date >= ?) AND v.voucher_date <= ? THEN vl.debit ELSE 0 END), 0) AS period_debit,
      COALESCE(SUM(CASE WHEN v.status = 'APPROVED' AND (? IS NULL OR v.voucher_date >= ?) AND v.voucher_date <= ? THEN vl.credit ELSE 0 END), 0) AS period_credit
    FROM accounts a
    LEFT JOIN (
      SELECT account_id, SUM(debit) AS debit, SUM(credit) AS credit
      FROM opening_balances
      GROUP BY account_id
    ) ob ON ob.account_id = a.id
    LEFT JOIN voucher_lines vl ON vl.account_id = a.id
    LEFT JOIN vouchers v ON v.id = vl.voucher_id
    GROUP BY a.id
    ORDER BY a.code
  `).all(
    range.startDate, range.startDate,
    range.startDate, range.startDate,
    range.startDate, range.startDate, range.endDate,
    range.startDate, range.startDate, range.endDate
  );
  return rows.map((row) => {
    const openingBalance = row.base_debit - row.base_credit + row.prior_debit - row.prior_credit;
    const endingBalance = openingBalance + row.period_debit - row.period_credit;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      type: row.type,
      normal_balance: row.normal_balance,
      opening_debit: openingBalance >= 0 ? round(openingBalance) : 0,
      opening_credit: openingBalance < 0 ? round(Math.abs(openingBalance)) : 0,
      period_debit: round(row.period_debit),
      period_credit: round(row.period_credit),
      ending_debit: endingBalance >= 0 ? round(endingBalance) : 0,
      ending_credit: endingBalance < 0 ? round(Math.abs(endingBalance)) : 0,
      net_balance: round(endingBalance)
    };
  });
}

function accountBalanceByCode(trial, code) {
  const row = trial.find((item) => item.code === code);
  if (!row) return 0;
  if (row.normal_balance === "DEBIT") return round(row.ending_debit - row.ending_credit);
  return round(row.ending_credit - row.ending_debit);
}

function computeBalanceSheet(range) {
  const balanceRange = cumulativeRange(range);
  const trial = computeTrialBalance(balanceRange);
  const assets = trial.filter((row) => row.type === "ASSET").map((row) => ({
    code: row.code,
    name: row.name,
    amount: row.normal_balance === "DEBIT" ? round(row.ending_debit - row.ending_credit) : round(row.ending_debit - row.ending_credit)
  }));
  const liabilities = trial.filter((row) => row.type === "LIABILITY").map((row) => ({
    code: row.code,
    name: row.name,
    amount: round(row.ending_credit - row.ending_debit)
  }));
  const equityRows = trial.filter((row) => row.type === "EQUITY").map((row) => ({
    code: row.code,
    name: row.name,
    amount: round(row.ending_credit - row.ending_debit)
  }));
  const income = computeIncomeStatement(balanceRange);
  equityRows.push({ code: "CURRENT_PROFIT", name: "本期未结转损益", amount: income.netProfit });
  const totalAssets = round(assets.reduce((sum, row) => sum + row.amount, 0));
  const totalLiabilities = round(liabilities.reduce((sum, row) => sum + row.amount, 0));
  const totalEquity = round(equityRows.reduce((sum, row) => sum + row.amount, 0));
  return { assets, liabilities, equity: equityRows, totalAssets, totalLiabilities, totalEquity, balanceDifference: round(totalAssets - totalLiabilities - totalEquity), period: reportPeriodPayload(range) };
}

function computeIncomeStatement(range) {
  const rows = computeTrialBalance(range);
  const revenueRows = rows.filter((row) => row.type === "REVENUE").map((row) => ({
    code: row.code,
    name: row.name,
    amount: round(row.period_credit - row.period_debit)
  }));
  const costRows = rows.filter((row) => row.type === "COST").map((row) => ({
    code: row.code,
    name: row.name,
    amount: round(row.period_debit - row.period_credit)
  }));
  const expenseRows = rows.filter((row) => row.type === "EXPENSE").map((row) => ({
    code: row.code,
    name: row.name,
    amount: round(row.period_debit - row.period_credit)
  }));
  const revenue = round(revenueRows.reduce((sum, row) => sum + row.amount, 0));
  const cost = round(costRows.reduce((sum, row) => sum + row.amount, 0));
  const expense = round(expenseRows.reduce((sum, row) => sum + row.amount, 0));
  return {
    revenueRows,
    costRows,
    expenseRows,
    revenue,
    cost,
    expense,
    grossProfit: round(revenue - cost),
    netProfit: round(revenue - cost - expense),
    period: reportPeriodPayload(range)
  };
}

function computeCashflowReport(range) {
  const params = [];
  let where = "";
  if (range) {
    where = range.startDate ? "WHERE transaction_date BETWEEN ? AND ?" : "WHERE transaction_date <= ?";
    params.push(...(range.startDate ? [range.startDate, range.endDate] : [range.endDate]));
  }
  const rows = db.prepare(`
    SELECT category,
      COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE 0 END), 0) AS inflow,
      COALESCE(SUM(CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) AS outflow,
      COUNT(*) AS count
    FROM cash_entries
    ${where}
    GROUP BY category
    ORDER BY ABS(inflow - outflow) DESC
  `).all(...params);
  return {
    rows,
    totalInflow: round(rows.reduce((sum, row) => sum + row.inflow, 0)),
    totalOutflow: round(rows.reduce((sum, row) => sum + row.outflow, 0)),
    period: reportPeriodPayload(range)
  };
}

function computeInventoryReport(range) {
  if (!range) {
    const items = db.prepare("SELECT * FROM inventory_items ORDER BY item_type, sku").all();
    const movements = db.prepare(`
      SELECT im.*, ii.sku, ii.name AS item_name
      FROM inventory_movements im
      JOIN inventory_items ii ON ii.id = im.item_id
      ORDER BY im.movement_date DESC, im.id DESC
    `).all();
    return { items, movements, totalValue: round(items.reduce((sum, item) => sum + item.total_value, 0)), period: null };
  }
  const items = db.prepare(`
    SELECT ii.id, ii.sku, ii.name, ii.item_type, ii.unit, ii.on_hand_qty, ii.total_value,
      COALESCE(SUM(CASE WHEN im.movement_date BETWEEN ? AND ? AND im.quantity > 0 THEN im.quantity ELSE 0 END), 0) AS in_qty,
      COALESCE(SUM(CASE WHEN im.movement_date BETWEEN ? AND ? AND im.amount > 0 THEN im.amount ELSE 0 END), 0) AS in_amount,
      COALESCE(SUM(CASE WHEN im.movement_date BETWEEN ? AND ? AND im.quantity < 0 THEN -im.quantity ELSE 0 END), 0) AS out_qty,
      COALESCE(SUM(CASE WHEN im.movement_date BETWEEN ? AND ? AND im.amount < 0 THEN -im.amount ELSE 0 END), 0) AS out_amount,
      COALESCE(SUM(CASE WHEN im.movement_date > ? THEN im.quantity ELSE 0 END), 0) AS future_qty,
      COALESCE(SUM(CASE WHEN im.movement_date > ? THEN im.amount ELSE 0 END), 0) AS future_amount,
      COALESCE(SUM(CASE WHEN im.movement_date BETWEEN ? AND ? THEN 1 ELSE 0 END), 0) AS movement_count
    FROM inventory_items ii
    LEFT JOIN inventory_movements im ON im.item_id = ii.id
    GROUP BY ii.id
    ORDER BY ii.item_type, ii.sku
  `).all(
    range.startDate, range.endDate,
    range.startDate, range.endDate,
    range.startDate, range.endDate,
    range.startDate, range.endDate,
    range.endDate,
    range.endDate,
    range.startDate, range.endDate
  ).map((row) => {
    const periodNetQty = row.in_qty - row.out_qty;
    const periodNetAmount = row.in_amount - row.out_amount;
    const endingQty = round(row.on_hand_qty - row.future_qty);
    const endingAmount = round(row.total_value - row.future_amount);
    const openingQty = round(endingQty - periodNetQty);
    const openingAmount = round(endingAmount - periodNetAmount);
    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      item_type: row.item_type,
      unit: row.unit,
      opening_qty: openingQty,
      opening_amount: openingAmount,
      in_qty: round(row.in_qty),
      in_amount: round(row.in_amount),
      out_qty: round(row.out_qty),
      out_amount: round(row.out_amount),
      ending_qty: endingQty,
      ending_amount: endingAmount,
      avg_cost: endingQty ? round(endingAmount / endingQty) : 0,
      movement_count: row.movement_count
    };
  });
  const movements = db.prepare(`
    SELECT im.*, ii.sku, ii.name AS item_name
    FROM inventory_movements im
    JOIN inventory_items ii ON ii.id = im.item_id
    WHERE im.movement_date BETWEEN ? AND ?
    ORDER BY im.movement_date DESC, im.id DESC
  `).all(range.startDate, range.endDate);
  return {
    items,
    movements,
    totalValue: round(items.reduce((sum, item) => sum + item.ending_amount, 0)),
    period: reportPeriodPayload(range)
  };
}

function computeTaxSummary() {
  const accountingSet = db.prepare("SELECT taxpayer_type FROM accounting_sets LIMIT 1").get() || { taxpayer_type: "GENERAL" };
  const invoice = db.prepare(`
    SELECT
      SUM(CASE WHEN invoice_type = 'OUTPUT' THEN tax_amount WHEN invoice_type = 'RED' THEN tax_amount ELSE 0 END) AS output_vat,
      SUM(CASE WHEN invoice_type = 'OUTPUT' THEN amount_ex_tax WHEN invoice_type = 'RED' THEN amount_ex_tax ELSE 0 END) AS output_sales,
      SUM(CASE WHEN invoice_type = 'INPUT' AND status IN ('已认证','已抵扣') THEN tax_amount ELSE 0 END) AS deductible_input_vat,
      SUM(CASE WHEN invoice_type = 'INPUT' THEN tax_amount ELSE 0 END) AS input_vat,
      SUM(CASE WHEN invoice_type = 'NO_TICKET' THEN total_amount ELSE 0 END) AS no_ticket_amount
    FROM invoices
    WHERE status != '已作废'
  `).get();
  const calculations = db.prepare("SELECT * FROM tax_calculations ORDER BY period DESC, tax_name").all();
  const rules = db.prepare("SELECT * FROM tax_rules").all();
  const ruleRate = (name, fallback) => rules.find((rule) => rule.tax_name === name)?.rate ?? fallback;
  const taxpayerType = accountingSet.taxpayer_type;
  const generalVatPayable = round((invoice.output_vat || 0) - (invoice.deductible_input_vat || 0));
  const smallScaleRate = ruleRate("增值税简易计税", 0.01);
  const smallScaleVatPayable = round(Math.max(invoice.output_sales || 0, 0) * smallScaleRate);
  const vatPayable = taxpayerType === "SMALL_SCALE" ? smallScaleVatPayable : generalVatPayable;
  const surtaxRate = ruleRate("城市维护建设税", 0.07) + ruleRate("教育费附加", 0.03) + ruleRate("地方教育附加", 0.02);
  const surtax = round(Math.max(vatPayable, 0) * surtaxRate);
  const income = computeIncomeStatement();
  const incomeTaxEstimate = round(Math.max(income.netProfit, 0) * 0.05);
  return {
    taxpayerType,
    outputVat: round(invoice.output_vat || 0),
    outputSales: round(invoice.output_sales || 0),
    inputVat: round(invoice.input_vat || 0),
    deductibleInputVat: round(invoice.deductible_input_vat || 0),
    vatPayable,
    surtaxRate,
    surtaxEstimate: surtax,
    incomeTaxEstimate,
    noTicketAmount: round(invoice.no_ticket_amount || 0),
    calculations,
    logic: taxpayerType === "SMALL_SCALE"
      ? [
          `小规模纳税人：按有效销项销售额 ${round(invoice.output_sales || 0)} × 简易征收率 ${smallScaleRate * 100}% 测算增值税。`,
          `附加税费：按应纳增值税 ${vatPayable} × 附加税率合计 ${round(surtaxRate * 100)}% 估算。`,
          "企业所得税：MVP 按会计利润为基础做 5% 预估提示，正式申报需按税法调整。"
        ]
      : [
          `一般纳税人：销项税额 ${round(invoice.output_vat || 0)} - 已认证/已抵扣进项税额 ${round(invoice.deductible_input_vat || 0)} = 增值税测算 ${vatPayable}。`,
          `红字发票以负数冲减销项销售额和销项税额，作废发票不参与测算。`,
          `附加税费：按应纳增值税 ${vatPayable} × 附加税率合计 ${round(surtaxRate * 100)}% 估算。`,
          "无票支出单独列示为风险，不直接抵扣进项税。"
        ]
  };
}

function computeAging(asOfDate) {
  const dateText = asOfDate || "2026-05-23";
  const today = new Date(`${dateText}T00:00:00+08:00`);
  const params = [];
  let where = "WHERE i.total_amount - i.paid_amount > 0.005";
  if (asOfDate) {
    where += " AND i.issue_date <= ?";
    params.push(asOfDate);
  }
  const rows = db.prepare(`
    SELECT i.*, bp.name AS partner_name, bp.partner_type
    FROM invoices i
    LEFT JOIN business_partners bp ON bp.id = i.partner_id
    ${where}
    ORDER BY i.due_date
  `).all(...params).map((row) => {
    const daysOverdue = row.due_date ? Math.floor((today - new Date(`${row.due_date}T00:00:00+08:00`)) / 86400000) : 0;
    return {
      ...row,
      open_amount: round(row.total_amount - row.paid_amount),
      days_overdue: daysOverdue,
      bucket: daysOverdue <= 0 ? "未到期" : daysOverdue <= 30 ? "1-30天" : daysOverdue <= 60 ? "31-60天" : daysOverdue <= 90 ? "61-90天" : "90天以上"
    };
  });
  return {
    rows,
    receivable: round(rows.filter((row) => row.invoice_type === "OUTPUT").reduce((sum, row) => sum + row.open_amount, 0)),
    payable: round(rows.filter((row) => row.invoice_type === "INPUT").reduce((sum, row) => sum + row.open_amount, 0)),
    asOfDate
  };
}

function computeRiskChecks() {
  const risks = [];
  const unbalanced = db.prepare(`
    SELECT v.id, v.number, v.summary, ROUND(SUM(vl.debit) - SUM(vl.credit), 2) AS difference
    FROM vouchers v
    JOIN voucher_lines vl ON vl.voucher_id = v.id
    WHERE v.status != 'VOID'
    GROUP BY v.id
    HAVING ABS(difference) > 0.005
  `).all();
  unbalanced.forEach((row) => risks.push(risk("HIGH", "凭证借贷不平", `${row.number} 差额 ${row.difference}`, "打开凭证修改分录金额", "vouchers", row.id)));

  const accountEntries = db.prepare("SELECT * FROM cash_entries ORDER BY bank_account_id, transaction_date, id").all();
  const byAccount = groupBy(accountEntries, "bank_account_id");
  Object.values(byAccount).forEach((rows) => {
    let previous = null;
    rows.forEach((row) => {
      if (previous) {
        const expected = round(previous.balance_after + (row.direction === "INFLOW" ? row.amount : -row.amount));
        if (Math.abs(expected - row.balance_after) > 0.01) {
          risks.push(risk("MEDIUM", "资金余额不连续", `${row.transaction_date} ${row.memo || row.category} 期望余额 ${expected}，实际 ${row.balance_after}`, "核对银行流水余额或补录缺失流水", "cash_entries", row.id));
        }
      }
      previous = row;
    });
  });

  db.prepare("SELECT * FROM inventory_items WHERE on_hand_qty < 0").all()
    .forEach((item) => risks.push(risk("HIGH", "负库存", `${item.sku} ${item.name} 当前库存 ${item.on_hand_qty}`, "检查出库单和入库单", "inventory_items", item.id)));

  db.prepare("SELECT * FROM invoices WHERE invoice_type = 'NO_TICKET' AND status NOT IN ('已作废','已红冲')").all()
    .forEach((invoice) => risks.push(risk("MEDIUM", "无票支出", `${invoice.invoice_no} 金额 ${invoice.total_amount}`, "补充发票或做纳税调整标记", "invoices", invoice.id)));

  computeAging().rows.filter((row) => row.days_overdue > 60).forEach((row) => {
    risks.push(risk("MEDIUM", "往来长期未核销", `${row.partner_name || "未设置伙伴"} 未结清 ${row.open_amount}，逾期 ${row.days_overdue} 天`, "联系对方核销或确认坏账/付款计划", "invoices", row.id));
  });

  db.prepare("SELECT * FROM invoices WHERE tax_rate NOT IN (0, 0.01, 0.03, 0.05, 0.06, 0.09, 0.13)").all()
    .forEach((invoice) => risks.push(risk("MEDIUM", "税率异常", `${invoice.invoice_no} 税率 ${invoice.tax_rate}`, "确认税率或发票类型", "invoices", invoice.id)));

  db.prepare(`
    SELECT raw_hash, COUNT(*) AS count, MIN(id) AS id
    FROM cash_entries
    WHERE raw_hash IS NOT NULL
    GROUP BY raw_hash
    HAVING count > 1
  `).all().forEach((row) => risks.push(risk("MEDIUM", "重复流水", `同一原始哈希出现 ${row.count} 次`, "检查是否重复导入", "cash_entries", row.id)));

  db.prepare(`
    SELECT invoice_no, COUNT(*) AS count, MIN(id) AS id
    FROM invoices
    GROUP BY invoice_no
    HAVING count > 1
  `).all().forEach((row) => risks.push(risk("HIGH", "重复发票", `${row.invoice_no} 出现 ${row.count} 次`, "核对发票号码并作废重复记录", "invoices", row.id)));

  db.prepare("SELECT * FROM vouchers WHERE status = 'DRAFT'").all()
    .forEach((voucher) => risks.push(risk("LOW", "未审核凭证", `${voucher.number} ${voucher.summary}`, "月末结账前完成审核", "vouchers", voucher.id)));

  if (!risks.length) risks.push(risk("INFO", "暂无高风险问题", "当前账套未发现阻断结账的问题", "保持月末检查节奏", "system", null));
  return risks;
}

function projectTaskStats() {
  const rows = db.prepare("SELECT phase, status, priority FROM project_tasks").all();
  return {
    total: rows.length,
    byStatus: countBy(rows, "status"),
    byPhase: countBy(rows, "phase"),
    byPriority: countBy(rows, "priority"),
    completionRate: rows.length ? round((rows.filter((row) => row.status === "DONE").length / rows.length) * 100) : 0
  };
}

function risk(severity, title, detail, suggestion, entityType, entityId) {
  return { severity, title, detail, suggestion, entityType, entityId };
}

function classifyFromCategories(text = "") {
  const content = String(text);
  const categories = db.prepare("SELECT * FROM cash_categories WHERE is_enabled = 1 ORDER BY id").all();
  for (const category of categories) {
    const keywords = String(category.keywords || "")
      .split(",")
      .map((keyword) => keyword.trim())
      .filter(Boolean);
    if (keywords.some((keyword) => content.includes(keyword))) return category.name;
  }
  return classifyText(content);
}

function parseCsv(csvText) {
  if (!csvText || !String(csvText).trim()) throw new Error("CSV 内容为空");
  return parse(csvText, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true
  });
}

function mapImportRow(row, rowNo, kind) {
  const date = pick(row, ["交易日期", "日期", "date", "transaction_date", "入账日期"]);
  const summary = pick(row, ["摘要", "备注", "交易摘要", "summary", "memo", "对方户名"]);
  const amountRaw = pick(row, ["金额", "交易金额", "amount", "收入", "支出"]);
  const directionRaw = pick(row, ["收支", "方向", "direction", "借贷", "收入支出"]);
  const amount = Math.abs(toNumber(String(amountRaw || "0").replace(/,/g, ""), 0));
  const inferredDirection = /支出|付款|借|OUT|out/i.test(directionRaw || "") || Number(amountRaw) < 0 ? "OUTFLOW" : "INFLOW";
  const category = classifyFromCategories(`${summary || ""} ${JSON.stringify(row)}`);
  const errors = [];
  if (!date) errors.push("缺少日期");
  if (!amount || amount <= 0) errors.push("缺少有效金额");
  return {
    rowNo,
    kind,
    raw: row,
    mapped: {
      transaction_date: normalizeDate(date),
      summary,
      amount,
      direction: inferredDirection,
      category,
      counterparty: pick(row, ["对方户名", "对方账户", "counterparty", "客户", "供应商"]) || ""
    },
    status: errors.length ? "ERROR" : "VALID",
    error_message: errors.join("；")
  };
}

function commitImport(payload, user, req) {
  return db.transaction(() => {
    const { kind = "BANK_CSV", file_name = "manual.csv", rows = [], bank_account_id } = payload || {};
    if (!Array.isArray(rows) || !rows.length) throw new Error("没有可提交的导入行");
    const validRows = rows.filter((row) => row.status === "VALID");
    const stamp = now();
    const batchId = db.prepare(`
      INSERT INTO import_batches (kind, file_name, status, total_rows, valid_rows, error_rows, created_by, created_at)
      VALUES (?, ?, 'COMMITTED', ?, ?, ?, ?, ?)
    `).run(kind, file_name, rows.length, validRows.length, rows.length - validRows.length, user.id, stamp).lastInsertRowid;
    const rowStmt = db.prepare(`
      INSERT INTO import_rows
        (batch_id, row_no, raw_json, mapped_json, status, error_message, created_entity_type, created_entity_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    rows.forEach((row) => {
      let entityId = null;
      if (row.status === "VALID" && kind === "BANK_CSV") {
        const entry = createCashEntry({
          bank_account_id,
          transaction_date: row.mapped.transaction_date,
          direction: row.mapped.direction,
          category: row.mapped.category,
          counterparty: row.mapped.counterparty,
          amount: row.mapped.amount,
          memo: row.mapped.summary,
          source_type: "IMPORT",
          source_id: `batch:${batchId}:row:${row.rowNo}`
        }, user, req);
        entityId = entry.id;
      }
      rowStmt.run(batchId, row.rowNo, JSON.stringify(row.raw), JSON.stringify(row.mapped), row.status === "VALID" ? "COMMITTED" : "ERROR", row.error_message || null, entityId ? "cash_entries" : null, entityId);
    });
    const batch = db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId);
    logAudit(user, "import", "import_batches", batchId, null, batch, req);
    return batch;
  })();
}

function computeTaxPayableFromTrial() {
  const trial = computeTrialBalance();
  const output = accountBalanceByCode(trial, "222102");
  const input = Math.abs(accountBalanceByCode(trial, "222101"));
  return round(output - input);
}

function parseJsonFields(fields) {
  return (row) => {
    const next = { ...row };
    fields.forEach((field) => {
      if (typeof next[field] === "string") {
        try {
          next[field] = JSON.parse(next[field]);
        } catch {
          next[field] = null;
        }
      }
    });
    return next;
  };
}

function parseMaybeJson(value) {
  if (!value || typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function logAudit(user, action, entityType, entityId, before, after, req) {
  try {
    db.prepare(`
      INSERT INTO audit_logs (user_id, action, entity_type, entity_id, before_json, after_json, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      user?.id || null,
      action,
      entityType,
      String(entityId ?? ""),
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      req?.ip || "local",
      now()
    );
  } catch (error) {
    console.error("audit log failed", error);
  }
}

function toCsv(rows) {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  rows.forEach((row) => {
    lines.push(headers.map((header) => csvCell(row[header])).join(","));
  });
  return lines.join("\n");
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function pick(row, names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== "") return row[name];
  }
  return "";
}

function normalizeDate(value) {
  if (!value) return "";
  const text = String(value).trim().replace(/\//g, "-");
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) {
    const [y, m, d] = text.split("-");
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return text;
}

function groupBy(rows, field) {
  return rows.reduce((acc, row) => {
    const key = row[field];
    acc[key] = acc[key] || [];
    acc[key].push(row);
    return acc;
  }, {});
}

function countBy(rows, field) {
  return rows.reduce((acc, row) => {
    acc[row[field]] = (acc[row[field]] || 0) + 1;
    return acc;
  }, {});
}

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function nullableNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function now() {
  return new Date().toISOString();
}

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

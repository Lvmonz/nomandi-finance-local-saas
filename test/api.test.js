import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, before, describe, test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const tmpDir = path.join(root, "test", ".tmp");
const testDb = path.join(tmpDir, "nomandi-test.db");
const port = 8791;
const baseUrl = `http://localhost:${port}`;

let server;
let token;
let ownerToken;

before(async () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  server = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: testDb,
      JWT_SECRET: "test-secret",
      NODE_ENV: "test"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.on("data", (chunk) => process.stdout.write(chunk));
  server.stderr.on("data", (chunk) => process.stderr.write(chunk));
  await waitForLogin();
  const payload = await post("/api/auth/login", { username: "admin", password: "NMD2026!" }, false);
  token = payload.token;
  const ownerPayload = await post("/api/auth/login", { username: "owner", password: "NMD2026!" }, false);
  ownerToken = ownerPayload.token;
});

after(() => {
  if (server) server.kill("SIGTERM");
});

describe("local finance API", () => {
  test("boots with Nomandi accounting set", async () => {
    const meta = await get("/api/meta");
    assert.equal(meta.company.name, "杭州诺漫迪户外科技有限公司");
    assert.equal(meta.accountingSet.accounting_standard, "小企业会计准则");
  });

  test("page entry APIs return usable data", async () => {
    const [vouchers, invoices, inventory, imports, users] = await Promise.all([
      get("/api/vouchers"),
      get("/api/invoices"),
      get("/api/inventory/items"),
      get("/api/imports"),
      get("/api/users")
    ]);
    assert.ok(vouchers.length >= 15);
    assert.ok(invoices.length >= 6);
    assert.ok(inventory.length >= 4);
    assert.ok(imports.length >= 1);
    assert.ok(users.length >= 5);
  });

  test("financial reports support monthly and quarterly filters", async () => {
    const options = await get("/api/reports/period-options");
    assert.ok(options.months.some((item) => item.value === "2026-02"));
    assert.ok(options.quarters.some((item) => item.value === "2026-Q1"));

    const febIncome = await get("/api/reports/income-statement?period_type=month&period=2026-02");
    assert.equal(febIncome.period.label, "2026年2月");
    assert.equal(febIncome.revenue, 8274.34);
    assert.equal(febIncome.expense, 3900);
    assert.equal(febIncome.netProfit, 4374.34);

    const q1Income = await get("/api/reports/income-statement?period_type=quarter&period=2026-Q1");
    assert.equal(q1Income.period.label, "2026年第1季度");
    assert.equal(q1Income.revenue, 111592.92);
    assert.equal(q1Income.cost, 42000);
    assert.equal(q1Income.expense, 13780);

    const febTrial = await get("/api/reports/trial-balance?period_type=month&period=2026-02");
    const revenueAccount = febTrial.find((row) => row.code === "6001");
    assert.equal(revenueAccount.opening_credit, 103318.58);
    assert.equal(revenueAccount.period_debit, 5000);
    assert.equal(revenueAccount.period_credit, 13274.34);

    const febCashflow = await get("/api/reports/cashflow?period_type=month&period=2026-02");
    assert.equal(febCashflow.totalInflow, 125000);
    assert.equal(febCashflow.totalOutflow, 39784);
  });

  test("allows incomplete drafts but blocks approval until balanced", async () => {
    const unbalanced = await post("/api/vouchers", {
      voucher_date: "2026-02-20",
      summary: "不平衡草稿测试",
      lines: [
        { account_id: 1, debit: 100 },
        { account_id: 2, credit: 99 }
      ]
    });
    assert.equal(unbalanced.status, "DRAFT");
    assert.equal(unbalanced.totals.difference, 1);

    const unbalancedApproval = await fetch(`${baseUrl}/api/vouchers/${unbalanced.id}/actions`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ action: "approve" })
    });
    assert.equal(unbalancedApproval.status, 400);
    assert.match((await unbalancedApproval.json()).error, /借贷不平/);

    const singleLine = await post("/api/vouchers", {
      voucher_date: "2026-02-20",
      summary: "单条草稿测试",
      lines: [
        { account_id: 1, debit: 55 }
      ]
    });
    assert.equal(singleLine.status, "DRAFT");
    assert.equal(singleLine.lines.length, 1);

    const singleLineApproval = await fetch(`${baseUrl}/api/vouchers/${singleLine.id}/actions`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ action: "approve" })
    });
    assert.equal(singleLineApproval.status, 400);
    assert.match((await singleLineApproval.json()).error, /至少需要两条录入/);
  });

  test("creates and approves balanced vouchers", async () => {
    const created = await post("/api/vouchers", {
      voucher_date: "2026-02-21",
      summary: "TDD 平衡凭证",
      lines: [
        { account_id: 1, debit: 88 },
        { account_id: 2, credit: 88 }
      ]
    });
    assert.equal(created.status, "DRAFT");
    assert.equal(created.totals.difference, 0);
    const approved = await post(`/api/vouchers/${created.id}/actions`, { action: "approve" });
    assert.equal(approved.status, "APPROVED");
  });

  test("preserves separate voucher lines for the same account", async () => {
    const created = await post("/api/vouchers", {
      voucher_date: "2026-02-23",
      summary: "同科目多行测试",
      lines: [
        { account_id: 1, summary: "同科目第一行", debit: 10 },
        { account_id: 1, summary: "同科目第二行", debit: 20 }
      ]
    });
    assert.equal(created.lines.length, 2);
    assert.deepEqual(created.lines.map((line) => line.account_id), [1, 1]);
    assert.deepEqual(created.lines.map((line) => line.summary), ["同科目第一行", "同科目第二行"]);

    const vouchers = await get("/api/vouchers");
    const listed = vouchers.find((voucher) => voucher.id === created.id);
    assert.ok(listed);
    assert.equal(listed.lines.length, 2);
    assert.deepEqual(listed.lines.map((line) => line.summary), ["同科目第一行", "同科目第二行"]);
  });

  test("supports custom cash categories", async () => {
    const created = await post("/api/cash-categories", {
      name: "样品费",
      direction: "OUTFLOW",
      keywords: "样品,打样",
      description: "样品和打样费用"
    });
    assert.equal(created.name, "样品费");
    const categories = await get("/api/cash-categories");
    assert.ok(categories.some((item) => item.name === "样品费"));
  });

  test("manages cash accounts with duplicate checks, ordering, and readonly balance edits", async () => {
    const created = await post("/api/bank-accounts", {
      name: "京东商城资金账户",
      account_type: "ECOMMERCE",
      keywords: "JD"
    });
    assert.equal(created.name, "京东商城资金账户");
    assert.equal(created.current_balance, 0);

    const duplicate = await rawPost("/api/bank-accounts", {
      name: "京东商城资金账户",
      account_type: "ECOMMERCE"
    });
    assert.equal(duplicate.status, 400);

    const updated = await put(`/api/bank-accounts/${created.id}`, {
      name: "京东旗舰店资金账户",
      keywords: "JD-STORE",
      current_balance: 99999,
      account_type: "BANK"
    });
    assert.equal(updated.name, "京东旗舰店资金账户");
    assert.equal(updated.keywords, "JD-STORE");
    assert.equal(updated.current_balance, 0);
    assert.equal(updated.account_type, "ECOMMERCE");

    const accounts = await get("/api/bank-accounts");
    const reordered = await put("/api/bank-accounts/reorder", {
      ids: [created.id, ...accounts.filter((account) => account.id !== created.id).map((account) => account.id)]
    });
    assert.equal(reordered[0].id, created.id);
  });

  test("editing cash categories syncs entry labels and direction validation", async () => {
    const account = (await get("/api/bank-accounts"))[0];
    const category = await post("/api/cash-categories", {
      name: "京东商城",
      direction: "BOTH",
      keywords: "京东"
    });
    const entry = await post("/api/cash-entries", {
      bank_account_id: account.id,
      transaction_date: "2026-02-20",
      direction: "INFLOW",
      category: category.name,
      counterparty: "京东",
      amount: 128
    });
    assert.equal(entry.category, "京东商城");

    const updated = await put(`/api/cash-categories/${category.id}`, {
      name: "京东商城回款",
      direction: "INFLOW",
      keywords: "京东回款"
    });
    assert.equal(updated.name, "京东商城回款");

    const entries = await get("/api/cash-entries");
    assert.equal(entries.find((row) => row.id === entry.id).category, "京东商城回款");

    const invalidDirection = await rawPost("/api/cash-entries", {
      bank_account_id: account.id,
      transaction_date: "2026-02-21",
      direction: "OUTFLOW",
      category: "京东商城回款",
      amount: 10
    });
    assert.equal(invalidDirection.status, 400);

    const deleted = await del(`/api/cash-categories/${category.id}`);
    assert.equal(deleted.fallback_category, "待人工确认");
    const afterDelete = await get("/api/cash-entries");
    assert.equal(afterDelete.find((row) => row.id === entry.id).category, "待人工确认");
  });

  test("previews import rows with keyword classification", async () => {
    const preview = await post("/api/imports/preview", {
      csvText: "交易日期,摘要,收支,金额\n2026-02-01,货款收入 测试客户,收入,1000\n2026-02-02,拼多多费用,支出,80"
    });
    assert.equal(preview.totalRows, 2);
    assert.equal(preview.validRows, 2);
    assert.equal(preview.rows[0].mapped.category, "货款收入");
    assert.equal(preview.rows[1].mapped.category, "平台费用");
  });

  test("tax summary exposes calculation logic", async () => {
    const tax = await get("/api/tax");
    assert.ok(tax.outputVat > 0);
    assert.ok(Array.isArray(tax.logic));
    assert.ok(tax.logic.some((item) => item.includes("一般纳税人")));
  });

  test("seed data covers core business scenes", async () => {
    const [cashEntries, invoices, movements, assets, payroll] = await Promise.all([
      get("/api/cash-entries"),
      get("/api/invoices"),
      get("/api/inventory/movements"),
      get("/api/fixed-assets"),
      get("/api/payroll")
    ]);
    const cashCategories = new Set(cashEntries.map((row) => row.category));
    ["货款收入", "采购货款", "平台费用", "平台保证金", "员工报销", "工资", "税费", "股东借款", "运费", "内部转账"].forEach((category) => {
      assert.ok(cashCategories.has(category), `missing cash category: ${category}`);
    });
    const invoiceTypes = new Set(invoices.map((row) => row.invoice_type));
    ["OUTPUT", "INPUT", "RED", "NO_TICKET"].forEach((type) => assert.ok(invoiceTypes.has(type), `missing invoice type: ${type}`));
    const movementTypes = new Set(movements.map((row) => row.movement_type));
    ["PURCHASE_IN", "PRODUCTION_ISSUE", "FINISHED_IN", "SALES_OUT"].forEach((type) => assert.ok(movementTypes.has(type), `missing movement: ${type}`));
    assert.ok(assets.length >= 1);
    assert.ok(payroll.employees.length >= 3);
    assert.ok(payroll.lines.length >= 3);
  });

  test("project todo tool tracks standardized brownfield delivery work", async () => {
    const initialTasks = await get("/api/project/tasks");
    assert.ok(initialTasks.length >= 12);
    assert.ok(initialTasks.some((task) => task.phase === "P0" && task.title.includes("迁移")));
    assert.ok(initialTasks.some((task) => task.phase === "P1" && task.module === "总账"));

    const created = await post("/api/project/tasks", {
      phase: "P0",
      module: "测试体系",
      title: "补充前端白屏回归测试",
      description: "每个一级导航必须有浏览器冒烟测试。",
      priority: "HIGH",
      status: "TODO",
      acceptance_criteria: "点击任意一级导航不白屏，控制台无应用错误。",
      test_case: "browser-smoke:navigation"
    });
    assert.equal(created.title, "补充前端白屏回归测试");
    assert.equal(created.status, "TODO");

    const updated = await patch(`/api/project/tasks/${created.id}`, { status: "IN_PROGRESS" });
    assert.equal(updated.status, "IN_PROGRESS");

    const stats = await get("/api/project/stats");
    assert.ok(stats.total >= initialTasks.length + 1);
    assert.ok(stats.byStatus.IN_PROGRESS >= 1);
  });

  test("finance SaaS navigation excludes engineering project management", () => {
    const appSource = fs.readFileSync(path.join(root, "src", "App.jsx"), "utf8");
    const navBlock = appSource.match(/const navItems = \[[\s\S]*?\];/)?.[0] || "";
    assert.doesNotMatch(navBlock, /key:\s*"project"/);
    assert.doesNotMatch(navBlock, /项目管理/);
    assert.match(appSource, /class ErrorBoundary/);
    ["/periods", "/warehouses", "/inventory/warehouse-balances", "/fixed-assets/depreciation-vouchers", "/payroll/"].forEach((needle) => {
      assert.ok(appSource.includes(needle), `frontend missing ${needle}`);
    });
    ["/credit-policy", "/credit-status", "/inventory/alerts", "/alert-rule"].forEach((needle) => {
      assert.ok(appSource.includes(needle), `frontend missing ${needle}`);
    });
    ["/approval-requests", "/verify"].forEach((needle) => {
      assert.ok(appSource.includes(needle), `frontend missing ${needle}`);
    });
  });

  test("P0/P1 finance foundation todos have working thin-slice APIs", async () => {
    const migrations = await get("/api/system/migrations");
    assert.ok(migrations.some((row) => row.version === "001"));

    const openingCheck = await get("/api/opening-balances/check");
    assert.equal(openingCheck.isBalanced, true);

    const accounts = await get("/api/accounts");
    const bank = accounts.find((account) => account.code === "1002");
    const payable = accounts.find((account) => account.code === "2202");
    const template = await post("/api/voucher-templates", {
      code: "TDD_PAY_SUPPLIER",
      name: "TDD 支付供应商",
      source_type: "PAYMENT",
      template: {
        lines: [
          { account_code: "2202", summary: "支付供应商", debit: "amount", credit: 0 },
          { account_code: "1002", summary: "银行付款", debit: 0, credit: "amount" }
        ]
      }
    });
    const generatedVoucher = await post(`/api/voucher-templates/${template.id}/generate`, {
      amount: 1234,
      summary: "TDD 模板生成付款凭证",
      voucher_date: "2026-02-22",
      source_id: "test-template"
    });
    assert.equal(generatedVoucher.totals.difference, 0);
    assert.ok(generatedVoucher.lines.some((line) => line.account_id === bank.id || line.account_id === payable.id));

    const bankAccounts = await get("/api/bank-accounts");
    const reconciliation = await post("/api/reconciliations/bank", {
      account_id: bankAccounts[0].id,
      statement_date: "2026-02-28",
      bank_balance: bankAccounts[0].current_balance + 88
    });
    assert.equal(reconciliation.status, "OPEN");
    const adjustment = await get(`/api/reconciliations/${reconciliation.id}/adjustment`);
    assert.equal(adjustment.difference, 88);

    const invoiceDuplicate = await rawPost("/api/invoices", {
      invoice_no: "330126020000001",
      invoice_type: "OUTPUT",
      invoice_form: "数电票",
      issue_date: "2026-02-22",
      amount_ex_tax: 100,
      tax_rate: 0.13,
      status: "已开具"
    });
    assert.equal(invoiceDuplicate.status, 409);

    const taxSnapshot = await post("/api/tax/snapshots", { period: "2026-02" });
    assert.equal(taxSnapshot.period, "2026-02");
    assert.ok(taxSnapshot.snapshot.vatPayable !== undefined);
  });

  test("P2-P6 operating todos have working thin-slice APIs", async () => {
    const item = await post("/api/inventory/items", {
      sku: "TDD-FINISHED-001",
      name: "TDD 户外测试成品",
      item_type: "FINISHED",
      unit: "件",
      on_hand_qty: 10,
      avg_cost: 80,
      barcode: "TDD-BARCODE-001",
      batch_no: "BATCH-TDD",
      secondary_unit: "箱",
      conversion_rate: 4,
      attributes: { color: "黑色", platformSku: "PDD-TDD-001" }
    });
    assert.equal(item.extension.barcode, "TDD-BARCODE-001");

    const purchase = await post("/api/business-flows/purchase", {
      partner_code: "S001",
      item_id: item.id,
      quantity: 2,
      unit_price: 60,
      doc_date: "2026-02-23"
    });
    assert.equal(purchase.document.doc_type, "PURCHASE_ORDER");
    assert.ok(purchase.inventoryMovement.id);

    const sale = await post("/api/business-flows/sales", {
      partner_code: "C001",
      item_id: item.id,
      quantity: 1,
      unit_price: 188,
      doc_date: "2026-02-24"
    });
    assert.equal(sale.document.doc_type, "SALES_ORDER");
    assert.ok(sale.invoice.total_amount > 0);

    const settlement = await post("/api/ar-ap/settlements", {
      partner_id: sale.document.partner_id,
      invoice_id: sale.invoice.id,
      settlement_type: "RECEIVE",
      amount: 100,
      settlement_date: "2026-02-25"
    });
    assert.equal(settlement.status, "SETTLED");
    const statement = await get(`/api/ar-ap/statements/${sale.document.partner_id}`);
    assert.ok(statement.rows.some((row) => row.invoice_id === sale.invoice.id));

    const bom = await post("/api/manufacturing/boms", {
      product_item_id: item.id,
      bom_no: "BOM-TDD-001",
      name: "TDD 成品 BOM",
      lines: [{ component_item_id: item.id, quantity: 1 }]
    });
    assert.equal(bom.lines.length, 1);
    const workOrder = await post("/api/manufacturing/work-orders", {
      order_no: "WO-TDD-001",
      product_item_id: item.id,
      bom_id: bom.id,
      planned_qty: 3,
      start_date: "2026-02-26"
    });
    assert.equal(workOrder.status, "PLANNED");
    const cost = await post("/api/costing/production-runs", {
      period: "2026-02",
      work_order_id: workOrder.id,
      material_cost: 240,
      labor_cost: 90,
      overhead_cost: 60,
      finished_qty: 3
    });
    assert.equal(cost.unit_cost, 130);

    const outsourcing = await post("/api/outsourcing/orders", {
      order_no: "OUT-TDD-001",
      supplier_code: "S001",
      item_id: item.id,
      issue_qty: 2,
      received_qty: 2,
      processing_fee: 50
    });
    assert.equal(outsourcing.status, "RECEIVED");

    const platformPreview = await post("/api/ecommerce/imports/preview", {
      platform: "PDD",
      rows: [
        { order_no: "PDD-TDD-1", amount: 188, type: "订单收入" },
        { order_no: "PDD-TDD-1", amount: 8, type: "佣金" },
        { order_no: "PDD-TDD-2", amount: 20, type: "退款" }
      ]
    });
    assert.equal(platformPreview.summary.orderAmount, 188);
    assert.equal(platformPreview.summary.feeAmount, 8);
    const platformRecon = await post("/api/ecommerce/reconciliations", {
      platform: "PDD",
      period: "2026-02",
      order_amount: 188,
      refund_amount: 20,
      fee_amount: 8,
      cash_received: 160,
      invoice_amount: 188
    });
    assert.equal(platformRecon.difference, 0);

    const ownerDashboard = await get("/api/owner-dashboard");
    assert.ok(ownerDashboard.kpis.revenue >= 0);
    assert.ok(Array.isArray(ownerDashboard.drilldowns));

    const readiness = await get("/api/system/offline-readiness");
    assert.equal(readiness.ok, true);
    assert.ok(readiness.checks.some((check) => check.key === "backupDirectory"));
  });

  test("commercial controls enforce readonly permissions and closed accounting periods", async () => {
    const forbidden = await rawPost("/api/vouchers", {
      voucher_date: "2026-03-01",
      summary: "老板只读不允许写入",
      lines: [
        { account_id: 1, debit: 1 },
        { account_id: 2, credit: 1 }
      ]
    }, true, ownerToken);
    assert.equal(forbidden.status, 403);

    const close = await post("/api/periods/2026-03/close", {});
    assert.equal(close.status, "CLOSED");
    assert.ok(close.snapshot.riskCount >= 0);

    const closedVoucher = await rawPost("/api/vouchers", {
      voucher_date: "2026-03-26",
      summary: "已关账期间不允许新增",
      lines: [
        { account_id: 1, debit: 10 },
        { account_id: 2, credit: 10 }
      ]
    });
    assert.equal(closedVoucher.status, 400);
    const closedPayload = await closedVoucher.json();
    assert.match(closedPayload.error, /已关账/);

    const reopen = await post("/api/periods/2026-03/reopen", { reason: "TDD 继续测试" });
    assert.equal(reopen.status, "OPEN");
  });

  test("commercial accounting can generate asset depreciation and payroll accrual vouchers", async () => {
    const depreciation = await post("/api/fixed-assets/depreciation-vouchers", { period: "2026-02" });
    assert.equal(depreciation.voucher.status, "DRAFT");
    assert.equal(depreciation.voucher.totals.difference, 0);
    assert.ok(depreciation.totalDepreciation > 0);

    const payroll = await post("/api/payroll/1/accrual-voucher", {});
    assert.equal(payroll.voucher.status, "DRAFT");
    assert.equal(payroll.voucher.totals.difference, 0);
    assert.ok(payroll.totalGross > 0);
  });

  test("commercial inventory supports warehouse balances", async () => {
    const warehouse = await post("/api/warehouses", {
      code: "WH-TDD",
      name: "TDD 测试仓",
      location: "杭州"
    });
    const item = await post("/api/inventory/items", {
      sku: "TDD-WH-ITEM-001",
      name: "TDD 仓库测试物料",
      item_type: "RAW",
      unit: "kg",
      on_hand_qty: 0,
      avg_cost: 0
    });
    const movement = await post("/api/inventory/movements", {
      item_id: item.id,
      warehouse_id: warehouse.id,
      movement_date: "2026-03-02",
      movement_type: "PURCHASE_IN",
      quantity: 12,
      unit_cost: 5,
      batch_no: "LOT-TDD-001"
    });
    assert.equal(movement.warehouse_id, warehouse.id);
    const balances = await get(`/api/inventory/warehouse-balances?warehouse_id=${warehouse.id}`);
    assert.ok(balances.some((row) => row.item_id === item.id && row.quantity === 12 && row.batch_no === "LOT-TDD-001"));
  });

  test("commercial supply chain supports credit control, expense allocation, invoice matching and stock alerts", async () => {
    const partners = await get("/api/partners");
    const customer = partners.find((row) => row.code === "C001");
    const supplier = partners.find((row) => row.code === "S001");
    const items = await get("/api/inventory/items");
    const item = items.find((row) => row.sku === "FG-FOLDING-TABLE") || items[0];

    const policy = await post(`/api/partners/${customer.id}/credit-policy`, {
      credit_limit: 100,
      warning_threshold: 0.8
    });
    assert.equal(policy.credit_limit, 100);
    const creditStatus = await get(`/api/partners/${customer.id}/credit-status`);
    assert.equal(creditStatus.allowed, false);

    const blockedSale = await rawPost("/api/business-flows/sales", {
      partner_id: customer.id,
      item_id: item.id,
      quantity: 1,
      unit_price: 188,
      doc_date: "2026-03-05"
    });
    assert.equal(blockedSale.status, 400);
    assert.match((await blockedSale.json()).error, /信用额度/);

    const purchase = await post("/api/business-flows/purchase", {
      partner_id: supplier.id,
      item_id: item.id,
      quantity: 5,
      unit_price: 50,
      doc_date: "2026-03-06"
    });
    const allocation = await post(`/api/purchase-documents/${purchase.document.id}/expense-allocation`, {
      expense_amount: 30,
      method: "BY_AMOUNT"
    });
    assert.equal(allocation.totalAllocated, 30);
    assert.equal(allocation.lines.length, 1);

    const match = await post("/api/document-invoice-matches", {
      document_id: purchase.document.id,
      invoice_id: purchase.invoice.id,
      matched_amount: purchase.invoice.total_amount
    });
    assert.equal(match.status, "MATCHED");

    const alertRule = await post(`/api/inventory/items/${item.id}/alert-rule`, {
      min_qty: 999999,
      max_qty: 1000000
    });
    assert.equal(alertRule.min_qty, 999999);
    const alerts = await get("/api/inventory/alerts");
    assert.ok(alerts.some((row) => row.item_id === item.id && row.alert_type === "LOW_STOCK"));
  });

  test("commercial manufacturing, approval and backup verification workflows are traceable", async () => {
    const raw = await post("/api/inventory/items", {
      sku: "TDD-MRP-RAW-001",
      name: "TDD MRP 原料",
      item_type: "RAW",
      unit: "kg",
      on_hand_qty: 2,
      avg_cost: 10
    });
    const finished = await post("/api/inventory/items", {
      sku: "TDD-MRP-FG-001",
      name: "TDD MRP 成品",
      item_type: "FINISHED",
      unit: "件",
      on_hand_qty: 0,
      avg_cost: 0
    });
    const bom = await post("/api/manufacturing/boms", {
      product_item_id: finished.id,
      bom_no: "BOM-MRP-TDD-001",
      name: "TDD MRP BOM",
      lines: [{ component_item_id: raw.id, quantity: 3 }]
    });
    const workOrder = await post("/api/manufacturing/work-orders", {
      order_no: "WO-MRP-TDD-001",
      product_item_id: finished.id,
      bom_id: bom.id,
      planned_qty: 2,
      start_date: "2026-03-10"
    });
    const requirements = await get(`/api/manufacturing/work-orders/${workOrder.id}/material-requirements`);
    assert.equal(requirements.isComplete, false);
    assert.equal(requirements.lines[0].shortage_qty, 4);

    const completed = await post(`/api/manufacturing/work-orders/${workOrder.id}/complete`, {
      completed_qty: 2,
      completion_date: "2026-03-11",
      unit_cost: 88
    });
    assert.equal(completed.workOrder.status, "COMPLETED");
    assert.equal(completed.finishedMovement.quantity, 2);

    const approval = await post("/api/approval-requests", {
      request_type: "PERIOD_REOPEN",
      entity_type: "accounting_periods",
      entity_id: "2026-03",
      reason: "TDD 审批流"
    });
    assert.equal(approval.status, "PENDING");
    const approved = await post(`/api/approval-requests/${approval.id}/actions`, { action: "approve" });
    assert.equal(approved.status, "APPROVED");

    const backup = await post("/api/backups", {});
    const verification = await get(`/api/backups/${backup.id}/verify`);
    assert.equal(verification.exists, true);
    assert.ok(verification.sha256.length >= 32);
  });
});

async function waitForLogin() {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "NMD2026!" })
      });
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("server did not become ready");
}

async function get(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, { headers: authHeaders() });
  if (!response.ok) assert.fail(`${pathname} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function post(pathname, body, authenticated = true) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: authenticated ? authHeaders() : { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) assert.fail(`${pathname} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function rawPost(pathname, body, authenticated = true, overrideToken = token) {
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: authenticated ? authHeaders(overrideToken) : { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function put(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(body)
  });
  if (!response.ok) assert.fail(`${pathname} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function patch(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "PATCH",
    headers: authHeaders(),
    body: JSON.stringify(body)
  });
  if (!response.ok) assert.fail(`${pathname} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function del(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "DELETE",
    headers: authHeaders()
  });
  if (!response.ok) assert.fail(`${pathname} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

function authHeaders(currentToken = token) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${currentToken}`
  };
}

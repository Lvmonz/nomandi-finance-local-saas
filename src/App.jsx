import { Component, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Banknote,
  BarChart3,
  Boxes,
  Building2,
  Calculator,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  DatabaseBackup,
  Factory,
  FileDown,
  FileInput,
  FileText,
  Landmark,
  Lock,
  LogOut,
  PackagePlus,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserRoundCog,
  UsersRound,
  WalletCards,
  X
} from "lucide-react";
import { api, clearSession, getSessionUser, getToken, login } from "./api.js";

const navItems = [
  { key: "dashboard", label: "经营驾驶舱", icon: BarChart3 },
  { key: "setup", label: "账套初始化", icon: Building2 },
  { key: "accounts", label: "会计科目", icon: ClipboardList },
  { key: "vouchers", label: "凭证管理", icon: FileText },
  { key: "cash", label: "资金管理", icon: WalletCards },
  { key: "invoices", label: "发票管理", icon: ReceiptText },
  { key: "partners", label: "供应商管理", icon: UsersRound },
  { key: "inventory", label: "存货与成本", icon: Boxes },
  { key: "assets", label: "固定资产", icon: Factory },
  { key: "payroll", label: "工资报销", icon: Banknote },
  { key: "tax", label: "税费管理", icon: Calculator },
  { key: "reports", label: "财务报表", icon: Landmark },
  { key: "imports", label: "数据导入", icon: FileInput },
  { key: "risk", label: "风控检查", icon: ShieldCheck },
  { key: "admin", label: "权限审计", icon: UserRoundCog }
];

const typeOptions = [
  ["ASSET", "资产"],
  ["LIABILITY", "负债"],
  ["EQUITY", "权益"],
  ["REVENUE", "收入"],
  ["EXPENSE", "费用"],
  ["COST", "成本"]
];

const partnerTypes = [
  ["CUSTOMER", "客户"],
  ["SUPPLIER", "供应商"],
  ["PLATFORM", "平台"],
  ["EMPLOYEE", "员工"],
  ["SHAREHOLDER", "股东"],
  ["OTHER", "其他"]
];

const invoiceTypes = [
  ["OUTPUT", "销项"],
  ["INPUT", "进项"],
  ["RED", "红字"],
  ["NO_TICKET", "无票支出"]
];

const cashAccountTypes = [
  ["BANK", "银行"],
  ["CASH", "现金"],
  ["ALIPAY", "支付宝"],
  ["WECHAT", "微信"],
  ["ECOMMERCE", "电商平台"],
  ["DEPOSIT", "保证金"]
];

const cashDirectionOptions = [
  ["INFLOW", "收入"],
  ["OUTFLOW", "支出"]
];

const cashCategoryDirectionLabels = {
  BOTH: "通用",
  INFLOW: "收入",
  OUTFLOW: "支出"
};

const accountTypeLabels = Object.fromEntries(typeOptions);
const partnerTypeLabels = Object.fromEntries(partnerTypes);
const invoiceTypeLabels = Object.fromEntries(invoiceTypes);
const cashAccountTypeLabels = Object.fromEntries(cashAccountTypes);

export default function App() {
  return (
    <ErrorBoundary>
      <FinanceShell />
    </ErrorBoundary>
  );
}

function FinanceShell() {
  const [user, setUser] = useState(getSessionUser());
  const [active, setActive] = useHashView();
  const [meta, setMeta] = useState(null);

  useEffect(() => {
    const onLogout = () => setUser(null);
    window.addEventListener("nomandi:logout", onLogout);
    return () => window.removeEventListener("nomandi:logout", onLogout);
  }, []);

  useEffect(() => {
    if (!user) return;
    api("/meta").then(setMeta).catch(() => {});
  }, [user]);

  if (!user) return <LoginScreen onLogin={setUser} />;

  const CurrentIcon = navItems.find((item) => item.key === active)?.icon || BarChart3;
  const title = navItems.find((item) => item.key === active)?.label || "经营驾驶舱";

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand-block">
          <div className="brand-mark">N</div>
          <div>
            <strong>Nomandi Finance</strong>
            <span>本地财务 SaaS</span>
          </div>
        </div>
        <nav className="nav-list">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button className={active === item.key ? "nav-item active" : "nav-item"} key={item.key} onClick={() => setActive(item.key)} title={item.label}>
                <Icon size={18} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="title-row">
            <CurrentIcon size={22} />
            <div>
              <h1>{title}</h1>
              <p>{meta?.company?.name || "杭州诺漫迪户外科技有限公司"} · {meta?.accountingSet?.accounting_standard || "小企业会计准则"}</p>
            </div>
          </div>
          <div className="top-actions">
            <span className="user-pill">{user.display_name} · {user.role_name}</span>
            <button className="icon-button" onClick={() => window.location.reload()} title="刷新"><RefreshCw size={17} /></button>
            <button className="icon-button" onClick={() => { clearSession(); setUser(null); }} title="退出"><LogOut size={17} /></button>
          </div>
        </header>
        <ViewRouter active={active} meta={meta} setMeta={setMeta} />
      </main>
    </div>
  );
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Nomandi UI error", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="fatal-screen">
        <div className="fatal-panel">
          <h1>页面加载异常</h1>
          <p>当前页面遇到异常，数据没有被自动修改。可以刷新页面或返回经营驾驶舱继续操作。</p>
          <button className="primary-button" onClick={() => { window.location.hash = "/dashboard"; window.location.reload(); }}>
            <RefreshCw size={16} />返回经营驾驶舱
          </button>
        </div>
      </div>
    );
  }
}

function useHashView() {
  const initial = window.location.hash.replace("#/", "") || "dashboard";
  const [view, setView] = useState(initial);
  const setHashView = (next) => {
    window.location.hash = `/${next}`;
    setView(next);
  };
  useEffect(() => {
    const onHash = () => setView(window.location.hash.replace("#/", "") || "dashboard");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return [view, setHashView];
}

function ViewRouter({ active, meta, setMeta }) {
  const common = { meta };
  if (active === "setup") return <SetupPage meta={meta} setMeta={setMeta} />;
  if (active === "accounts") return <AccountsPage />;
  if (active === "vouchers") return <VouchersPage />;
  if (active === "cash") return <CashPage />;
  if (active === "invoices") return <InvoicesPage />;
  if (active === "partners") return <PartnersPage />;
  if (active === "inventory") return <InventoryPage />;
  if (active === "assets") return <AssetsPage />;
  if (active === "payroll") return <PayrollPage />;
  if (active === "tax") return <TaxPage />;
  if (active === "reports") return <ReportsPage />;
  if (active === "imports") return <ImportsPage />;
  if (active === "risk") return <RiskPage />;
  if (active === "admin") return <AdminPage />;
  return <DashboardPage {...common} />;
}

function LoginScreen({ onLogin }) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("NMD2026!");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const payload = await login(username, password);
      onLogin(payload.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-panel">
        <div className="brand-block login-brand">
          <div className="brand-mark">N</div>
          <div>
            <strong>Nomandi Finance</strong>
            <span>本地部署财务 SaaS</span>
          </div>
        </div>
        <h1>杭州诺漫迪户外科技有限公司</h1>
        <p>小企业会计准则 · 制造销售电商一体化账套</p>
        <form onSubmit={submit} className="form-grid one">
          <label>用户名<input value={username} onChange={(e) => setUsername(e.target.value)} /></label>
          <label>密码<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {error ? <div className="error-line">{error}</div> : null}
          <button className="primary-button" disabled={loading}><Lock size={16} />{loading ? "登录中" : "进入系统"}</button>
        </form>
      </div>
    </div>
  );
}

function DashboardPage() {
  const { data, loading, reload } = useData("/dashboard");
  if (loading || !data) return <Loading />;
  const kpis = [
    ["资金余额", data.kpis.cash, "银行、现金、平台账户合计"],
    ["本期收入", data.kpis.revenue, "已审核凭证收入科目"],
    ["本期利润", data.kpis.profit, "收入减成本费用"],
    ["应收余额", data.kpis.receivable, "1122 应收账款"],
    ["应付余额", data.kpis.payable, "2202 应付账款"],
    ["存货价值", data.kpis.inventory, "移动加权库存金额"]
  ];
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title">
          <h2>经营总览</h2>
          <p>基于已审核凭证、资金流水、发票和库存台账实时计算</p>
        </div>
        <button className="secondary-button" onClick={reload}><RefreshCw size={16} />刷新</button>
      </div>
      <div className="kpi-grid">
        {kpis.map(([label, value, hint]) => <MetricCard key={label} label={label} value={value} hint={hint} />)}
      </div>
      <div className="split-grid">
        <Panel title="最近资金流水" action={<ExportLink entity="cash" />}>
          <DataTable
            rows={data.latestCash}
            columns={[
              ["transaction_date", "日期"],
              ["account_name", "账户"],
              ["category", "分类"],
              ["counterparty", "对方"],
              ["amount", "金额", moneyCell],
              ["balance_after", "余额", moneyCell]
            ]}
          />
        </Panel>
        <Panel title="风险提示" action={<span className="badge danger">{data.kpis.riskCount} 项</span>}>
          <RiskList risks={data.risks} compact />
        </Panel>
      </div>
      <Panel title="最近凭证" action={<ExportLink entity="vouchers" />}>
        <DataTable
          rows={data.latestVouchers}
          columns={[
            ["voucher_date", "日期"],
            ["number", "凭证号"],
            ["summary", "摘要"],
            ["status", "状态", statusCell],
            ["source_type", "来源"]
          ]}
        />
      </Panel>
    </section>
  );
}

function SetupPage({ meta, setMeta }) {
  const { data, loading, reload } = useData("/company");
  const { data: periods = [], reload: reloadPeriods } = useData("/periods");
  const [form, setForm] = useState(null);
  useEffect(() => {
    if (data) setForm({ company: data.company, accountingSet: data.accountingSet });
  }, [data]);
  async function save() {
    const saved = await api("/company", { method: "PUT", body: form });
    setMeta({ ...(meta || {}), company: saved.company, accountingSet: saved.accountingSet });
    reload();
  }
  async function closePeriod(period) {
    await api(`/periods/${period}/close`, { method: "POST", body: {} });
    reloadPeriods();
  }
  async function reopenPeriod(period) {
    await api(`/periods/${period}/reopen`, { method: "POST", body: { reason: "前端反关账" } });
    reloadPeriods();
  }
  if (loading || !form) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title">
          <h2>账套参数</h2>
          <p>内置账套可直接使用，也可调整纳税人类型、启用期间和公司资料</p>
        </div>
        <button className="primary-button" onClick={save}><Save size={16} />保存账套</button>
      </div>
      <Panel title="公司信息">
        <div className="form-grid">
          <Field label="公司名称" value={form.company.name} onChange={(v) => setNested(setForm, "company.name", v)} />
          <Field label="统一社会信用代码" value={form.company.unified_social_credit_code} onChange={(v) => setNested(setForm, "company.unified_social_credit_code", v)} />
          <Field label="注册资本" type="number" value={form.company.registered_capital} onChange={(v) => setNested(setForm, "company.registered_capital", Number(v))} />
          <Field label="法定代表人" value={form.company.legal_representative || ""} onChange={(v) => setNested(setForm, "company.legal_representative", v)} />
          <label className="wide">经营范围<textarea rows={5} value={form.company.business_scope || ""} onChange={(e) => setNested(setForm, "company.business_scope", e.target.value)} /></label>
        </div>
      </Panel>
      <Panel title="账套设置">
        <div className="form-grid">
          <Field label="会计准则" value={form.accountingSet.accounting_standard} onChange={(v) => setNested(setForm, "accountingSet.accounting_standard", v)} />
          <label>纳税人类型
            <select value={form.accountingSet.taxpayer_type} onChange={(e) => setNested(setForm, "accountingSet.taxpayer_type", e.target.value)}>
              <option value="SMALL_SCALE">小规模纳税人</option>
              <option value="GENERAL">一般纳税人</option>
            </select>
          </label>
          <Field label="会计年度开始" type="date" value={form.accountingSet.fiscal_year_start} onChange={(v) => setNested(setForm, "accountingSet.fiscal_year_start", v)} />
          <Field label="会计年度结束" type="date" value={form.accountingSet.fiscal_year_end} onChange={(v) => setNested(setForm, "accountingSet.fiscal_year_end", v)} />
          <Field label="本位币" value={form.accountingSet.base_currency} onChange={(v) => setNested(setForm, "accountingSet.base_currency", v)} />
          <Field label="启用期间" value={form.accountingSet.enabled_period} onChange={(v) => setNested(setForm, "accountingSet.enabled_period", v)} />
          <Field label="当前期间" value={form.accountingSet.current_period} onChange={(v) => setNested(setForm, "accountingSet.current_period", v)} />
        </div>
      </Panel>
      <Panel title="会计期间控制">
        <div className="inline-form">
          <button className="secondary-button" onClick={() => closePeriod(form.accountingSet.current_period)}><Lock size={16} />关账当前期间</button>
          <button className="secondary-button" onClick={() => reopenPeriod(form.accountingSet.current_period)}><RefreshCw size={16} />反关账当前期间</button>
        </div>
        <DataTable rows={periods} columns={[
          ["period", "期间"],
          ["status", "状态", (v) => v === "CLOSED" ? <span className="badge ok">已关账</span> : <span className="badge warn">开放</span>],
          ["closed_at", "关账时间"],
          ["reopened_at", "反关账时间"]
        ]} />
      </Panel>
    </section>
  );
}

function AccountsPage() {
  const { data = [], loading, reload } = useData("/accounts");
  const [form, setForm] = useState({ code: "", name: "", type: "ASSET", normal_balance: "DEBIT", auxiliary_dimensions: [] });
  async function submit(event) {
    event.preventDefault();
    await api("/accounts", { method: "POST", body: form });
    setForm({ code: "", name: "", type: "ASSET", normal_balance: "DEBIT", auxiliary_dimensions: [] });
    reload();
  }
  async function toggle(row) {
    await api(`/accounts/${row.id}`, { method: "PUT", body: { ...row, is_enabled: row.is_enabled ? 0 : 1 } });
    reload();
  }
  if (loading) return <Loading />;
  return (
    <CrudLayout
      title="会计科目"
      subtitle="预置小企业会计准则常用科目，支持辅助核算和启停用"
      action={<ExportLink entity="accounts" />}
      form={(
        <form onSubmit={submit} className="form-grid one">
          <Field label="科目编码" value={form.code} onChange={(v) => setForm({ ...form, code: v })} required />
          <Field label="科目名称" value={form.name} onChange={(v) => setForm({ ...form, name: v })} required />
          <label>科目类型<select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{typeOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>余额方向<select value={form.normal_balance} onChange={(e) => setForm({ ...form, normal_balance: e.target.value })}><option value="DEBIT">借方</option><option value="CREDIT">贷方</option></select></label>
          <Field label="辅助维度" value={form.auxiliary_dimensions.join(",")} onChange={(v) => setForm({ ...form, auxiliary_dimensions: v.split(",").map((item) => item.trim()).filter(Boolean) })} />
          <button className="primary-button"><Plus size={16} />新增科目</button>
        </form>
      )}
    >
      <DataTable
        rows={data}
        columns={[
          ["code", "编码"],
          ["name", "名称"],
          ["type", "类型", (v) => accountTypeLabels[v] || v],
          ["normal_balance", "方向", (v) => v === "DEBIT" ? "借方" : "贷方"],
          ["auxiliary_dimensions", "辅助核算", (v) => Array.isArray(v) ? v.join(" / ") : ""],
          ["is_enabled", "状态", (v) => v ? <span className="badge ok">启用</span> : <span className="badge muted">停用</span>],
          ["id", "操作", (_, row) => <button className="text-button" onClick={() => toggle(row)}>{row.is_enabled ? "停用" : "启用"}</button>]
        ]}
      />
    </CrudLayout>
  );
}

function VouchersPage() {
  const { data: voucherData, loading, reload } = useData("/vouchers");
  const { data: accountData } = useData("/accounts");
  const vouchers = voucherData ?? [];
  const accounts = accountData ?? [];
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const [form, setForm] = useState(newVoucherForm());
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const totalDebit = form.lines.reduce((sum, line) => sum + Number(line.debit || 0), 0);
  const totalCredit = form.lines.reduce((sum, line) => sum + Number(line.credit || 0), 0);
  useEffect(() => {
    if (feedback?.type === "error") setFeedback(null);
  }, [form]);
  async function submit(event) {
    event.preventDefault();
    const validationError = validateVoucherForm(form, accountById);
    if (validationError) {
      setFeedback({ type: "error", text: validationError });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const created = await api("/vouchers", { method: "POST", body: voucherPayload(form) });
      setForm(newVoucherForm());
      await reload();
      setFeedback({ type: "success", text: `已新增 ${created.number}，凭证列表已刷新。` });
    } catch (err) {
      setFeedback({ type: "error", text: `新增录入失败：${err.message}` });
    } finally {
      setSaving(false);
    }
  }
  async function action(id, actionName) {
    setFeedback(null);
    try {
      await api(`/vouchers/${id}/actions`, { method: "POST", body: { action: actionName } });
      await reload();
    } catch (err) {
      const actionLabel = actionName === "approve" ? "审核通过" : actionName === "unapprove" ? "撤销审核" : "作废";
      setFeedback({ type: "error", text: `${actionLabel}失败：${err.message}` });
    }
  }
  if (loading) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title">
          <h2>凭证管理</h2>
          <p>新增凭证必须借贷平衡；审核后进入总账和报表</p>
        </div>
        <ExportLink entity="vouchers" />
      </div>
      <Panel title="新增记账凭证">
        <form onSubmit={submit} className="voucher-form">
          <div className="form-grid">
            <Field label="凭证日期" type="date" value={form.voucher_date} onChange={(v) => setForm({ ...form, voucher_date: v })} />
            <Field label="摘要" value={form.summary} onChange={(v) => setForm({ ...form, summary: v })} />
            <Field label="来源类型" value={form.source_type} onChange={(v) => setForm({ ...form, source_type: v })} />
          </div>
          <div className="voucher-lines">
            {form.lines.map((line, index) => {
              const selectedAccount = accountById.get(Number(line.account_id));
              const debitLocked = selectedAccount?.normal_balance === "CREDIT";
              const creditLocked = selectedAccount?.normal_balance === "DEBIT";
              return (
                <div className="voucher-line" key={index}>
                  <select
                    value={line.account_id}
                    onChange={(e) => {
                      const accountId = e.target.value ? Number(e.target.value) : "";
                      const account = accountById.get(accountId);
                      updateLine(setForm, index, {
                        account_id: accountId,
                        debit: account?.normal_balance === "CREDIT" ? "" : line.debit,
                        credit: account?.normal_balance === "DEBIT" ? "" : line.credit
                      });
                    }}
                  >
                    <option value="">选择科目</option>
                    {accounts.filter((account) => account.is_enabled).map((account) => <option key={account.id} value={account.id}>{account.code} {account.name}</option>)}
                  </select>
                  <input placeholder="摘要" value={line.summary} onChange={(e) => updateLine(setForm, index, { summary: e.target.value })} />
                  <input
                    type="number"
                    step="0.01"
                    placeholder="借方"
                    value={line.debit}
                    disabled={debitLocked}
                    title={debitLocked ? "该科目方向为贷方，借方不可录入" : "借方金额"}
                    onChange={(e) => updateLine(setForm, index, { debit: e.target.value, credit: e.target.value ? "" : line.credit })}
                  />
                  <input
                    type="number"
                    step="0.01"
                    placeholder="贷方"
                    value={line.credit}
                    disabled={creditLocked}
                    title={creditLocked ? "该科目方向为借方，贷方不可录入" : "贷方金额"}
                    onChange={(e) => updateLine(setForm, index, { credit: e.target.value, debit: e.target.value ? "" : line.debit })}
                  />
                  <button
                    type="button"
                    className="icon-button line-delete-button"
                    title="删除录入"
                    disabled={form.lines.length <= 1}
                    onClick={() => removeLine(setForm, index)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="voucher-footer">
            <button type="button" className="secondary-button" onClick={() => setForm({ ...form, lines: [...form.lines, { account_id: "", summary: "", debit: "", credit: "" }] })}><Plus size={16} />增加录入</button>
            <span className={Math.abs(totalDebit - totalCredit) < 0.005 && totalDebit > 0 ? "balance-ok" : "balance-draft"}>
              借方 {money(totalDebit)} / 贷方 {money(totalCredit)} / 录入差额 {money(totalDebit - totalCredit)}
            </span>
            <button className="primary-button" disabled={saving}><Save size={16} />新增录入</button>
          </div>
          {feedback ? <div className={feedback.type === "error" ? "error-line" : "success-line"}>{feedback.text}</div> : null}
        </form>
      </Panel>
      <Panel title="凭证列表">
        <DataTable
          rows={vouchers}
          columns={[
            ["voucher_date", "日期"],
            ["number", "凭证号"],
            ["summary", "摘要"],
            ["lines", "分录明细", voucherLinesCell],
            ["totals", "借方", (v) => money(v.debit)],
            ["totals", "贷方", (v) => money(v.credit)],
            ["status", "状态", statusCell],
            ["source_type", "来源"],
            ["id", "操作", (_, row) => (
              <div className="row-actions">
                {row.status === "DRAFT" ? <button className="text-button" onClick={() => action(row.id, "approve")}>审核通过</button> : null}
                {row.status === "APPROVED" ? <button className="text-button" onClick={() => action(row.id, "unapprove")}>撤销审核</button> : null}
                {row.status !== "VOID" ? <button className="text-button danger-text" onClick={() => action(row.id, "void")}>作废</button> : null}
              </div>
            )]
          ]}
        />
      </Panel>
    </section>
  );
}

function CashPage() {
  const { data: accountData, reload: reloadAccounts } = useData("/bank-accounts");
  const { data: entryData, loading, reload } = useData("/cash-entries");
  const { data: categoryData, reload: reloadCategories } = useData("/cash-categories");
  const accounts = accountData ?? [];
  const entries = entryData ?? [];
  const categories = categoryData ?? [];
  const [form, setForm] = useState({ bank_account_id: "", transaction_date: today(), direction: "INFLOW", category: "货款收入", counterparty: "", amount: "", memo: "" });
  const [accountForm, setAccountForm] = useState({ name: "", account_type: "BANK", keywords: "" });
  const [editingAccountId, setEditingAccountId] = useState(null);
  const [accountEditForm, setAccountEditForm] = useState({ name: "", keywords: "" });
  const [categoryForm, setCategoryForm] = useState({ name: "", direction: "BOTH", keywords: "", description: "" });
  const [editingCategoryId, setEditingCategoryId] = useState(null);
  const [accountError, setAccountError] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [entryError, setEntryError] = useState("");

  useEffect(() => {
    if (!categories.length) return;
    setForm((current) => normalizeCashEntryForm(current, categories));
  }, [categories]);

  const selectedCategory = categories.find((category) => category.name === form.category);
  const quickDirectionOptions = cashDirectionsForCategory(selectedCategory);

  function changeCashCategory(categoryName) {
    const category = categories.find((item) => item.name === categoryName);
    const options = cashDirectionsForCategory(category);
    setForm((current) => ({
      ...current,
      category: categoryName,
      direction: options.some(([value]) => value === current.direction) ? current.direction : options[0][0]
    }));
  }

  async function submit(event) {
    event.preventDefault();
    setEntryError("");
    try {
      await api("/cash-entries", { method: "POST", body: { ...form, bank_account_id: Number(form.bank_account_id) } });
      setForm((current) => ({ ...current, amount: "", counterparty: "", memo: "" }));
      await Promise.all([reload(), reloadAccounts()]);
    } catch (err) {
      setEntryError(err.message);
    }
  }

  async function createAccount(event) {
    event.preventDefault();
    setAccountError("");
    const name = accountForm.name.trim();
    if (!name) {
      setAccountError("资金账户名称不能为空");
      return;
    }
    if (accounts.some((account) => account.name.trim().toLowerCase() === name.toLowerCase())) {
      setAccountError("同名资金账户已存在");
      return;
    }
    try {
      const created = await api("/bank-accounts", { method: "POST", body: { ...accountForm, name } });
      setAccountForm({ name: "", account_type: "BANK", keywords: "" });
      setForm((current) => current.bank_account_id ? current : { ...current, bank_account_id: created.id });
      await reloadAccounts();
    } catch (err) {
      setAccountError(err.message);
    }
  }

  function startEditAccount(account) {
    setAccountError("");
    setEditingAccountId(account.id);
    setAccountEditForm({ name: account.name, keywords: account.keywords || "" });
  }

  async function saveAccount(event) {
    event.preventDefault();
    if (!editingAccountId) return;
    setAccountError("");
    try {
      await api(`/bank-accounts/${editingAccountId}`, { method: "PUT", body: accountEditForm });
      setEditingAccountId(null);
      setAccountEditForm({ name: "", keywords: "" });
      await Promise.all([reloadAccounts(), reload()]);
    } catch (err) {
      setAccountError(err.message);
    }
  }

  async function moveAccount(accountId, delta) {
    const index = accounts.findIndex((account) => account.id === accountId);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= accounts.length) return;
    const next = [...accounts];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    setAccountError("");
    try {
      await api("/bank-accounts/reorder", { method: "PUT", body: { ids: next.map((account) => account.id) } });
      await reloadAccounts();
    } catch (err) {
      setAccountError(err.message);
    }
  }

  async function createCategory(event) {
    event.preventDefault();
    setCategoryError("");
    try {
      const category = await api("/cash-categories", { method: "POST", body: categoryForm });
      setCategoryForm({ name: "", direction: "BOTH", keywords: "", description: "" });
      setForm((current) => normalizeCashEntryForm({ ...current, category: category.name }, [...categories, category]));
      await Promise.all([reloadCategories(), reload()]);
    } catch (err) {
      setCategoryError(err.message);
    }
  }

  function startEditCategory(category) {
    setCategoryError("");
    setEditingCategoryId(category.id);
    setCategoryForm({
      name: category.name,
      direction: category.direction,
      keywords: category.keywords || "",
      description: category.description || ""
    });
  }

  function cancelEditCategory() {
    setEditingCategoryId(null);
    setCategoryForm({ name: "", direction: "BOTH", keywords: "", description: "" });
    setCategoryError("");
  }

  async function saveCategory(event) {
    event.preventDefault();
    if (!editingCategoryId) return;
    setCategoryError("");
    const before = categories.find((category) => category.id === editingCategoryId);
    try {
      const updated = await api(`/cash-categories/${editingCategoryId}`, { method: "PUT", body: categoryForm });
      setEditingCategoryId(null);
      setCategoryForm({ name: "", direction: "BOTH", keywords: "", description: "" });
      setForm((current) => before && current.category === before.name
        ? normalizeCashEntryForm({ ...current, category: updated.name }, categories.map((category) => category.id === updated.id ? updated : category))
        : current);
      await Promise.all([reloadCategories(), reload()]);
    } catch (err) {
      setCategoryError(err.message);
    }
  }

  async function deleteCategory() {
    if (!editingCategoryId) return;
    const before = categories.find((category) => category.id === editingCategoryId);
    if (!before || !window.confirm(`确认删除资金大类“${before.name}”？已有明细会转为“待人工确认”。`)) return;
    setCategoryError("");
    try {
      await api(`/cash-categories/${editingCategoryId}`, { method: "DELETE" });
      setEditingCategoryId(null);
      setCategoryForm({ name: "", direction: "BOTH", keywords: "", description: "" });
      setForm((current) => current.category === before.name ? { ...current, category: "" } : current);
      await Promise.all([reloadCategories(), reload()]);
    } catch (err) {
      setCategoryError(err.message);
    }
  }

  if (loading) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>资金账户</h2><p>银行、现金、支付宝、微信和电商平台账户统一管理</p></div>
        <ExportLink entity="cash" />
      </div>
      <form onSubmit={createAccount} className="inline-form account-create-form">
        <input placeholder="账户名称" value={accountForm.name} onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} />
        <select value={accountForm.account_type} onChange={(e) => setAccountForm({ ...accountForm, account_type: e.target.value })}>
          {cashAccountTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <input placeholder="关键词，如 JD、BANK" value={accountForm.keywords} onChange={(e) => setAccountForm({ ...accountForm, keywords: e.target.value })} />
        <button className="primary-button" type="submit"><Plus size={16} />新增账户</button>
      </form>
      {accountError ? <div className="error-line">{accountError}</div> : null}
      <div className="account-strip">
        {accounts.map((account, index) => (
          <div className={editingAccountId === account.id ? "account-tile editing" : "account-tile"} key={account.id}>
            <div className="account-tile-actions">
              <button className="icon-button mini-icon-button" type="button" onClick={() => moveAccount(account.id, -1)} disabled={index === 0} title="前移"><ArrowLeft size={14} /></button>
              <button className="icon-button mini-icon-button" type="button" onClick={() => moveAccount(account.id, 1)} disabled={index === accounts.length - 1} title="后移"><ArrowRight size={14} /></button>
              {editingAccountId === account.id ? null : <button className="icon-button mini-icon-button" type="button" onClick={() => startEditAccount(account)} title="修改账户"><Pencil size={14} /></button>}
            </div>
            {editingAccountId === account.id ? (
              <form className="account-tile-editor" onSubmit={saveAccount}>
                <input aria-label="账户名称" value={accountEditForm.name} onChange={(e) => setAccountEditForm({ ...accountEditForm, name: e.target.value })} />
                <input aria-label="关键词" value={accountEditForm.keywords} onChange={(e) => setAccountEditForm({ ...accountEditForm, keywords: e.target.value })} />
                <div className="mini-button-row">
                  <button className="primary-button" type="submit"><Save size={14} />保存</button>
                  <button className="secondary-button" type="button" onClick={() => setEditingAccountId(null)}><X size={14} />取消</button>
                </div>
              </form>
            ) : (
              <>
                <span>{account.keywords || account.account_type}</span>
                <strong>{account.name}</strong>
                <small>{cashAccountTypeLabels[account.account_type] || account.account_type}</small>
              </>
            )}
            <em>{money(account.current_balance)}</em>
          </div>
        ))}
      </div>
      <Panel title="资金流水大类">
        <form onSubmit={editingCategoryId ? saveCategory : createCategory} className="inline-form category-form">
          <input placeholder="大类名称" value={categoryForm.name} onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })} />
          <select value={categoryForm.direction} onChange={(e) => setCategoryForm({ ...categoryForm, direction: e.target.value })}>
            <option value="BOTH">收支通用</option>
            <option value="INFLOW">收入类</option>
            <option value="OUTFLOW">支出类</option>
          </select>
          <input placeholder="关键词，逗号分隔" value={categoryForm.keywords} onChange={(e) => setCategoryForm({ ...categoryForm, keywords: e.target.value })} />
          <button className="primary-button" type="submit">{editingCategoryId ? <Save size={16} /> : <Plus size={16} />}{editingCategoryId ? "保存大类" : "新增大类"}</button>
          {editingCategoryId ? <button className="secondary-button" type="button" onClick={cancelEditCategory}><X size={16} />取消</button> : null}
          {editingCategoryId ? <button className="secondary-button danger-text" type="button" onClick={deleteCategory}><Trash2 size={16} />删除</button> : null}
        </form>
        {categoryError ? <div className="error-line">{categoryError}</div> : null}
        <div className="category-chip-row">
          {categories.map((category) => (
            <button className={editingCategoryId === category.id ? "category-chip active" : "category-chip"} type="button" key={category.id} onClick={() => startEditCategory(category)}>
              <span>{category.name}</span>
              <em>{cashCategoryDirectionLabels[category.direction] || category.direction}</em>
              <Pencil size={12} />
            </button>
          ))}
        </div>
      </Panel>
      <CrudLayout
        title="资金流水"
        subtitle="录入收款、付款、退款、提现、手续费和平台费用"
        form={(
          <form onSubmit={submit} className="form-grid one">
            <label>账户<select value={form.bank_account_id} onChange={(e) => setForm({ ...form, bank_account_id: Number(e.target.value) })}><option value="">选择账户</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
            <Field label="日期" type="date" value={form.transaction_date} onChange={(v) => setForm({ ...form, transaction_date: v })} />
            <label>大类<select value={form.category} onChange={(e) => changeCashCategory(e.target.value)}>{categories.map((category) => <option key={category.id} value={category.name}>{category.name} · {cashCategoryDirectionLabels[category.direction] || category.direction}</option>)}</select></label>
            <label>方向<select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>{quickDirectionOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <Field label="对方" value={form.counterparty} onChange={(v) => setForm({ ...form, counterparty: v })} />
            <Field label="金额" type="number" value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} />
            <Field label="备注" value={form.memo} onChange={(v) => setForm({ ...form, memo: v })} />
            {entryError ? <div className="error-line">{entryError}</div> : null}
            <button className="primary-button"><Plus size={16} />新增流水</button>
          </form>
        )}
      >
        <DataTable
          rows={entries}
          columns={[
            ["transaction_date", "日期"],
            ["account_name", "账户"],
            ["direction", "收支", (v) => v === "INFLOW" ? <span className="badge ok">收入</span> : <span className="badge warn">支出</span>],
            ["category", "分类"],
            ["counterparty", "对方"],
            ["amount", "金额", moneyCell],
            ["balance_after", "余额", moneyCell],
            ["memo", "备注"]
          ]}
        />
      </CrudLayout>
    </section>
  );
}

function InvoicesPage() {
  const { data: invoiceData, loading, reload } = useData("/invoices");
  const { data: partnerData } = useData("/partners");
  const invoices = invoiceData ?? [];
  const partners = partnerData ?? [];
  const [form, setForm] = useState({ invoice_no: "", invoice_type: "OUTPUT", invoice_form: "数电专票", issue_date: today(), partner_id: "", amount_ex_tax: "", tax_rate: 0.13, status: "待认证", due_date: today(), memo: "" });
  async function submit(event) {
    event.preventDefault();
    await api("/invoices", { method: "POST", body: form });
    setForm({ ...form, invoice_no: "", amount_ex_tax: "", memo: "" });
    reload();
  }
  if (loading) return <Loading />;
  return (
    <CrudLayout
      title="发票台账"
      subtitle="销项、进项、数电票、专票、普票、红字和无票支出统一管理"
      action={<ExportLink entity="invoices" />}
      form={(
        <form onSubmit={submit} className="form-grid one">
          <Field label="发票号码" value={form.invoice_no} onChange={(v) => setForm({ ...form, invoice_no: v })} required />
          <label>类型<select value={form.invoice_type} onChange={(e) => setForm({ ...form, invoice_type: e.target.value })}>{invoiceTypes.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <Field label="票种" value={form.invoice_form} onChange={(v) => setForm({ ...form, invoice_form: v })} />
          <Field label="开票日期" type="date" value={form.issue_date} onChange={(v) => setForm({ ...form, issue_date: v })} />
          <label>供应商/客户<select value={form.partner_id} onChange={(e) => setForm({ ...form, partner_id: Number(e.target.value) })}><option value="">选择</option>{partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}</select></label>
          <Field label="不含税金额" type="number" value={form.amount_ex_tax} onChange={(v) => setForm({ ...form, amount_ex_tax: v })} />
          <Field label="税率" type="number" step="0.01" value={form.tax_rate} onChange={(v) => setForm({ ...form, tax_rate: Number(v) })} />
          <Field label="状态" value={form.status} onChange={(v) => setForm({ ...form, status: v })} />
          <Field label="到期日" type="date" value={form.due_date} onChange={(v) => setForm({ ...form, due_date: v })} />
          <button className="primary-button"><Plus size={16} />新增发票</button>
        </form>
      )}
    >
      <DataTable
        rows={invoices}
        columns={[
          ["issue_date", "日期"],
          ["invoice_no", "发票号"],
          ["invoice_type", "类型", (v) => invoiceTypeLabels[v] || v],
          ["invoice_form", "票种"],
          ["partner_name", "供应商/客户"],
          ["amount_ex_tax", "不含税", moneyCell],
          ["tax_amount", "税额", moneyCell],
          ["total_amount", "价税合计", moneyCell],
          ["status", "状态"]
        ]}
      />
    </CrudLayout>
  );
}

function PartnersPage() {
  const { data: partnerData, loading, reload } = useData("/partners");
  const data = partnerData ?? [];
  const [form, setForm] = useState({ code: "", name: "", partner_type: "CUSTOMER", tax_no: "", contact: "", phone: "", credit_days: 30 });
  const [creditForm, setCreditForm] = useState({ partner_id: "", credit_limit: "", warning_threshold: 0.8 });
  const [creditStatus, setCreditStatus] = useState(null);
  async function submit(event) {
    event.preventDefault();
    await api("/partners", { method: "POST", body: form });
    setForm({ code: "", name: "", partner_type: "CUSTOMER", tax_no: "", contact: "", phone: "", credit_days: 30 });
    reload();
  }
  async function saveCreditPolicy(event) {
    event.preventDefault();
    if (!creditForm.partner_id) return;
    await api(`/partners/${creditForm.partner_id}/credit-policy`, { method: "POST", body: creditForm });
    setCreditStatus(await api(`/partners/${creditForm.partner_id}/credit-status`));
  }
  if (loading) return <Loading />;
  return (
    <section className="content-stack">
      <CrudLayout
        title="供应商管理"
        subtitle="供应商、客户、平台、员工、股东和其他业务对象统一维护"
        action={<ExportLink entity="partners" />}
        form={(
          <form onSubmit={submit} className="form-grid one">
            <Field label="编码" value={form.code} onChange={(v) => setForm({ ...form, code: v })} />
            <Field label="名称" value={form.name} onChange={(v) => setForm({ ...form, name: v })} />
            <label>类型<select value={form.partner_type} onChange={(e) => setForm({ ...form, partner_type: e.target.value })}>{partnerTypes.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <Field label="税号" value={form.tax_no} onChange={(v) => setForm({ ...form, tax_no: v })} />
            <Field label="联系人" value={form.contact} onChange={(v) => setForm({ ...form, contact: v })} />
            <Field label="账期天数" type="number" value={form.credit_days} onChange={(v) => setForm({ ...form, credit_days: Number(v) })} />
            <button className="primary-button"><Plus size={16} />新增对象</button>
          </form>
        )}
      >
        <DataTable
          rows={data}
          columns={[
            ["code", "编码"],
            ["name", "名称"],
            ["partner_type", "类型", (v) => partnerTypeLabels[v] || v],
            ["tax_no", "税号"],
            ["contact", "联系人"],
            ["credit_days", "账期"],
            ["opening_balance", "期初", moneyCell],
            ["is_enabled", "状态", (v) => v ? <span className="badge ok">启用</span> : <span className="badge muted">停用</span>]
          ]}
        />
      </CrudLayout>
      <Panel title="客户信用控制">
        <form onSubmit={saveCreditPolicy} className="inline-form">
          <select value={creditForm.partner_id} onChange={async (e) => {
            const partnerId = e.target.value;
            setCreditForm({ ...creditForm, partner_id: partnerId });
            setCreditStatus(partnerId ? await api(`/partners/${partnerId}/credit-status`) : null);
          }}>
            <option value="">选择客户</option>
            {data.filter((partner) => partner.partner_type === "CUSTOMER").map((partner) => <option key={partner.id} value={partner.id}>{partner.code} {partner.name}</option>)}
          </select>
          <input placeholder="信用额度" value={creditForm.credit_limit} onChange={(e) => setCreditForm({ ...creditForm, credit_limit: e.target.value })} />
          <input placeholder="预警比例" value={creditForm.warning_threshold} onChange={(e) => setCreditForm({ ...creditForm, warning_threshold: Number(e.target.value) })} />
          <button className="primary-button"><ShieldCheck size={16} />保存信用政策</button>
        </form>
        {creditStatus ? <div className="statement compact">
          <div><span>信用额度</span><strong>{money(creditStatus.creditLimit)}</strong></div>
          <div><span>当前占用</span><strong>{money(creditStatus.currentExposure)}</strong></div>
          <div><span>状态</span><strong>{creditStatus.allowed ? "可继续赊销" : "超信用额度"}</strong></div>
        </div> : null}
      </Panel>
    </section>
  );
}

function InventoryPage() {
  const { data: itemData, loading, reload: reloadItems } = useData("/inventory/items");
  const { data: movementData, reload: reloadMovements } = useData("/inventory/movements");
  const { data: warehouseData, reload: reloadWarehouses } = useData("/warehouses");
  const { data: balanceData, reload: reloadBalances } = useData("/inventory/warehouse-balances");
  const { data: alertData, reload: reloadAlerts } = useData("/inventory/alerts");
  const items = itemData ?? [];
  const movements = movementData ?? [];
  const warehouses = warehouseData ?? [];
  const balances = balanceData ?? [];
  const alerts = alertData ?? [];
  const [form, setForm] = useState({ item_id: "", warehouse_id: "", batch_no: "", movement_date: today(), movement_type: "PURCHASE_IN", quantity: "", unit_cost: "", memo: "" });
  const [warehouseForm, setWarehouseForm] = useState({ code: "", name: "", location: "" });
  const [alertForm, setAlertForm] = useState({ item_id: "", min_qty: "", max_qty: "" });
  async function submit(event) {
    event.preventDefault();
    await api("/inventory/movements", { method: "POST", body: form });
    setForm({ ...form, quantity: "", unit_cost: "", memo: "" });
    reloadItems();
    reloadMovements();
    reloadBalances();
    reloadAlerts();
  }
  async function createWarehouse(event) {
    event.preventDefault();
    await api("/warehouses", { method: "POST", body: warehouseForm });
    setWarehouseForm({ code: "", name: "", location: "" });
    reloadWarehouses();
  }
  async function saveAlertRule(event) {
    event.preventDefault();
    await api(`/inventory/items/${alertForm.item_id}/alert-rule`, { method: "POST", body: alertForm });
    setAlertForm({ item_id: "", min_qty: "", max_qty: "" });
    reloadAlerts();
  }
  if (loading) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>存货与制造成本</h2><p>移动加权平均法，覆盖采购入库、生产领料、完工入库和销售出库</p></div>
        <ExportLink entity="inventory" />
      </div>
      <div className="split-grid">
        <Panel title="库存卡片">
          <DataTable rows={items} columns={[
            ["sku", "SKU"],
            ["name", "名称"],
            ["item_type", "类型"],
            ["on_hand_qty", "数量"],
            ["avg_cost", "平均成本", moneyCell],
            ["total_value", "库存金额", moneyCell]
          ]} />
        </Panel>
        <Panel title="新增收发存">
          <form onSubmit={submit} className="form-grid one">
            <label>存货<select value={form.item_id} onChange={(e) => setForm({ ...form, item_id: Number(e.target.value) })}><option value="">选择存货</option>{items.map((item) => <option key={item.id} value={item.id}>{item.sku} {item.name}</option>)}</select></label>
            <label>仓库<select value={form.warehouse_id} onChange={(e) => setForm({ ...form, warehouse_id: Number(e.target.value) })}><option value="">不指定仓库</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} {warehouse.name}</option>)}</select></label>
            <Field label="批次" value={form.batch_no} onChange={(v) => setForm({ ...form, batch_no: v })} />
            <Field label="日期" type="date" value={form.movement_date} onChange={(v) => setForm({ ...form, movement_date: v })} />
            <label>类型<select value={form.movement_type} onChange={(e) => setForm({ ...form, movement_type: e.target.value })}><option value="PURCHASE_IN">采购入库</option><option value="PRODUCTION_ISSUE">生产领料</option><option value="FINISHED_IN">完工入库</option><option value="SALES_OUT">销售出库</option><option value="ADJUSTMENT">调整</option></select></label>
            <Field label="数量" type="number" value={form.quantity} onChange={(v) => setForm({ ...form, quantity: v })} />
            <Field label="单位成本" type="number" value={form.unit_cost} onChange={(v) => setForm({ ...form, unit_cost: v })} />
            <Field label="备注" value={form.memo} onChange={(v) => setForm({ ...form, memo: v })} />
            <button className="primary-button"><PackagePlus size={16} />保存移动</button>
          </form>
        </Panel>
      </div>
      <div className="split-grid">
        <Panel title="仓库资料">
          <form onSubmit={createWarehouse} className="inline-form">
            <input placeholder="仓库编码" value={warehouseForm.code} onChange={(e) => setWarehouseForm({ ...warehouseForm, code: e.target.value })} />
            <input placeholder="仓库名称" value={warehouseForm.name} onChange={(e) => setWarehouseForm({ ...warehouseForm, name: e.target.value })} />
            <input placeholder="位置" value={warehouseForm.location} onChange={(e) => setWarehouseForm({ ...warehouseForm, location: e.target.value })} />
            <button className="primary-button"><Plus size={16} />新增仓库</button>
          </form>
          <DataTable rows={warehouses} columns={[["code", "编码"], ["name", "名称"], ["location", "位置"], ["is_enabled", "状态", (v) => v ? "启用" : "停用"]]} />
        </Panel>
        <Panel title="仓库批次余额">
          <DataTable rows={balances} columns={[
            ["warehouse_name", "仓库"],
            ["sku", "SKU"],
            ["item_name", "存货"],
            ["batch_no", "批次"],
            ["quantity", "数量"],
            ["amount", "金额", moneyCell]
          ]} />
        </Panel>
      </div>
      <Panel title="库存预警">
        <form onSubmit={saveAlertRule} className="inline-form">
          <select value={alertForm.item_id} onChange={(e) => setAlertForm({ ...alertForm, item_id: Number(e.target.value) })}><option value="">选择存货</option>{items.map((item) => <option key={item.id} value={item.id}>{item.sku} {item.name}</option>)}</select>
          <input placeholder="最低库存" value={alertForm.min_qty} onChange={(e) => setAlertForm({ ...alertForm, min_qty: e.target.value })} />
          <input placeholder="最高库存" value={alertForm.max_qty} onChange={(e) => setAlertForm({ ...alertForm, max_qty: e.target.value })} />
          <button className="primary-button"><AlertTriangle size={16} />保存预警</button>
        </form>
        <DataTable rows={alerts} columns={[
          ["sku", "SKU"],
          ["item_name", "存货"],
          ["on_hand_qty", "当前库存"],
          ["min_qty", "最低"],
          ["max_qty", "最高"],
          ["alert_type", "预警类型"]
        ]} />
      </Panel>
      <Panel title="收发存明细">
        <DataTable rows={movements} columns={[
          ["movement_date", "日期"],
          ["warehouse_id", "仓库ID"],
          ["batch_no", "批次"],
          ["sku", "SKU"],
          ["item_name", "存货"],
          ["movement_type", "类型"],
          ["quantity", "数量"],
          ["unit_cost", "成本", moneyCell],
          ["amount", "金额", moneyCell],
          ["memo", "备注"]
        ]} />
      </Panel>
    </section>
  );
}

function AssetsPage() {
  const { data: assetData, loading, reload } = useData("/fixed-assets");
  const data = assetData ?? [];
  const [form, setForm] = useState({ asset_code: "", name: "", category: "生产设备", purchase_date: today(), original_value: "", residual_rate: 0.05, useful_months: 60 });
  const [period, setPeriod] = useState(today().slice(0, 7));
  async function submit(event) {
    event.preventDefault();
    await api("/fixed-assets", { method: "POST", body: form });
    setForm({ ...form, asset_code: "", name: "", original_value: "" });
    reload();
  }
  async function createDepreciationVoucher() {
    await api("/fixed-assets/depreciation-vouchers", { method: "POST", body: { period } });
    reload();
  }
  if (loading) return <Loading />;
  return (
    <CrudLayout
      title="固定资产"
      subtitle="设备、模具、办公设备和生产工具卡片，直线法折旧测算"
      action={<div className="button-row compact"><input value={period} onChange={(e) => setPeriod(e.target.value)} /><button className="secondary-button" onClick={createDepreciationVoucher}><FileText size={16} />生成折旧凭证</button><ExportLink entity="assets" /></div>}
      form={(
        <form onSubmit={submit} className="form-grid one">
          <Field label="资产编码" value={form.asset_code} onChange={(v) => setForm({ ...form, asset_code: v })} />
          <Field label="资产名称" value={form.name} onChange={(v) => setForm({ ...form, name: v })} />
          <Field label="类别" value={form.category} onChange={(v) => setForm({ ...form, category: v })} />
          <Field label="购入日期" type="date" value={form.purchase_date} onChange={(v) => setForm({ ...form, purchase_date: v })} />
          <Field label="原值" type="number" value={form.original_value} onChange={(v) => setForm({ ...form, original_value: v })} />
          <Field label="残值率" type="number" step="0.01" value={form.residual_rate} onChange={(v) => setForm({ ...form, residual_rate: Number(v) })} />
          <Field label="折旧月数" type="number" value={form.useful_months} onChange={(v) => setForm({ ...form, useful_months: Number(v) })} />
          <button className="primary-button"><Plus size={16} />新增资产</button>
        </form>
      )}
    >
      <DataTable rows={data} columns={[
        ["asset_code", "编码"],
        ["name", "名称"],
        ["category", "类别"],
        ["purchase_date", "购入日期"],
        ["original_value", "原值", moneyCell],
        ["monthly_depreciation", "月折旧", moneyCell],
        ["status", "状态"]
      ]} />
    </CrudLayout>
  );
}

function PayrollPage() {
  const { data, loading, reload } = useData("/payroll");
  const [form, setForm] = useState({ employee_no: "", name: "", department: "生产部", position: "", phone: "" });
  async function submit(event) {
    event.preventDefault();
    await api("/employees", { method: "POST", body: form });
    setForm({ employee_no: "", name: "", department: "生产部", position: "", phone: "" });
    reload();
  }
  async function createAccrualVoucher(runId) {
    await api(`/payroll/${runId}/accrual-voucher`, { method: "POST", body: {} });
    reload();
  }
  if (loading || !data) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar"><div className="toolbar-title"><h2>工资社保与报销</h2><p>员工档案、工资表、社保公积金和个税代扣</p></div></div>
      <div className="split-grid">
        <Panel title="员工档案">
          <form onSubmit={submit} className="inline-form">
            <input placeholder="工号" value={form.employee_no} onChange={(e) => setForm({ ...form, employee_no: e.target.value })} />
            <input placeholder="姓名" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input placeholder="部门" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
            <button className="primary-button"><Plus size={16} />新增</button>
          </form>
          <DataTable rows={data.employees} columns={[["employee_no", "工号"], ["name", "姓名"], ["department", "部门"], ["position", "岗位"], ["phone", "电话"]]} />
        </Panel>
        <Panel title="工资表">
          <DataTable rows={data.runs} columns={[
            ["period", "期间"],
            ["status", "状态"],
            ["total_gross", "应发合计", moneyCell],
            ["total_net", "实发合计", moneyCell],
            ["id", "操作", (_, row) => <button className="text-button" onClick={() => createAccrualVoucher(row.id)}>生成计提凭证</button>]
          ]} />
          <DataTable rows={data.lines} columns={[
            ["employee_name", "员工"],
            ["department", "部门"],
            ["gross_salary", "应发", moneyCell],
            ["social_security", "社保", moneyCell],
            ["housing_fund", "公积金", moneyCell],
            ["iit", "个税", moneyCell],
            ["net_salary", "实发", moneyCell]
          ]} />
        </Panel>
      </div>
    </section>
  );
}

function TaxPage() {
  const { data, loading, reload } = useData("/tax");
  if (loading || !data) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>税费测算</h2><p>一般纳税人按销项、进项和已缴税费汇总；小规模参数可在规则表扩展</p></div>
        <button className="secondary-button" onClick={reload}><RefreshCw size={16} />重算</button>
      </div>
      <div className="kpi-grid tax-kpis">
        <MetricCard label="销项税额" value={data.outputVat} hint="销项发票税额" />
        <MetricCard label="可抵扣进项" value={data.deductibleInputVat} hint="已认证/已抵扣进项" />
        <MetricCard label="增值税测算" value={data.vatPayable} hint="销项减进项" />
        <MetricCard label="附加税预估" value={data.surtaxEstimate} hint={`按增值税 ${(Number(data.surtaxRate || 0) * 100).toFixed(0)}% 示例`} />
      </div>
      <Panel title="测算逻辑">
        <div className="logic-list">
          {(data.logic ?? []).map((item, index) => <div key={index}><ChevronRight size={15} />{item}</div>)}
        </div>
      </Panel>
      <Panel title="申报辅助表">
        <DataTable rows={data.calculations} columns={[
          ["period", "期间"],
          ["tax_name", "税种"],
          ["base_amount", "计税基础", moneyCell],
          ["tax_amount", "税额", moneyCell],
          ["paid_amount", "已缴", moneyCell],
          ["status", "状态"]
        ]} />
      </Panel>
    </section>
  );
}

function ReportsPage() {
  const tabs = [
    ["trial", "科目余额表"],
    ["balance", "资产负债表"],
    ["income", "利润表"],
    ["cashflow", "现金流量简表"],
    ["aging", "账龄分析"],
    ["inventory", "存货收发存"]
  ];
  const [tab, setTab] = useState("trial");
  const [periodType, setPeriodType] = useState("month");
  const [period, setPeriod] = useState("");
  const { data: periodData, loading: periodLoading } = useData("/reports/period-options");
  const periodOptions = periodType === "quarter" ? periodData?.quarters ?? [] : periodData?.months ?? [];
  const defaultPeriod = periodType === "quarter" ? periodData?.currentQuarter : periodData?.currentPeriod;
  const convertedPeriod = periodType === "quarter" ? monthToQuarter(period) : quarterToMonth(period, periodOptions);
  const selectedPeriod = periodOptions.find((item) => item.value === period)?.value
    || periodOptions.find((item) => item.value === convertedPeriod)?.value
    || periodOptions.find((item) => item.value === defaultPeriod)?.value
    || periodOptions[0]?.value
    || "";
  const selectedLabel = periodOptions.find((item) => item.value === selectedPeriod)?.label || selectedPeriod;
  const reportQuery = selectedPeriod ? new URLSearchParams({ period_type: periodType, period: selectedPeriod }).toString() : "";

  useEffect(() => {
    if (!periodData || !selectedPeriod || period === selectedPeriod) return;
    setPeriod(selectedPeriod);
  }, [periodData, period, selectedPeriod]);

  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>财务报表</h2><p>报表基于已审核凭证和业务台账实时计算，可导出关键数据</p></div>
      </div>
      <div className="report-filter">
        <div className="segmented-control" aria-label="报表汇总维度">
          <button className={periodType === "month" ? "active" : ""} onClick={() => setPeriodType("month")}>月度</button>
          <button className={periodType === "quarter" ? "active" : ""} onClick={() => setPeriodType("quarter")}>季度</button>
        </div>
        <label className="period-select"><CalendarDays size={16} />期间
          <select value={selectedPeriod} disabled={periodLoading || !periodOptions.length} onChange={(event) => setPeriod(event.target.value)}>
            {periodOptions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <span className="report-filter-note">当前汇总口径：{selectedLabel || "加载中"}</span>
      </div>
      <div className="tabbar">{tabs.map(([key, label]) => <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{label}</button>)}</div>
      {periodLoading || !reportQuery ? <Loading /> : null}
      {!periodLoading && reportQuery && tab === "trial" ? <TrialBalanceReport query={reportQuery} periodLabel={selectedLabel} /> : null}
      {!periodLoading && reportQuery && tab === "balance" ? <BalanceSheetReport query={reportQuery} periodLabel={selectedLabel} /> : null}
      {!periodLoading && reportQuery && tab === "income" ? <IncomeReport query={reportQuery} periodLabel={selectedLabel} /> : null}
      {!periodLoading && reportQuery && tab === "cashflow" ? <CashflowReport query={reportQuery} periodLabel={selectedLabel} /> : null}
      {!periodLoading && reportQuery && tab === "aging" ? <AgingReport query={reportQuery} periodLabel={selectedLabel} /> : null}
      {!periodLoading && reportQuery && tab === "inventory" ? <InventoryReport query={reportQuery} periodLabel={selectedLabel} /> : null}
    </section>
  );
}

function TrialBalanceReport({ query, periodLabel }) {
  const { data = [], loading } = useData(reportPath("/reports/trial-balance", query));
  if (loading) return <Loading />;
  return <Panel title={`科目余额表 · ${periodLabel}`}><DataTable rows={data} columns={[
    ["code", "科目编码"],
    ["name", "科目名称"],
    ["opening_debit", "期初借方", moneyCell],
    ["opening_credit", "期初贷方", moneyCell],
    ["period_debit", "本期借方", moneyCell],
    ["period_credit", "本期贷方", moneyCell],
    ["ending_debit", "期末借方", moneyCell],
    ["ending_credit", "期末贷方", moneyCell]
  ]} /></Panel>;
}

function BalanceSheetReport({ query, periodLabel }) {
  const { data, loading } = useData(reportPath("/reports/balance-sheet", query));
  if (loading || !data) return <Loading />;
  return (
    <div className="split-grid">
      <Panel title={`${periodLabel} 资产合计 ${money(data.totalAssets)}`}><DataTable rows={data.assets} columns={[["code", "编码"], ["name", "项目"], ["amount", "金额", moneyCell]]} /></Panel>
      <Panel title={`${periodLabel} 负债和权益合计 ${money(data.totalLiabilities + data.totalEquity)}`}><DataTable rows={[...data.liabilities, ...data.equity]} columns={[["code", "编码"], ["name", "项目"], ["amount", "金额", moneyCell]]} /><div className="report-note">平衡差额：{money(data.balanceDifference)}</div></Panel>
    </div>
  );
}

function IncomeReport({ query, periodLabel }) {
  const { data, loading } = useData(reportPath("/reports/income-statement", query));
  if (loading || !data) return <Loading />;
  return (
    <Panel title={`利润表 · ${periodLabel}`}>
      <div className="statement">
        <div><span>营业收入</span><strong>{money(data.revenue)}</strong></div>
        <div><span>营业成本</span><strong>{money(data.cost)}</strong></div>
        <div><span>期间费用</span><strong>{money(data.expense)}</strong></div>
        <div className="total"><span>净利润</span><strong>{money(data.netProfit)}</strong></div>
      </div>
    </Panel>
  );
}

function CashflowReport({ query, periodLabel }) {
  const { data, loading } = useData(reportPath("/reports/cashflow", query));
  if (loading || !data) return <Loading />;
  return <Panel title={`${periodLabel} 现金流入 ${money(data.totalInflow)} / 流出 ${money(data.totalOutflow)}`}><DataTable rows={data.rows} columns={[["category", "分类"], ["inflow", "流入", moneyCell], ["outflow", "流出", moneyCell], ["count", "笔数"]]} /></Panel>;
}

function AgingReport({ query, periodLabel }) {
  const { data, loading } = useData(reportPath("/reports/aging", query));
  if (loading || !data) return <Loading />;
  return <Panel title={`${periodLabel} 期末账龄：应收 ${money(data.receivable)} / 应付 ${money(data.payable)}`}><DataTable rows={data.rows} columns={[
    ["partner_name", "供应商/客户"],
    ["invoice_no", "发票"],
    ["invoice_type", "类型", (v) => invoiceTypeLabels[v] || v],
    ["open_amount", "未结清", moneyCell],
    ["due_date", "到期日"],
    ["days_overdue", "逾期天数"],
    ["bucket", "账龄"]
  ]} /></Panel>;
}

function InventoryReport({ query, periodLabel }) {
  const { data, loading } = useData(reportPath("/reports/inventory", query));
  if (loading || !data) return <Loading />;
  return <Panel title={`${periodLabel} 期末库存价值 ${money(data.totalValue)}`}><DataTable rows={data.items} columns={[
    ["sku", "SKU"],
    ["name", "名称"],
    ["opening_qty", "期初数量"],
    ["in_qty", "入库数量"],
    ["out_qty", "出库数量"],
    ["ending_qty", "期末数量"],
    ["avg_cost", "平均成本", moneyCell],
    ["ending_amount", "期末金额", moneyCell]
  ]} /></Panel>;
}

function ImportsPage() {
  const { data: accountData } = useData("/bank-accounts");
  const { data: batchData, reload: reloadBatches } = useData("/imports");
  const accounts = accountData ?? [];
  const batches = batchData ?? [];
  const [bankAccountId, setBankAccountId] = useState("");
  const [csvText, setCsvText] = useState(sampleCsv);
  const [preview, setPreview] = useState(null);
  async function previewImport() {
    setPreview(await api("/imports/preview", { method: "POST", body: { kind: "BANK_CSV", csvText } }));
  }
  async function commit() {
    await api("/imports/commit", { method: "POST", body: { kind: "BANK_CSV", file_name: "manual-import.csv", bank_account_id: Number(bankAccountId), rows: preview.rows } });
    setPreview(null);
    reloadBatches();
  }
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>数据导入</h2><p>CSV 导入会保留原始数据，自动识别字段、分类关键词并标记异常</p></div>
      </div>
      <Panel title="银行流水 CSV">
        <div className="form-grid">
          <label>导入账户<select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}><option value="">选择资金账户</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          <label className="wide">CSV 内容<textarea rows={8} value={csvText} onChange={(e) => setCsvText(e.target.value)} /></label>
        </div>
        <div className="button-row">
          <button className="secondary-button" onClick={previewImport}><Search size={16} />预览识别</button>
          <button className="primary-button" disabled={!preview || !bankAccountId} onClick={commit}><FileInput size={16} />提交导入</button>
        </div>
      </Panel>
      {preview ? <Panel title={`预览：${preview.validRows} 有效 / ${preview.errorRows} 异常`}>
        <DataTable rows={preview.rows} columns={[
          ["rowNo", "行号"],
          ["mapped", "日期", (v) => v.transaction_date],
          ["mapped", "分类", (v) => v.category],
          ["mapped", "方向", (v) => v.direction === "INFLOW" ? "收入" : "支出"],
          ["mapped", "金额", (v) => money(v.amount)],
          ["status", "状态", (v) => v === "VALID" ? <span className="badge ok">有效</span> : <span className="badge danger">异常</span>],
          ["error_message", "异常"]
        ]} />
      </Panel> : null}
      <Panel title="导入批次">
        <DataTable rows={batches} columns={[["created_at", "时间"], ["kind", "类型"], ["file_name", "文件"], ["status", "状态"], ["total_rows", "总行"], ["valid_rows", "有效"], ["error_rows", "异常"]]} />
      </Panel>
    </section>
  );
}

function RiskPage() {
  const { data = [], loading, reload } = useData("/risk-checks");
  if (loading) return <Loading />;
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>月末风控检查</h2><p>凭证、资金、库存、发票、供应商/客户账期和税率异常集中扫描</p></div>
        <button className="secondary-button" onClick={reload}><RefreshCw size={16} />重新检查</button>
      </div>
      <RiskList risks={data} />
    </section>
  );
}

function AdminPage() {
  const { data: userData } = useData("/users");
  const { data: logData, reload: reloadLogs } = useData("/audit-logs");
  const { data: backupData, reload: reloadBackups } = useData("/backups");
  const { data: approvalData, reload: reloadApprovals } = useData("/approval-requests");
  const users = userData ?? [];
  const logs = logData ?? [];
  const backups = backupData ?? [];
  const approvals = approvalData ?? [];
  const [backupVerification, setBackupVerification] = useState(null);
  async function backup() {
    await api("/backups", { method: "POST", body: {} });
    reloadBackups();
    reloadLogs();
  }
  async function verifyBackup(id) {
    setBackupVerification(await api(`/backups/${id}/verify`));
  }
  async function decideApproval(id, action) {
    await api(`/approval-requests/${id}/actions`, { method: "POST", body: { action } });
    reloadApprovals();
    reloadLogs();
  }
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>权限、审计与备份</h2><p>角色、操作日志、修改历史和 SQLite 本地备份</p></div>
        <button className="primary-button" onClick={backup}><DatabaseBackup size={16} />创建备份</button>
      </div>
      <div className="split-grid">
        <Panel title="用户角色">
          <DataTable rows={users} columns={[["username", "用户名"], ["display_name", "姓名"], ["role_name", "角色"], ["is_active", "状态", (v) => v ? "启用" : "停用"]]} />
        </Panel>
        <Panel title="备份记录">
          <DataTable rows={backups} columns={[
            ["created_at", "时间"],
            ["file_name", "文件"],
            ["size_bytes", "大小", (v) => `${Math.round(v / 1024)} KB`],
            ["id", "操作", (_, row) => <button className="text-button" onClick={() => verifyBackup(row.id)}>校验</button>]
          ]} />
          {backupVerification ? <div className="report-note">备份校验：{backupVerification.exists ? "文件存在" : "文件缺失"} · SHA256 {backupVerification.sha256.slice(0, 16)}</div> : null}
        </Panel>
      </div>
      <Panel title="审批请求">
        <DataTable rows={approvals} columns={[
          ["created_at", "时间"],
          ["request_type", "类型"],
          ["entity_type", "对象"],
          ["entity_id", "ID"],
          ["reason", "原因"],
          ["status", "状态"],
          ["id", "操作", (_, row) => row.status === "PENDING" ? (
            <div className="row-actions">
              <button className="text-button" onClick={() => decideApproval(row.id, "approve")}>通过</button>
              <button className="text-button danger-text" onClick={() => decideApproval(row.id, "reject")}>驳回</button>
            </div>
          ) : ""]
        ]} />
      </Panel>
      <Panel title="审计日志">
        <DataTable rows={logs} columns={[["created_at", "时间"], ["user_name", "用户"], ["action", "动作"], ["entity_type", "对象"], ["entity_id", "ID"]]} />
      </Panel>
    </section>
  );
}

function CrudLayout({ title, subtitle, action, form, children }) {
  return (
    <section className="content-stack">
      <div className="toolbar">
        <div className="toolbar-title"><h2>{title}</h2><p>{subtitle}</p></div>
        {action}
      </div>
      <div className="crud-grid">
        <Panel title="快速新增">{form}</Panel>
        <Panel title="数据列表">{children}</Panel>
      </div>
    </section>
  );
}

function Panel({ title, action, children }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function MetricCard({ label, value, hint }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{money(value)}</strong>
      <em>{hint}</em>
    </div>
  );
}

function RiskList({ risks, compact = false }) {
  const safeRisks = Array.isArray(risks) ? risks : [];
  return (
    <div className={compact ? "risk-list compact" : "risk-list"}>
      {safeRisks.map((risk, index) => (
        <div className={`risk-item ${risk.severity.toLowerCase()}`} key={`${risk.title}-${index}`}>
          <AlertTriangle size={18} />
          <div>
            <strong>{risk.title}</strong>
            <p>{risk.detail}</p>
            {!compact ? <span>{risk.suggestion}</span> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function DataTable({ rows = [], columns }) {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (!safeRows.length) return <div className="empty-state"><Archive size={20} />暂无数据</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{columns.map((column) => <th key={column[1]}>{column[1]}</th>)}</tr>
        </thead>
        <tbody>
          {safeRows.map((row, rowIndex) => (
            <tr key={row.id || rowIndex}>
              {columns.map(([key, label, formatter]) => (
                <td key={`${key}-${label}`}>{formatter ? formatter(row[key], row) : display(row[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({ label, value, onChange, type = "text", step, required }) {
  return (
    <label>{label}
      <input type={type} step={step} value={value ?? ""} required={required} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ExportLink({ entity }) {
  async function download() {
    const response = await fetch(`/api/export/${entity}`, {
      headers: { Authorization: `Bearer ${getToken()}` }
    });
    if (!response.ok) {
      alert("导出失败");
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${entity}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
  return <button className="secondary-button" onClick={download}><FileDown size={16} />导出</button>;
}

function Loading() {
  return <div className="loading"><RefreshCw size={18} />加载中</div>;
}

function useData(path) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api(path));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, [path]);
  return { data, loading, error, reload: load };
}

function reportPath(path, query) {
  return query ? `${path}?${query}` : path;
}

function monthToQuarter(value = "") {
  const match = String(value).match(/^(\d{4})-(\d{1,2})$/);
  if (!match) return "";
  return `${match[1]}-Q${Math.floor((Number(match[2]) - 1) / 3) + 1}`;
}

function quarterToMonth(value = "", monthOptions = []) {
  if (!/^\d{4}-Q[1-4]$/.test(String(value))) return "";
  return monthOptions.find((item) => monthToQuarter(item.value) === value)?.value || "";
}

function setNested(setter, path, value) {
  setter((current) => {
    const next = structuredClone(current);
    const keys = path.split(".");
    let target = next;
    keys.slice(0, -1).forEach((key) => target = target[key]);
    target[keys.at(-1)] = value;
    return next;
  });
}

function updateLine(setForm, index, patch) {
  setForm((current) => {
    const lines = current.lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line);
    return { ...current, lines };
  });
}

function removeLine(setForm, index) {
  setForm((current) => {
    if (current.lines.length <= 1) return current;
    return { ...current, lines: current.lines.filter((_, lineIndex) => lineIndex !== index) };
  });
}

function validateVoucherForm(form, accountById) {
  if (form.lines.length < 1) return "凭证至少需要一条录入。";
  for (const [index, line] of form.lines.entries()) {
    const account = accountById.get(Number(line.account_id));
    if (!account) return `第 ${index + 1} 行请选择科目。`;
    const debitAmount = Number(line.debit || 0);
    const creditAmount = Number(line.credit || 0);
    if (!Number.isFinite(debitAmount) || !Number.isFinite(creditAmount)) return `第 ${index + 1} 行金额格式不正确。`;
    if (debitAmount < 0 || creditAmount < 0) return "借贷金额不能为负数。";
    if (debitAmount > 0 && creditAmount > 0) return `第 ${index + 1} 行不能同时填写借方和贷方金额。`;
    if (debitAmount <= 0 && creditAmount <= 0) return `第 ${index + 1} 行请填写借方或贷方金额。`;
    if (account.normal_balance === "DEBIT" && creditAmount > 0) return `第 ${index + 1} 行科目方向为借方，不能填写贷方金额。`;
    if (account.normal_balance === "CREDIT" && debitAmount > 0) return `第 ${index + 1} 行科目方向为贷方，不能填写借方金额。`;
  }
  return "";
}

function voucherPayload(form) {
  const fallbackSummary = form.lines.map((line) => line.summary?.trim()).find(Boolean);
  return {
    ...form,
    summary: form.summary.trim() || fallbackSummary || ""
  };
}

function newVoucherForm() {
  return {
    voucher_date: today(),
    summary: "",
    source_type: "MANUAL",
    lines: [
      { account_id: "", summary: "", debit: "", credit: "" },
      { account_id: "", summary: "", debit: "", credit: "" }
    ]
  };
}

function moneyCell(value) {
  return money(value);
}

function voucherLinesCell(lines = []) {
  if (!Array.isArray(lines) || !lines.length) return "";
  return (
    <div className="voucher-line-list">
      {lines.map((line) => (
        <div className="voucher-line-item" key={line.id || line.line_no}>
          <span>{line.line_no}. {line.account_code} {line.account_name}</span>
          <em>{line.summary || "无摘要"}</em>
          <strong>{line.debit > 0 ? `借 ${money(line.debit)}` : `贷 ${money(line.credit)}`}</strong>
        </div>
      ))}
    </div>
  );
}

function money(value) {
  const amount = Number(value || 0);
  return amount.toLocaleString("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2 });
}

function statusCell(value) {
  const map = {
    APPROVED: ["已审核", "ok"],
    DRAFT: ["草稿", "warn"],
    VOID: ["作废", "danger"]
  };
  const item = map[value] || [value, "muted"];
  return <span className={`badge ${item[1]}`}>{item[0]}</span>;
}

function display(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function cashDirectionsForCategory(category) {
  if (!category || category.direction === "BOTH") return cashDirectionOptions;
  return cashDirectionOptions.filter(([value]) => value === category.direction);
}

function normalizeCashEntryForm(form, categories) {
  const availableCategories = categories.filter((category) => category.is_enabled !== 0);
  if (!availableCategories.length) return form;
  const category = availableCategories.find((item) => item.name === form.category) || availableCategories[0];
  const directions = cashDirectionsForCategory(category);
  const direction = directions.some(([value]) => value === form.direction) ? form.direction : directions[0][0];
  if (category.name === form.category && direction === form.direction) return form;
  return { ...form, category: category.name, direction };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

const sampleCsv = `交易日期,摘要,收支,金额,对方户名
2026-02-01,货款收入 上海野境电商有限公司,收入,26800,上海野境电商有限公司
2026-02-03,采购货款 浙江鑫源五金材料有限公司,支出,12000,浙江鑫源五金材料有限公司
2026-02-05,拼多多费用 技术服务费,支出,860,拼多多平台
2026-02-06,抖音保证金补缴,支出,5000,抖音小店`;

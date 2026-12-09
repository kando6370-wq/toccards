import { PlayOrderEvents } from "./GooglePlay";
import { playEventOptions, playNotificationEvent, playNotificationFamilies, playProcessingStates, playStoreKinds } from "./google-play-notification-status";
import {
  Alert,
  Badge,
  Button,
  DatePicker,
  Drawer,
  Form,
  Image,
  Input,
  Layout,
  Menu,
  Modal,
  Pagination,
  Select,
  Segmented,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import SubscriptionConfigPage from "./subscription-config/SubscriptionConfigPage";
import type { SubscriptionRequest } from "./subscription-config/model";
import "./App.css";
import { resolveAdminApiBase } from "./api-base";
import { createAdminRequestHeaders, createRequestId } from "./request-id";
import { appleNotificationStatusName } from "./apple-notification-status";
import { countryName } from "./country-name";
import {
  INSTALLATION_PERIOD_OPTIONS,
  installationTrendForPeriod,
  type InstallationPeriod,
} from "./installation-analytics";

type AdminRole = "super_admin" | "operator";
type MenuKey = "play-notifications" | "play-configs" | "installations" | "billing-orders" | "apple-notifications" | "users" | "feedbacks" | "scans" | "permissions" | "app-versions" | "subscription-configs";
type FeedbackStatus = "pending" | "processed" | "ignored";
type PermissionStatus = "active" | "disabled";
type AppVersionStatus = "enabled" | "disabled";

type AdminSession = {
  adminId: string;
  email: string;
  role: AdminRole;
  accessToken: string;
  refreshToken: string;
};

type ApiSuccess<T> = { success: true; data: T };
type ApiFailure = { success: false; error: { code: string; message: string; fields?: Array<{ path: string; message: string }> } };
type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
type AdminRequestInit = Omit<RequestInit, "body"> & {
  body?: unknown;
  token?: string;
};

type InstallationAnalytics = {
  total: number;
  page_size: number;
  summary: { total_installations: number; countries: number; platforms: number };
  trend: Array<{ date: string; total: number }>;
  rows: InstallationRow[];
};

type InstallationFilters = {
  date_from: string;
  date_to: string;
  country?: string;
  environment?: string;
};

type InstallationRow = {
  uid: string;
  date: string;
  country: string;
  platform: string;
  environment: string;
  installs: number;
};

type BillingTransactionRow = {
  id: string; uid: string | null; platform: "iOS" | "Android"; order_id: string; country: string | null;
  install_time: string | null; order_time: string | null; sku: string | null; order_status: string | null;
  subscription_status: string | null;
  auto_renew: number | null; environment: string; amount_micros: number | null;
  currency: string | null; amount_usd_micros: number | null;
  refunded_amount_usd_micros: number | null; charge_count: number | null;
};

type BillingOrdersResponse = PagedResponse<BillingTransactionRow> & {
  google_play_configured: boolean;
  summary: {
    amount_usd_micros: number | null;
    refunded_amount_usd_micros: number | null;
    missing_amount_count: number;
    missing_refunded_amount_count: number;
  };
};

type BillingOptions = { countries: string[]; skus: string[]; google_play_configured: boolean };

type AppleNotificationRow = {
  id: string; detail_id: string; notification_type: string | null; subtype: string | null;
  environment: string; original_transaction_id: string | null; transaction_id: string | null;
  sku: string | null; processing_status: string; received_at: string; uids: string | null;
};

type AppleNotificationOptions = { items: Array<{ notification_type: string; subtype: string | null }>; skus: string[] };
type AppleNotificationDetail = AppleNotificationRow & {
  decoded_payload: string | null;
  last_error: string | null;
};

type PagedResponse<T> = { items: T[]; total: number; page: number; page_size: number };

type UserItem = {
  account_type: "user" | "anonymous";
  id: string;
  user_id: string | null;
  email: string | null;
  device_id: string | null;
  created_at: string;
  status: string;
  base_user_status: string | null;
  platform: string;
  country: string;
  identity: "anonymous" | "email" | "google" | "apple";
};

type UserListResponse = { items: UserItem[]; total: number; page: number; page_size: number };
type UserFilters = { q: string; platform?: string; identity?: string; date_from: string; date_to: string };

type FeedbackTicket = {
  id: string;
  email: string;
  message: string;
  status: FeedbackStatus;
  created_at: string;
  issue_type: string;
  module: string;
  uid: string;
  platform: string;
  app_version: string;
  device_model: string;
  os_version: string;
};

type ScanListItem = {
  scan_id: string;
  environment: string;
  image_url: string;
  uid: string;
  platform: string;
  app_version: string;
  scan_time: string;
  recognition_status: string;
  user_confirmation_status: string;
  modified_result: boolean;
};

type ScanDetail = ScanListItem & {
  device_model: string;
  os_version: string;
  system_result: Record<string, unknown>;
  user_result: Record<string, unknown>;
  candidates: Array<Record<string, unknown>>;
};

type ScanListResponse = {
  items: ScanListItem[];
  page: number;
  page_size: number;
  total: number;
};

type PermissionItem = {
  id: string;
  email: string;
  role: AdminRole;
  permission_status: PermissionStatus;
  created_at: string;
  updated_at: string;
};

type AppVersionItem = {
  platform: "iOS" | "Google";
  min_supported_version: string;
  recommended_version: string;
  force_update: boolean;
  store_url: string;
  status: AppVersionStatus;
  updated_at: string;
};

function appVersionPlatformLabel(platform: AppVersionItem["platform"]): string {
  return platform === "Google" ? "Android（Google Play）" : platform;
}

const { Sider, Content } = Layout;
const { Title, Text } = Typography;
const API_BASE = resolveAdminApiBase({
  DEV: import.meta.env.DEV,
  VITE_API_BASE_URL: import.meta.env.VITE_API_BASE_URL,
});
const DEFAULT_BILLING_ENVIRONMENT = import.meta.env.MODE === "production" ? "Production" : "Sandbox";
const SESSION_STORAGE_KEY = "kando_admin_session";
const SESSION_EXPIRED_EVENT = "kando-admin-session-expired";
const menuGroups: Array<{ title: string; items: Array<{ key: MenuKey; label: string }> }> = [
  { title: "数据统计", items: [
    { key: "installations", label: "安装统计" },
    { key: "billing-orders", label: "订单统计" },
    { key: "apple-notifications", label: "苹果通知消息" },
    { key: "play-notifications", label: "谷歌通知消息" },
  ] },
  {
    title: "用户管理",
    items: [
      { key: "users", label: "用户列表" },
      { key: "feedbacks", label: "用户反馈" },
      { key: "permissions", label: "权限管理" },
    ],
  },
  { title: "卡牌管理", items: [{ key: "scans", label: "扫描记录管理" }] },
  { title: "App 版本管理", items: [{ key: "app-versions", label: "版本管理" }] },
  { title: "订阅配置", items: [{ key: "subscription-configs", label: "订阅页配置" }] },
];

const pageMeta: Record<MenuKey, { title: string; description: string }> = {
  installations: { title: "安装分析", description: "查看各国家与平台安装趋势及明细数据。" },
  "play-notifications": {title:"谷歌通知消息",description:"查询 Google Play 商店事件、通知处理结果与脱敏内容。"},
  "play-configs": {title:"Google Play 订阅配置",description:"审批基础方案和优惠，管理订阅页与弹窗。"},
  "billing-orders": { title: "订单统计", description: "统一查询 iOS 和 Android 的订阅、续期、试用及 Lifetime 购买记录。" },
  "apple-notifications": { title: "苹果通知消息", description: "查询并查看 Apple App Store Server Notifications V2 订阅通知消息及完整通知内容，用于排查掉单、订单状态异常等问题。" },
  users: { title: "用户列表", description: "查看 App 用户的基础信息、登录身份和首次安装时间。" },
  feedbacks: { title: "用户反馈", description: "查看用户提交的反馈内容，并标记处理状态。" },
  scans: { title: "扫描记录管理", description: "查看用户扫描图片、系统识别结果和用户最终确认结果。" },
  permissions: { title: "权限管理", description: "管理允许访问后台的邮箱账号。" },
  "app-versions": { title: "版本管理", description: "管理 iOS 与 Android（Google Play）最低支持版本和更新提示。" },
  "subscription-configs": { title: "订阅配置", description: "管理订阅页与订阅大弹窗的商品组合、试用关系和生效状态。" },
};

export default function App() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authView, setAuthView] = useState<"login" | "password" | "denied">("login");

  useEffect(() => {
    let active = true;
    const storedSession = readStoredSession();
    if (!storedSession) {
      setAuthReady(true);
      return () => { active = false; };
    }

    refreshAdminSession(storedSession)
      .then((nextSession) => {
        if (!active) return;
        setSession(nextSession);
        setAuthReady(true);
      })
      .catch((error) => {
        if (!active) return;
        if (isAuthenticationFailure(error)) setSession(null);
        else setSession(storedSession);
        setAuthReady(true);
      });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (session) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  }, [authReady, session]);

  useEffect(() => {
    const handleSessionExpired = () => {
      setAuthView("login");
      setSession(null);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  if (!authReady) return <AuthLoadingView />;

  if (!session) {
    if (authView === "password") return <PasswordSetupView onBack={() => setAuthView("login")} />;
    if (authView === "denied") return <AccessDeniedView onBack={() => setAuthView("login")} />;
    return <LoginView onLogin={setSession} onPassword={() => setAuthView("password")} onDenied={() => setAuthView("denied")} />;
  }

  return <AdminShell session={session} onLogout={() => setSession(null)} />;
}

function AuthLoadingView() {
  return <main className="auth-loading" aria-label="正在验证登录状态"><Spin size="large" /></main>;
}

function LoginView({
  onLogin,
  onPassword,
  onDenied,
}: {
  onLogin: (session: AdminSession) => void;
  onPassword: () => void;
  onDenied: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  async function handleFinish(values: { email: string; password: string }) {
    setSubmitting(true);
    try {
      const body = await adminRequest<{
        admin_id: string;
        email: string;
        role: AdminRole;
        access_token: string;
        refresh_token: string;
      }>("/auth/login", { method: "POST", body: values });
      onLogin({
        adminId: body.admin_id,
        email: body.email,
        role: body.role,
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
      });
    } catch (error) {
      if (error instanceof AdminApiError && error.code === "FORBIDDEN") onDenied();
      message.error(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="login-card">
        <div className="brand-lockup">
          <span className="brand-mark">◆</span>
          <div>
            <Title level={3}>TCG Admin</Title>
            <Text>BACKEND PORTAL</Text>
          </div>
        </div>
        <Title level={4}>登录后台</Title>
        <Text className="auth-subtitle">请输入已授权的邮箱账号和密码。</Text>
        <Form layout="vertical" onFinish={handleFinish} requiredMark={false}>
          <Form.Item name="email" label="邮箱账号" rules={[{ required: true, type: "email", message: "请输入正确的邮箱格式" }]}>
            <Input size="large" placeholder="请输入邮箱账号" />
          </Form.Item>
          <Form.Item name="password" label="密码" rules={[{ required: true, message: "请输入密码" }]}>
            <Input.Password size="large" placeholder="请输入密码" />
          </Form.Item>
          <div className="login-link-row">
            <Button type="link" onClick={onPassword}>
              忘记密码?
            </Button>
            <Button type="link" onClick={onPassword}>
              设置密码
            </Button>
          </div>
          <Button className="cyan-button" htmlType="submit" block loading={submitting}>
            登录
          </Button>
        </Form>
        <div className="auth-footer">只有已授权的邮箱账号可以访问后台</div>
      </section>
      <div className="portal-watermark">PORTAL</div>
    </main>
  );
}

function PasswordSetupView({ onBack }: { onBack: () => void }) {
  const [form] = Form.useForm();

  function handleFinish(values: { password: string; confirm: string }) {
    if (values.password !== values.confirm) {
      message.error("两次输入的密码不一致");
      return;
    }
    form.resetFields();
    message.info("请联系超级管理员完成密码开通");
  }

  return (
    <main className="password-page">
      <section className="security-panel">
        <Text className="eyebrow">SECURITY CENTER</Text>
        <Title level={2}>TCG Admin Backend Portal</Title>
        <Text>后台账号由超级管理员授权后生效。</Text>
      </section>
      <section className="password-card">
        <Title level={4}>设置密码</Title>
        <Form form={form} layout="vertical" onFinish={handleFinish} requiredMark={false}>
          <Form.Item name="email" label="邮箱账号" rules={[{ required: true, type: "email" }]}>
            <Input size="large" placeholder="请输入邮箱账号" />
          </Form.Item>
          <Form.Item name="password" label="新密码" rules={[{ required: true }]}>
            <Input.Password size="large" placeholder="请输入新密码" />
          </Form.Item>
          <Form.Item name="confirm" label="确认密码" rules={[{ required: true }]}>
            <Input.Password size="large" placeholder="请再次输入新密码" />
          </Form.Item>
          <Space>
            <Button className="cyan-button" htmlType="submit">
              保存密码
            </Button>
            <Button onClick={onBack}>返回登录</Button>
          </Space>
        </Form>
      </section>
    </main>
  );
}

function AccessDeniedView({ onBack }: { onBack: () => void }) {
  return (
    <main className="denied-page">
      <section className="denied-card">
        <div className="denied-icon">!</div>
        <Title level={3}>访问权限受限</Title>
        <Text>当前账号没有后台访问权限，请联系管理员开通权限。</Text>
        <Space>
          <Button className="cyan-button" onClick={onBack}>
            退出登录
          </Button>
          <Button onClick={onBack}>
            重试登录
          </Button>
        </Space>
        <div className="denied-footer">© TCG ADMIN BACKEND PORTAL</div>
      </section>
      <Button className="support-button">联系技术支持</Button>
    </main>
  );
}

function AdminShell({ session, onLogout }: { session: AdminSession; onLogout: () => void }) {
  const [selected, setSelected] = useState<MenuKey>("installations");
  const selectedMeta = pageMeta[selected];
  const leaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const registerLeaveGuard = useCallback((guard: (() => Promise<boolean>) | null) => { leaveGuard.current = guard; }, []);
  const subscriptionRequest = useMemo<SubscriptionRequest>(() => (path, init) => adminRequest(path, { ...init, token: session.accessToken }), [session.accessToken]);
  const playConfigRequest = useMemo<SubscriptionRequest>(() => (path, init) => subscriptionRequest("/google-play/display" + path, init), [subscriptionRequest]);
  async function selectMenu(key: MenuKey) {
    if (key === selected) return;
    if (!leaveGuard.current || await leaveGuard.current()) setSelected(key);
  }
  async function logout() {
    if (!leaveGuard.current || await leaveGuard.current()) onLogout();
  }

  return (
    <Layout className={(selected === "subscription-configs" || selected === "play-configs") ? "admin-layout subscription-config-layout" : "admin-layout"}>
      <Sider width={186} breakpoint="lg" collapsedWidth={0} className="admin-sider">
        <div className="sidebar-brand">
          <strong>TCG Admin</strong>
          <span>Backend Portal</span>
        </div>
        <Menu
          mode="inline"
          selectedKeys={[selected]}
          onClick={(item) => void selectMenu(item.key as MenuKey)}
          items={menuGroups.map((group) => group.title === "订阅配置"
            ? { key: "subscription-configs", label: group.title }
            : { key: group.title, label: group.title, children: group.items })}
        />
        <div className="sidebar-account">
          <span className="avatar">{session.email.slice(0, 2).toUpperCase()}</span>
          <div>
            <strong>{session.email}</strong>
            <span>{session.role === "super_admin" ? "超级管理员" : "运营管理员"}</span>
          </div>
          <Button type="link" danger onClick={() => void logout()}>
            Logout
          </Button>
        </div>
      </Sider>
      <Layout>
        <Content className="admin-content">
          <div className="page-title-row">
            <div className="page-title-copy">
              <Title level={3}>{selectedMeta.title}</Title>
              <Text>{selectedMeta.description}</Text>
            </div>
            <Text>{new Date().toLocaleDateString()}</Text>
          </div>
          {selected === "installations" && <InstallationsPage session={session} />}
          {selected === "play-notifications" && <PlayNotificationsPage key={session.adminId} session={session} />}
          {(selected === "subscription-configs" || selected === "play-configs") && <Segmented aria-label="订阅配置平台" value={selected} options={[{label:"iOS",value:"subscription-configs"},{label:"Google Play",value:"play-configs"}]} onChange={key=>void selectMenu(key as MenuKey)} />}
          {selected === "play-configs" && <SubscriptionConfigPage key="google-play" store="google-play" request={playConfigRequest} accountKey={`${window.location.origin}|${API_BASE}|${session.adminId}|google-play`} registerLeaveGuard={registerLeaveGuard} />}
          {selected === "billing-orders" && <BillingOrdersPage session={session} />}
          {selected === "apple-notifications" && <AppleNotificationsPage session={session} />}
          {selected === "users" && <UsersPage session={session} />}
          {selected === "feedbacks" && <FeedbackPage session={session} />}
          {selected === "scans" && <ScansPage session={session} />}
          {selected === "permissions" && <PermissionsPage session={session} />}
          {selected === "app-versions" && <AppVersionsPage session={session} />}
          {selected === "subscription-configs" && <SubscriptionConfigPage request={subscriptionRequest} accountKey={`${window.location.origin}|${API_BASE}|${session.adminId}`} registerLeaveGuard={registerLeaveGuard} />}
        </Content>
      </Layout>
    </Layout>
  );
}

function InstallationsPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [period, setPeriod] = useState<InstallationPeriod>("7d");
  const [dateRangeKey, setDateRangeKey] = useState(0);
  const [draft, setDraft] = useState<InstallationFilters>({ date_from: "", date_to: "" });
  const [filters, setFilters] = useState<InstallationFilters>(draft);
  const path = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), page_size: "8" });
    Object.entries(filters).forEach(([key, value]) => value && params.set(key, value));
    return `/analytics/installations?${params.toString()}`;
  }, [filters, page]);
  const scope = filterParams({ date_from: filters.date_from, date_to: filters.date_to, environment: filters.environment ?? "" });
  const options = useAdminData<{ countries: string[] }>(`/analytics/installations/options?${scope}`, session);
  const { data, loading, reload, error } = useAdminData<InstallationAnalytics>(path, session);
  const rows = data?.rows ?? [];
  const trend = useMemo(
    () => installationTrendForPeriod(data?.trend ?? [], period, filters.date_to),
    [data?.trend, filters.date_to, period],
  );
  useEffect(() => {
    if (!data || loading) return;
    const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
    if (page > lastPage) setPage(lastPage);
  }, [data, loading, page]);
  const countryOptions = (options.data?.countries ?? []).map(
    (value) => ({ value, label: countryName(value) }),
  );
  const columns: ColumnsType<InstallationRow> = [
    { title: "UID", dataIndex: "uid" },
    { title: "日期", dataIndex: "date" },
    { title: "国家", dataIndex: "country", render: countryName },
    { title: "平台", dataIndex: "platform" },
    { title: "环境", dataIndex: "environment" },
    { title: "安装量", dataIndex: "installs" },
  ];

  function applyInstallationFilters() {
    setPage(1);
    setFilters({ ...draft });
    reload();
  }

  function resetInstallationFilters() {
    const empty = { date_from: "", date_to: "" };
    setDraft(empty);
    setFilters(empty);
    setPage(1);
    setDateRangeKey((value) => value + 1);
    reload();
  }

  return (
    <PagePanel error={error ?? options.error} onRefresh={() => { reload(); options.reload(); }}>
      <FilterBar>
        <DatePicker.RangePicker key={dateRangeKey} onChange={(_, values) => setDraft((current) => ({ ...current, date_from: values[0], date_to: values[1] }))} />
        <Select showSearch allowClear value={draft.country || undefined} onChange={(country) => setDraft((current) => ({ ...current, country }))} placeholder="国家" className="filter-control" options={countryOptions} />
        <Select allowClear value={draft.environment || undefined} onChange={(environment) => setDraft((current) => ({ ...current, environment }))} placeholder="环境" className="filter-control" options={environmentOptions} />
        <Button className="cyan-button" disabled={loading} loading={loading} onClick={applyInstallationFilters}>搜索</Button>
        <Button disabled={loading} onClick={resetInstallationFilters}>重置</Button>
      </FilterBar>
      <div className="stats-row">
        <Metric label="安装总量" value={data?.summary.total_installations ?? 0} />
        <Metric label="国家数" value={data?.summary.countries ?? 0} />
        <Metric label="平台数" value={data?.summary.platforms ?? 0} />
      </div>
      <section className="chart-panel">
        <div className="panel-heading">
          <Title level={4}>安装趋势</Title>
          <Segmented value={period} onChange={(value) => setPeriod(value as InstallationPeriod)} options={INSTALLATION_PERIOD_OPTIONS} />
        </div>
        <LineChart data={trend} />
      </section>
      <DataPanel title="安装数据" count={data?.total ?? 0}>
        <Table rowKey={(row) => `${row.uid}-${row.date}-${row.country}-${row.platform}`} columns={columns} dataSource={rows} loading={loading} pagination={{ current: page, pageSize: 8, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }} />
      </DataPanel>
    </PagePanel>
  );
}

const DEFAULT_ORDER_FILTERS = { environment: DEFAULT_BILLING_ENVIRONMENT };
const ORDER_DATE_FORMAT = "YYYY-MM-DD HH:mm:ss";

function utcPickerValue(value: string, milliseconds = "000") {
  return value ? `${value.replace(" ", "T")}.${milliseconds}Z` : "";
}

function BillingOrdersPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [dateKey, setDateKey] = useState(0);
  const [draft, setDraft] = useState<Record<string, string>>(DEFAULT_ORDER_FILTERS);
  const [filters, setFilters] = useState<Record<string, string>>(DEFAULT_ORDER_FILTERS);
  const [exporting, setExporting] = useState(false);
  const [detail, setDetail] = useState<BillingTransactionRow | null>(null);
  const [reconcile, setReconcile] = useState<{ orderId: string; reason: string } | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const base = "/billing/orders";
  const { data, loading, reload, error } = useAdminData<BillingOrdersResponse>(queryPath(base, page, filters), session);
  const { data: options, loading: optionsLoading, reload: reloadOptions, error: optionsError } = useAdminData<BillingOptions>(
    `${base}/options?${filterParams({ platform: draft.platform ?? "" })}`, session);
  const summary = loading || error ? undefined : data?.summary;
  useEffect(() => {
    if (loading || !data) return;
    const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
    if (page > lastPage) setPage(lastPage);
  }, [data, loading, page]);
  const countryOptions = (options?.countries ?? []).map((value) => ({ value, label: countryName(value) }));
  const skuOptions = (options?.skus ?? []).map((value) => ({ value, label: value }));
  function refresh() { reload(); reloadOptions(); }
  function applyFilters() {
    const nextFilters = { ...draft, uid: draft.uid?.trim() ?? "", order_id: draft.order_id?.trim() ?? "" };
    setDraft(nextFilters);
    setFilters(nextFilters);
    setPage(1);
  }
  async function exportOrders() {
    setExporting(true);
    try {
      await downloadAdminFile(`${base}/export?${filterParams(filters)}`, session, "billing-orders.xlsx");
    } catch (requestError) {
      message.error(errorMessage(requestError));
    } finally {
      setExporting(false);
    }
  }
  async function reconcileOrder() {
    if (!reconcile?.orderId.trim() || !reconcile.reason.trim() || reconciling) return;
    setReconciling(true);
    try {
      await mutate(session, "/google-play/orders/reconcile", { method: "POST", body: {
        order_id: reconcile.orderId.trim(), reason: reconcile.reason.trim(), request_id: createRequestId(),
      } });
      setReconcile(null);
      refresh();
      message.success("已回查 Play 订单");
    } catch (requestError) {
      message.error(errorMessage(requestError));
    } finally {
      setReconciling(false);
    }
  }
  const billingValue = (value: unknown) => value === null || value === undefined || value === "" ? "--" : String(value);
  const billingUtcTime = (value: string | null) => value ? formatUtcTime(value).replace(/^-$|^--$/, "--") : "--";
  const billingAmount = (value: number | null, currency: string | null) => value === null || !currency ? "--" : formatMicros(value, currency);
  const columns: ColumnsType<BillingTransactionRow> = [
    { title: "UID", dataIndex: "uid", width: 120, render: billingValue },
    { title: "平台", dataIndex: "platform", width: 95, render: (value) => <Tag>{value}</Tag> },
    { title: "订单 ID", dataIndex: "order_id", width: 255, ellipsis: true, render: (value, row) => row.platform === "Android"
      ? <Button type="link" className="billing-order-link" onClick={() => setDetail(row)}>{value}</Button> : value },
    { title: "国家/地区", dataIndex: "country", width: 95, render: (value) => value ? countryName(value) : "--" },
    { title: "安装时间（UTC+0）", dataIndex: "install_time", width: 170, render: billingUtcTime },
    { title: "订单时间（UTC+0）", dataIndex: "order_time", width: 170, render: billingUtcTime },
    { title: "SKU", dataIndex: "sku", width: 180, ellipsis: true },
    { title: "订单状态", dataIndex: "order_status", width: 135, render: billingOrderStatusTag },
    { title: "当前订阅状态", dataIndex: "subscription_status", width: 130, render: billingSubscriptionStatusTag },
    { title: "自动续期", dataIndex: "auto_renew", width: 90, render: billingAutoRenewTag },
    { title: "环境", dataIndex: "environment", width: 100, render: billingEnvironmentLabel },
    { title: "原始金额", width: 110, render: (_, row) => billingAmount(row.amount_micros, row.currency) },
    { title: "金额（USD）", width: 110, render: (_, row) => billingAmount(row.amount_usd_micros, "USD") },
    { title: "退款金额（USD）", width: 135, render: (_, row) => billingAmount(row.refunded_amount_usd_micros, "USD") },
    { title: "扣款次数", dataIndex: "charge_count", width: 90, render: billingValue },
  ];
  return <PagePanel error={error ? `订单数据加载失败（${error}）` : optionsError ? `筛选选项加载失败（${optionsError}）` : null} onRefresh={refresh} refreshing={loading || optionsLoading} showRefresh={false}>
    {data?.google_play_configured === false && !filters.platform && <Alert type="info" showIcon message="当前环境仅配置了 iOS 订单来源" />}
    <form className="scans-filter-panel" onSubmit={(event) => { event.preventDefault(); applyFilters(); }}>
      <ScanFilterField label="UID"><Input value={draft.uid ?? ""} placeholder="请输入用户 ID。" onChange={(e) => setDraft({ ...draft, uid: e.target.value })} /></ScanFilterField>
      <ScanFilterField label="订单 ID"><Input value={draft.order_id ?? ""} placeholder="请输入订单 ID。" onChange={(e) => setDraft({ ...draft, order_id: e.target.value })} /></ScanFilterField>
      <ScanFilterField label="平台"><Select allowClear placeholder="全部" aria-label="平台" value={draft.platform || undefined}
        options={[{ value: "iOS", label: "iOS" }, { value: "Android", label: "Android" }]}
        onChange={(value) => setDraft({ ...draft, platform: value ?? "", country: "", sku: "" })} /></ScanFilterField>
      <ScanFilterField label="国家/地区"><Select showSearch mode="multiple" placeholder="全部" value={csvValues(draft.country)} options={countryOptions} onChange={(v) => setDraft({ ...draft, country: v.join(",") })} /></ScanFilterField>
      <ScanFilterField label="SKU"><Select showSearch mode="multiple" placeholder="全部" value={csvValues(draft.sku)} options={skuOptions} onChange={(v) => setDraft({ ...draft, sku: v.join(",") })} /></ScanFilterField>
      <ScanFilterField label="订单状态"><Select mode="multiple" placeholder="全部" value={csvValues(draft.status)} options={billingStatusOptions} onChange={(v) => setDraft({ ...draft, status: v.join(",") })} /></ScanFilterField>
      <ScanFilterField label="当前订阅状态"><Select mode="multiple" placeholder="全部" value={csvValues(draft.subscription_status)} options={billingSubscriptionStatusOptions} onChange={(v) => setDraft({ ...draft, subscription_status: v.join(",") })} /></ScanFilterField>
      <ScanFilterField label="安装时间（UTC+0）"><DatePicker.RangePicker key={`install-${dateKey}`} showTime allowEmpty={[true, true]} format={ORDER_DATE_FORMAT} onChange={(_, v) => setDraft({ ...draft, install_from: utcPickerValue(v[0]), install_to: utcPickerValue(v[1], "999") })} /></ScanFilterField>
      <ScanFilterField label="订单时间（UTC+0）"><DatePicker.RangePicker key={`purchase-${dateKey}`} showTime allowEmpty={[true, true]} format={ORDER_DATE_FORMAT} onChange={(_, v) => setDraft({ ...draft, purchase_from: utcPickerValue(v[0]), purchase_to: utcPickerValue(v[1], "999") })} /></ScanFilterField>
      <ScanFilterField label="自动续期"><Select allowClear placeholder="全部" value={draft.auto_renew || undefined} options={[{ value: "true", label: "是" }, { value: "false", label: "否" }]} onChange={(v) => setDraft({ ...draft, auto_renew: v ?? "" })} /></ScanFilterField>
      <ScanFilterField label="环境"><Select allowClear placeholder="全部" value={draft.environment || undefined} options={billingEnvironmentOptions} onChange={(v) => setDraft({ ...draft, environment: v ?? "" })} /></ScanFilterField>
      <ScanFilterField label="扣款次数"><Select allowClear placeholder="全部" value={draft.charge_count || undefined} options={billingChargeCountOptions} onChange={(v) => setDraft({ ...draft, charge_count: v ?? "" })} /></ScanFilterField>
      <div className="scans-filter-actions"><Button disabled={loading} onClick={() => { setDraft(DEFAULT_ORDER_FILTERS); setFilters(DEFAULT_ORDER_FILTERS); setPage(1); setDateKey((v) => v + 1); }}>重置</Button><Button className="cyan-button" disabled={loading} loading={loading} htmlType="submit">查询</Button></div>
    </form>
    <section aria-label="筛选结果汇总">
      <div className="stats-row">
        <div className="metric-box">
          <Text>筛选结果订单数</Text>
          <strong>{summary ? data?.total.toLocaleString() : "--"}</strong>
          <Text type="secondary">当前筛选条件下的全部订单</Text>
        </div>
        <div className="metric-box">
          <Text>订单金额合计（USD）</Text>
          <strong>{summary ? billingAmount(summary.amount_usd_micros, "USD") : "--"}</strong>
          <Text type="secondary">扣除实际退款后的有效金额</Text>
          {!!summary?.missing_amount_count && <Text type="warning">有 {summary.missing_amount_count} 笔订单的 USD 净额待对账</Text>}
        </div>
        <div className="metric-box">
          <Text>退款金额合计（USD）</Text>
          <strong>{summary ? billingAmount(summary.refunded_amount_usd_micros, "USD") : "--"}</strong>
          <Text type="secondary">仅统计实际成功退款金额</Text>
          {!!summary?.missing_refunded_amount_count && <Text type="warning">有 {summary.missing_refunded_amount_count} 笔订单的 USD 退款待对账</Text>}
        </div>
      </div>
    </section>
    <section className="scans-table-panel"><div className="billing-table-actions"><Title level={4}>订单列表</Title><Space wrap>{session.role === "super_admin" && options?.google_play_configured && draft.platform !== "iOS" &&
      <Button onClick={() => setReconcile({ orderId: draft.order_id?.trim() ?? "", reason: "" })}>按报告订单号补账</Button>}
      <Button disabled={loading || optionsLoading} loading={loading || optionsLoading} onClick={refresh}>刷新</Button><Button disabled={!data?.total || loading || !!error || exporting} loading={exporting} onClick={exportOrders}>导出</Button></Space></div><Table rowKey={(row) => JSON.stringify([row.platform, row.environment, row.id])} columns={columns} dataSource={data?.items ?? []} loading={loading} locale={{ emptyText: "暂无符合条件的订单" }} pagination={false} scroll={{ x: 2010 }} />
      <div className="scans-pagination"><Text>{rangeSummaryPage(page, data?.page_size ?? 20, data?.total ?? 0)}</Text><Pagination disabled={loading} current={page} pageSize={data?.page_size ?? 20} total={data?.total ?? 0} showQuickJumper showSizeChanger={false} onChange={setPage} /></div>
    </section>
    <Drawer title="Google Play 订单明细" width="55%" rootClassName="notification-detail-drawer-root" open={!!detail} onClose={() => setDetail(null)}>
      {detail && <PlayOrderEvents orderId={detail.order_id} storeKind={detail.environment === "Production" ? "live" : "test"}
        accountKey={`${API_BASE}|${session.accessToken}`} request={(path, init) => adminRequest(path, { ...init, token: session.accessToken })} />}
    </Drawer>
    {reconcile && <Modal title="按报告订单号补账" open okText="回查订单" cancelText="取消" confirmLoading={reconciling}
      okButtonProps={{ disabled: !reconcile.orderId.trim() || !reconcile.reason.trim() }} onOk={reconcileOrder} onCancel={() => { if (!reconciling) setReconcile(null); }}>
      <Form layout="vertical" disabled={reconciling}>
        <Form.Item label="Google Play 订单 ID"><Input aria-label="Google Play 订单 ID" value={reconcile.orderId} onChange={(event) => setReconcile({ ...reconcile, orderId: event.target.value })} /></Form.Item>
        <Form.Item label="补账原因"><Input aria-label="补账原因" maxLength={300} value={reconcile.reason} onChange={(event) => setReconcile({ ...reconcile, reason: event.target.value })} /></Form.Item>
      </Form>
    </Modal>}
  </PagePanel>;
}

function AppleNotificationsPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [dateKey, setDateKey] = useState(0);
  const [draft, setDraft] = useState<Record<string, string>>({ environment: DEFAULT_BILLING_ENVIRONMENT });
  const [filters, setFilters] = useState<Record<string, string>>({ environment: DEFAULT_BILLING_ENVIRONMENT });
  const [detail, setDetail] = useState<AppleNotificationDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const detailRequestVersion = useRef(0);
  const path = useMemo(() => queryPath("/apple-notifications", page, filters), [filters, page]);
  const { data, loading, reload, error } = useAdminData<PagedResponse<AppleNotificationRow>>(path, session);
  const { data: optionData, loading: optionsLoading, reload: reloadOptions, error: optionsError } = useAdminData<AppleNotificationOptions>("/apple-notifications/options", session);
  useEffect(() => {
    if (loading || !data) return;
    const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
    if (page > lastPage) setPage(lastPage);
  }, [data, loading, page]);
  const skuOptions = (optionData?.skus ?? []).map((value) => ({ value, label: value }));
  const notificationTypes = [...new Set((optionData?.items ?? []).map((item) => item.notification_type))];
  const notificationTypeOptions = notificationTypes.map((value) => ({ value, label: value }));
  const selectedType = draft.notification_type || undefined;
  const subtypeOptions = [...new Set((optionData?.items ?? [])
    .filter((item) => !selectedType || item.notification_type === selectedType)
    .map((item) => item.subtype).filter((value): value is string => !!value))]
    .map((value) => ({ value, label: value }));
  function applyNotificationFilters() {
    const nextFilters = {
      ...draft,
      uid: draft.uid?.trim() ?? "",
      original_transaction_id: draft.original_transaction_id?.trim() ?? "",
      order_id: draft.order_id?.trim() ?? "",
      sku: draft.sku?.trim() ?? "",
    };
    setDraft(nextFilters);
    setFilters(nextFilters);
    setPage(1);
  }
  function resetNotificationFilters() {
    setDraft({ environment: DEFAULT_BILLING_ENVIRONMENT });
    setFilters({ environment: DEFAULT_BILLING_ENVIRONMENT });
    setPage(1);
    setDateKey((value) => value + 1);
  }
  function refreshNotifications() {
    reload();
    reloadOptions();
  }
  async function openDetail(id: string) {
    const requestVersion = ++detailRequestVersion.current;
    setDetailId(id);
    setDetail(null);
    setDetailError(false);
    setDetailLoading(true);
    try {
      const nextDetail = await adminRequest<AppleNotificationDetail>(`/apple-notifications/${id}`, { token: session.accessToken });
      if (requestVersion === detailRequestVersion.current) setDetail(nextDetail);
    } catch {
      if (requestVersion === detailRequestVersion.current) setDetailError(true);
    } finally {
      if (requestVersion === detailRequestVersion.current) setDetailLoading(false);
    }
  }
  function closeDetail() {
    detailRequestVersion.current += 1;
    setDetailId(null);
    setDetail(null);
    setDetailError(false);
    setDetailLoading(false);
  }
  async function copyDecodedPayload() {
    if (!detail?.decoded_payload) return;
    try {
      await navigator.clipboard.writeText(prettyJson(detail.decoded_payload));
      message.success("已复制通知内容");
    } catch {
      message.error("复制失败，请稍后重试");
    }
  }
  const notificationValue = (value: unknown) => value === null || value === undefined || value === "" ? "--" : String(value);
  const notificationUtcTime = (value: string | null) => value ? formatUtcTime(value).replace(/^-$|^--$/, "--") : "--";
  const columns: ColumnsType<AppleNotificationRow> = [
    { title: "UID", dataIndex: "uids", width: 120, ellipsis: true, render: notificationValue },
    { title: "原始交易 ID", dataIndex: "original_transaction_id", width: 190, ellipsis: true, render: notificationValue },
    { title: "订单 ID", dataIndex: "transaction_id", width: 190, ellipsis: true, render: notificationValue },
    { title: "主通知类型", dataIndex: "notification_type", width: 150, render: (v) => v ? <Tag color="cyan">{v}</Tag> : "--" },
    { title: "子通知类型", dataIndex: "subtype", width: 150, render: notificationValue },
    { title: "状态名称", width: 190, render: (_, row) => notificationValue(appleNotificationStatusName(row.notification_type, row.subtype)) },
    { title: "SKU", dataIndex: "sku", width: 170, ellipsis: true, render: notificationValue },
    { title: "环境", dataIndex: "environment", width: 90, render: (v) => v ? billingEnvironmentLabel(v) : "--" },
    { title: "创建时间（UTC+0）", dataIndex: "received_at", width: 170, render: notificationUtcTime },
    { title: "操作", width: 90, render: (_, row) => <Button type="link" onClick={() => openDetail(row.detail_id)}>查看详情</Button> },
  ];
  return <PagePanel error={error ? "通知消息加载失败，请稍后重试" : optionsError ? "筛选选项加载失败，请点击刷新重试" : null} onRefresh={refreshNotifications} refreshing={loading || optionsLoading} showRefresh={false}>
    <section className="scans-filter-panel apple-notifications-filter-panel">
      <ScanFilterField label="UID"><Input value={draft.uid ?? ""} placeholder="请输入用户 ID。" onChange={(e) => setDraft({ ...draft, uid: e.target.value })} /></ScanFilterField>
      <ScanFilterField label="原始交易 ID"><Input value={draft.original_transaction_id ?? ""} placeholder="请输入原始交易 ID。" onChange={(e) => setDraft({ ...draft, original_transaction_id: e.target.value })} /></ScanFilterField>
      <ScanFilterField label="订单 ID"><Input value={draft.order_id ?? ""} placeholder="请输入订单 ID。" onChange={(e) => setDraft({ ...draft, order_id: e.target.value })} /></ScanFilterField>
      <ScanFilterField label="SKU"><Select showSearch allowClear placeholder="全部" value={draft.sku || undefined} options={skuOptions} loading={optionsLoading} onChange={(v) => setDraft({ ...draft, sku: v ?? "" })} /></ScanFilterField>
      <ScanFilterField label="环境"><Select allowClear placeholder="全部" value={draft.environment || undefined} options={billingEnvironmentOptions} onChange={(v) => setDraft({ ...draft, environment: v ?? "" })} /></ScanFilterField>
      <ScanFilterField label="主通知类型"><Select showSearch allowClear placeholder="全部" value={selectedType} options={notificationTypeOptions} onChange={(v) => setDraft({ ...draft, notification_type: v ?? "", subtype: "" })} /></ScanFilterField>
      <ScanFilterField label="子通知类型"><Select showSearch allowClear placeholder="全部" value={draft.subtype || undefined} options={subtypeOptions} onChange={(v) => setDraft({ ...draft, subtype: v ?? "" })} /></ScanFilterField>
      <ScanFilterField className="apple-notification-created-at" label="创建时间（UTC+0）"><DatePicker.RangePicker key={dateKey} format="YYYY-MM-DD" onChange={(_, v) => setDraft({ ...draft, created_from: v[0], created_to: v[1] })} /></ScanFilterField>
      <div className="scans-filter-actions"><Button disabled={loading} onClick={resetNotificationFilters}>重置</Button><Button className="cyan-button" disabled={loading} loading={loading} onClick={applyNotificationFilters}>查询</Button></div>
    </section>
    <section className="scans-table-panel"><div className="billing-table-actions"><Title level={4}>苹果通知消息列表</Title><Button disabled={loading || optionsLoading} loading={loading || optionsLoading} onClick={refreshNotifications}>刷新</Button></div><Table rowKey="id" columns={columns} dataSource={data?.items ?? []} loading={loading} locale={{ emptyText: "暂无符合条件的通知消息" }} pagination={false} scroll={{ x: 1510 }} />
      <div className="scans-pagination"><Text>{rangeSummaryPage(page, data?.page_size ?? 20, data?.total ?? 0)}</Text><Pagination disabled={loading} current={page} pageSize={data?.page_size ?? 20} total={data?.total ?? 0} showSizeChanger={false} onChange={setPage} /></div>
    </section>
    <Drawer className="notification-detail-drawer" rootClassName="notification-detail-drawer-root" title="通知消息详情" width="55%" open={detailId !== null} onClose={closeDetail}>
      {detailLoading ? <div className="notification-detail-state"><Spin size="large" /></div>
        : detailError ? <Alert type="error" showIcon message="通知详情加载失败，请稍后重试" action={<Button onClick={() => detailId && openDetail(detailId)}>重试</Button>} />
        : detail && <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <DetailSection title="基本信息"><InfoGrid items={[
        { label: "UID", value: notificationValue(detail.uids) },
        { label: "原始交易 ID", value: notificationValue(detail.original_transaction_id) },
        { label: "订单 ID", value: notificationValue(detail.transaction_id) },
        { label: "主通知类型", value: notificationValue(detail.notification_type) },
        { label: "子通知类型", value: notificationValue(detail.subtype) },
        { label: "SKU", value: notificationValue(detail.sku) },
        { label: "环境", value: billingEnvironmentDetailLabel(detail.environment) },
        { label: "创建时间（UTC+0）", value: notificationUtcTime(detail.received_at) },
      ]} /></DetailSection>
      <DetailSection title="完整通知内容（Decoded Payload）">
        {detail.decoded_payload
          ? <><div className="notification-detail-actions"><Button onClick={copyDecodedPayload}>复制 JSON</Button></div><pre className="json-block">{prettyJson(detail.decoded_payload)}</pre></>
          : <Alert type="error" showIcon message={notificationFailureLabel(detail.processing_status)} description={detail.last_error ?? "无可用的 Decoded Payload"} />}
      </DetailSection>
    </Space>}</Drawer>
  </PagePanel>;
}

type PlayNotificationRow = {
  topic: string; message_id: string; kind: string; event_kind?: string; state: string; event_at: string; received_at: string;
  attempts: number; next_check_at: string | null; last_error: string | null; order_id: string | null; original_order_id: string | null;
  chain: string | null; owner_id: string | null; sku: string | null; store_kind: string | null;
  checked_at: string | null; acknowledgement: string | null;
};
type PlayNotificationDetail = PlayNotificationRow & {
  scope: string; redacted_payload: Record<string, unknown> | null; purchase_state: string | null; latest_order_id: string | null;
};

const DEFAULT_PLAY_NOTICE_FILTERS = { store_kind: DEFAULT_BILLING_ENVIRONMENT === "Production" ? "live" : "test" };

function PlayNotificationsPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [dateKey, setDateKey] = useState(0);
  const [draft, setDraft] = useState<Record<string, string>>(DEFAULT_PLAY_NOTICE_FILTERS);
  const [filters, setFilters] = useState<Record<string, string>>(DEFAULT_PLAY_NOTICE_FILTERS);
  const [selected, setSelected] = useState<Pick<PlayNotificationRow, "topic" | "message_id"> | null>(null);
  const [reason, setReason] = useState("");
  const [retrying, setRetrying] = useState(false);
  const base = "/google-play/notifications";
  const list = useAdminData<{rows: PlayNotificationRow[]; total: number; scope: string; as_of: string}>(queryPath(base, page, filters), session);
  const options = useAdminData<{kinds: string[]; skus: string[]}>(base + "/options", session);
  const detail = useQuery({
    queryKey: ["play-notification-detail", API_BASE, session.accessToken, selected?.topic, selected?.message_id],
    enabled: !!selected, retry: false, gcTime: 0,
    queryFn: ({signal}) => adminRequest<PlayNotificationDetail>(base + "/detail?" + new URLSearchParams(selected!), {token:session.accessToken, signal}),
  });
  const data = list.data, record = detail.data, loading = list.loading, total = data?.total ?? 0;
  useEffect(() => {
    if (data && !loading && page > Math.max(1, Math.ceil(data.total / 20))) setPage(Math.max(1, Math.ceil(data.total / 20)));
  }, [data, loading, page]);
  function updateDraft(key: string, value?: string) {
    setDraft(previous => ({...previous, [key]:value ?? "", ...(key === "family" ? {event_kind:""} : {})}));
  }
  function applyFilters() {
    setFilters(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()])));
    setPage(1);
  }
  function reset() { setDraft(DEFAULT_PLAY_NOTICE_FILTERS); setFilters(DEFAULT_PLAY_NOTICE_FILTERS); setPage(1); setDateKey(key => key + 1); }
  function refresh() { list.reload(); options.reload(); }
  async function retryNotification() {
    if (!record || retrying || !reason.trim()) return;
    setRetrying(true);
    try {
      await mutate(session, "/google-play/retry", {method:"POST", body:{topic:record.topic, message_id:record.message_id,
        expected_revision:record.attempts, reason:reason.trim(), request_id:createRequestId()}});
      message.success("已重新加入处理队列");
      setSelected(null); list.reload();
    } catch (error) { message.error(errorMessage(error)); void detail.refetch(); }
    finally { setRetrying(false); }
  }
  const selectOptions = (values: Record<string, string>) => Object.entries(values).map(([value,label]) => ({value,label}));
  const eventOptions = playEventOptions(draft.family, options.data?.kinds ?? []);
  const storeLabel = (row: PlayNotificationRow) => playStoreKinds[row.kind === "test" ? "probe" : row.store_kind ?? "unknown"] ?? "未核实";
  const noticeEvent = (row: PlayNotificationRow) => playNotificationEvent(row.event_kind ?? row.kind);
  const columns: ColumnsType<PlayNotificationRow> = [
    { title: "UID", dataIndex: "owner_id", width: 140, ellipsis: true, render: displayValue },
    { title: "原始交易 ID", dataIndex: "original_order_id", width: 220, ellipsis: true, render: displayValue },
    { title: "订单 ID", dataIndex: "order_id", width: 225, ellipsis: true, render: displayValue },
    { title: "消息类别", width: 140, render: (_, row) => <Tag color="cyan">{noticeEvent(row).family}</Tag> },
    { title: "通知类型", width: 240, ellipsis: true, render: (_, row) => noticeEvent(row).code },
    { title: "状态名称", width: 180, render: (_, row) => noticeEvent(row).name },
    { title: "SKU", dataIndex: "sku", width: 250, render: displayValue },
    { title: "环境", width: 100, render: (_, row) => storeLabel(row) },
    { title: "创建时间（UTC+0）", dataIndex: "received_at", width: 180, render: formatUtcTime },
    { title: "操作", width: 96, render: (_, row) => <Button type="link" onClick={() => {setReason(""); setSelected({topic:row.topic, message_id:row.message_id});}}>查看详情</Button> },
  ];
  const [environment, , packageName] = (data?.scope ?? "").split(":");
  const event = record && noticeEvent(record);
  const json = record?.redacted_payload ? JSON.stringify(record.redacted_payload, null, 2) : null;
  const listError = list.error ? "通知消息加载失败，请点击刷新重试" : options.error ? "筛选选项加载失败，请点击刷新重试" : null;
  return <PagePanel error={listError} onRefresh={refresh} showRefresh={false}>
    <form className="scans-filter-panel apple-notifications-filter-panel" onSubmit={e => {e.preventDefault(); applyFilters();}}>
      {[["uid","UID"],["original_order_id","原始交易 ID"],["order_id","订单 ID"],["message_id","消息 ID"]].map(([key,label]) =>
        <ScanFilterField key={key} label={label}><Input allowClear aria-label={label} placeholder={`请输入${label}`} value={draft[key] ?? ""} onChange={e => updateDraft(key, e.target.value)} /></ScanFilterField>)}
      <ScanFilterField label="SKU"><Select showSearch allowClear placeholder="全部" value={draft.sku || undefined} options={(options.data?.skus ?? []).map(value => ({value,label:value}))} onChange={v => updateDraft("sku",v)} /></ScanFilterField>
      <ScanFilterField label="环境"><Select aria-label="环境" allowClear placeholder="全部" value={draft.store_kind || undefined} options={selectOptions(playStoreKinds)} onChange={v => updateDraft("store_kind",v)} /></ScanFilterField>
      <ScanFilterField label="消息类别"><Select aria-label="消息类别" allowClear placeholder="全部" value={draft.family || undefined} options={selectOptions(playNotificationFamilies)} onChange={v => updateDraft("family",v)} /></ScanFilterField>
      <ScanFilterField label="通知类型"><Select aria-label="通知类型" showSearch allowClear placeholder="全部" optionFilterProp="label" value={draft.event_kind || undefined} options={eventOptions} onChange={v => updateDraft("event_kind",v)} /></ScanFilterField>
      <ScanFilterField label="处理状态"><Select allowClear placeholder="全部" value={draft.state || undefined} options={selectOptions(playProcessingStates)} onChange={v => updateDraft("state",v)} /></ScanFilterField>
      <ScanFilterField className="apple-notification-created-at" label="创建时间（UTC+0）"><DatePicker.RangePicker key={dateKey} showTime allowEmpty={[true, true]} format={ORDER_DATE_FORMAT}
        onChange={(_, [from, to]) => setDraft(previous => ({ ...previous, from: utcPickerValue(from),
          to: to ? new Date(Date.parse(utcPickerValue(to)) + 1000).toISOString() : "" }))} /></ScanFilterField>
      <div className="scans-filter-actions"><Button disabled={loading} onClick={reset}>重置</Button><Button className="cyan-button" htmlType="submit" loading={loading}>查询</Button></div>
    </form>
    <section className="scans-table-panel"><div className="billing-table-actions"><Title level={4}>谷歌通知消息列表</Title>
      <Space wrap>{data && <><Tag>{environment === "production" ? "生产环境（prod）" : "开发环境（dev）"}</Tag><Text>{packageName}</Text><Text type="secondary">截至 {formatUtcTime(data.as_of)} UTC</Text></>}<Button onClick={refresh} loading={loading || options.loading}>刷新</Button></Space></div>
      <Table rowKey={row => JSON.stringify([row.topic,row.message_id])} columns={columns} dataSource={data?.rows ?? []} loading={loading} locale={{emptyText:"暂无符合条件的通知消息"}} pagination={false} scroll={{x:1770}} />
      <div className="scans-pagination"><Text>{rangeSummaryPage(page, 20, total)}</Text><Pagination disabled={loading} current={page} total={total} pageSize={20} showSizeChanger={false} onChange={setPage} /></div>
    </section>
    <Drawer className="notification-detail-drawer" rootClassName="notification-detail-drawer-root" title="谷歌通知消息详情" width="55%" open={!!selected} onClose={() => {if (!retrying) setSelected(null);}}>
      {selected && (detail.isError ? <Alert type="error" showIcon message="通知详情加载失败" action={<Button onClick={() => void detail.refetch()}>重试加载</Button>} />
        : !record || !event ? <div className="notification-detail-state"><Spin /></div> : <Space direction="vertical" size="large" style={{width:"100%"}}>
        <DetailSection title="基本信息"><InfoGrid items={[
          {label:"消息 ID",value:record.message_id}, {label:"来源",value:record.topic}, {label:"业务环境与包名",value:record.scope},
          {label:"消息类别",value:event.family}, {label:"通知类型",value:[event.code,event.number].filter(Boolean).join(" · ")}, {label:"状态名称",value:event.name},
          {label:"UID",value:displayValue(record.owner_id)}, {label:"SKU",value:displayValue(record.sku)}, {label:"通知携带的订单 ID",value:displayValue(record.order_id)},
          {label:"原始交易 ID（购买链最早已核实订单）",value:displayValue(record.original_order_id)},
          {label:"购买链（脱敏）",value:displayValue(record.chain)}, {label:"事件时间（UTC+0）",value:formatUtcTime(record.event_at)}, {label:"创建时间（UTC+0）",value:formatUtcTime(record.received_at)},
        ]} /></DetailSection>
        <DetailSection title="处理与最近回查"><InfoGrid items={[
          {label:"处理状态",value:playProcessingStates[record.state] ?? record.state}, {label:"尝试次数",value:record.attempts},
          {label:"下次处理（UTC+0）",value:formatUtcTime(record.next_check_at)}, {label:"最近错误",value:displayValue(record.last_error)},
          {label:"购买类型",value:storeLabel(record)}, {label:"当前订阅状态",value:displayValue(record.purchase_state)},
          {label:"商店确认",value:displayValue(record.acknowledgement)}, {label:"最近回查（UTC+0）",value:formatUtcTime(record.checked_at)},
          {label:"该购买最近订单",value:displayValue(record.latest_order_id)},
        ]} /></DetailSection>
        <DetailSection title="通知内容（脱敏 JSON）">{json ? <><div className="notification-detail-actions"><Button onClick={async () => {
          try { await navigator.clipboard.writeText(json); message.success("已复制脱敏通知内容"); } catch { message.error("复制失败，请手动选择 JSON 复制"); }
        }}>复制 JSON</Button></div><pre className="json-block">{json}</pre></> : <Text type="secondary">{record.topic === "voided-purchases" ? "此记录来自作废购买回扫。" : "此历史消息未保存通知快照。"}</Text>}</DetailSection>
        {session.role === "super_admin" && record.state === "failed" && <Space><Input aria-label="重试原因" placeholder="填写重试原因" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /><Button loading={retrying} disabled={!reason.trim()} onClick={retryNotification}>重新处理</Button></Space>}
      </Space>)}
    </Drawer>
  </PagePanel>;
}

function UsersPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [dateRangeKey, setDateRangeKey] = useState(0);
  const [draft, setDraft] = useState<UserFilters>({ q: "", date_from: "", date_to: "" });
  const [filters, setFilters] = useState<UserFilters>(draft);
  const path = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), page_size: "8" });
    Object.entries(filters).forEach(([key, value]) => value && params.set(key, value));
    return `/users?${params.toString()}`;
  }, [filters, page]);
  const { data, loading, reload, error } = useAdminData<UserListResponse>(path, session);
  const users = data?.items ?? [];
  const columns: ColumnsType<UserItem> = [
    { title: "数据空间 ID", dataIndex: "id", width: 140, ellipsis: true },
    { title: "基础用户 ID", dataIndex: "user_id", width: 130, ellipsis: true, render: displayValue },
    { title: "平台", dataIndex: "platform", width: 90, ellipsis: true },
    { title: "平台状态", dataIndex: "status", width: 100, ellipsis: true },
    { title: "基础账号状态", dataIndex: "base_user_status", width: 120, ellipsis: true, render: displayValue },
    { title: "首次安装日期", dataIndex: "created_at", width: 130, ellipsis: true, render: formatDate },
    { title: "用户身份", dataIndex: "identity", width: 100, ellipsis: true, render: renderUserIdentity },
    { title: "登录账号", width: 230, render: (_, row) => {
      const account = row.email ?? row.device_id ?? "-";
      return <Text ellipsis={{ tooltip: account }} style={{ display: "block", maxWidth: "100%" }}>{account}</Text>;
    } },
    { title: "国家", dataIndex: "country", width: 90, ellipsis: true, render: countryName },
  ];

  function applyFilters() {
    setPage(1);
    setFilters(draft);
  }

  function resetFilters() {
    const empty = { q: "", date_from: "", date_to: "" };
    setDraft(empty);
    setFilters(empty);
    setPage(1);
    setDateRangeKey((value) => value + 1);
  }

  return (
    <PagePanel error={error} onRefresh={reload} className="users-page">
      <FilterBar>
        <Input value={draft.q} onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))} onPressEnter={applyFilters} placeholder="数据空间、基础用户、邮箱或设备号" className="filter-control user-search-control" />
        <Select allowClear value={draft.platform} onChange={(platform) => setDraft((current) => ({ ...current, platform }))} placeholder="平台" className="filter-control" options={userPlatformOptions} />
        <Select allowClear value={draft.identity} onChange={(identity) => setDraft((current) => ({ ...current, identity }))} placeholder="用户身份" className="filter-control" options={identityOptions} />
        <DatePicker.RangePicker key={dateRangeKey} onChange={(_, values) => setDraft((current) => ({ ...current, date_from: values[0], date_to: values[1] }))} />
        <Button className="cyan-button" onClick={applyFilters}>查询</Button>
        <Button onClick={resetFilters}>重置</Button>
      </FilterBar>
      <DataPanel title="用户数据" count={data?.total ?? 0} className="users-table-panel">
        <Table rowKey={(row) => `${row.account_type}-${row.id}`} columns={columns} dataSource={users} loading={loading} size="small" tableLayout="fixed" scroll={{ x: 1120, y: "calc(100dvh - 470px)" }} pagination={{ current: page, pageSize: 8, total: data?.total ?? 0, showSizeChanger: false, showTotal: (total) => `共 ${total} 条`, onChange: setPage }} />
      </DataPanel>
    </PagePanel>
  );
}

function FeedbackPage({ session }: { session: AdminSession }) {
  const [page, setPage] = useState(1);
  const [dateKey, setDateKey] = useState(0);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const path = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), page_size: "5" });
    Object.entries(filters).forEach(([key, value]) => value && params.set(key, value));
    return `/feedbacks?${params.toString()}`;
  }, [filters, page]);
  const { data, loading, reload, error } = useAdminData<{ items: FeedbackTicket[]; total: number; page_size: number }>(path, session);
  const tickets = data?.items ?? [];

  useEffect(() => {
    if (loading || !data) return;
    const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
    if (page > lastPage) setPage(lastPage);
  }, [data, loading, page]);

  function applyFilters() {
    const nextFilters = { ...draft, uid: draft.uid?.trim() ?? "" };
    setDraft(nextFilters);
    setFilters(nextFilters);
    setPage(1);
    reload();
  }

  function resetFilters() {
    setDraft({});
    setFilters({});
    setPage(1);
    setDateKey((value) => value + 1);
  }

  async function updateStatus(ticket: FeedbackTicket, status: FeedbackStatus) {
    await mutate(session, `/feedbacks/${ticket.id}/status`, { method: "PATCH", body: { status } });
    message.success("处理状态已更新");
    reload();
  }

  return (
    <PagePanel error={error} onRefresh={reload}>
      <FilterBar>
        <DatePicker key={`from-${dateKey}`} placeholder="开始时间" onChange={(_, value) => setDraft((current) => ({ ...current, date_from: typeof value === "string" ? value : "" }))} />
        <DatePicker key={`to-${dateKey}`} placeholder="结束时间" onChange={(_, value) => setDraft((current) => ({ ...current, date_to: typeof value === "string" ? value : "" }))} />
        <Select placeholder="平台未知" className="filter-control" disabled />
        <Select placeholder="问题类型" className="filter-control" allowClear value={draft.issue_type || undefined} onChange={(value) => setDraft((current) => ({ ...current, issue_type: value ?? "" }))} options={feedbackTypeOptions} />
        <Select placeholder="处理状态" className="filter-control" allowClear value={draft.status || undefined} onChange={(value) => setDraft((current) => ({ ...current, status: value ?? "" }))} options={feedbackStatusOptions} />
        <Input placeholder="UID 搜索" className="filter-control" value={draft.uid ?? ""} onChange={(event) => setDraft((current) => ({ ...current, uid: event.target.value }))} onPressEnter={applyFilters} />
        <Button className="cyan-button" onClick={applyFilters}>查询</Button>
        <Button onClick={resetFilters}>重置</Button>
      </FilterBar>
      {loading && <Alert message="正在加载反馈" type="info" showIcon />}
      <div className="feedback-list">
        {tickets.map((ticket) => (
          <article className="feedback-card" key={ticket.id}>
            <div className="feedback-card-head">
              <Space>
                <FeedbackStatusTag status={ticket.status} />
                <Tag>{ticket.issue_type}</Tag>
                <Tag>{ticket.module}</Tag>
              </Space>
              <Text>{formatTime(ticket.created_at)}</Text>
            </div>
            <div className="feedback-meta">
              <span>UID：{ticket.uid}</span>
              <span>版本：{ticket.app_version}</span>
              <span>平台：{ticket.platform}</span>
              <span>设备：{ticket.device_model}</span>
              <span>系统：{ticket.os_version}</span>
              <span>邮箱：{ticket.email}</span>
            </div>
            <p>{ticket.message}</p>
            <Space>
              <Button size="small" className="cyan-button" onClick={() => updateStatus(ticket, "processed")}>
                标记为已处理
              </Button>
              <Button size="small" onClick={() => updateStatus(ticket, "ignored")}>
                无需处理
              </Button>
            </Space>
          </article>
        ))}
      </div>
      <div className="feedback-footer">
        <Text>{rangeSummaryPage(page, data?.page_size ?? 5, data?.total ?? 0)}</Text>
        <Pagination size="small" current={page} pageSize={data?.page_size ?? 5} total={data?.total ?? 0} showSizeChanger={false} onChange={setPage} />
      </div>
    </PagePanel>
  );
}

function ScansPage({ session }: { session: AdminSession }) {
  const [selected, setSelected] = useState<ScanDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailRequest = useRef({ version: 0, controller: null as AbortController | null });
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const queryPath = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), page_size: "10" });
    Object.entries(filters).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
    return `/scans?${params.toString()}`;
  }, [filters, page]);
  const { data, loading, reload, error } = useAdminData<ScanListResponse>(queryPath, session);
  const scans = data?.items ?? [];

  useEffect(() => () => {
    detailRequest.current.version += 1;
    detailRequest.current.controller?.abort();
  }, []);

  async function openDetail(scanId: string) {
    const request = detailRequest.current;
    request.controller?.abort();
    request.controller = new AbortController();
    const version = ++request.version;
    setDetailId(scanId);
    setSelected(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const detail = await adminRequest<ScanDetail>(`/scans/${scanId}`, { token: session.accessToken, signal: request.controller.signal });
      if (version === request.version) setSelected(detail);
    } catch (requestError) {
      if (version === request.version && !request.controller.signal.aborted) setDetailError(errorMessage(requestError));
    } finally {
      if (version === request.version) setDetailLoading(false);
    }
  }

  function closeDetail() {
    detailRequest.current.version += 1;
    detailRequest.current.controller?.abort();
    setDetailId(null);
    setSelected(null);
    setDetailError(null);
    setDetailLoading(false);
  }

  function applyScanFilters() {
    setPage(1);
    setFilters(draft);
    reload();
  }

  const columns: ColumnsType<ScanListItem> = [
    { title: "SCAN ID", dataIndex: "scan_id", ellipsis: true },
    { title: "卡牌图片", dataIndex: "image_url", render: (value: string) => <AuthenticatedScanImage path={value} session={session} className="scan-thumb" /> },
    { title: "UID", dataIndex: "uid" },
    { title: "环境", dataIndex: "environment" },
    { title: "APP版本", dataIndex: "app_version" },
    { title: "扫描时间", dataIndex: "scan_time", render: formatTime },
    { title: "识别状态", dataIndex: "recognition_status", render: renderRecognitionStatus },
    { title: "是否修改结果", dataIndex: "modified_result", render: (value: boolean) => (value ? "是" : "否") },
    { title: "操作", render: (_, row) => <Button type="link" onClick={() => void openDetail(row.scan_id)}>查看详情</Button> },
  ];

  return (
    <div className="scans-page">
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={reload}>重试</Button>} />}
      <section className="scans-filter-panel scan-records-filter-panel">
        <ScanFilterField label="扫描时间">
          <DatePicker.RangePicker placeholder={["扫描开始", "扫描结束"]} onChange={(_, values) => setDraft((current) => ({ ...current, date_from: values[0], date_to: values[1] }))} />
        </ScanFilterField>
        <ScanFilterField label="UID">
          <Input placeholder="输入用户 ID" value={draft.uid ?? ""} onChange={(event) => setDraft((current) => ({ ...current, uid: event.target.value }))} />
        </ScanFilterField>
        <ScanFilterField label="卡牌类型">
          <Select placeholder="全部" allowClear value={draft.card_type || undefined} options={scanCardTypeOptions} onChange={(value) => setDraft((current) => ({ ...current, card_type: value ?? "" }))} />
        </ScanFilterField>
        <ScanFilterField label="平台">
          <Select placeholder="全部" allowClear value={draft.platform || undefined} options={scanPlatformOptions} onChange={(value) => setDraft((current) => ({ ...current, platform: value ?? "" }))} />
        </ScanFilterField>
        <ScanFilterField label="环境">
          <Select placeholder="全部" allowClear value={draft.environment || undefined} options={environmentOptions} onChange={(value) => setDraft((current) => ({ ...current, environment: value ?? "" }))} />
        </ScanFilterField>
        <ScanFilterField label="App 版本">
          <Input placeholder="e.g. 2.4.0" value={draft.app_version ?? ""} onChange={(event) => setDraft((current) => ({ ...current, app_version: event.target.value }))} />
        </ScanFilterField>
        <ScanFilterField label="识别状态">
          <Select placeholder="全部" allowClear value={draft.recognition_status || undefined} options={recognitionOptions} onChange={(value) => setDraft((current) => ({ ...current, recognition_status: value ?? "" }))} />
        </ScanFilterField>
        <ScanFilterField label="用户确认状态">
          <Select placeholder="全部" allowClear value={draft.user_confirmation_status || undefined} options={confirmationOptions} onChange={(value) => setDraft((current) => ({ ...current, user_confirmation_status: value ?? "" }))} />
        </ScanFilterField>
        <ScanFilterField label="是否修改结果">
          <Select placeholder="全部" allowClear value={draft.modified_result || undefined} options={[{ value: "true", label: "是" }, { value: "false", label: "否" }]} onChange={(value) => setDraft((current) => ({ ...current, modified_result: value ?? "" }))} />
        </ScanFilterField>
        <div className="scans-filter-actions">
          <Button className="cyan-button" onClick={applyScanFilters}>查询</Button>
          <Button onClick={() => { setDraft({}); setFilters({}); setPage(1); }}>重置</Button>
        </div>
      </section>
      <section className="scans-table-panel">
        <Table rowKey="scan_id" columns={columns} dataSource={scans} loading={loading} pagination={false} scroll={{ x: 1100 }} />
        <div className="scans-pagination">
          <Text>{rangeSummaryPage(page, data?.page_size ?? 10, data?.total ?? 0)}</Text>
          <Pagination size="small" current={page} pageSize={data?.page_size ?? 10} total={data?.total ?? 0} showSizeChanger={false} onChange={setPage} />
        </div>
      </section>
      <p className="scans-data-note">ⓘ 数据用途说明：扫描图片和识别结果仅用于问题排查、支持与识别质量审计。</p>
      <ScanDetailDrawer scan={selected} session={session} open={detailId !== null} loading={detailLoading} error={detailError} onRetry={() => detailId && void openDetail(detailId)} onClose={closeDetail} />
    </div>
  );
}

function ScanFilterField({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={`scan-filter-field${className ? ` ${className}` : ""}`}><span>{label}</span>{children}</label>;
}

function PermissionsPage({ session }: { session: AdminSession }) {
  const canManage = session.role === "super_admin";
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PermissionItem | null>(null);
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState({ q: "", status: "" });
  const [filters, setFilters] = useState(draft);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm<{ role: AdminRole; status: PermissionStatus }>();
  const path = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), page_size: "8" });
    if (filters.q) params.set("q", filters.q);
    if (filters.status) params.set("status", filters.status);
    return `/permissions?${params.toString()}`;
  }, [filters, page]);
  const { data, loading, reload, error } = useAdminData<PagedResponse<PermissionItem>>(path, session);
  const permissions = data?.items ?? [];

  useEffect(() => {
    if (loading || !data) return;
    const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
    if (page > lastPage) setPage(lastPage);
  }, [data, loading, page]);
  useEffect(() => {
    if (editing) editForm.setFieldsValue({ role: editing.role, status: editing.permission_status });
  }, [editing, editForm]);

  function applyFilters() {
    const next = { ...draft, q: draft.q.trim() };
    setDraft(next);
    setFilters(next);
    setPage(1);
    reload();
  }
  function resetFilters() {
    const empty = { q: "", status: "" };
    setDraft(empty);
    setFilters(empty);
    setPage(1);
    reload();
  }
  async function savePermission(values: { email: string; role: AdminRole; password: string }) {
    await mutate(session, "/permissions", { method: "POST", body: values });
    setModalOpen(false);
    form.resetFields();
    setPage(1);
    reload();
  }
  async function saveEditedPermission(values: { role: AdminRole; status: PermissionStatus }) {
    if (!editing) return;
    await mutate(session, `/permissions/${editing.id}`, { method: "PATCH", body: values });
    setEditing(null);
    editForm.resetFields();
    reload();
  }

  async function togglePermission(row: PermissionItem) {
    await mutate(session, `/permissions/${row.id}`, {
      method: "PATCH",
      body: { status: row.permission_status === "active" ? "disabled" : "active" },
    });
    reload();
  }

  const columns: ColumnsType<PermissionItem> = [
    { title: "邮箱账号", dataIndex: "email" },
    { title: "权限状态", dataIndex: "permission_status", render: renderPermissionStatus },
    { title: "添加时间", dataIndex: "created_at", render: formatDate },
    { title: "更新时间", dataIndex: "updated_at", render: formatDate },
    {
      title: "操作",
      render: (_, row) => (
        <Space>
          <Button type="link" disabled={!canManage} onClick={() => setEditing(row)}>编辑</Button>
          <Button type="link" disabled={!canManage} danger={row.permission_status === "active"} onClick={() => togglePermission(row)}>
            {row.permission_status === "active" ? "停用" : "启用"}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <PagePanel error={error} onRefresh={reload}>
      <section className="rules-box">
        <Title level={5}>权限规则说明</Title>
        <Text>只有授权账号可登录后台；停用账号将无法访问后台。</Text>
      </section>
      <div className="toolbar-row">
        <FilterBar>
          <Input placeholder="邮箱账号" className="filter-control" value={draft.q} onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))} onPressEnter={applyFilters} />
          <Select placeholder="权限状态" className="filter-control" allowClear value={draft.status || undefined} onChange={(status) => setDraft((current) => ({ ...current, status: status ?? "" }))} options={permissionStatusOptions} />
          <Button className="cyan-button" onClick={applyFilters}>查询</Button>
          <Button onClick={resetFilters}>重置</Button>
        </FilterBar>
        <Button className="cyan-button" disabled={!canManage} onClick={() => setModalOpen(true)}>
          新增授权账号
        </Button>
      </div>
      <DataPanel title="授权账号" count={data?.total ?? 0}>
        <Table rowKey="id" columns={columns} dataSource={permissions} loading={loading} pagination={{ current: page, pageSize: 8, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }} />
      </DataPanel>
      <Modal open={modalOpen} title="新增授权账号" onCancel={() => setModalOpen(false)} onOk={form.submit}>
        <Form form={form} layout="vertical" onFinish={savePermission} initialValues={{ role: "operator" }}>
          <Form.Item name="email" label="邮箱账号" rules={[{ required: true, type: "email" }]}>
            <Input />
          </Form.Item>
          <Form.Item name="role" label="账号角色" rules={[{ required: true }]}>
            <Select options={[{ value: "operator", label: "运营管理员" }, { value: "super_admin", label: "超级管理员" }]} />
          </Form.Item>
          <Form.Item name="password" label="初始密码" rules={[{ required: true }]}>
            <Input.Password />
          </Form.Item>
        </Form>
      </Modal>
      <Modal open={editing !== null} title="编辑授权账号" onCancel={() => setEditing(null)} onOk={editForm.submit}>
        <Form form={editForm} layout="vertical" onFinish={saveEditedPermission}>
          <Form.Item label="邮箱账号"><Text>{editing?.email}</Text></Form.Item>
          <Form.Item name="role" label="账号角色" rules={[{ required: true }]}>
            <Select options={[{ value: "operator", label: "运营管理员" }, { value: "super_admin", label: "超级管理员" }]} />
          </Form.Item>
          <Form.Item name="status" label="权限状态" rules={[{ required: true }]}>
            <Select options={permissionStatusOptions} />
          </Form.Item>
        </Form>
      </Modal>
    </PagePanel>
  );
}

function AppVersionsPage({ session }: { session: AdminSession }) {
  const [editing, setEditing] = useState<AppVersionItem | null>(null);
  const [saving, setSaving] = useState(false);
  const mutationPending = useRef(false);
  const [form] = Form.useForm<AppVersionItem>();
  const { data, loading, reload, updateData, error } = useAdminData<{ environment: "development" | "production"; items: AppVersionItem[] }>("/app-versions", session);

  useEffect(() => {
    if (editing) form.setFieldsValue(editing);
  }, [editing, form]);

  async function saveVersion(values: AppVersionItem) {
    if (!editing || mutationPending.current) return;
    mutationPending.current = true;
    setSaving(true);
    try {
      const saved = await adminRequest<AppVersionItem>(`/app-versions/${editing.platform}`, { method: "PATCH", body: values, token: session.accessToken });
      updateData((current) => current && ({ ...current, items: current.items.map((item) => item.platform === saved.platform ? saved : item) }));
      setEditing(null);
      message.success("版本规则已保存");
    } catch (requestError) {
      message.error(errorMessage(requestError));
    } finally {
      mutationPending.current = false;
      setSaving(false);
    }
  }

  async function toggleVersion(row: AppVersionItem) {
    if (mutationPending.current) return;
    mutationPending.current = true;
    setSaving(true);
    try {
      const saved = await adminRequest<AppVersionItem>(`/app-versions/${row.platform}`, {
        method: "PATCH",
        body: { ...row, status: row.status === "enabled" ? "disabled" : "enabled" },
        token: session.accessToken,
      });
      updateData((current) => current && ({ ...current, items: current.items.map((item) => item.platform === saved.platform ? saved : item) }));
    } catch (requestError) {
      message.error(errorMessage(requestError));
    } finally {
      mutationPending.current = false;
      setSaving(false);
    }
  }

  function closeEditor() {
    if (!mutationPending.current) setEditing(null);
  }

  const columns: ColumnsType<AppVersionItem> = [
    { title: "操作平台", dataIndex: "platform", render: (value: AppVersionItem["platform"]) => appVersionPlatformLabel(value) },
    { title: "最低支持版本", dataIndex: "min_supported_version" },
    { title: "建议更新版本", dataIndex: "recommended_version", render: (value: string) => <Text className="accent-text">{value}</Text> },
    { title: "强制更新", dataIndex: "force_update", render: (value: boolean) => value ? "开启" : "关闭" },
    { title: "更新时间", dataIndex: "updated_at", render: formatDate },
    { title: "状态", dataIndex: "status", render: renderAppVersionStatus },
    {
      title: "操作",
      render: (_, row) => (
        <Space>
          <Button type="link" disabled={loading || saving} onClick={() => { if (!mutationPending.current) setEditing(row); }}>
            编辑
          </Button>
          <Button type="link" disabled={loading || saving} danger={row.status === "enabled"} onClick={() => toggleVersion(row)}>
            {row.status === "enabled" ? "禁用" : "启用"}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <PagePanel error={error} onRefresh={reload} refreshing={loading || saving}>
      {data && <Alert type="info" showIcon message={`当前环境：${data.environment === "production" ? "生产（prod）" : "开发（dev）"}。版本规则仅影响连接此环境的 App。`} />}
      <div className="top-tabs">
        <strong>版本管理</strong>
      </div>
      <section className="table-panel narrow-table">
        <Table rowKey="platform" columns={columns} dataSource={data?.items ?? []} loading={loading} pagination={false} />
      </section>
      <Drawer
        open={!!editing}
        title="编辑版本管理"
        width={520}
        closable={false}
        onClose={closeEditor}
        extra={<Button type="text" disabled={saving} onClick={closeEditor}>×</Button>}
      >
        <Form form={form} layout="vertical" onFinish={saveVersion} requiredMark={false} disabled={saving}>
          <Form.Item
            name="platform"
            label="操作平台"
            getValueProps={(value: AppVersionItem["platform"]) => ({ value: appVersionPlatformLabel(value) })}
          >
            <Input disabled />
          </Form.Item>
          <div className="two-col-form">
            <Form.Item name="min_supported_version" label="最低支持版本" rules={[{ required: true, message: "请输入最低支持版本" }, { pattern: /^\d+\.\d+\.\d+$/, message: "请输入三段版本号，例如 1.0.1" }]}>
              <Input />
            </Form.Item>
            <Form.Item name="recommended_version" label="建议更新版本" dependencies={["min_supported_version"]} rules={[
              { required: true, message: "请输入建议更新版本" },
              { pattern: /^\d+\.\d+\.\d+$/, message: "请输入三段版本号，例如 1.0.1" },
              ({ getFieldValue }) => ({ validator(_, value: string) {
                const minimum = String(getFieldValue("min_supported_version") ?? "").split(".").map(Number);
                const recommended = String(value ?? "").split(".").map(Number);
                for (let i = 0; i < 3; i++) {
                  if (recommended[i] < minimum[i]) return Promise.reject(new Error("建议更新版本不能低于最低支持版本"));
                  if (recommended[i] > minimum[i]) break;
                }
                return Promise.resolve();
              } }),
            ]}>
              <Input />
            </Form.Item>
          </div>
          <Form.Item name="force_update" label="强制更新" valuePropName="checked" extra="开启后，低于最低支持版本的用户必须更新；已达到最低版本的用户可稍后更新。构建号不参与比较。">
            <Switch />
          </Form.Item>
          <Form.Item name="store_url" label="应用商店地址" dependencies={["status"]} rules={[
            { type: "url", message: "请输入有效的 HTTP(S) 地址" },
            ({ getFieldValue }) => ({ required: getFieldValue("status") === "enabled", message: "启用更新前必须填写可用的应用下载地址" }),
          ]}>
            <Input placeholder="https://..." />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select options={[{ value: "enabled", label: "生效中" }, { value: "disabled", label: "已停用" }]} />
          </Form.Item>
          <div className="drawer-footer">
            <Button disabled={saving} onClick={closeEditor}>取消</Button>
            <Button className="cyan-button" htmlType="submit" loading={saving}>
              保存
            </Button>
          </div>
        </Form>
      </Drawer>
    </PagePanel>
  );
}

function ScanDetailDrawer({ scan, session, open, loading, error, onRetry, onClose }: {
  scan: ScanDetail | null;
  session: AdminSession;
  open: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <Drawer open={open} onClose={onClose} title="扫描详情" width={560} className="scan-detail-drawer">
      {loading && <Spin size="large" />}
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={onRetry}>重试</Button>} />}
      {scan && (
        <Space direction="vertical" size={20} className="drawer-stack">
          <DetailSection title="扫描图片">
            <AuthenticatedScanImage path={scan.image_url} session={session} className="scan-preview" preview />
            <Input value={scan.image_url ? "Private R2 scan image" : "-"} readOnly addonAfter="受控访问" />
          </DetailSection>
          <DetailSection title="基础信息">
            <InfoGrid items={[
              { label: "Scan ID", value: scan.scan_id },
              { label: "UID", value: scan.uid },
              { label: "平台", value: scan.platform },
              { label: "环境", value: scan.environment },
              { label: "App 版本", value: scan.app_version },
              { label: "设备型号", value: scan.device_model },
              { label: "系统版本", value: scan.os_version },
              { label: "扫描时间", value: formatTime(scan.scan_time) },
            ]} />
          </DetailSection>
          <DetailSection title="系统识别结果">
            <InfoGrid items={[
              { label: "状态", value: renderRecognitionStatus(String(scan.system_result.status ?? scan.recognition_status)) },
              { label: "名称", value: displayValue(scan.system_result.name) },
              { label: "IP / Game", value: displayValue(scan.system_result.ip_game) },
              { label: "Set", value: displayValue(scan.system_result.set) },
              { label: "Number", value: displayValue(scan.system_result.number) },
              { label: "置信度", value: confidenceText(scan.system_result.confidence) },
              { label: "候选数量", value: displayValue(scan.system_result.candidate_count) },
              { label: "OCR 文本", value: displayOptionalText(scan.system_result.ocr_text) },
            ]} />
          </DetailSection>
          <DetailSection title="用户确认结果">
            <InfoGrid items={[
              { label: "确认状态", value: displayValue(scan.user_result.confirmation_status ?? scan.user_confirmation_status) },
              { label: "最终卡牌", value: displayValue(scan.user_result.final_card) },
              { label: "是否修改", value: displayValue(scan.user_result.modified_result ?? scan.modified_result) },
              { label: "加入库存", value: displayValue(scan.user_result.added_to_inventory) },
              { label: "加入愿望单", value: displayValue(scan.user_result.added_to_wishlist) },
            ]} />
          </DetailSection>
          <DetailSection title="候选识别结果">
            <div className="candidate-list">
              {scan.candidates.map((candidate, index) => (
                <div className="candidate-card" key={index}>
                  <span className="candidate-thumb">
                    {typeof candidate.image_url === "string" && candidate.image_url && (
                      <Image
                        src={candidate.image_url}
                        alt={String(candidate.name ?? "候选卡牌")}
                        title="点击放大"
                        width="100%"
                        height="100%"
                        loading="lazy"
                        preview={{ mask: false }}
                      />
                    )}
                  </span>
                  <div>
                    <strong>{displayValue(candidate.name)}</strong>
                    <Text>{displayValue(candidate.set_code ?? candidate.set)} {displayValue(candidate.card_number ?? candidate.number)} · {confidenceText(candidate.confidence)}</Text>
                  </div>
                </div>
              ))}
            </div>
          </DetailSection>
        </Space>
      )}
    </Drawer>
  );
}

function AuthenticatedScanImage({ path, session, className, preview = false }: { path: string; session: AdminSession; className: string; preview?: boolean }) {
  const [source, setSource] = useState<string | null>(null);
  const { data: blob } = useQuery({
    queryKey: ["admin-scan-image", session.accessToken, path],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API_BASE}${path}`, {
        headers: createAdminRequestHeaders({ Authorization: `Bearer ${session.accessToken}` }),
        signal,
      });
      dispatchSessionExpiredOnUnauthorized(response, session.accessToken);
      if (!response.ok) throw new Error("Scan image unavailable");
      return response.blob();
    },
    enabled: Boolean(path),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useEffect(() => {
    if (!blob) {
      setSource(null);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    setSource(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [blob]);
  return source
    ? preview
      ? (
        <Image
          className={className}
          src={source}
          alt="扫描卡牌"
          title="点击放大"
          width="100%"
          preview={{ mask: false }}
        />
      )
      : <img className={className} src={source} alt="扫描卡牌" />
    : <span className={`${className} scan-image-placeholder`} aria-label="图片未存储" />;
}

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="detail-section">
      <Title level={5}>{title}</Title>
      {children}
    </section>
  );
}

function InfoGrid({ items }: { items: Array<{ label: string; value: React.ReactNode }> }) {
  return (
    <div className="info-grid">
      {items.map((item) => (
        <div className="info-item" key={item.label}>
          <Text>{item.label}</Text>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

function DataPanel({ title, count, children, className = "" }: { title: string; count?: number; children: React.ReactNode; className?: string }) {
  return (
    <section className={`table-panel ${className}`.trim()}>
      <div className="panel-heading">
        <Title level={4}>{title}</Title>
        {count !== undefined && <Text>共 {count.toLocaleString()} 条结果</Text>}
      </div>
      {children}
    </section>
  );
}

function PagePanel({ error, onRefresh, children, className = "", refreshing = false, showRefresh = true }: { error: string | null; onRefresh: () => void; children: React.ReactNode; className?: string; refreshing?: boolean; showRefresh?: boolean }) {
  return (
    <div className={`page-panel ${className}`.trim()}>
      {showRefresh && <div className="refresh-row">
        <span />
        <Button disabled={refreshing} loading={refreshing} onClick={onRefresh}>刷新</Button>
      </div>}
      {error && <Alert type="error" showIcon message={error} />}
      {children}
    </div>
  );
}

function FilterBar({ children }: { children: React.ReactNode }) {
  return <section className="filter-bar">{children}</section>;
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="metric-box">
      <Text>{label}</Text>
      <strong>{value.toLocaleString()}</strong>
    </div>
  );
}

function LineChart({ data }: { data: Array<{ date: string; total: number }> }) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const points = data;
  const max = Math.max(...points.map((item) => item.total), 1);
  const pointX = (index: number) => points.length === 1 ? 380 : 36 + (index * 672) / Math.max(points.length - 1, 1);
  const pointY = (total: number) => 180 - (total / max) * 120;
  const labelInterval = Math.max(1, Math.ceil(points.length / 8));
  const path = points
    .map((item, index) => {
      const x = pointX(index);
      const y = pointY(item.total);
      return `${index === 0 ? "M" : "L"} ${x} ${y}`;
    })
    .join(" ");
  const selectedIndex = points.findIndex((item) => item.date === selectedDate);
  const selected = selectedIndex >= 0 ? points[selectedIndex] : null;
  const selectedX = selected ? pointX(selectedIndex) : 0;
  const selectedY = selected ? pointY(selected.total) : 0;
  const tooltipX = Math.min(Math.max(selectedX - 66, 28), 596);
  const tooltipY = Math.max(selectedY - 48, 8);

  return (
    <svg className="line-chart" viewBox="0 0 760 220" role="img" aria-label="安装趋势">
      {[40, 80, 120, 160, 200].map((y) => <line key={y} x1="28" x2="728" y1={y} y2={y} />)}
      <path d={path} />
      {points.length === 0 && <text className="chart-empty" x="380" y="116">所选周期暂无安装数据</text>}
      {points.map((item, index) => {
        const x = pointX(index);
        const y = pointY(item.total);
        return (
          <g
            className="chart-point"
            key={`${item.date}-${index}`}
            role="button"
            tabIndex={0}
            aria-label={`${item.date}，安装量 ${item.total}`}
            onMouseEnter={() => setSelectedDate(item.date)}
            onFocus={() => setSelectedDate(item.date)}
            onClick={() => setSelectedDate(item.date)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") setSelectedDate(item.date);
            }}
          >
            <circle cx={x} cy={y} r="5" />
            {(index % labelInterval === 0 || index === points.length - 1) && <text x={x} y="208">{item.date.slice(5)}</text>}
          </g>
        );
      })}
      {selected && (
        <g className="chart-tooltip" pointerEvents="none">
          <rect x={tooltipX} y={tooltipY} width="132" height="36" rx="4" />
          <text x={tooltipX + 66} y={tooltipY + 22}>{selected.date} · {selected.total}</text>
        </g>
      )}
    </svg>
  );
}

function useAdminData<T>(path: string, session: AdminSession) {
  const key = `${session.accessToken}\0${path}`;
  const [result, setResult] = useState<{ key: string; data: T | null; loading: boolean; error: string | null }>({ key, data: null, loading: true, error: null });
  const [version, setVersion] = useState(0);
  const requestController = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    requestController.current = controller;
    setResult((current) => ({ key, data: current.key === key ? current.data : null, loading: true, error: null }));
    adminRequest<T>(path, { token: session.accessToken, signal: controller.signal })
      .then((nextData) => {
        if (alive && !controller.signal.aborted) setResult({ key, data: nextData, loading: false, error: null });
      })
      .catch((requestError) => {
        if (alive && !controller.signal.aborted) setResult((current) => ({ key, data: current.key === key ? current.data : null, loading: false, error: errorMessage(requestError) }));
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [key, path, session.accessToken, version]);

  const current = result.key === key ? result : { data: null, loading: true, error: null };
  return useMemo(() => ({
    data: current.data,
    loading: current.loading,
    error: current.error,
    reload: () => setVersion((value) => value + 1),
    updateData: (update: (data: T | null) => T | null) => {
      requestController.current?.abort();
      setResult((previous) => ({ key, data: update(previous.key === key ? previous.data : null), loading: false, error: null }));
    },
  }), [key, current.data, current.loading, current.error]);
}

function mutate(session: AdminSession, path: string, init: AdminRequestInit) {
  return adminRequest(path, { ...init, token: session.accessToken });
}

async function adminRequest<T>(path: string, init: AdminRequestInit = {}): Promise<T> {
  const headers = createAdminRequestHeaders(init.headers);
  if (init.token) headers.set("Authorization", `Bearer ${init.token}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  dispatchSessionExpiredOnUnauthorized(response, init.token);
  const payload = (await response.json().catch((error: unknown) => {
    if (!(error instanceof SyntaxError)) throw error;
    throw new AdminApiError("REQUEST_FAILED", `后台响应格式异常（HTTP ${response.status}），请刷新后重试。`, response.status);
  })) as ApiResponse<T>;
  if (!response.ok || !payload.success) {
    if (payload.success) throw new AdminApiError("REQUEST_FAILED", "请求失败");
    throw new AdminApiError(payload.error.code, payload.error.message, response.status, payload.error.fields);
  }
  return payload.data;
}

async function refreshAdminSession(session: AdminSession): Promise<AdminSession> {
  const body = await adminRequest<{ access_token: string }>("/auth/refresh", {
    method: "POST",
    body: { refresh_token: session.refreshToken },
  });
  if (typeof body.access_token !== "string" || body.access_token.length === 0) {
    throw new AdminApiError("INVALID_REFRESH_RESPONSE", "登录状态无效。", 401);
  }
  return { ...session, accessToken: body.access_token };
}

async function downloadAdminFile(path: string, session: AdminSession, fallbackName: string) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: createAdminRequestHeaders({ Authorization: `Bearer ${session.accessToken}` }),
  });
  dispatchSessionExpiredOnUnauthorized(response, session.accessToken);
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as ApiFailure | null;
    throw new AdminApiError(payload?.error.code ?? "DOWNLOAD_FAILED", payload?.error.message ?? "导出失败");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function filterParams(filters: Record<string, string>): string {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => value && params.set(key, value));
  return params.toString();
}

function dispatchSessionExpiredOnUnauthorized(response: Response, token?: string) {
  if (token && response.status === 401) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
}

function isAuthenticationFailure(error: unknown): boolean {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}

class AdminApiError extends Error {
  constructor(readonly code: string, messageText: string, readonly status?: number, readonly fields?: Array<{ path: string; message: string }>) {
    super(messageText);
  }
}

function readStoredSession(): AdminSession | null {
  try {
    const value = window.localStorage.getItem(SESSION_STORAGE_KEY);
    return value ? (JSON.parse(value) as AdminSession) : null;
  } catch {
    return null;
  }
}

function FeedbackStatusTag({ status }: { status: FeedbackStatus }) {
  const map = {
    pending: { color: "gold", text: "待处理" },
    processed: { color: "green", text: "已处理" },
    ignored: { color: "default", text: "无需处理" },
  } satisfies Record<FeedbackStatus, { color: string; text: string }>;
  return <Tag color={map[status].color}>{map[status].text}</Tag>;
}

function renderPermissionStatus(value: PermissionStatus) {
  return value === "active" ? <Badge status="success" text="启用" /> : <Badge status="default" text="停用" />;
}

function renderAppVersionStatus(value: AppVersionStatus) {
  return value === "enabled" ? <Tag color="green">生效中</Tag> : <Tag>已停用</Tag>;
}

function billingOrderStatusTag(value: string | null) {
  return value ? <Tag>{billingStatusOptions.find((option) => option.value === value)?.label ?? value}</Tag> : "--";
}

function billingSubscriptionStatusTag(value: string | null) {
  return value ? <Tag>{billingSubscriptionStatusOptions.find((option) => option.value === value)?.label ?? value}</Tag> : "--";
}

function billingAutoRenewTag(value: number | null) {
  return value === null ? "--" : <Tag>{value ? "是" : "否"}</Tag>;
}

function billingEnvironmentLabel(value: string | null) {
  if (value === "Production") return "正式";
  if (value === "Sandbox") return "测试";
  return displayValue(value);
}

function billingEnvironmentDetailLabel(value: string | null) {
  if (value === "Production") return "Production（正式）";
  if (value === "Sandbox") return "Sandbox（测试）";
  return value || "--";
}

function prettyJson(value: string): string {
  try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
}

function notificationFailureLabel(value: string): string {
  const labels: Record<string, string> = {
    verification_failed: "JWS 验签失败",
    parse_failed: "Payload 解析失败",
    correction_required: "需要 Apple Server API 校正",
    processing_failed: "业务处理失败",
  };
  return labels[value] ?? "通知尚无可展示内容";
}

function renderRecognitionStatus(value: string) {
  if (value === "success") return <Tag color="cyan">识别成功</Tag>;
  if (value === "no_match") return <Tag color="gold">未命中</Tag>;
  return <Tag color="red">识别失败</Tag>;
}

function renderUserIdentity(value: UserItem["identity"]) {
  const labels = { anonymous: "游客", email: "邮箱", google: "Google", apple: "Apple" };
  const colors = { anonymous: "default", email: "cyan", google: "blue", apple: "purple" };
  return <Tag color={colors[value]}>{labels[value]}</Tag>;
}

function formatDate(value: string | null) {
  return value ? value.slice(0, 10) : "-";
}

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : "-";
}

function formatUtcTime(value: string | null) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function displayValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function displayOptionalText(value: unknown) {
  return typeof value === "string" ? value : "";
}

function confidenceText(value: unknown) {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return displayValue(value);
  const rounded = Math.round(numeric * 1000) / 1000;
  return `${rounded.toFixed(3).replace(/\.?0+$/, "")}%`;
}

function rangeSummaryPage(page: number, pageSize: number, total: number) {
  if (total === 0) return "显示 0 条，共 0 条";
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  return `显示 ${start}-${end} 条，共 ${total.toLocaleString()} 条`;
}

function queryPath(base: string, page: number, filters: Record<string, string>): string {
  const params = new URLSearchParams({ page: String(page), page_size: "20" });
  Object.entries(filters).forEach(([key, value]) => value && params.set(key, value));
  return `${base}?${params.toString()}`;
}

function csvValues(value: string | undefined): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}

function formatMicros(value: number | null, currency: string | null): string {
  if (value === null || !currency) return "-";
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value / 1000000);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "请求失败，请稍后重试";
}

const environmentOptions = [{ value: "production", label: "Production" }, { value: "development", label: "Development" }];
const userPlatformOptions = [
  { value: "ios", label: "iOS" },
  { value: "android", label: "Android" },
];
const identityOptions = [
  { value: "google", label: "Google" }, { value: "anonymous", label: "游客" },
  { value: "apple", label: "Apple" }, { value: "email", label: "邮箱" },
];
const feedbackTypeOptions = ["Bug Report", "Feature Request", "Improvement", "Other"].map((value) => ({ value, label: value }));
const feedbackStatusOptions = [
  { value: "pending", label: "待处理" },
  { value: "processed", label: "已处理" },
  { value: "ignored", label: "无需处理" },
];
const recognitionOptions = [
  { value: "success", label: "识别成功" },
  { value: "no_match", label: "未命中" },
  { value: "failed", label: "识别失败" },
];
const scanPlatformOptions = ["iOS", "Android", "web"].map((value) => ({ value, label: value }));
const scanCardTypeOptions = [{ value: "0", label: "TCG" }, { value: "1", label: "SPORTS" }];
const confirmationOptions = [{ value: "confirmed", label: "已确认" }, { value: "pending", label: "待确认" }];
const billingStatusOptions = [
  ["trial", "试用期"], ["initial_purchase", "首次付款"], ["trial_conversion", "试用转付费"], ["upgrade", "升级付款"],
  ["renewal", "续期付款"], ["grace_recovery", "宽限期重试成功"],
  ["billing_recovery", "重试期成功"], ["refunded", "退款"], ["partial_refund", "部分退款"],
  ["charged", "已扣款"], ["unreconciled", "待对账"],
].map(([value, label]) => ({ value, label }));
const billingSubscriptionStatusOptions = [
  ["TRIAL", "试用中"], ["ACTIVE", "生效中"], ["GRACE_PERIOD", "宽限期"],
  ["BILLING_RETRY", "重试期"], ["EXPIRED", "已过期"], ["PAUSED", "已暂停"], ["REVOKED", "已撤销"],
  ["PENDING", "待支付"], ["PENDING_PURCHASE_CANCELED", "待支付取消"], ["CANCELED", "已取消"],
].map(([value, label]) => ({ value, label }));
const billingChargeCountOptions = [0, 1, 2, 3, 4].map((value) => ({ value: String(value), label: `${value} 次` }))
  .concat([{ value: "5_plus", label: "5 次及以上" }]);
const billingEnvironmentOptions = [{ value: "Production", label: "正式" }, { value: "Sandbox", label: "测试" }];
const permissionStatusOptions = [{ value: "active", label: "启用" }, { value: "disabled", label: "停用" }];

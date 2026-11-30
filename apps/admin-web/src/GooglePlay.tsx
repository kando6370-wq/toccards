import { Alert, Button, Form, Input, Modal, Select, Space, Table, Tag, Typography, message } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestId } from "./request-id";
import { subscriptionErrorMessage, type SubscriptionRequest } from "./subscription-config/model";
import "./subscription-config/SubscriptionConfigPage.css";

const { Title, Text, Paragraph } = Typography;
type PlayEvent = {
  kind: "charge" | "refund" | null; event_at: string | null; amount_micros: number | null; usd_micros: number | null;
  currency: string | null; tax_micros: number | null; fx_snapshot: unknown; related_message_id: string | null;
};
function price(value: number | null, currency: string | null) {
  return value == null || !currency ? "--" : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value / 1e6);
}

export function PlayOrderEvents({ orderId, storeKind, accountKey, request }: {
  orderId: string; storeKind: "live" | "test"; accountKey: string; request: SubscriptionRequest;
}) {
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ order_id: orderId, store_kind: storeKind, page: String(page) });
  const query = useQuery({ queryKey: ["play-order-events", accountKey, params.toString()],
    queryFn: ({ signal }) => request<{ rows: PlayEvent[]; summary: { total: number } }>(`/google-play/orders?${params}`, { signal }), retry: false });
  if (query.isError) return <Alert type="error" showIcon message="订单账务明细加载失败" action={<Button onClick={() => void query.refetch()}>重试</Button>} />;
  const facts = query.data?.rows[0];
  return <>
    <Paragraph copyable>{orderId}</Paragraph>
    {facts && <Space wrap><Tag>{storeKind === "live" ? "正式" : "测试"}</Tag><Text>税额 {price(facts.tax_micros, facts.currency)}</Text>
      {facts.related_message_id && <Text>关联消息 ID {facts.related_message_id}</Text>}</Space>}
    <Table size="small" loading={query.isPending} dataSource={query.data?.rows ?? []} rowKey={(row, i) => `${row.event_at}/${i}`} columns={[
      { title: "资金事件", dataIndex: "kind", render: (kind) => kind === "charge" ? "扣款" : kind === "refund" ? "成功退款" : "待对账" },
      { title: "时间（UTC+0）", dataIndex: "event_at", render: (value) => value ? value.slice(0, 19).replace("T", " ") : "--" },
      { title: "原始金额", render: (_, row) => price(row.amount_micros, row.currency) },
      { title: "金额（USD）", render: (_, row) => price(row.usd_micros, "USD") },
    ]} pagination={{ current: page, pageSize: 20, total: query.data?.summary.total ?? 0, showSizeChanger: false, onChange: setPage }} />
    {facts?.fx_snapshot != null && <details><summary>汇率快照</summary><pre className="json-block">{JSON.stringify(facts.fx_snapshot, null, 2)}</pre></details>}
  </>;
}

type Plan = { product_id: string; base_plan_id: string; offer_id: string };
type Approved = Plan & { revenue_event: string; revision: number };
type Config = { title: string; plans: Array<Plan & { label: string; is_default: boolean }> };
type Placement = "page" | "modal";
type Saved = { placement: Placement; draft: Config; published: Config | null; revision: number };
type Editor = { placement: Placement; value: Config; baseline: Config; revision: number };
type Action = { resource: "products" | "configs"; body: Record<string, unknown>; title: string; requestId: string; lastReason?: string };
const placements = [{ value: "page", label: "订阅页" }, { value: "modal", label: "订阅大弹窗" }] as const;
const planKey = (p: Plan) => JSON.stringify([p.product_id, p.base_plan_id, p.offer_id]);
const planText = (p: Plan) => [p.product_id, p.base_plan_id, p.offer_id || "基础价"].join(" / ");

export function PlayConfigs({ request, superAdmin, accountKey, registerLeaveGuard }: {
  request: SubscriptionRequest; superAdmin: boolean; accountKey: string;
  registerLeaveGuard: (guard: (() => Promise<boolean>) | null) => void;
}) {
  const client = useQueryClient();
  const panel = useRef<HTMLElement>(null);
  const [candidate, setCandidate] = useState("");
  const [event, setEvent] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [preview, setPreview] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const productsKey = ["play-products", accountKey];
  const configsKey = ["play-configs", accountKey];
  const products = useQuery({ queryKey: productsKey, queryFn: () => request<{ scope: string; approved: Approved[] }>("/google-play/products") });
  const configs = useQuery({ queryKey: configsKey, queryFn: () => request<{ scope: string; rows: Saved[] }>("/google-play/configs") });
  const store = useQuery({ queryKey: ["play-store", accountKey], enabled: false, retry: false,
    queryFn: () => request<{ catalog: Plan[] | null }>("/google-play/products?refresh=1") });
  const approved = products.data?.approved ?? [];
  const catalog = store.data?.catalog ?? [];
  const selectedPlan = catalog.find((plan) => planKey(plan) === candidate);
  const draft = editor?.value;
  const dirty = !!editor && JSON.stringify(editor.value) !== JSON.stringify(editor.baseline);
  const canLeave = useCallback(async () => {
    if (busy) return false;
    if (!dirty) return true;
    return new Promise<boolean>((resolve) => Modal.confirm({
      title: "放弃未保存的修改？", content: "已保存和生效的配置会保留。", okText: "放弃修改", cancelText: "继续编辑",
      onOk: () => { resolve(true); }, onCancel: () => { resolve(false); },
    }));
  }, [busy, dirty]);
  useEffect(() => { registerLeaveGuard(canLeave); return () => registerLeaveGuard(null); }, [registerLeaveGuard, canLeave]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  function refresh() { void products.refetch(); void configs.refetch(); }
  function refreshCatalog() { setCandidate(""); setEvent(""); void store.refetch(); }
  function edit(placement: Placement, saved?: Saved) {
    const value = saved?.draft ?? { title: "Premium", plans: [] };
    setEditor({ placement, value, baseline: value, revision: saved?.revision ?? 0 });
    if (panel.current) panel.current.scrollTop = 0;
  }
  async function backToList() { if (await canLeave()) setEditor(null); }
  function change(value: Config) { setEditor((previous) => previous && { ...previous, value }); }
  function prepare(resource: Action["resource"], title: string, body: Action["body"]) {
    setReason("");
    setAction({ resource, title, body, requestId: createRequestId() });
  }
  async function write() {
    if (!action || !reason.trim() || busy) return;
    const input = reason.trim();
    const requestId = action.lastReason && action.lastReason !== input ? createRequestId() : action.requestId;
    setAction({ ...action, requestId, lastReason: input });
    setBusy(true);
    try {
      await request(`/google-play/${action.resource}`, { method: "POST", body: {
        ...action.body, reason: input, request_id: requestId,
      } });
      setAction(null);
      if (action.body.operation === "save") setEditor(null);
      await client.invalidateQueries({ queryKey: action.resource === "configs" ? configsKey : productsKey });
      message.success(action.resource === "products" ? "商品已审批" : action.body.operation === "save" ? "草稿已保存" : "生效状态已更新");
    } catch (error) {
      message.error(subscriptionErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const rows = placements.map((placement) => ({ ...placement, saved: configs.data?.rows.find((row) => row.placement === placement.value) }));
  const validDraft = !!draft?.title.trim() && draft.plans.length > 0 && draft.plans.length <= 12 && draft.plans.every((plan) => plan.label.trim());
  return <section ref={panel} className="page-panel subscription-config-page" aria-label="Google Play 订阅页配置">
    {(products.error || configs.error) && <Alert type="error" showIcon message={subscriptionErrorMessage(products.error ?? configs.error)} action={<Button onClick={refresh}>重试</Button>} />}
    {editor && draft ? <>
      <div className="subscription-editor-toolbar">
        <div><Button type="link" disabled={busy} onClick={() => void backToList()}>‹ 返回配置列表</Button><Title level={4}>编辑配置</Title>
          <Text type="secondary">保存草稿后，在列表中启用生效。</Text></div>
        <Space><Button disabled={busy} onClick={() => void backToList()}>取消</Button><Button className="cyan-button" disabled={!validDraft || busy || products.isError} onClick={() => prepare("configs", "保存草稿", {
          operation: "save", placement: editor.placement, draft, expected_revision: editor.revision,
        })}>保存草稿</Button></Space>
      </div>
      <Form layout="vertical" className="subscription-config-form" disabled={busy}>
        <section className="subscription-form-section"><Title level={5}>基础信息</Title><div className="subscription-field-grid">
          <Form.Item label="页面类型"><Input readOnly value={placements.find(({ value }) => value === editor.placement)?.label} /></Form.Item>
          <Form.Item label="页面标题" required><Input aria-label="页面标题" maxLength={120} value={draft.title} onChange={(e) => change({ ...draft, title: e.target.value })} /></Form.Item>
        </div></section>
        <section className="subscription-form-section"><div className="panel-heading"><Title level={5}>页面展示 SKU</Title><Button onClick={() => setPreview(true)}>预览</Button></div>
          <Form.Item label="已审批方案" required><Select mode="multiple" aria-label="已审批方案" placeholder="选择商品 / 基础方案 / 优惠" maxCount={12}
            optionFilterProp="label" value={draft.plans.map(planKey)} options={approved.map((plan) => ({ value: planKey(plan), label: planText(plan) }))}
            onChange={(keys: string[]) => {
              const plans = keys.flatMap((key) => {
                const existing = draft.plans.find((plan) => planKey(plan) === key);
                const approvedPlan = approved.find((plan) => planKey(plan) === key);
                return existing ? [existing] : approvedPlan ? [{ ...approvedPlan, label: "", is_default: false }] : [];
              });
              if (plans.length && !plans.some((plan) => plan.is_default)) plans[0] = { ...plans[0], is_default: true };
              change({ ...draft, plans });
            }} /></Form.Item>
          {!approved.length && <Text type="secondary">请先在列表刷新目录并审批方案。</Text>}
          {draft.plans.map((plan, index) => {
            const move = (target: number) => {
              const plans = [...draft.plans];
              [plans[index], plans[target]] = [plans[target], plans[index]];
              change({ ...draft, plans });
            };
            return <article className="subscription-sku-card" key={planKey(plan)} aria-label={`页面展示 SKU ${index + 1}`}>
              <header className="subscription-sku-header"><strong>页面展示 SKU {index + 1}</strong><Space wrap size={4}>
                <Button size="small" disabled={index === 0} onClick={() => move(index - 1)}>上移</Button>
                <Button size="small" disabled={index === draft.plans.length - 1} onClick={() => move(index + 1)}>下移</Button>
                {plan.is_default ? <Tag color="green">默认项</Tag> : <Button size="small" onClick={() => change({ ...draft, plans: draft.plans.map((item, i) => ({ ...item, is_default: i === index })) })}>设为默认</Button>}
              </Space></header>
              <div className="subscription-field-grid">
                <Form.Item label="商品 / 基础方案 / 优惠"><Input readOnly value={planText(plan)} /></Form.Item>
                <Form.Item label="展示名称" required><Input aria-label={`SKU ${index + 1} 展示名称`} maxLength={100} value={plan.label}
                  onChange={(e) => change({ ...draft, plans: draft.plans.map((item, i) => i === index ? { ...item, label: e.target.value } : item) })} /></Form.Item>
              </div>
            </article>;
          })}
        </section>
      </Form>
    </> : <>
      <div className="panel-heading"><div><Title level={4}>订阅页配置</Title><Text type="secondary">订阅页和大弹窗独立保存、启用或停用。</Text></div>
        <Space wrap>{products.data && <Tag>{products.data.scope}</Tag>}<Button loading={products.isFetching || configs.isFetching} onClick={refresh}>刷新</Button></Space></div>
      <Table rowKey="value" dataSource={configs.isError ? [] : rows} loading={configs.isPending} pagination={false} columns={[
        { title: "页面类型", dataIndex: "label" },
        { title: "页面标题", render: (_, row) => row.saved?.draft?.title ?? "未配置" },
        { title: "生效状态", render: (_, row) => row.saved?.published ? <Tag color="green">已启用</Tag> : <Tag>未启用</Tag> },
        { title: "版本", render: (_, row) => row.saved?.revision ?? 0 },
        { title: "操作", render: (_, row) => <Space wrap>
          <Button type="link" disabled={!configs.isSuccess || configs.isFetching || busy} onClick={() => edit(row.value, row.saved)}>编辑</Button>
          <Button type="link" disabled={!row.saved?.draft || busy || configs.isFetching} onClick={() => prepare("configs", "启用已保存草稿", {
            operation: "enable", placement: row.value, expected_revision: row.saved?.revision,
          })}>启用草稿</Button>
          <Button type="link" disabled={!row.saved?.published || busy || configs.isFetching} onClick={() => prepare("configs", "停用配置", {
            operation: "disable", placement: row.value, expected_revision: row.saved?.revision,
          })}>停用</Button>
        </Space> },
      ]} />
      <section className="subscription-form-section subscription-sku-card">
        <div className="panel-heading"><Title level={5}>Google Play 商品目录</Title><Button loading={store.isFetching} onClick={refreshCatalog}>从 Play 刷新目录</Button></div>
        {store.isError && !store.isFetching && <Alert type="error" showIcon message={subscriptionErrorMessage(store.error)} />}
        {store.isSuccess && !store.isFetching && <Paragraph type="secondary">
          {catalog.length ? `已读取 ${catalog.length} 个在售方案` : "当前应用没有可向新订阅者销售的自动续订方案。请在 Play Console 核对基础方案状态和销售地区。"}
        </Paragraph>}
        <Space wrap><Select disabled={store.isFetching || !catalog.length} style={{ minWidth: 245 }} placeholder="选择在售商品 / 方案 / 优惠" value={candidate || undefined}
          options={catalog.map((plan) => ({ value: planKey(plan), label: planText(plan) }))}
          onChange={(value) => { setCandidate(value); setEvent(approved.find((plan) => planKey(plan) === value)?.revenue_event ?? ""); }} />
          {superAdmin && <><Input aria-label="收入事件名" placeholder="收入事件名" value={event} onChange={(e) => setEvent(e.target.value)} />
            <Button disabled={store.isFetching || !selectedPlan || !event.trim() || busy} onClick={() => prepare("products", "审批商品", {
              ...selectedPlan, revenue_event: event, expected_revision: approved.find((plan) => planKey(plan) === candidate)?.revision ?? 0,
            })}>审批商品</Button></>}
        </Space>
      </section>
    </>}
    {draft && <Modal title={draft.title || "订阅配置预览"} open={preview} onCancel={() => setPreview(false)} footer={<Button onClick={() => setPreview(false)}>关闭</Button>}>
      {draft.plans.map((plan) => <Paragraph key={planKey(plan)}>{plan.label || planText(plan)} {plan.is_default && <Tag>默认项</Tag>}</Paragraph>)}
      <Text type="secondary">价格与优惠资格以当前用户的 Google Play 商店返回为准。</Text>
    </Modal>}
    {action && <Modal open title={action.title} okText="确认" cancelText="取消" confirmLoading={busy} okButtonProps={{ disabled: !reason.trim() }} onOk={write}
      onCancel={() => { if (!busy) setAction(null); }}>
      <Form layout="vertical" disabled={busy}><Form.Item label="操作原因" required><Input aria-label="操作原因" maxLength={300} value={reason}
        onChange={(e) => setReason(e.target.value)} /></Form.Item></Form>
    </Modal>}
  </section>;
}

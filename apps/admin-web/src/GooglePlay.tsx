import { Alert, Button, Space, Table, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { SubscriptionRequest } from "./subscription-config/model";

const { Text, Paragraph } = Typography;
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

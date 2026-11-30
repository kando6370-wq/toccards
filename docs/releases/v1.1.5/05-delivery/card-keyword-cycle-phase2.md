# Card keyword cycle Phase 2 implementation

检查日期：2026-11-30（Asia/Shanghai）

## 已实现范围

- 新增并开放收录四个核对字段指南页
  - `/blog/delta-reign-booster-box`
  - `/blog/mlp-kayou-cards`
  - `/blog/star-trek-precons`
  - `/blog/riftbound-kda`
- 四个页面使用公开、可核对的产品边界文案。未核实的目录、配置和报价保持为未知或不可用。
- `/card-price-checker` 保留 Pokémon 查价定位，并新增 `price guide` 小节，说明 exact printing、source、currency 和 observation date，以及非估价和非成交价边界。
- `/games/mtg` 保留 Magic 总目录标题和入口，在页内增加 Nauctis set code、collector number、language、foil/treatment 核对指引。
- 索引策略、站点地图断言、内容编译产物和回归断言已同步。

## 事实边界

本轮没有确认 SITE_DATA PostgreSQL 中是否已有 Nauctis、MLP Kayou、Star Trek precon 或 Riftbound K/DA 的正式目录记录，也没有发布任何新产品报价。页面因此只描述核对字段、当前公开目录范围和能力边界。

## 验证记录

最后一次修改后的本地验收已完成，全部命令退出码为 0。

| 命令 | 结果 |
| --- | --- |
| `pnpm --filter @kando/cardscanfox-web build` | 0，166 HTML routes，46 protected legacy URLs |
| `pnpm --filter @kando/cardscanfox-web test` | 0，236 passed，0 failed，0 skipped |
| `pnpm --filter @kando/cardscanfox-web type-check` | 0 |
| `pnpm --filter @kando/website-service type-check` | 0 |
| `pnpm lint` | 0 |
| `pnpm --filter @kando/cardscanfox-web dry-run` | 0，295 assets，preview bindings |
| `pnpm --filter @kando/cardscanfox-web exec wrangler deploy --dry-run --config wrangler.production.jsonc --outdir .wrangler/dry-run-prod` | 0，295 assets，production bindings |
| `pnpm --filter @kando/cardscanfox-web build:pages` | 0，166 HTML routes |
| `git diff --check` | 0 |
| `git status --short` | 已回读，改动仅在本工作区 |

Git commit、merge、push、Wrangler 正式部署和 IndexNow 均未执行。

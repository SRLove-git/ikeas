# CHUNG YIP 三站点商城

基于 Next.js 16 + Spring Boot 3.5 的 CHUNG YIP 多品牌商城，2026-11 起拆分为三个域名、共享一套后端与会员体系：

| 域名             | 定位                              |
| ---------------- | --------------------------------- |
| `medical-sg.com` | 医疗健康站（BUZUD 医疗/健康商品） |
| `home-sg.com`    | 家庭生活站（东芝 / 美的家电）     |
| `life-sg.com`    | 品牌门户 + 统一登录/会员/订单中心 |

三站共用 PostgreSQL、订单、支付、库存与 OMS；会员登录由门户统一发起跨站 SSO。完整拆分说明、部署步骤与验收清单见 [`docs/site-split.md`](docs/site-split.md)。商品价格统一以 SGD 显示。

## 功能

- 前台：首页、所有商品、5 个商品分类页、商品详情、搜索、购物袋、收藏、订单、个人中心、结算、客户服务内容页；我的订单支持物流轨迹、收据/发票申请、到货提醒与自助退货/换货/维修；商品页支持评价/评分；个人中心支持会员等级、积分、余额充值与客服工单
- 管理后台（`/admin`）：首页各区块、分类、导航菜单、商品、落地页、客服知识库，均支持表单化编辑，保存后前台即时生效；订单管理统一由 OMS 承担
- 后端 API：商品/目录/首页/菜单/内容页、登录（短信/密码）、购物袋、收藏、客服聊天
- 交易履约：商城收银台支持 Stripe 国际卡（Visa/Mastercard），未配置时保留模拟支付；OMS 支付中心补充微信/支付宝真实适配器；OMS 短信/邮件/微信、物流轨迹、第三方平台均提供配置驱动真实通道

## 技术栈

- 前端：Next.js 16（App Router、React 19、TypeScript strict、Tailwind CSS v4、shadcn/ui），位于 `frontend/`
- 后端：Java 21 + Spring Boot 3.5（`backend/`，端口 8080）
- 数据：前端内容管理仍以 `frontend/src/data/` 为唯一编辑入口；后端业务数据（用户、购物袋、收藏、订单、客服聊天）和静态内容快照（商品、分类、菜单、页面、首页）已迁移到 PostgreSQL 16，由 MyBatis-Plus + Flyway 管理

## 目录结构

```
frontend/
  src/
    app/            # 前台路由 + /admin 管理后台 + /api 接口
    components/     # 页面组件（admin/ 为后台组件）
    data/           # 数据源：products、catalog、catalog-pages、homepage、menu、pages
    lib/            # 数据读取、API、管理后台存储
  public/images/products/         # BUZUD 商品图片
backend/src/main/resources/data/  # 后端数据副本（由导出脚本同步）
deploy/                           # Docker 与 docker-compose 配置
scripts/
  update-buzud-menu.py      # 生成 BUZUD 导航菜单
  export-server-data.mjs    # 前端内容数据 -> 后端种子快照
docs/项目规范.md              # 项目开发与内容规范（必读）
```

## 本地运行

```bash
# 前端（Node >= 24）
cd frontend
npm install
npm run dev          # http://localhost:3000

# 后端（JDK 21，macOS 需设置 JAVA_HOME）
cd backend && ./mvnw spring-boot:run  # http://localhost:8080
```

旧演示账号已停用；本地测试请自行注册测试账号。
本地门户构建（`NEXT_PUBLIC_SITE_SCOPE=portal`）的管理后台位于 http://localhost:3000/admin/；开发用账号可由环境变量覆盖。

## 源码与生成数据

`frontend/src/data/` 是商品与内容的编辑入口；`backend/src/main/resources/data/` 是后端启动使用的种子快照。修改前端数据后，在仓库根目录执行：

```bash
node scripts/export-server-data.mjs
node scripts/export-server-data.mjs --check
```

`--check` 只比对已导出的文件，不写入数据，并由 CI 执行。线上 CMS 内容保存在数据库和独立挂载目录；仓库中的 JSON 不是线上内容的备份。

## 本地数据库（PostgreSQL）

后端已接入 PostgreSQL + MyBatis-Plus + Flyway（企业级改造第一批 1.1）。本地用 Docker 启动：

```bash
docker compose -f deploy/docker-compose.yml up -d db   # PostgreSQL 16，端口 5432
```

容器发布端口默认只绑定 `127.0.0.1`。若生产反向代理从指定的 Docker 宿主网关访问，可分别设置 `APP_BIND_ADDRESS`、`SERVER_BIND_ADDRESS`；数据库建议保持 `DB_BIND_ADDRESS=127.0.0.1`。

默认连接参数（可用环境变量覆盖）：`DB_HOST=localhost`、`DB_PORT=5432`、`DB_NAME=buzud`、`DB_USER=buzud`、`DB_PASSWORD=buzud`。后端启动时 Flyway 自动执行 `backend/src/main/resources/db/migration/` 下的迁移脚本，并将 `backend/src/main/resources/data/` 中的静态内容作为首次种子写入数据库。

## 对接 OMS（本地联调）

前置：先按 [oms/README.md](../oms/README.md) 启动 OMS（网关默认 `8080`），OMS 网关已内置 `demo-mall` 客户端，并已通过 Flyway 初始化 26 个 BUZUD 演示 SKU 与库存。

1. 导入 SKU 映射（CSV 已按演示 SKU 预填，目标后端运行在 `8090`）：

```bash
python3 scripts/import-oms-sku-mappings.py --base-url http://localhost:8090
```

2. 启动商城后端并开启 OMS 联调 profile（`8090` 避免与 OMS 网关 `8080` 冲突）：

```bash
cd backend
SERVER_PORT=8090 SPRING_PROFILES_ACTIVE=oms ./mvnw spring-boot:run
```

`SPRING_PROFILES_ACTIVE=oms` 等价于显式设置 `BUZUD_OMS_ENABLED=true` 与 `demo-mall` 凭据。前端照常 `npm run dev`；下单后订单列表里的“待付款”订单点击“模拟支付”，商城会推进本地状态并通知 OMS 完成支付。

## 常用命令

```bash
cd frontend
npm run dev          # 开发服务器
npm run build        # 生产构建
npm run lint         # ESLint
npm run typecheck    # TypeScript 检查
npm run format       # Prettier 自动格式化
npm run format:check # Prettier 检查
npm run check        # lint + typecheck + build

cd ../backend && ./mvnw test  # 后端单元测试
```

数据变更后同步后端：

```bash
node scripts/export-server-data.mjs
# 重启后端服务使其生效
```

### 真实支付与环境变量

商城默认 `IKEA_PAYMENT_MOCK_ONLY=true` 走本地模拟支付。YeahPay 启用前必须完成 API 开通、生产服务器出口 IP 白名单，并提供可公网访问的 HTTPS 支付回调地址（通过每次下单的 `notifyUrl` 发送）：

```bash
IKEA_PAYMENT_MOCK_ONLY=false
IKEA_YEAHPAY_ENABLED=true
IKEA_YEAHPAY_PC_CHECKOUT_ENABLED=false
IKEA_YEAHPAY_APP_ID=...
IKEA_YEAHPAY_API_KEY=...
IKEA_YEAHPAY_MERCHANT_ID=...
IKEA_YEAHPAY_CALLBACK_URL=https://life-sg.com/zh/profile/my-orders?payment=success
IKEA_YEAHPAY_NOTIFY_URL=https://life-sg.com/api/v1/payment/yeahpay/webhook
IKEA_YEAHPAY_ENABLED_METHODS=paynow,wechatpay,visa,mastercard,amex
```

以上密钥只允许注入服务器 Secret/环境变量，不得写入仓库或前端构建产物。支付页回跳仅触发状态查询，订单只能由验签后的服务端回调或核验商户、订单、金额、币种后的服务端查单结果推进。

订单页支持“更新支付状态”，支付返回后也会有限次数自动查单。YeahPay 支付通知仅推送成功结果；失败、关闭通过 `/order/queryOrder` 核实。查单返回 `10012`（订单不存在）、网络异常或字段不匹配均不能判定支付失败，也不会自动解锁新支付。详见 [支付确认与重试](docs/yeahpay-payment-reconciliation.md)。

`IKEA_YEAHPAY_ENABLED_METHODS` 必须只填写商户后台已开通的方式。可选值为 `paynow`、`wechatpay`、`alipay`、`visa`、`mastercard`、`amex`、`unionpay`、`applepay`、`googlepay`；未列出的方式不会在前台开放。

`IKEA_YEAHPAY_PC_CHECKOUT_ENABLED` 默认关闭，仅用于经单独验证的 PC 卡收银台。桌面浏览器选择微信支付时，商城会将已校验的 YeahPay 微信 H5 收银台地址在本地渲染为二维码，供手机微信扫码；移动浏览器仍直接打开 H5 收银台。

如仍需使用 Stripe 兼容通道：

```bash
IKEA_PAYMENT_MOCK_ONLY=false
IKEA_STRIPE_PUBLIC_KEY=pk_live_xxx
IKEA_STRIPE_SECRET_KEY=sk_live_xxx
IKEA_STRIPE_WEBHOOK_SECRET=whsec_xxx
IKEA_STRIPE_RETURN_URL_BASE=https://life-sg.com
```

OMS 真实渠道通过各自服务环境变量注入：`OMS_PAYMENT_WECHAT_*`、`OMS_PAYMENT_ALIPAY_*`、`OMS_INTEGRATION_NOTIFICATION_*`、`OMS_INTEGRATION_LOGISTICS_*`、`OMS_INTEGRATION_PLATFORM_*`。

当前商城退款入口提交的是人工审核申请，并不会自动调用 YeahPay/Stripe 退款。完成渠道退款 API 对接和回调确认前，不得将“退款审核中”视为资金已退回。

## 商品目录变更

商品目录变更后重新生成菜单并同步后端：

```bash
python3 scripts/update-buzud-menu.py        # 重新生成导航菜单
node scripts/export-server-data.mjs         # 同步后端
```

详细规范（数据字段约定、分类体系、管理后台、Git 流程、验证清单等）见 [docs/项目规范.md](docs/项目规范.md)。

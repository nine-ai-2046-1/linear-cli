# Linear Notify（email channel）— 最終定案 v1.1a

| 項目 | 內容 |
| --- | --- |
| 文件性質 | **定案（Decision of record）**。取代 v0.1 / v0.2 的決策與契約部分；v0.2 與 `audit-report.md` 只作背景與證據 |
| 版本 | **v1.1a**（2026-12-12：第二輪三方審核後 + 三條原待確認前提獲用戶當面確認）。v1.0 → v1.1 見 §10.4；v1.1 → v1.1a 見 §10.5 |
| 範圍 | `linear notify`（email 通道）：CLI 子命令 + Cloudflare Worker + Email Sending |
| 現狀 | CLI 已實作（`95a3990` v0.1 → `2b60fe6` v0.2 → `c5c25f8` install.sh），分支 `feat/notify-email` **已 push 到 origin**（`origin/feat/notify-email` **已含本文件 v1.1a**；前一版為 `929d011`）；Worker **未寫**；Cloudflare 側 **未配置**；CLI 有 5 項待修（§6.4 F-1…F-5） |
| 已確認的前提 | 10 個 agent、各自一個 Linear 帳號與自己的 API key；收件端每個 agent 有自己的讀信機制 |
| 已確認的前提（**用戶 2026-12-12 確認**） | ①**一部機一個 agent**（U16）②**CLI 第二個參數只收 Linear member ID（UUID），永不收 username／nickname**（U17）③**收信端由 agent 自己自動接收並自動觸發**，其機制不屬本設計範圍（U18） |

---

## 0. 一句話

Agent 用自己的 Linear key 換一個低權限 notify token；跑 `linear notify email <issue-or-project> <Linear user UUID>`，由一個 Cloudflare Worker 查出該 user 的自家信箱並寄出一封**只有 ID** 的郵件。

---

## 1. 決策登記冊（含用戶原話與我的理解）

> 這張表是整份文件的核心：每一條都可追溯到一句用戶說話。第 3 欄是我對它的理解，第 4 欄是它落到哪個機制。若第 2、3 欄被第三方判為不一致，這一條就要重做。

| # | 決策 | 用戶原話（節錄） | 我的理解 | 落地位置 |
| --- | --- | --- | --- | --- |
| U1 | 純用 Cloudflare 做收＋發，先試 Free 額度 | 「純用 Cloudflare 做收發 okay，先試 free quota 能否滿足用量」 | 不引入 Google Workspace / Zoho / 騰訊 / iCloud+ | §5 |
| U2 | 收件人用 Linear user UUID，不用 username mapping | 「收信人…唔好講而家嗰啲咩 username 噉樣做 Mapping…直接畀一個 Linear 嘅 user ID」 | CLI 第二個參數只收 UUID；KV 主索引 `userid:<uuid>` | §3.1、§3.3 |
| U3 | agent 自己由 member list 找 UUID | 「佢自己識得喺佢自己個 mapping 度揾…佢每一次都會定期走去 check 嗰個 member list」 | 不新增命令；用既有 `linear team members <team> --json` 取 `{id,name,...}` | §3.1 |
| U4 | 方案 B：agent 自己換／續 token | 「方案 B 個 agent 自己用 command line 去換 token 續 token…唔需要我或者咁煩嘅方法」 | exchange 自動化；方案 C（人手派 secret）不實作 | §3.2 |
| U5 | 10 個 agent 各有 Linear 帳號、自己的 key | 「10 个 agent 各自有自己嘅 linear 嘅 account…有自己 account 生出嚟嘅 API key」 | 每人獨立 `viewer.id` → 可歸因、可逐個撤銷、限流逐個計 | §3.2、§4 |
| U6 | 10 個 agent 在不同機器 | 「10 个 agent 喺唔同嘅機度，唔係共用同一部電腦」 | 憑證天然按機隔離；不需 per-agent OS user | §4 |
| U7 | 接受「外人混入」的殘餘風險 | 「就算真係畀佢冲入嚟都冇所謂…Linear 里边只有我哋 member 先可以 create issue」 | 不做 team 級 allowlist、不做 recipient 限同 team、不縮短 TTL | §4.3 |
| U8 | Email subject/body 只有 ID | 「subject 同 body 其實都真係淨係得個 project ID 或者 issue ID…冇其他嘢」 | 不加標題、不加摘要、不加簽名 | §3.4 |
| U9 | 用 ADPC 那種一行安裝，不另外寫 docs | 「唔使啊，你睇翻 ADPC…有一段 script 畀人，一㩒就裝」 | repo 根 `install.sh`；README 換成一行 curl | §6.1 |
| U10 | 收信端由 agent 自身機制處理 | 「每個 agent 會有自己 agent 自己有個機制會睇到個新嘅 Email…唔使擔心」 | 不設計 reader / digest / IMAP | §1、§8 |
| U11 | 要兩輪審核，第二輪淺，重點安全 | 「做一次簡單 Audit…最緊要安全所有嘢」 | 本輪只審 delta + 安全 + 理解對齊 | 見 `audit-round2` |
| U12 | 用現有 `linear-cli` repo 開 branch | 「用翻而家現有嗰個 linear…照開個 branch 擺上去」 | 分支 `feat/notify-email`，不合併不發佈 | §6.2 |
| U13 | **收件人由呼叫方每次指定，不綁死在 token** | 「佢直接咧就畀一個 Linear 嘅 user ID 畀出去」＋「佢自己識得喺 member list 揾 ID 做 receiver」 | 10 個 agent 互相通知係**需求**：任何 agent 都要可以寄給任何同事。第一輪 P0-1 建議「mint 時把收件人寫死」會令每張 token 只可寄自己，功能歸零，**故不採**。改為：同 org 邊界（跨 org 403）＋按人限流＋寄件人標頭（§3.4）＋audit。殘餘風險明文接受 | §3.2、§3.4、§4.3.1 |
| U14 | 撤銷後由 agent 自己一步恢復 | 「方案 B 個 agent 自己用 command line…唔需要我或者咁煩嘅方法」 | `token_revoked` 不自動復活（安全），但 CLI 必須直接印出可執行指令 `linear notify login`：agent 自己一步搞定，不需要人手派 secret、不需要你介入 | §3.1 重試表、§3.2 |
| U15 | 收信端「agent 自己有個機制」的界線 | 「每個 agent 會自己有個機制會睇到個新嘅 Email」 | 首版只保證「準確寄到」，不建 reader／digest／IMAP；「通道是否觸發得到 agent」原為待確認前提，**已由 U18 結案** | §1、§8 |
| U16 | **一部機一個 agent**（2026-12-12 用戶確認） | 「Agent 一定係一人一部機嘅啦」 | A6 由「我的推論」升為「用戶確認」：`0600` 憑證隔離成立，不需 per-agent OS user；工作機上不假設會有兩個 agent 共用同一個 token 目錄 | §2、§4.2、§4.3 |
| U17 | **CLI 第二個參數只收 Linear member ID（UUID），永不收 username／nickname**（2026-12-12 用戶確認） | 「一定係 send Linear 做 member ID 嘅啦，唔會再會有舊時嘅所謂咩 user name 或者係一啲普通 Nickname 嗰啲嘅啦」（另：agent 自己用 linear CLI 取最新 member list，list 上有 nickname 同 unique member ID，由 agent 自己判斷邊個 member 再取 ID） | A2 + A3 結案：CLI 收 UUID 的設計成立；member list→ID 的智能判斷留在 agent 側，CLI 不做 name 解析、不做 mapping 服務 | §3.1 |
| U18 | **收信端＝agent 自己自動接收並自動觸發**，機制不屬本設計範圍（2026-12-12 用戶確認） | 「agent 收信係自己有條路自己自動收嘅，我唔知佢點做，但佢自己收到啦，你唔好理佢啦…佢會自動觸發一啲事」 | A10 結案：不做 reader／digest／IMAP，也不需再問「人看到抑或 agent 被觸發」；本設計只負責「準確寄到」，觸發由 agent 自身負責 | §1、§8 |
| U19 | **Linear profile email 與寄件地址無關，禁止一致性檢查**（2026-12-13 用戶指示） | 「Linear user 的 profile email 與我們寄件的收件地址可以完全不同，不准做任何『兩者是否一致』的檢查…用戶會為 agent 另開新信箱專收 notify，有時剛好等於 Linear 帳號那個 email，有時不是」 | 收件地址唯一來源＝`userid:<uuid>.email`（部署方維護）；Worker 連 `viewer.email` 都不查（query 不選該欄位），亦禁止把它當 fallback 寫入；「不相等」永不構成拒絕理由 | §3.3、§4.1 守衛 10 |

---

## 2. 系統邊界

```
agent 機器（各自一部）                      Cloudflare
┌───────────────────────┐        ┌──────────────────────────────┐
│ linear notify email   │        │ notify.gee2046.com (Worker)  │
│  ├ .linear/auth.json  │ HTTPS  │  /notify/auth   /notify      │
│  └ notify.json (0600) │───────▶│  /notify/logout              │
└───────────────────────┘        │   KV: key/userid/byuser      │
                                 │   DO: rate counters          │
                                 │   Email Sending (cf-bounce)  │
                                 └───────────┬──────────────────┘
                                             ▼
                              agent-a@gee2046.com → forward → agent 自己的信箱
```

- 寄件域＝收件域＝`gee2046.com`；收件地址全部是帳戶內已 verify 的 destination。
- 收件人只可能是「已登記 + 同 org」的自家 Linear user。

---

## 3. 元件契約（定案，不再改）

### 3.1 CLI

```
linear notify email <target> <linearUserId> [--endpoint <url>] [--timeout <ms>]
linear notify login  [--endpoint <url>] [--force]
linear notify status
linear notify logout [--endpoint <url> | --all]
```

全域：`--json`、`--non-interactive`（既有前置旗標，app.ts:50）、`--dry-run`、`--cwd`、`--expect-workspace`、`--expect-user`。

**`target`**：issue identifier（`^[A-Za-z][A-Za-z0-9]*-\d+$` → 大寫）或 project UUID（→ 小寫）；≤64 字元；拒 `\r\n\t`；其他一律 `VALIDATION_ERROR`。

**`linearUserId`**：必須 UUID（大小寫不敏感 → 小寫）；非 UUID → `VALIDATION_ERROR`，訊息指示用 `linear team members <team> --json`。**不提供 username fallback**、**永不接受 username／nickname 作為收件人**（U2、U17，用戶 2026-12-12 確認）。

**token 儲存**：`${XDG_CONFIG_HOME:-~/.config}/linear-cli/notify.json`（0600、dir 0700、tmp+rename），schema `{version:1, tokens:{<endpoint>:{token,linearUserId,linearUserName,orgId?,createdAt,expiresAt?}}}`；`LINEAR_NOTIFY_TOKEN_FILE` 可覆寫。

**endpoint**：`--endpoint` > `LINEAR_NOTIFY_ENDPOINT` > 只存一條時自動取用 > 報錯；必須 https（僅 loopback 允許 http）。

**重試語義（重要）**

| 情況 | 行為 |
| --- | --- |
| 無 token | 自動 exchange 一次 |
| 401 `invalid_token` / `missing_token` | 先原地退避（1s/2s/5s，可用 `LINEAR_NOTIFY_BACKOFF_MS` 覆寫）重試同一個 token → 仍失敗才 re-exchange 一次 → 重放一次 |
| 401 `token_revoked` | **不重試、不重換**，直接 `AUTH_REQUIRED`（撤銷不可被自動復活）；訊息必須印出可執行指令 `linear notify login`，令 agent 自己一步恢復（U14） |
| 503（含 `token_propagating`） | 一律先原地退避重試（同上 1s/2s/5s），不重換；耗盡 → `INTERNAL_ERROR`(1)。`token_propagating` 係主要來源，但 CLI 不細分 code（超集合，安全無害） |
| 寄送逾時 | `OUTCOME_UNKNOWN`（可能已寄出，禁止盲重試） |
| 連不上 | `NETWORK_ERROR` |

**錯誤 → exit**

| HTTP | Worker code | CLI code | exit |
| --- | --- | --- | --- |
| 401 | `linear_key_revoked` / `missing_linear_credential`（別名 `invalid_linear_credential`） | `AUTH_REQUIRED` | 2 |
| 401 | `invalid_token` / `missing_token` | 重試後仍失敗 → `AUTH_REQUIRED` | 2 |
| 401 | `token_revoked` | `AUTH_REQUIRED`（不重換，印 `linear notify login`） | 2 |
| 403 | `workspace_not_allowed` / `not_registered` | `FORBIDDEN` | 3 |
| 404 | `user_not_mapped` | `NOT_FOUND` | 4 |
| 400 | `bad_target` / `bad_recipient` / `unsupported_channel` | `VALIDATION_ERROR` | 5 |
| 409 | `replay` | `OUTCOME_UNKNOWN` | 8 |
| 429 | `rate_limited` | `RATE_LIMITED`（**`--json` envelope 必須輸出 `retryAfterMs`**，現時 output.ts 未輸出 → F-1） | 7 |
| 502 | `email_failed` / `recipient_not_verified` / `recipient_suppressed` | `DELIVERY_FAILED` | 11 |
| 5xx | 其他 | `INTERNAL_ERROR` | 1 |
| — | 逾時（已送出） | `OUTCOME_UNKNOWN` | 8 |
| — | 連不上 | `NETWORK_ERROR` | 10 |

> `DELIVERY_FAILED = 11` 是新增值；`AMBIGUOUS_RESOURCE = 6` 保持不動。
> `409 replay`：首版 Worker 不產生此碼（body 無 `requestId`），CLI 保留映射（exit 8）作日後去重的預留；驗收不要求觸發，但文檔明文標註，不留「契約上可達、實際不可達」的誤導。

### 3.2 Worker 端點

**`POST /notify/auth`** — header `authorization: lin_api_...`（或 Bearer OAuth），body `{"purpose":"linear-notify"}`

1. 缺 header → 401 `missing_linear_credential`
2. 用呼叫端 key 打 Linear `viewer { id name email organization { id urlKey } }`；無效 → 401 `linear_key_revoked`。**query 硬碼在 Worker 內，不接受呼叫方傳入 query／variables／operationName**（否則等於開放 GraphQL proxy）
3. `organization.id` 不在 `ALLOWED_ORG_IDS` → 403 `workspace_not_allowed`
4. `userid:<viewer.id>` 不存在 → 403 `not_registered`
5. mint 32 bytes → base64url；`keyId = sha256hex(token)`；KV `key:<keyId>` ← `{linearUserId, linearUserName, orgId, createdAt, expiresAt, revoked:false}`（TTL 90 日）
6. KV `byuser:<linearUserId>` ← `{activeKeyIds:[…]}`（上限 3，淘汰最舊）
7. 200 `{ok:true,data:{token,linearUserId,linearUserName,expiresAt}}`

**`POST /notify`** — header `Bearer <token>`，body `{"channel":"email","target":"NIN-123","recipient":"<uuid>"}`

1. 缺 Bearer → 401 `missing_token`
2. `sha256` → 讀 `key:<hash>`；無／過期 → 401 `invalid_token`；`revoked:true` → 401 `token_revoked`
3. `channel !== "email"` → 400 `unsupported_channel`
4. 重驗 `target`（同一組 regex；不信任 CLI）→ 400 `bad_target`
5. recipient 先正規化為小寫 UUID；讀 `userid:<uuid>`：無 → 404 `user_not_mapped`；`orgId` 與 token record 不同 → 403 `not_registered`。**不比對 `record.linearUserId === recipient`**——10 個 agent 互相通知是需求（U13），同 org 自由投遞屬預期行為，殘餘風險見 §4.3.1
6. 收件 email 必須命中 binding `allowed_destination_addresses`（平台層）＋ code 層再檢一次
7. DO 原子限流（**per `linearUserId`**，同一人所有活 token 共用一個桶：每日 200、每分鐘 20；多開 token 不會重置額度）→ 429 `rate_limited`
8. 寄出（見 §3.4）；`send_email` 錯誤分類：`E_RATE_LIMIT_EXCEEDED` → 429 `rate_limited`（附 `retryAfterMs`）；`E_RECIPIENT_SUPPRESSED` → 502 `recipient_suppressed`；`E_RECIPIENT_NOT_ALLOWED` / `E_RECIPIENT_PLAN_RESTRICTED` → 502 `recipient_not_verified`；`E_SENDER_NOT_VERIFIED` → 502 `email_failed`（屬配置錯，需報警）；其他 → 502 `email_failed`
9. （Phase 2）D1 audit：`ts, keyIdPrefix(8), linearUserId, recipient, target, messageId, result`
10. 200 `{ok:true,data:{messageId,to,target,recipient,channel}}`

**失敗鎖定與回應外觀（v1.1 新增，封 r2 M2）**

- 計數主鍵：有 header 時 `sha256hex(authorization)`，無 header 時 `ip:<CF-Connecting-IP>`；KV `authfail:<key>`，TTL 10 分鐘。
- 閾值：同鍵 10 分鐘內 5 次失敗 → 之後回 429 `rate_limited`，鎖至窗口結束。
- 外觀：401／403／429 一律同一句 `authentication failed` + 固定 250ms 延遲；成功路徑不加延遲；Linear 上游錯誤不 echo。
- 殘餘：分散 IP 的 key 探測仍可測出「有效／無效」單 bit，但換不到 token，成本高 → 接受（§4.3.2）。

**端點通用收緊（v1.1 新增，封 r2 S3／S4／S5／S6）**

- 只收 `POST`（其他 → 405）；只收 `content-type: application/json`；不設任何 CORS 回應標頭。
- 任何 KV 例外（timeout／不可用）一律 fail-closed（503 `internal`），禁止 fallback 放行。
- 上游 fetch `redirect: "manual"`，遇 3xx 一律中止，Bearer 不外送（CLI 側同步，F-3）。
- 收件 email：`userid:` record 精確命中後再做 RFC5322 基本格式檢查；**不用 suffix 白名單**（與 binding 精確清單一致）。

**`POST /notify/logout`** — Bearer → `key:<hash>.revoked = true`，移出 `byuser:` → 200。

CLI 側語義（**已定案 2026-12-12，D-1 採「改文件」**）：先打這個，但撤銷屬 **best-effort**——**無論撤銷成功與否，本地 token 都會刪除**（理由：離線／服務不可達時也要能清掉本機機密，否則等於要求先上網才准清 token）。撤銷打不到就回 `warning`（明確講 token 在過期前仍然有效、提醒重試 `linear notify logout`），**不得靜默**。所以文件與 code 現在一致：**撤銷嘗試 → 本地必刪 → 失敗則警告**。

### 3.3 存儲

| 存儲 | key | value | TTL |
| --- | --- | --- | --- |
| KV | `key:<sha256hex>` | `{linearUserId, linearUserName, orgId, createdAt, expiresAt, revoked}` | 90 日 |
| KV | `userid:<uuid>` | `{email, displayName, orgId, updatedAt}` | 無 |
| KV | `byuser:<uuid>` | `{activeKeyIds:[]}` | 無 |
| DO | `rate:<linearUserId>` | `{day, dayCount, minute, minuteCount}` | 自動 |
| D1（Phase 2） | `audit` | 每封一行 | 90–180 日 |

**每封寄出零 KV 寫**（收件 email 由 caller 傳的 UUID 直接查）。KV Free 1,000 writes/日 只用於 mint 與映射維護。

**收件地址唯一來源（U19，用戶 2026-12-13 指示）**：`userid:<uuid>.email` 由部署方維護，與該 user 的 Linear profile email **無關聯**——用戶會為 agent 另開信箱專收 notify，有時剛好等於 Linear 帳號那個 email，有時不是。因此：

- **禁止任何「profile email 是否等於收件地址」的一致性檢查**，`/notify/auth` 與 `/notify` 都不得因「不相等」而拒絕。
- Worker 連 `viewer.email` **都不查**（viewer query 只取 `id name organization{id urlKey}`），令該值根本不會進入 Worker，結構上不可能被誤用。
- **禁止**把 `viewer.email` 當 fallback 寫入 `userid:`；映射只由部署方寫入（見 §9 的實際映射表）。

### 3.4 郵件

```
From:    Linear Notify <notify@gee2046.com>
To:      <userid 對應的 email>
Subject: <target>         例：NIN-123
Body:    <target>         單行純文字，無其他文字、無簽名、無連結
X-Linear-Notify-Sender:  <寄件 agent 的 linearUserId>   ← v1.1 新增（header，不入 body）
X-Linear-Notify-Key:     <keyId 前 8 位>
```

- **為何加兩個 header**：Subject/Body 保持純 ID（U8）不變，但收件端的郵件規則可以靠這兩個 header 分辨「邊個 agent 叫我做嘢」，回應 U11「郵箱自動 detect 係咪指定電郵」的實際需要（所有信 From 都一樣，只靠 From 無法分辨誰觸發）；不需要時可關掉。
- SPF／DKIM 由 `cf-bounce.gee2046.com` 子域提供，root MX 不動。
- DMARC：先 `p=none` + `rua`，觀察 2 週再升 `p=quarantine`。
- 兩跳 forward 的 DMARC 需實驗 E1 驗證（寄一封去 Gmail 副本，看 `Authentication-Results` 是否 `dkim=pass d=gee2046.com` + `dmarc=pass`）；不過就改直寄真實信箱。

---

## 4. 安全（定案）

### 4.1 九條守衛（1–6 來自 v1.0，7–9 為 v1.1 新增）

1. 收件 email 永不接受 caller 輸入，只有 Linear user UUID；email 由 Worker 查 `userid:` 得出。
2. recipient 必須同 org（token record 的 `orgId`）→ 跨 org 403。
3. recipient 必須已登記（`userid:` 存在）。
4. `target` 必須 match issue／UUID regex（CLI + Worker 雙重），拒 control chars → 結構上不可能 header injection。
5. KV 只存 token hash；`revoked` 與「查無／過期」用**不同錯誤碼**。
6. `send_email` binding 的 `allowed_destination_addresses` / `allowed_sender_addresses` 白名單（平台層，不依賴 code）。
7. **fail-closed**：任何 KV 例外／record 不完整一律拒絕寄出（503），禁止 fallback 放行。
8. **端點形狀收緊**：只收 POST + `application/json`、無 CORS、上游 `redirect: manual`、viewer query 硬碼。
9. **按人限流**：以 `linearUserId` 而非 keyId 計數，換 token 不能重置額度。
10. **profile email 與寄件地址無關聯，禁止一致性檢查**（U19，用戶 2026-12-13）：viewer query 不選 `email`；`/notify` 只用 `userid:<uuid>.email`；無 fallback 寫入。測試 `notify.test.ts`「delivers to the KV-mapped address even when the Linear profile email differs」＋`auth.test.ts`「never asks Linear for the profile email」把關（後者已做 mutation 負向驗證：query 一加回 `email` 即紅）。

### 4.2 威脅與處置

| 威脅 | 處置 | 殘餘 |
| --- | --- | --- |
| 公開 endpoint 被當免費 relay | 有效 token + UUID recipient + 已登記 + 同 org + binding 白名單 | 低 |
| Linear key 在 Worker 洩漏 | 只用一次、不落 KV、不寫 log、不 echo 上游錯誤 | 中低（需 code review） |
| token 洩漏 | 只存 hash、同 org 限制、限流、可撤銷、audit | 低 |
| Header injection | 雙重 regex + 拒 control chars | 極低 |
| 免費 workspace 混入 | org allowlist + `not_registered` | 低 |
| exchange 變 key 驗證 oracle | allowlist + 失敗計數鎖定 + 回應外觀統一 | 中低（接受） |
| 撤銷無效 | `token_revoked` 獨立 + CLI 不自動重換 + `byuser:` | 低 |
| 重複寄送 | 逾時歸 `OUTCOME_UNKNOWN`；`requestId` 去重列 Later | 低 |
| 同機多 agent 共用 key | 按 U16（用戶 2026-12-12 確認「一人一部機」）**不成立**：一部機只跑一個 agent，憑證按機隔離 | 無（前提已確認） |

### 4.3 明確接受的風險（用戶決定）

- **不做 team 級 allowlist**、**不限制 recipient 只可同 team**、**不縮短 token TTL**。
- 理由：外人即使混入，最多只能叫某個 agent 去讀某個 issue；Linear 只有自家 member 可 create／read issue，讀不到內容也改不了東西。真正的災難（Linear 帳號 + 信箱同時被盜）任何設計都擋不住。
- **不做** per-agent OS user 隔離（機器已分開）。

#### 4.3.1 同 org 水平投遞（v1.1 明文登記）

- 機制事實：token record 只綁「寄件人」，recipient 由呼叫方每次指定，只驗同 org + 已登記。所以 A 的 token 可以寄給同 org 的 B。
- **這是需求，不是漏洞**（U13）：10 個 agent 互相通知，若綁死 recipient，功能歸零。
- 被盜 token 的最壞情況：向同 org 同事投遞「外觀合法、內容只有一個 ID」的通知 → 收件 agent 可能去讀一個真存在但無關的 issue。改不到資料、讀不到無權限內容。
- 收窄措施（零成本，已入契約）：按人限流 200/日（壓制轟炸）、`X-Linear-Notify-Sender` 讓收件端可分辨來源、audit（Phase 2）可事後歸因、`token_revoked` 可立即止血。
- 判斷：**接受**。若日後要更嚴，最小改動是「token 綁 `allowedRecipients[]` 名單」（不改 CLI 介面），列 Later。

#### 4.3.2 exchange 的 key 驗證 oracle（殘餘）

- 任何人可用免費 workspace 的 key 打 `/notify/auth`，從 200/401/403 三態得知「這條 key 有效／無效」。已加：org allowlist（換不到 token）、失敗鎖定（5 次/10 分鐘）、統一外觀與固定延遲。
- 殘餘：分散 IP 仍可做單 bit 探測（純粹想知道某 key 是否有效）。判斷：接受；徹底解法是改 Linear OAuth，列 Later。

---

## 5. Cloudflare 配置與配額（事實已按官方文件校正）

| 項目 | 定案 |
| --- | --- |
| Email Routing | 已開；root MX 由 CF 管；各 agent 地址 → forward；可 catch-all 收 `dmarc@` |
| Email Sending | 啟用後在 `cf-bounce.gee2046.com` 加 MX／SPF／DKIM 子域；不動 root MX |
| destination | 把每個收件地址 verify 成 destination（Free plan 唯一可寄對象） |
| Worker route | **`notify.gee2046.com/*`（用戶 2026-12-13 確認）**，`zone_name: gee2046.com`，已寫入 `wrangler.jsonc`；`workers_dev:false` **＋ `preview_urls:false`** |
| WAF | Free plan rate-limiting rule 只有 Path／Verified Bot、只有 IP、**10 秒窗口**、1 條規則 → 只用 `Path eq "/notify/auth"` 每 IP 每 10 秒 ≤5 做粗篩，正式限流在 DO |
| DMARC | 先 `p=none; rua=mailto:dmarc@gee2046.com`；官方只在完全無 record 時才自動加 `p=reject`，已有 record 會保留 |
| 方案前提 | **全程 Cloudflare Free，零付費**（用戶 2026-12-12 明確要求）。以下每一項都已逐條核過 Free 額度，結論見 §10.7 |
| 配額（Free，官方數字） | **Email Sending：自 2026-11-24 起 Free plan 可寄「帳戶內已 verify 的 destination address」，免費、不計 monthly quota、不計 daily sending limit**（只有寄任意外部地址才要 Paid）；KV：1,000 writes／日、1,000 deletes／日、100k reads／日；DO（**只限 SQLite backend**）：100k req／日、100k rows written／日、5M rows read／日、13,000 GB-s／日；Worker：100k req／日；Workers Logs：200k events／日、3 日保留 |
| DO backend（部署必核） | Free plan **只接受 SQLite-backed DO**，所以 `wrangler.jsonc` 的 migration **必須**寫 `new_sqlite_classes`；寫成 `new_classes`（KV backend）在 Free 帳號首次 deploy 一定失敗。本 repo 已改為 `new_sqlite_classes: ["RateLimiter"]`，並用 `wrangler deploy --dry-run` 驗過 config |
| 真實會撞的錯誤 | `E_RATE_LIMIT_EXCEEDED`（burst）、`E_RECIPIENT_SUPPRESSED`、`E_RECIPIENT_NOT_ALLOWED`；`E_DAILY_LIMIT_EXCEEDED` 基本不出現 |
| 成本 | **US$0，不需要 Workers Paid。** 全部收件人都是自家 agent 的已 verify address → Free 就夠（2026-11-24 changelog：verified destination 寄送在每個 plan 都免費）。US$5/月 只是 Workers Paid 月費下限，只有「要寄任意外部地址」或「要 KV 寫入 >1,000/日」之類才需要，本設計兩者都不需要 |
| 撤銷傳播 | KV 寫入後跨 PoP 最長約 60 秒（負面查詢亦會被 cache）→ 全部文案不得寫「立即」，一律寫「約 60 秒內」 |

---

## 6. 分發與部署

### 6.1 CLI 安裝（照 ADPC 模式，一行）

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/nine-ai-2046-1/linear-cli/main/install.sh)"
```

- 解析 ref → 40 字元 commit → 下載 archive → 路徑安全檢查 → staging build → `npm prune --omit=dev` → **`scripts/install-swap.sh`：staging 內先跑 `--version`，成功才切 symlink；失敗回復 `previous` 並保留原 symlink**（F-2 已修）。
- 次序由獨立腳本擁有（唔再塞在 install.sh 中間），所以可以單獨測：`tests/sec-08-notify/install-swap.test.ts`。
- 安裝目錄 `${XDG_DATA_HOME:-~/.local/share}/linear-cli/<sha12>/`，`~/.local/bin/linear` 是 symlink。
- Node 20.19+、`npm`、`curl`、`tar`；無 sudo、不寫 `$HOME` 以外。
- 在 clone 內跑 `bash ./install.sh` = build 工作區（開發路徑）。

### 6.2 程式碼流程

| 步驟 | 狀態 |
| --- | --- |
| 分支 `feat/notify-email`（由 main 開） | 已建 |
| CLI v0.1（notify email/login/status/logout） | commit `95a3990` |
| CLI v0.2（UUID recipient、revocation-aware、DELIVERY_FAILED、逾時語義、logout 撤銷） | commit `2b60fe6` |
| `install.sh` + README 一行安裝 | commit `c5c25f8` |
| push 分支 | **已完成**：`origin/feat/notify-email` = `c5c25f8`（與本地一致；v1.0 寫「未 push、VM 無憑證」已過時） |
| 定案文件 + 兩輪審核紀錄入 repo | `openspec/changes/sec-08-notify-email/`（本輪） |
| PR | 唔開（U12：只開 branch，不合併） |
| CLI 5 項待修 | F-1／F-2／F-3／F-5 已結，F-4（P2）未完（§6.4、§10.6） |
| Worker 實作 | 已寫、未部署（§10.6） |

### 6.3 推出順序

1. DMARC `p=none` + `rua` 開好，`dig` 核實
2. 開 Email Sending；verify 1–2 個 destination（**Free plan 即可做，零付費**：sending domain onboarding 亦在 Free 內；verify 要收信人點一次確認信，之後寄去該地址免費、不計配額）
3. 寫 Worker（三端點 + KV/DO + binding 白名單）；部署；核對無 Version/Preview URL
4. curl 手動打三端點（正向 + 8 個負向）
5. 真 CLI → 真 Worker → 寄 1 封；做實驗 E1 驗 DMARC
6. 加 WAF Path 規則，測 429
7. 寫全部 `userid:` 映射；10 部機各跑一次 `notify login`
8. 觀察 DMARC 2 週 → 決定升 `p=quarantine`

> 全流程在 **Workers Free** 內完成：步驟 1–8 沒有任何一步需要 Workers Paid。

---

### 6.4 CLI 待修（r2 契約對代碼審核，全部經 file:line 核實）

| # | 問題 | 修法 | 級別 |
| --- | --- | --- | --- |
| F-1 | 429 收了 `retryAfterMs`（client.ts:260）但 `OutputWriter.error`（output.ts:194–201）唔輸出 → agent 用 `--json` 讀唔到要等幾耐 | JSON／human 都輸出 `retryAfterMs` | ~~P0~~ **已修（§10.6）** |
| F-2 | install.sh 先 `ln -sfn`（169）後 `--version`（173），失敗會壞鏈；舊版被 trap（109）清走 | staging 自檢通過才切鏈；失敗回復 `previous`（拆出 `scripts/install-swap.sh` 令次序可測） | ~~P1~~ **已修（§10.6）** |
| F-3 | 409 replay／503 退避／`NETWORK_ERROR`／`/notify/auth` 401 `linear_key_revoked`／403 `not_registered`／502 `recipient_suppressed` 全部無測試 | 逐條補 test | ~~P1~~ **已補（6 條全綠）** |
| F-4 | `LINEAR_NOTIFY_ENDPOINT` 兜底、`LINEAR_NOTIFY_TOKEN_FILE` 覆寫、dir 0700 無測試斷言 | 補 test | P2（未做） |
| F-5 | logout 撤銷失敗仍然刪本地 token（commands.ts:440），與 §3.2「成功才刪」矛盾 | **已決（D-1 改文件）**：保留 code 行為（離線亦要能清機密），§3.2 措辭已改為「撤銷 best-effort、本地必刪、失敗必警告」 | ~~P1~~ **已結** |

> 已核實一致（唔使改）：子命令與參數次序、target/recipient 驗證、token 檔路徑／0600／dir 0700／tmp+rename、endpoint 優先次序、`token_revoked` 不重換、逾時 `OUTCOME_UNKNOWN`、exit code 全表（含 `DELIVERY_FAILED=11`、`AMBIGUOUS_RESOURCE=6` 不動）、`--dry-run --json`；`tsc --noEmit` 乾淨、`vitest` 16/16 綠。

---

## 7. 驗收標準

**CLI 可自動測（有現成 test 或本輪要補）**

- [ ] `linear notify email NIN-1 <非 UUID>` → exit 5，零網絡請求 ✓
- [ ] `linear notify email NIN-1 <未登記 UUID>` → exit 4（`user_not_mapped`）✓
- [ ] 撤銷 token 後再寄 → exit 2（`token_revoked`），**不會**自動重換，訊息含 `linear notify login` ✓（訊息文字要補斷言）
- [ ] Linear key 被 revoke → exit 2，訊息講「key 已失效，請 `linear auth login`」（**補 test**，F-3）
- [ ] 收件地址未 verify → exit 11（`DELIVERY_FAILED`）✓
- [ ] 寄送逾時 → exit 8（`OUTCOME_UNKNOWN`），訊息提示「可能已寄出」✓
- [x] 429 → exit 7，`--json` 內有 `retryAfterMs`（F-1 已修，test 覆蓋 30000ms 同 human 行）
- [x] `linear --version` 經 install.sh 安裝後可執行；升級失敗後舊版仍可執行（F-2 已修，`tests/sec-08-notify/install-swap.test.ts` 3 條覆蓋）

**Worker／部署後才驗（非 CLI 單元測試可覆蓋）**

- [x] 收到信的 Subject / Body 只有 ID，無其他文字；有 `X-Linear-Notify-Sender`（worker 單元測試已覆蓋；真機 header 仍待部署後驗）
- [ ] 原始 header：`spf=pass`、`dkim=pass`、`dmarc=pass`
- [ ] `notify logout` 後，另一 PoP 重放同一 token → 約 60 秒內 exit 2（不得寫「立即」）
- [ ] `curl notify.gee2046.com` 的 workers.dev／preview URL 全部 404
- [x] `GET /notify` → 405；無 CORS 標頭；非 `application/json` → 415（worker 單元測試已覆蓋）
- [x] A 的 token + 跨 org 的 recipient UUID → `not_registered` 403、零郵件（worker 單元測試）；CLI 側 exit 3 已有測試。（同 org 的 B 預期 200，屬設計）
- [x] 同一個人開 3 張 token 輪流寄，共用同一個桶（worker 單元測試：多 token 不重置額度；日限 200 由 DO 直驅驗證）

---

## 8. 明確不做（Later / 永不）

| 項目 | 決定 |
| --- | --- |
| Linear webhook（push 模型） | Later，非首版 |
| 收信 reader / digest / IMAP | 不做（U18：用戶 2026-12-12 確認 agent 自己自動接收並自動觸發，機制不屬本設計範圍） |
| team 級 allowlist、recipient 限同 team | 不做（§4.3） |
| 方案 C（管理機派 secret） | 不做，只留文字記錄 |
| `requestId` 去重、per-(recipient,target) 5 分鐘去重 | Later |
| D1 audit log | Phase 2 |
| `docs/notify.md` 另寫指引 | 不做（以 install.sh + README 一行為準） |
| 附件／HTML／CC／回信解析 | 永不 |
| 寄外部地址 | 首版不做（需 Paid 或 verify 外部 destination） |

---

## 9. 前提確認（**2026-12-12 已結三項**；餘兩項屬部署前資料／技術核實）

> 本節原本是「五項一句話可答的未決」。第 1–3 項已由用戶當面確認（U16／U17／U18），**不再是未決、不再是假設**；現只留 4–5 兩項作為部署前要備的資料與要跑的核實，不阻擋開工。

| # | 項目 | 狀態 | 落點 |
| --- | --- | --- | --- |
| 1 | 一部機是否只跑一個 agent | ✅ **已結（用戶 2026-12-12 確認）**：「Agent 一定係一人一部機嘅啦」→ 一機一 agent，`0600` 隔離成立，不做 per-agent OS user | U16、§2、§4.2 |
| 2 | CLI 第二個參數收 UUID 抑或 username／mapping | ✅ **已結（用戶 2026-12-12 確認）**：「一定係 send Linear 做 member ID 嘅啦，唔會再會有舊時嘅所謂咩 user name 或者係一啲普通 Nickname 嗰啲嘅啦」→ 只收 member UUID，永不收 username／nickname；member list→ID 由 agent 自己判斷 | U17、§3.1 |
| 3 | 「agent 自己有個機制睇到新 email」係程式讀取抑或人手／通知 | ✅ **已結（用戶 2026-12-12 確認）**：「agent 收信係自己有條路自己自動收嘅…你唔好理佢啦…佢會自動觸發一啲事」→ 自動接收並自動觸發，機制不屬本設計範圍；不做 reader／digest | U18、§1、§8 |
| 4 | 實際地址：sender `notify@gee2046.com`；各 agent 收件地址清單 | 🔄 **部分已定（2026-12-13）**：第一條映射已給（見下）；其餘 agent 地址陸續補 | §3.2 binding 白名單、§5 |
| 5 | Linear `viewer { organization { id urlKey } }` 欄位存在性 | ✅ **已解**：`ALLOWED_ORG_IDS` 已用 `lin user list` 對出 NineAI `4b04ee96-418a-4d9e-adb9-0114d4f994eb`，org 欄位可用 | §3.2 exchange org allowlist |

**2026-12-13 已定事實（用戶提供，直接寫入配置）**

| 項目 | 值 |
| --- | --- |
| `ALLOWED_ORG_IDS` | `4b04ee96-418a-4d9e-adb9-0114d4f994eb`（NineAI，`lin user list` 核對） |
| 端點 hostname | `notify.gee2046.com`（route `notify.gee2046.com/*`，zone `gee2046.com`） |
| 第一條 `userid:` 映射 | `a1347cea-63f3-4f85-bad3-a5366e46bb4b`（szopencode，深圳OC同學）→ `szopencode@agentmail.to` |

> 舊的第 2 項「push 憑證」已解決：分支已 push（§6.2）。

---

## 10. 第二輪三方審核（2026-12-12）

三份獨立報告，互不通氣，全部係「無對話 context」的外部視角：`reviews/r2-understanding.md`（理解對齊）、`reviews/r2-security.md`（安全 delta）、`reviews/r2-contract-code.md`（契約對代碼）。原始報告隨本文件一併入 repo。

### 10.1 最重要的一條：理解對齊實驗結果

**做法**：把「你的原話 vs 我的理解」對照表（`understanding-brief.md`）交給一個只准讀該檔、不准讀任何設計文件的 reviewer，問佢「呢兩個人係唔係講緊同一件事」。

**結果**：12 條之中 5 條【同一件事】、7 條【偏了一點】、**0 條【兩件事】**；整體可信度判「中」。佢獨立指出我最擔心的三處，而且排序同我自己嘅自報幾乎一樣：

| 佢的排名 | 問題 | 同我自報的關係 |
| --- | --- | --- |
| 1 | **A6**：「唔同機、唔共用一部」被我讀成「一機一 agent」——原話撐唔住，而呢個正係憑證隔離模型的根基 | 我原本只列為「可能誤讀位」，佢升為第一 |
| 2 | **A2**：CLI 收 UUID vs 只係「內部 mapping 用 ID」 | 同我 §B 一致 |
| 3 | **A4**：正文寫「撤銷都自動重換」、落地又「唔重換」，自相矛盾 | 佢捉到我文字層的自相矛盾（v1.1 已改寫） |
| 4 | **A10**：收信端「有個機制睇到」可能係人手／通知，唔等於 agent 被觸發 | 同我 §B-3 一致 |

**這個實驗證明的事**：外人讀我的對照表，唔會覺得「兩件事」，但會準確指出「我把你的話推遠了一步」的位置。所以今後的做法（你提的玩法）：凡係「一句話變成一條架構決策」，先寫成「原話→我的理解」兩欄，交第三方睇，再自己 review 一次。成本很低（一份 brief + 一個 reviewer），但捉到的正係最貴的錯——假設錯，之後全部照錯。

**已按此修正的三處（v1.1）**：A6 降級為「待確認前提」並寫入 §9-1；A4 的張力寫成 U14（不自動復活，但 CLI 直接教你 `linear notify login`）；A2 寫入 §9-2。

**2026-12-12 後續**：A6、A2、A10 三處已由用戶當面確認，**由「我的推論／待確認」升為「用戶確認的前提」**（U16／U17／U18），§9 第 1–3 項結案；A4 仍按 U14 處理（用戶未要求定時預續）。

### 10.2 安全審核：結論與我唔採納的一條

- 判定：**「不可以照做落去」**——理由係 P0-1（token↔收件人綁定）「未封閉」。
- 我**唔採納**佢的 M1 修法（把收件人寫死入 token record，或要求 `record.linearUserId === recipient`）。原因：呢個修法同你嘅需求直接衝突——10 個 agent 要互相通知，一綁死就只可以自己寄自己，功能歸零（U13）。第一輪 P0-1 嘅建議其實有同一個問題，係我當時冇察覺。
- 我採納佢其餘的收窄：跨 org 403（已有）、**按人限流**（唔係按 key）、`X-Linear-Notify-Sender`、auth 失敗鎖定 5 次／10 分鐘＋統一外觀、fail-closed、POST-only／無 CORS／`redirect:manual`、viewer query 硬碼、把「立即撤銷」改成「約 60 秒」、`E_*` 錯誤分類齊全。殘餘風險寫入 §4.3.1／§4.3.2，屬你已接受的範圍（U7）。
- 平台事實：佢逐條 web_fetch 官方文件核實，**只改了我一處**——「寄外部地址要 US$5/月」其實係 Workers Paid 月費下限（§5 已改）。其餘 11 項（KV 1,000 writes/日、DO Free SQLite、WAF 10 秒窗口、verified destination 不計配額、`preview_urls:false`、DMARC 只在無 record 時自動加、binding 欄名）全部核實正確。

### 10.3 契約對代碼審核：1 條 P0、4 條待辦

- **P0**：429 的 `retryAfterMs` 收到但冇輸出 → agent 讀唔到要等幾耐（F-1）。
- P1：install.sh 先切鏈後自檢（F-2）；6 條錯誤路徑無測試（F-3）；logout 失敗仍刪本地（F-5）。
- **2026-12-12 開工後**：F-1／F-2／F-3 已修並補齊測試；F-5 按 D-1 改文件措辭（保留 code 行為），全部見 §10.6。
- 主幹（參數、驗證、token 檔權限、重試語義、exit code 全表）**逐條一致**，`tsc` 乾淨、16 個 test 全綠。

### 10.4 v1.0 → v1.1 改動清單

1. 新增 U13／U14／U15 三條決策，明文寫「同 org 水平投遞係需求，唔係漏洞」。
2. §3.1：補 `--non-interactive`、`invalid_linear_credential` 別名、503 一律退避、`token_revoked` 要印 `linear notify login`、429 必須輸出 `retryAfterMs`、409 標明「首版不可達」。
3. §3.2：`/notify` 改 per-`linearUserId` 限流；recipient 正規化小寫；不比對 record 擁有人；`E_*` → HTTP 碼分類齊全；新增「失敗鎖定與回應外觀」與「端點通用收緊」兩段。
4. §3.4：加 `X-Linear-Notify-Sender` / `X-Linear-Notify-Key` 兩個 header（Subject/Body 仍然只有 ID）。
5. §4.1：守衛由 6 條增到 9 條（fail-closed、端點形狀、按人限流）；§4.3 拆出 4.3.1（水平投遞）與 4.3.2（key oracle）。
6. §5：成本表述更正；新增「撤銷傳播 ≈60 秒」。
7. §6：狀態更正（分支已 push）；新增 §6.4 CLI 待修 F-1…F-5。
8. §7：拆成「CLI 可自動測」與「部署後才驗」兩組，新增 4 條驗收（405／無 CORS、跨 org 403、按人限流、logout 60 秒）。
9. §9：由 2 項擴到 5 項，全部係一句話可答的前提確認。
10. 新增本節（§10）。

### 10.5 v1.1 → v1.1a 改動（2026-12-12，用戶當面回答三條前提）

| 改動 | 位置 |
| --- | --- |
| 新增 U16／U17／U18 三條「用戶 2026-12-12 確認」決策，附原話逐字 | §1 |
| 表頭「已確認的前提」改為含三條確認；刪去「前提中未被原話支持、待確認」一行 | 表頭 |
| §9 由「仍未決（五項）」改為「前提確認（已結三項；餘兩項屬部署前資料／技術核實）」 | §9 |
| 威脅表「同機多 agent 共用 key」由「低；若同機則升為中高」改為「不成立（前提已確認）」 | §4.2 |
| §8「不做 reader／digest」的括號由「前提待確認」改為「U18 已確認」 | §8 |
| §3.1 `linearUserId` 條加「永不接受 username／nickname（U17）」 | §3.1 |
| U15 的落地由「前提需確認」改為「已由 U18 結案」 | §1 |
| §10.1 補「2026-12-12 後續」：A6／A2／A10 升為用戶確認 | §10.1 |
| `understanding-alignment.md`：A2／A6／A10 三條加「已確認」標註，並新增 §D「用戶原話確認」 | 另一檔 |

**v1.1a 那一輪只改文件：無 code 改動、無 Worker、無部署（當時用戶未講「開工」）。**

### 10.6 開工（2026-12-12 晚，用戶講「開工」之後）

**Commits（分支 `feat/notify-email`）**

| sha | 內容 |
| --- | --- |
| `6084237` | `fix(notify)`：F-1 `retryAfterMs` 輸出、F-2 install 次序（拆 `scripts/install-swap.sh`）、F-5 文件對齊；補 9 條 CLI 測試 |
| `f9792f4` | `feat(notify)`：`worker/` 三端點 + KV/DO/Email，44 條 worker 測試；`package.json` 加 `test:worker`；本節文件 |

**F-1（P0）已修**：`OutputWriter.error` 兩條路都輸出——`--json` 的 `error.retryAfterMs`（毫秒整數）＋ human 的 `Retry after: 30000ms (~30s)`。測試：JSON 斷言 `30000`、human 斷言 `Retry after: 12000ms`。

**F-2 已修**：抽出 `scripts/install-swap.sh`，次序＝「舊版移入 previous → 新樹就位 → `--version` 自檢 → 成功才切 symlink；失敗刪新樹、還原 previous、symlink 一指不動」。`install.sh` 只負責把 helper 複製入 staging 再呼叫（因為 `$src` 本身會被移走）。三條測試（成功切鏈／自檢失敗回滾／缺 `dist/bin/linear.js` 早退）＋真實手動驗證一次：

```
$ LINEAR_CLI_NODE=<fail-node> bash ./install.sh      # 自檢必然失敗
linear-cli installer: staged build failed to run; previous install left untouched
linear-cli installer: installed CLI failed to run; previous version left in place
installer_exit_code=7
symlink 仍指向舊版；$BIN_DIR/linear --version → 0.1.0（舊版仍可跑）
```

**F-5（D-1）已結**：保留 code 行為（撤銷 best-effort、本地必刪、失敗必警告），改文件措辭——見 §3.2 logout 段。

**F-3 已補 6 條**：409 replay→exit 8；503 退避後成功／全 503→exit 1；`NETWORK_ERROR`→exit 10；`/notify/auth` 401 `linear_key_revoked`→exit 2 且訊息含 `linear auth login`；403 `not_registered`→exit 3 且零 token 落盤；502 `recipient_suppressed`→exit 11。

**Worker 已寫、未部署**（`worker/`）：

| 檔案 | 作用 |
| --- | --- |
| `src/index.ts` | router：只收 POST（其他 405）、只收 `application/json`（否則 415）、零 CORS、未知路徑 404 |
| `src/auth.ts` | `/notify/auth`：硬碼 viewer query、`redirect:"manual"`、org allowlist、`userid:` 登記檢查、mint 32 bytes、`key:`／`byuser:`（上限 3）、失敗鎖定 5 次/10 分鐘、401/403/429 統一 `authentication failed` + 250ms |
| `src/notify.ts` | `/notify`、`/notify/logout`：hash 查 `key:`、`invalid_token`／`token_revoked` 分碼、channel／target／recipient 重驗、`userid:` 取地址、同 org、binding 白名單鏡像、按人限流、`E_*` 六種映射、`X-Linear-Notify-Sender`／`X-Linear-Notify-Key` |
| `src/rate-limiter.ts` | DO `RateLimiter`：一 actor = 一 `linearUserId`，200/日、20/分，UTC 邊界 |
| `src/http.ts`／`env.ts`／`bindings.ts` | envelope、regex/正規化、sha256hex、型別；`bindings.ts` 是**測試專用** env override 接駁位（無 override 時原樣返回，生產零影響） |
| `wrangler.jsonc` | `workers_dev:false`、`preview_urls:false`、KV/DO/`send_email` 全部 `<PLACEHOLDER_*>`、無 `account_id`／zone id／真 id |
| `test/` | 5 檔 44 條：全流程、跨 org、未登記、`user_not_mapped`、token 分碼、bad target、channel、429+`Retry-After`、auth 鎖定、405、415、KV 例外 fail-closed、六個 `E_*`、Subject/Body 只有 ID、兩個 header、按人共桶 |

**我在 merge 前自己捉到並修的一條**：`authfail:` 的 KV key 原本直接用 `authorization` 原文（等於把 Linear key 寫入 key 名，KV 可見、TTL 10 分鐘），已改為 `authfail:key:<sha256hex(authorization)>`，並加測試斷言「key 名不含原文、且等於 hash」。

**本輪未做**：F-4（P2）、任何部署（無 wrangler 憑證、亦未經用戶確認）、E1 DMARC 實驗。

**部署前本地驗證（無需任何憑證）**：`worker/` 現已帶 `wrangler@4.173.1` 作 devDependency，可跑 `npx wrangler deploy --dry-run --outdir=/tmp/wr-dryrun`——只 bundle、不上傳、不登入，輸出 `Total Upload: 18.42 KiB / gzip: 4.92 KiB` 與 7 個 binding 清單。首次 dry-run 揭出一個真問題：`durable_objects.bindings[0]` 帶著 `namespace_id` 會被 wrangler 4 判為 `Unexpected fields found`，而 namespace 其實由 `migrations`（`tag: "v1"`）在首次 deploy 自動建立。已移除該欄位、把 `worker/README.md` 第 2 步由「deploy 一次再把 namespace id 貼回」改為「不需要貼，migration 負責」，重跑 dry-run 零 warning、44 條測試仍全綠。

**跨機 push 方式（本輪共 5 次，可複用）**：VM 無任何 git/gh 憑證，Mac 的 `gh` 已登入 `nine-ai-2046-1`。流程＝VM `ssh-keygen` 臨時 ed25519 → Mac `gh api -X POST repos/.../keys -F read_only=false` 取 id → VM `GIT_SSH_COMMAND="ssh -i ... -o IdentitiesOnly=yes" git push git@github.com:...` → Mac `gh api -X DELETE .../keys/<id>` 並核實 key 數回 0 → VM 刪 keypair。本輪 key id：`172992379`／`172992440`／`172992749`／`172995565`（另一次為 §10.5 文件收斂），每次用完 key count 都歸 0。

### 10.7 更正：全程 Workers Free（零付費）＋Free 相容性逐項自檢（2026-12-12 晚）

用戶更正前提：**「Cloudflare 用免費版，完全唔畀錢。」** 我上一輪口頭回報把「Workers Paid（US$5/月）＋ Email Sending 開通」寫成部署前置，係錯的，現已全數刪走。官方依據：

- https://developers.cloudflare.com/changelog/post/2026-11-24-email-sending-workers-free/ — 「Email Sending is now available on the Workers Free plan」，寄去**帳戶內已 verify 的 destination address** 免費，且「Sends to verified destination addresses are free on every plan. They do not count toward the monthly quota or the daily sending limits.」
- https://developers.cloudflare.com/email-service/platform/pricing/ — 只有「send to any recipient」才要 Workers Paid。
- https://developers.cloudflare.com/durable-objects/platform/pricing/ — DO 在 Free 可用，但「Workers Free plan can only create and access SQLite-backed Durable Objects」。
- https://developers.cloudflare.com/kv/platform/pricing/ — Free：1,000 writes／1,000 deletes／100k reads／1,000 list per day。
- https://developers.cloudflare.com/workers/observability/logs/workers-logs/ — Workers Logs 在 Free 亦包含（200k events／日、3 日保留）。

**逐項自檢（我們的用量以「10 個 agent、每人每日 ≤200 封」上限估）**

| # | 需求 | Free 額度 | 我們用量 | 結論 |
| --- | --- | --- | --- | --- |
| 1 | 寄 verified destination | 免費、不計 monthly／daily | 10 × 200 = 2,000 封／日（實際遠低） | ✅ 夠，零成本 |
| 2 | 寄任意外部地址 | 要 Paid | 不做（U1：只寄自家 agent） | ✅ 不需要 |
| 3 | Worker requests | 100k／日 | ≤4,000／日（auth＋notify 各一） | ✅ |
| 4 | KV writes | 1,000／日 | 每封 **0 寫**；mint 2–3、logout 1、auth 失敗 1 → 正常 <50／日 | ✅（殘餘風險見下） |
| 5 | KV deletes | 1,000／日 | 只 logout／`byuser:` 淘汰 | ✅ |
| 6 | KV reads | 100k／日 | 每封 2（`key:`＋`userid:`）→ ≤4,000／日 | ✅ |
| 7 | DO requests | 100k／日 | 每封 1 次 `/consume` → ≤2,000／日 | ✅ |
| 8 | DO rows written | 100k／日 | 每次 consume 一個 `put` → ≤2,000／日 | ✅ |
| 9 | DO storage | 5 GB | 每 actor 一個 counters 記錄，KB 級 | ✅ |
| 10 | **DO backend** | **只限 SQLite** | migration 原寫 `new_classes`（KV backend） | ❌→**已修**：改 `new_sqlite_classes: ["RateLimiter"]`（`wrangler.jsonc`），並加測試 `is a SQLite-backed Durable Object` 用 `runInDurableObject` 斷言 `state.storage.sql?.exec` 存在；`--dry-run` 零 warning、45 條測試全綠 |
| 11 | Workers Logs | 200k events／日、3 日 | 極低 | ✅（`observability.enabled` 可留） |
| 12 | WAF rate limiting | 1 條規則、10 秒窗口、只 IP | 只用 `Path eq "/notify/auth"` 粗篩 | ✅ |
| 13 | Custom domain／route | Free 可用（zone 在自己帳戶） | `notify.gee2046.com/*` | ✅ |
| 14 | `workers_dev:false`＋`preview_urls:false` | 免費設定 | 已設 | ✅ |
| 15 | DMARC／SPF／DKIM record | 純 DNS，免費 | `p=none`＋`rua` 先行 | ✅（E1 實驗押後） |

**結論：Free plan 沒有任何一項結構性做不到，架構不需要改。**

**兩個要你知嘅非阻斷事項（我冇私自改架構）**
1. **KV 寫入額度可被灌爆（可用性，非金錢）**：`/notify/auth` 失敗計數現時寫 KV（每個新 `authorization` 或新 IP 一個新 key）。有人用大量隨機 token／IP 打，理論上可以燒穿 1,000 writes／日，之後合法 mint 會 fail-closed 503。現有 5 次／10 分鐘鎖定只擋同一 key／同一 IP。要收緊的話有兩條路（(a) 把失敗計數搬入現有 DO、(b) 靠 WAF 規則）——兩者都會改動已定案契約，等你決定，我唔自行改。
2. **destination verify 要人手點一次**：每個 agent 地址加入 verified destination 時，CF 會寄一封確認信，要有人（或 agent 自己）點確認。你說 agent 自己會收信並自動觸發，那步理論上可由 agent 自理；若不行就要你點 10 次。

### 10.8 新硬性規則：profile email 與寄件地址無關（2026-12-13）

**用戶指示**：「Linear user 的 profile email 與我們寄件的收件地址可以完全不同，不准做任何『兩者是否一致』的檢查」——因為 agent 的 notify 信箱是新開的，有時剛好等於 Linear 帳號 email，有時不是。

**code 現況與改動（commit 見下）**

| 檢查點 | 改動前 | 改動後 |
| --- | --- | --- |
| viewer GraphQL query | `viewer { id name email organization { id urlKey } }` | **去掉 `email`**：`viewer { id name organization { id urlKey } }` — 值根本不會進入 Worker |
| `LinearViewer` 型別 | 有 `email: string` | 已刪，型別層亦不可能誤用 |
| `/notify/auth` 是否比對 | 無比對（從來冇） | 保持：不比對、不拒絕 |
| `/notify` 收件地址來源 | 只讀 `userid:<uuid>.email` | 保持；**亦確認冇**「`viewer.email` 寫入 `userid:`」的 fallback（本來就冇，現在明文禁止） |

**新增兩條測試（47 條全綠）**

1. `notify.test.ts` → `delivers to the KV-mapped address even when the Linear profile email differs`：sender 的 Linear profile email = `linear-profile-only@example.com`、KV `userid:` = `agent-b@gee2046.com`，mint 必須 200（不因不相等拒絕）；mapping 不被 mint 改寫；`/notify` 必須 200 並 `to = agent-b@gee2046.com`（不得 403、不得寄 profile email、不得 fallback）。
2. `auth.test.ts` → `never asks Linear for the profile email`：用只匹配「query 不含 email」的 interceptor，若 query 重新加上 `email` 就無 interceptor 命中、fail-closed，測試即紅。**已做 mutation 負向驗證**：把 `email` 加回 `VIEWER_QUERY` → 該測試確實 FAIL；還原後全綠。

**同日寫入配置的三個已定事實（用戶提供）**：`ALLOWED_ORG_IDS = 4b04ee96-418a-4d9e-adb9-0114d4f994eb`（NineAI，`lin user list` 核對）、端點 `notify.gee2046.com`（route 已入 `wrangler.jsonc`）、第一條映射 `a1347cea-63f3-4f85-bad3-a5366e46bb4b`（szopencode）→ `szopencode@agentmail.to`（同時寫入 binding `allowed_destination_addresses` 與 `ALLOWED_DESTINATION_ADDRESSES` 兩層）。

**部署由用戶在 Mac 上執行**（CF 憑證只在 Mac 的 wrangler OAuth，VM 沒有）；本輪唔部署。

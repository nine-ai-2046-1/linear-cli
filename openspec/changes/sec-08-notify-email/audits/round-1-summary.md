# Linear Notify（email channel）— 10 人獨立審核匯總與裁決

| 項目 | 內容 |
| --- | --- |
| 審核對象 | `linear-notify-design.md`（Draft v0.1，532 行） |
| 審核方式 | 10 個**無對話 context** 嘅獨立 reviewer，各一個角度，互不通氣；每人交付一份 audit 報告 |
| 匯總人 | OrganizerAgent（唔參與任何一份 reviewer 報告，只做 reduce 同裁決） |
| 日期 | 2026-12-12 |
| 總裁決 | **v0.1 不可以照咁上線。** 有 3 條 P0 共識（唔止一個人提出、可重現推導）、7 條事實更正、9 條 P1。核心骨架（pull 模型、KV 只存 hash、`to` 不由 caller 傳、郵件只有 ID）站得住，唔需要推翻重做。 |

---

## 1. 十份報告一覽

| # | 角度 | Verdict | 最重一條 |
| --- | --- | --- | --- |
| R01 | 安全紅隊／繞過路徑 | **不通過** | token 同收件人無綁定（IDOR） |
| R02 | Cloudflare／Linear 平台事實 | 有條件通過 | Free plan 嘅 rate-limit rule 用唔到 `http.host`、無一分鐘窗口 |
| R03 | 認證授權模型 | **不通過** | exchange 無 workspace 白名單＝開放註冊寄信權 |
| R04 | 可靠性／一致性／運維 | **不通過** | 同上（授權缺口）＋ KV 一致性 kick loop |
| R05 | CLI 契約／錯誤語義／測試 | 有條件通過 | `revoked` 被自動重換「復活」 |
| R06 | 郵件 Deliverability | 有條件通過 | 兩跳 forward 嘅 DMARC 假設未證實 |
| R07 | 成本／配額／容量 | 有條件通過 | 漏咗 KV Free **1,000 writes/日**，樽頸排序錯 |
| R08 | 私隱／憑證／審計 | 有條件通過 | 同機同 UID，0600 形同虛設 |
| R09 | 文件一致性／ADR 品質 | 有條件通過 | 契約層 12 處自相矛盾 |
| R10 | Agent 使用體驗／工作流 | 有條件通過 | 收信端根本冇人讀（有寄無收） |

**4 份不通過、6 份有條件通過、0 份無條件通過。** 三份「不通過」指向同一組缺口，唔係各自幻想。

---

## 2. P0：三條共識（上線阻塞）

### P0-1 ｜ token 同收件人完全無綁定（R01 S01、R03 A-01、R04 R1、R05 C6、R08 F2）

**問題**：`key:<hash>` 明明存咗 `linearUserId`，但 `/notify` 第 5 步只用 caller body 嘅 `username` 查 `user:<username>`，**從來唔比對兩者**。任何一張有效 token 都可以寄任何 target 給任何已映射嘅人。

**後果**：單一 agent 憑證被盜（或一次 prompt 注入）＝可以向全部 10 個 agent 投遞「外觀完全合法」嘅內部通知，收件 agent 會照做（例如去打一個唔存在／屬別人嘅 issue）。內容無機密唔等於無害——被借嘅係**信任通道**。

**修法（我建議照 R03 最乾淨嗰個）**：
1. `/notify/auth` mint token 時，把收件人寫死入 record：`key:<hash> = {linearUserId, orgId, recipient, recipientEmail, createdAt, expiresAt, revoked}`，`recipient` 由伺服器查 `userid:<linearUserId>` 填，**唔收 caller 輸入**。
2. `/notify` request body **移除 `username` 欄位**；To 直接取 token record 嘅 `recipientEmail`。
3. CLI 命令改為 `linear notify email <target>`（少一個參數，順便解決 R05 C5 講嘅「兩個位置參數易調轉」）。
4. 若日後要一人管多個信箱，record 改存 `allowedRecipients[]`，caller 傳嘅 username 只可落在清單內，否則 403。

> 呢一條同時把 §3 名詞表「token 只授權寄一個 ID 給已映射的人」由口號變成機制。

### P0-2 ｜ `/notify/auth` 無 allowlist ＝ 開放註冊嘅寄信入口 + Linear key 驗證 oracle（R01 S02、R03 A-02、R04 R1、R08 F6、R05 C15）

**問題**：`/notify/auth` 只打 `viewer {id name email}` 證明「呢條 key 有效」，完全唔問「呢個 user 係唔係自己人」。任何人（包括攻擊者自建一個免費 workspace）都可以換到 90 日 token，再配合 P0-1 向全部內部信箱投遞。同時 200/401 嘅差異令呢個端點變成**免費嘅 Linear key 校驗服務**，而且流量由 Cloudflare egress 出，遮蔽攻擊者來源。

**修法**：
1. exchange 查詢改 `viewer { id name email organization { id urlKey } }`，對 `ALLOWED_ORG_IDS`（env 或 KV）比對，唔中回 403 `workspace_not_allowed`（同 401 分開）。
2. 再查 `userid:<linearUserId>`，未登記回 403 `not_registered`——「key 有效但唔係自己人」都唔派 token。
3. app 層對失敗 exchange 計數，連續失敗短暫鎖定；唔好只靠 per-IP WAF（Free 只有 1 條、只 10 秒窗口）。
4. 失敗回應外觀統一（同延遲、同模糊 message），唔好令 200/401/403 三態可被用來枚舉。

> R03 主張「首選直接取消 exchange、改人手派 per-agent secret」。我**唔採納做首版**：10 個 agent 要自動換 token，人手派 secret 會令 rotation 同 onboarding 全部變人手。加 allowlist 之後殘餘風險（有效 key 偵測）已經低，可以接受，並在 §14 登記。

### P0-3 ｜ 收信端根本冇人讀（R10 F1、R04 R5）

**問題**：整份文件只設計「點寄出」。信寄到 `agent-a@gee2046.com` → forward 去真實信箱，但**冇任何一方去開信箱**——agent 唔會自己開 IMAP。呢個唔係安全問題，係「功能存唔存在」嘅問題：通道有寄無收，等於零。

**修法（二選一，上線前必須定）**：
- (a) 收信端做成**可觸發**：Email Worker 收信 → 寫入對方嘅 task queue／Linear comment，email 只做人類備份；
- (b) 明定每個 agent 每輪開工前 `imap poll` 未讀通知，並寫入 agent 定義（唔係 prompt 一句「記得睇」）。

---

## 3. P1：上線前應該修（9 條）

| # | 問題 | 影響 | 修法 | 提出者 |
| --- | --- | --- | --- | --- |
| 1 | `revoked` / 過期 / 查無 三合一 `invalid_token`，CLI 見 401 就用 folder 嘅 Linear key 重換 | 管理員撤銷一個已洩漏 token＝幾秒後自動復活，撤銷機制形同虛設 | Worker 拆 `token_revoked`；CLI 見此碼**禁止**自動重換，直接 AUTH_REQUIRED 並提示「搵運維」 | R05 C1、R03 B-01、R01 S04 |
| 2 | `logout` 只刪本地檔，伺服器 token 仍有效到 90 日 | 退役 agent 以為斷咗，其實仲寄得 | 加 `POST /notify/logout`（Bearer）→ 標 `revoked:true`；離線就明確警告 | R03 B-01 |
| 3 | 冇「人→token」反向索引，唔知邊個有幾張活 token | 無法按人批量止血 | KV `byuser:<linearUserId> = {activeKeyIds[]}`，上限 3、mint 時寫、revoke 時遍歷 | R03 B-02 |
| 4 | 409 `replay`／exit 8 係**死碼**（契約無 `requestId`），但真正嘅「未知交付狀態」（POST 逾時）= exit 10 | 最需要「唔好重發」嘅情境被歸入「可以重試」 | 二選一：加 `requestId` + KV dedup 10–15 分鐘；或刪走 409/exit 8。同時 POST 逾時／回應不完整 → 改歸 `OUTCOME_UNKNOWN`(8) | R05 C2、R09 C-03、R04 R3 |
| 5 | `email_failed` 502 併入 `INTERNAL_ERROR`(1)，同 Worker crash 同級 | 違反目標 6；agent 唔知 bounce 係永久定暫時 | 新增 `DELIVERY_FAILED`(exit 6)；`E_RECIPIENT_SUPPRESSED`→`recipient_suppressed`、`E_RATE_LIMIT_EXCEEDED`→`rate_limited`、`E_RECIPIENT_PLAN_RESTRICTED`/`E_RECIPIENT_NOT_ALLOWED`→`recipient_not_verified` | R05 C2、R06 P1-1、R09 C-04 |
| 6 | KV eventual consistency（負面查詢都會 cache，最長 60s+）＋ 401 即重換 | 首次 login 可能誤 401 → 重換 → 又 miss → 殘留一堆 token | CLI 見 `invalid_token` 先原地退避重試（1/2/5s）；Worker 可對極新 hash miss 回 503 `token_propagating`；mint 對同 user 做冪等 | R04 R2、R03 C-03 |
| 7 | 完全冇用 `send_email` binding 嘅平台級白名單 | 現時所有收件人限制都在 code 層，一個 bug 就穿 | `wrangler.jsonc`：`send_email: [{name, allowed_destination_addresses:[全部 agent 信箱], allowed_sender_addresses:["notify@gee2046.com"]}]` | R03 B-05、我 |
| 8 | 冇寄件審計（Free Workers Logs 只留 3 日）；出事答唔出「邊張 token 幾時寄咗乜給邊個」 | 無法追溯、無法對賬「應寄未寄」 | 每封寫一條 audit：`ts, keyIdPrefix, linearUserId, recipient, target, messageId, result` → D1（Free 100k rows written/日）或 KV；保留 90–180 日 | R01 S10、R04 R4、R03 B-04、R08 F3 |
| 9 | 同機同 OS UID 跑 10 個 agent，`0600` 只擋其他 UID | 任何一個 agent 被入侵＝拿到 workspace 全權 Linear key | 每個 agent 獨立 OS user（或明寫「本機 agent 互信」嘅邊界並改 per-agent token 目錄） | R08 F1 |

---

## 4. 事實更正表（官方文件核實）

| # | v0.1 講法 | 判定 | 正確講法 | 來源 |
| --- | --- | --- | --- | --- |
| F1 | §8.1/§8.4：用 `http.host eq "notify.gee2046.com"` 收窄，`/notify/auth` 每 IP 每分鐘 ≤10 | **做唔到** | Free plan 嘅 rate-limiting rule：可用欄位只有 **Path、Verified Bot**（無 Host）；計數特徵只有 IP；計數窗口**只有 10 秒**；mitigation 只有 10 秒；1 條規則 | https://developers.cloudflare.com/waf/rate-limiting-rules |
| F2 | §8.2：`workers_dev: false` 就封晒繞過 WAF 嘅入口 | **部分真** | 官方明言停 workers.dev route **唔會**停 Version / Preview / Deployment URL；要另設 `preview_urls: false` 並部署後核對 | https://developers.cloudflare.com/workers/configuration/routing/workers-dev/ |
| F3 | §10/§8.4：配額樽頸＝Worker 100k req/日 | **排序錯** | KV Free：**1,000 writes/日**（含 wrangler 手寫）、100k reads/日。10 agent × 100 封＝1,000 次寫，**剛好貼頂**；30 agent 就 3 倍超額 | https://developers.cloudflare.com/workers/platform/pricing |
| F4 | §10 錯誤映射只講 `E_DAILY_LIMIT_EXCEEDED` | **漏** | verified destination 寄送**唔計** daily limit，所以呢個碼在現設計基本唔會出現；真正會撞嘅係 `E_RATE_LIMIT_EXCEEDED`（per-zone burst，verified 都照限）、`E_RECIPIENT_SUPPRESSED`、`E_RECIPIENT_PLAN_RESTRICTED` | https://developers.cloudflare.com/email-service/platform/limits/ |
| F5 | §7.3.4：「開 Sending 會自動加 p=reject，所以要自己先加 p=none」 | **結論對、理由誇張** | 官方：**只在完全冇 DMARC record 時**才加 `p=reject`；已有 record 會保留不覆蓋。所以「先加 p=none」有效，但唔存在「被覆蓋」風險 | https://developers.cloudflare.com/email-service/reference/troubleshooting/ |
| F6 | §7.2 步驟 6：`@gee2046.com` suffix 硬白名單 | **同 §7.3/§10 互斥** | 若日後要 verify 外部信箱做 destination，suffix 檢查會全部拒收。應改「精確命中已 verify 清單」（最好就係 binding 白名單），或者明文宣告永不做外寄 | R02、R09 C-09 |
| F7 | （文件未提）KV 唔適合 read-modify-write 計數 | **漏** | KV 非原子、最終一致，並發會少計。**Durable Objects 在 Workers Free 可用（只限 SQLite backend）**，free 100k req/日、100k rows written/日，可以做起原子計數器 | https://developers.cloudflare.com/durable-objects/platform/pricing |

---

## 5. 我唔同意 / 修正 reviewer 嘅地方

| # | Reviewer 講法 | 我嘅裁決 |
| --- | --- | --- |
| 1 | R04 報告檔 §2 R6 寫「Free plan 不能用 Durable Objects（DO 屬 Paid）」 | **錯**（該 reviewer 自己後來在回覆中已更正）。官方：DO 在 Free 可用，只限 SQLite backend。→ 所以「用 DO 做原子 rate counter」係 Free 內可行，唔需要為計數升 Paid。 |
| 2 | R06 P1-2 指「DMARC 覆蓋風險描述有誤」 | **一半對**。文件嘅結論（先加 `p=none`）正確；只係「會被覆蓋」呢個理由唔成立。屬文字修正，唔屬風險。 |
| 3 | R06 P0-1 建議「唔好行兩跳，直接寄去已 verify 嘅真實信箱」 | **方向值得考慮，但唔即刻改架構**。官方文件講 forward 時會加兩個 DKIM（一個 `email.cloudflare.net`、一個係客戶自己 routing domain `d=gee2046.com`），後者同 `From: notify@gee2046.com` 對齊，理論上 DMARC 過得。但「同 zone 自家郵件會唔會照樣加第二個簽章」官方無明文 → **照 R06 嘅實驗 E1 先做**：寄一封去 Gmail 副本睇 `Authentication-Results`。過得就維持兩跳（保住 `agent-a@gee2046.com` 身份）；過唔到就改直寄。呢個係「先驗證，唔好盲改」。 |
| 4 | R07「Free 可持續內寄上限 ≈ 999 封/日」 | **算式對，但可以拆解**。若接納 P0-1（收件人寫死入 token record，唔再讀 `user:`）＋ rate counter 搬去 DO，則**每封寄出嘅 KV 寫入＝0**，KV 只剩 mint token 同映射維護。屆時 Free 嘅 1,000 writes/日 完全唔再係樽頸。即：修 P0-1 順手解掉 R07 嘅 P0-1。 |

---

## 6. v0.2 改動清單（可直接照做）

### 6.1 上線阻塞（Blocking）
- [ ] **D9 新決策**：收件人由 token record 推出；`/notify` body 刪 `username`；CLI 改 `notify email <target>`。
- [ ] **D10 新決策**：exchange 加 `organization.id` allowlist + `userid:` 登記檢查，唔中回 403。
- [ ] **D11 新決策**：rate counter 用 Durable Object（SQLite，Free 可用）做原子計數；KV 只做 token／映射讀取。
- [ ] **D12 新決策**：WAF 改 Path-only（`/notify/auth`），接受 10 秒窗口；明文寫「WAF 只做粗篩，正式防護在 Worker」。刪「http.host 收窄」「每分鐘」字眼。
- [ ] `workers_dev:false` + `preview_urls:false`，部署清單加「核對無 Version/Deployment URL 殘留」。
- [ ] `send_email` binding 加 `allowed_destination_addresses` + `allowed_sender_addresses`。
- [ ] Worker 錯誤碼重寫（見 §3 第 4、5 條），CLI 同步改 exit code；加 `token_revoked`、`DELIVERY_FAILED`、`recipient_*`。
- [ ] `POST /notify/logout` 伺服器端撤銷。
- [ ] 收信端 reader 方案（P0-3）定案並落地。
- [ ] DMARC：先落 `p=none` + `rua=mailto:dmarc@gee2046.com`（並在 Routing 開呢個地址或 catch-all），再用 dig 核實唔被覆蓋，然後才 onboard sending domain。
- [ ] 兩跳路徑實驗 E1（Gmail 副本睇 `Authentication-Results`：`dkim=pass d=gee2046.com` + `dmarc=pass`）。唔過就改直寄真實信箱。

### 6.2 上線前最好有（Should）
- [ ] audit log 落 D1（誰／何時／target／recipient／messageId／result）。
- [ ] `byuser:` 反向索引 + 批量 revoke 手冊。
- [ ] per-(recipient, target) 5 分鐘去重 + 每日 digest（治通知風暴，R10 F3）。
- [ ] agent 端 playbook（每個 exit code 應做乜，R10 第 3 節已寫好可直接貼）。
- [ ] 映射資料 git 化（`kv-mappings.json` + 冪等 apply 腳本），onboarding 腳本化。
- [ ] §18 驗收標準、§19 rollback／事故應變（R09 已寫好草案）。
- [ ] 文件契約收斂：§7.1 CLI 錯誤表同 §7.2 Worker 錯誤碼表**合併成一份**；§13 只留真正未決項；統一 DMARC 觀察期（建議 2 週）。

### 6.3 可以之後做（Later）
- [ ] token TTL 由 90 日縮到 7–14 日。
- [ ] Linear OAuth 取代 personal key exchange（徹底消滅 oracle）。
- [ ] hybrid push（Linear webhook 只做 hint，仍由 CLI 寄）。
- [ ] 寄件域分離（`notifications.gee2046.com`）隔離聲譽。
- [ ] `Auto-Submitted: auto-generated`、`List-Id` 標頭。

---

## 7. 我認為最值得你決策嘅五條

1. **收信端點算**：email 要不要有「人／agent 真係會讀」嘅 reader？如果冇，呢個通道只係寫入黑洞——係唔係一開始就做 digest／task queue？
2. **兩跳定直寄**：keep `agent-a@gee2046.com` 身份（要驗 DMARC forward）定直接寄真實信箱（簡單、少一層未知）？
3. **要不要保留 exchange 端點**：保留就要接受「key 驗證 oracle」嘅殘餘風險；取消就改人手派 secret（更安全但更煩）。
4. **同機 agent 隔離**：10 個 agent 係唔係同一個 OS user？係嘅話 Linear workspace key 實際係全隊共享。
5. **值唔值**：成條通道定位係「非關鍵、可漏」嘅通知，值唔值得為它加 D1／DO／審計？我嘅判斷：骨架值得做（成本近零），但唔應該為它建一套 SIEM。

---

## 8. 附錄：十份原始報告

| 檔案 | 內容 |
| --- | --- |
| `/home/user/Doubao/chats/38459985005774082/reviews/r01-security.md` | 14 條發現（P0×2、P1×4、P2×5、P3×3） |
| `/home/user/Doubao/chats/38459985005774082/reviews/r02-platform-facts.md` | 18 項事實核查表（16 真、1 假、1 部分真） |
| `/home/user/Doubao/chats/38459985005774082/reviews/r03-authz.md` | authn/authz 模型，含替代方案排名 |
| `/home/user/Doubao/chats/38459985005774082/reviews/r04-reliability.md` | 一致性、冪等、觀測、運維（注意其檔內 DO 一句已被更正） |
| `/home/user/Doubao/chats/38459985005774082/reviews/r05-cli-contract.md` | 25 條契約測試清單、錯誤碼重寫建議 |
| `/home/user/Doubao/chats/38459985005774082/reviews/r06-email-deliverability.md` | 5 個上線前必做實驗（E1–E5） |
| `/home/user/Doubao/chats/38459985005774082/reviews/r07-cost-quota.md` | 配額算式（場景 A–F） |
| `/home/user/Doubao/chats/38459985005774082/reviews/r08-privacy.md` | 12 類資料嘅存留／可讀性表 |
| `/home/user/Doubao/chats/38459985005774082/reviews/r09-doc-integrity.md` | 12 條內部矛盾（逐條引原文）＋ §18/§19 草案 |
| `/home/user/Doubao/chats/38459985005774082/reviews/r10-agent-ux.md` | 11 條使用失效情境 + agent playbook 表 |

原設計文件 `linear-notify-design.md` 全程未被任何 reviewer 修改（審核前後 md5 一致：`28f93820f5bb6e0e2c8459ef9be4bcd6`）。

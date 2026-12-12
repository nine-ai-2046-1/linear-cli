# R2 安全第三方覆核 — linear-notify-final-spec.md（定案 v1.0）

- 審核角度：獨立安全紅隊，只核對第一輪 P0/P1 有無機制封閉、回歸、新風險、平台事實。
- 審核對象：`linear-notify-final-spec.md`（v1.0，2026-12-12）；對照 `audit-report.md`、`r01/r03/r04/r05/r08`。
- 日期：2026-12-12
- 判定口徑：**機制封閉**＝定案有明確步驟/守衛可執行可測；**只係寫咗字**＝威脅表/守衛段提咗但契約無對應步驟；**完全丟失**＝第一輪要求喺定案無痕跡。

---

## 1. 第一輪 P0/P1 封閉核對表

### 1.1 P0

| # | 原文要求（audit-report §2） | 定案有無做到 | 判定 | 定案位置 |
| --- | --- | --- | --- | --- |
| P0-1 | mint 時把收件人寫死入 token record；`/notify` body 移除 recipient 欄位；CLI 改 `notify email <target>`；To 由 record 推出，唔收 caller 指定（audit P0-1；r01 S01；r03 A-01；r08 F2） | **無。** CLI 仍收第二位置參數 `<linearUserId>`（§3.1 命令行）；`/notify` body 仍帶 `"recipient":"<uuid>"`（§3.2 `/notify` 開頭）；mint record 只存 `{linearUserId, linearUserName, orgId, createdAt, expiresAt, revoked:false}`，**無 recipient/recipientEmail 欄位**（§3.2 auth 步驟5；§3.3 表）；`/notify` 步驟5 只做「recipient UUID → 查 `userid:` → orgId 不同才 403」，**全程唔比對 `record.linearUserId === recipient`** | **未封閉（只做咗 org 邊界，水平 IDOR 保留）**。orgId 比對係機制，但 holder↔recipient 人綁定完全缺席；§4.1 守衛1「收件 email 永不接受 caller 輸入」只拒 email 字串，唔拒 caller 指定邊個人 | §3.1 命令；§3.2 auth 步驟5、`/notify` 步驟5；§3.3；§4.1 守衛1-2 |
| P0-2 | ① org allowlist（`organization.id` vs `ALLOWED_ORG_IDS`）→ 403；② `userid:` 登記檢查 → 403；③ app 層失敗計數鎖定；④ 失敗回應外觀統一（同延遲、同模糊 message）（audit P0-2；r01 S02/S11；r03 A-02；r08 F6） | ①②有步驟；③④無 | **部分封閉：org/registered 門檻機制封閉；oracle 壓制（鎖定＋統一外觀）只係寫咗字**。步驟3 比對 `organization.id ∈ ALLOWED_ORG_IDS`，步驟4 查 `userid:<viewer.id>`，唔中各回 403 ✓；但 §3.2 無失敗計數 key、閾值、窗口、鎖定時長、統一延遲，只 §4.2 威脅表一句「失敗計數鎖定＋回應外觀統一」 | 封閉部分：§3.2 auth 步驟3、4；未做部分：§4.2 表「exchange 變 key 驗證 oracle」行；§5 WAF 段 |
| P0-3 | 上線前定收信 reader（Email Worker → queue/Linear comment）或明定每 agent poll 頻率並寫入 agent 定義（audit P0-3；r10 F1；r04 R5） | **無機制。** 以 U10「agent 自身有讀信機制」作前提接受，文件無 polling 頻率、無觸發標準、無驗收項 | **完全丟失（功能閉環，非安全漏洞，但通道有效性無憑據）**。§7 驗收清單無任何「信被讀到」嘅測試 | §0；§1 U10；§8「收信 reader/digest/IMAP 不做」 |

### 1.2 P1（audit-report §3，9 條）

| # | 原文要求 | 定案有無做到 | 判定 | 定案位置 |
| --- | --- | --- | --- | --- |
| P1-1 | `revoked` 拆獨立碼 `token_revoked`；CLI 見此碼禁止自動重換、直接 AUTH_REQUIRED（r05 C1；r03 B-01；r01 S04） | 有。Worker 步驟2 `revoked:true → 401 token_revoked`；CLI 重試表明寫「不重試、不重換」；錯誤表對齊；§7 驗收含「不會自動重換」 | **機制封閉** | §3.2 `/notify` 步驟2；§3.1 重試表、錯誤表；§7 第3 條 |
| P1-2 | 加 `POST /notify/logout`（Bearer）→ 伺服器標 `revoked:true`；CLI 先打再刪本地，離線明確警告（r03 B-01） | 有端點步驟；但「立即失效」受 KV 一致性影響（見新風險 N4），文件如實承諾「立即」無依據 | **機制封閉（附即時性缺口）** | §3.2 `/notify/logout`；§7 第9 條 |
| P1-3 | `byuser:<linearUserId>` 反向索引、上限 3、mint 寫入、revoke 遍歷（r03 B-02） | 有索引＋上限3＋淘汰最舊＋logout 移出；但無「按人批量 revoke 操作手冊」 | **機制封閉（批量止血 SOP 缺，屬補強）** | §3.2 auth 步驟6；§3.3 `byuser:` 列 |
| P1-4 | 處理 409 `replay` 死碼：落地 requestId dedup 或刪走；POST 逾時歸 OUTCOME_UNKNOWN(8)、禁盲重試（r05 C2；r04 R3） | 逾時語義有；409 死碼回歸 | **半封閉：逾時→OUTCOME_UNKNOWN(8) 禁盲重試 ✓；409 `replay` 仍留錯誤表但 body 無 `requestId` 欄位、dedup 列 Later → 死碼未處理** | §3.1 重試表「寄送逾時」行、錯誤表 409 行；§3.2 `/notify` body；§8「requestId 去重 Later」 |
| P1-5 | 新增 `DELIVERY_FAILED`；`E_RECIPIENT_SUPPRESSED`／`E_RATE_LIMIT_EXCEEDED`／`E_RECIPIENT_NOT_ALLOWED` 分類映射（r05 C2；r06 P1-1） | 502 類 → DELIVERY_FAILED(11) ✓；但 `E_RATE_LIMIT_EXCEEDED → 429` 嘅轉換步驟、全部 E_* 分類表喺 §3.2 寄出步驟8 留白 | **機制半封閉：出口碼有，上游錯誤分類步驟無** | §3.1 錯誤表 502/429 行；§3.2 `/notify` 步驟8（無錯誤分支） |
| P1-6 | CLI 見 `invalid_token` 先退避重試同 token 才重換；Worker 對極新 hash miss 回 503 `token_propagating`（r04 R2；r03 C-03） | CLI 側有（1s/2s/5s 退避、503 不重換）；Worker 何種條件回 503 無寫 | **半封閉：CLI 退避封閉；`token_propagating` 觸發條件未規格化** | §3.1 重試表兩行；§3.2 `/notify` 步驟2 無 503 分支 |
| P1-7 | `send_email` binding 設 `allowed_destination_addresses`＋`allowed_sender_addresses`（r03 B-05） | 有（守衛6＋步驟6＋§5）；具體信箱清單值留待部署 | **機制封閉（配置值部署時填，官方欄名已核實，見 §4）** | §3.2 `/notify` 步驟6；§4.1 守衛6；§5 |
| P1-8 | 每封寄件落 audit（ts/keyIdPrefix/linearUserId/recipient/target/messageId/result），D1 或 KV（r01 S10；r04 R4；r03 B-04；r08 F3） | 降為 Phase 2，首版無取證 | **延後（Later），非丟失；首版出事無事後還原能力** | §3.2 `/notify` 步驟9 標「Phase 2」；§8「D1 audit log Phase 2」 |
| P1-9 | 同機同 UID 下 0600 形同虛設，需 per-agent OS user 或明示互信邊界（r08 F1） | §4.3 明文不做 per-agent OS user，理由 U6（10 部不同機） | **決策層封閉（前提依賴：若實際同機，0600 失效；r2-understanding A6 已標此前提未被原話支持）** | §4.3；U6 |

### 1.3 第一輪其他高危項抽核

| 項 | 要求 | 判定 | 位置 |
| --- | --- | --- | --- |
| r01 S05 version/preview/deployment URL 暴露 | `preview_urls:false`＋部署後核對 | **機制封閉**（官方已核實，見 §4） | §5；§6.3 步驟3；§7 第10 條 |
| r01 S03／r05 C9 多 token 繞限流（計數應綁 linearUserId 非 keyId） | 按人聚合計數 | **未封閉**：步驟7 仍 per-keyId 計數 | §3.2 `/notify` 步驟7 |
| r01 S06 KV 取出 email 做 RFC 校驗、明確關 catch-all | 精確命中＋格式校驗 | **部分**：平台 binding 精確命中有；RFC5322 校驗、catch-all 宣告無 | §3.2 步驟6 |
| r01 S08 hardcode viewer query、拒 caller query/variables | 契約寫死 query | **未寫**：步驟2 列咗欄位但無「唔接受 caller query/variables/operationName」守衛 | §3.2 auth 步驟2 |
| r01 S09 POST-only／CORS／Content-Type 收緊 | 只收 POST、不設 CORS 反射 | **完全丟失**：全文無 method/content-type 段 | — |
| r05 C8 fetch redirect manual，防 Bearer 送外域 | `redirect:"manual"`，3xx 中止 | **完全丟失**：全文無 redirect policy | — |
| r04 R8 KV 例外 fail-closed、health endpoint | 任何 KV 例外一律 401/503，禁 fallback 放行 | **完全丟失**：步驟無例外分支 | §3.2 全段 |
| r05 C3 exchange 回包後二次 identity assert（expect-user） | 重換路徑再比對 | **弱化**：全域列 `--expect-user` 但無 exchange 後復核步驟 | §3.1 全域旗標行 |

---

## 2. 回歸清單（第一輪已要求/已解決，定案消失或弱化）

- **R-1（最重）P0-1 授權綁定被弱化**：audit 建議「收件人由 record 推出、body 刪 recipient」，定案反而保留 caller-supplied recipient，只退到 orgId 檢查——等於第一輪核心修法冇落，IDOR 由「任何映射人」收窄到「同 org 任何人」，水平越權仍在（§3.2 `/notify` 步驟5）。
- **R-2 409 `replay` 死碼回歸**：r05 C-04／r04 R3 要求二選一（落地 requestId 或刪碼），定案兩邊都唔做：錯誤表留 409，body 無 requestId，dedup 推 Later（§3.1 錯誤表；§8）。
- **R-3 審計由「上線前最小可行」降 Phase 2**：r04 R4／r08 F3 列上線前必做最小 audit，定案整段推後，首版無任何寄件記錄（§3.2 步驟9；§8）。
- **R-4 按人限流未跟進**：r01 S03、r05 C9 明確要求計數綁 `linearUserId`，定案維持 per-keyId，多 token 重置/倍額路徑保留（§3.2 步驟7）。
- **R-5 exchange 二次 identity assert 消失**：r05 C3 要求 401 重換路徑再比對 `--expect-user/--expect-workspace`，定案只保留全域旗標名稱，無復核步驟（§3.1）。
- **R-6 mint 冪等未定**：r03 C-03／r04 R2 要求同 user 重換做冪等（回舊 token/合併 record），定案只有 byuser 上限3 踢舊，重複 `login --force` 以外嘅冪等行為無寫（§3.2 auth 步驟6）。

---

## 3. 新風險（逐項判成立／不成立）

### N1. token 綁 recipient 後，仲有冇方法令 A 嘅 token 寄去 B 信箱 —— **成立（P0，且唔使繞）**

- **(a) 直送路徑（主）**：record 根本無綁 recipient（§3.2 auth 步驟5）。A 換到 token 後，body 填 `recipient=<B 嘅 UUID>`（B 同 org、已登記），`/notify` 步驟5 只比 orgId 相同即放行 → 信落入 B 信箱。無需任何 KV 污染、無需繞 regex。可驗：A token ＋ B UUID → 現行邏輯回 200 寄信，而非 403。
- **(b) orgId 映射被改**：`userid:<uuid>.orgId` 係人手寫 KV 嘅單一欄位（§3.3），無簽章、無第二來源核對；誤寫或被改一個字，A token 可跨 org 投遞（步驟5 只信呢個欄位）。（中低）
- **(c) UUID 大小寫**：CLI 有小寫化（§3.1），Worker 步驟5 只寫「必須 UUID」無寫正規化步驟；現實中大小寫異寫只會導致 404 miss，唔會放大成越權，但 Worker 正規化缺失要補寫明。（低）
- **(d) KV 最終一致性窗口**：`userid:` 新寫/改寫（orgId、email）跨 PoP 最長 60s+ 先可見、負面查詢亦 cache（官方，見 §4-11）；窗口內可能讀到舊 orgId/舊 email 造成短暫錯投。（低概率、短窗口）

### N2. `/notify/auth` 三態回應可否枚舉 Linear key；失敗鎖定/延遲模糊化 —— **成立（P1）**

- 可區分訊號：缺 header → 401 `missing_linear_credential`；key 無效 → 401 `linear_key_revoked`；org 唔中 → 403 `workspace_not_allowed`；有效但未登記 → 403 `not_registered`；成功 → 200（§3.2 auth 步驟1-4、7）。攻擊者可分辨「格式錯／key 無效／外來 org／自己人未開通／有效」五類。
- 失敗計數鎖定：§3.2 無任何計數器（無 key、閾值、窗口、鎖定時長），只 §4.2 威脅表一句；WAF 唯一規則只 per-IP、10 秒窗口（§5，官方已核實），分散 IP／botnet 可繞。
- 回應外觀統一：無統一延遲、無模糊 message 規格，Linear 呼叫成功 vs 失敗嘅 timing 差異未抹平（r01 S11 原議）。
- 結論：allowlist 擋住「換到 token」，但「驗證 key 好唔好」嘅 oracle 本體未壓制。

### N3. 限流原子性（DO vs read-modify-write）、KV 寫入配額 vs mint 流量 —— **原子性成立；按人聚合缺失（P1）**

- DO 單線程 `increment()` 原子，取代 KV RMW 正確（§3.2 步驟7；官方 DO Free SQLite 可用，見 §4-2）✓。
- 但計數主鍵係 `keyId` 唔係 `linearUserId`（步驟7「per keyId」）；配合 byuser 上限3（步驟6），一人最多 3 張活 token × 200/日 ≈ 600/日，重換即換 keyId 即重置——配額保護可被本端行為倍開（r01 S03、r05 C9 原議未跟）。
- KV 寫入：每封寄出 0 寫（§3.3 ✓）；mint 一次寫 `key:`＋`byuser:` 兩筆，日常 10 agent 唔會撞 1,000 writes/日；但 kick-loop 殘留（N 重換風暴）可短期燒 writes，屬可靠性非安全。

### N4. logout 撤銷即時性；撤銷 vs 過期錯誤碼洩露 —— **即時性缺口成立（P1）；錯誤碼洩露屬設計取捨（P2）**

- **(a) 即時性**：`revoked:true` 寫入 KV 後，跨 PoP 最長 60s+ 先可見，且曾 cache 負面查詢嘅位置更慢（官方，§4-11）；期間其他 edge 仍讀舊 record → token 短暫有效。無 DO/edge deny-list 兜底。§7 驗收寫「logout 後伺服器端該 token **立即**失效」與 KV 語義矛盾，屬錯誤承諾。
- **(b) 錯誤碼分離**：`token_revoked`（存在且被撤）vs `invalid_token`（查無/過期）係 §4.1 守衛5 刻意分開，向持有人洩露「呢張曾存在兼被管理員處分」；對已持 token 者情報價值低，但唔好當無情報。

### N5. target 雙重 regex 封死 header injection（Subject 直接放 target）—— **不成立（已封死）**

- issue 形式字符集 `[A-Za-z][A-Za-z0-9]*-\d+`、project UUID 為 hex+dash，兩者字符集本身唔含 CR/LF/空白/冒號；CLI 另拒 `\r\n\t`（§3.1），Worker 同一組 regex 重驗（§3.2 步驟4），結構上無 CRLF 可塞入 Subject/Body（§3.4）。
- 前提：Worker 真用同一 regex 實作，唔好自行放寬；呢點要 contract test 保住（r05 C7 未做，列 P1）。
- 殘餘（非 injection）：target 唔驗存在性/所屬，合法格式嘅任意 `XXX-99999` 照寄，屬授權內轟炸空間，受 N3 限流約束。

### N6. binding 白名單作為平台層唯一防線夠唔夠 —— **夠做 backstop，但 code 層細節缺失（P2）**

- `allowed_destination_addresses` 精確命中係平台硬封鎖，清單外收件回 `E_RECIPIENT_NOT_ALLOWED`；`allowed_sender_addresses` 擋 sender 被改（§3.2 步驟6；官方欄名已核實 §4-9）。KV 誤寫外部地址會被平台擋 ✓。
- 缺口：code 層「再檢一次」無寫明係精確比對定 suffix；無 RFC5322 校驗；§5 無 wrangler.jsonc 完整清單示例。若部署漏列/多列一個地址，平台層即唯一依託，無第二道獨立邏輯。

### N7. 逾時 → OUTCOME_UNKNOWN 會否重複寄送／誤觸發 —— **殘留成立（P2）**

- CLI 禁盲重試 ✓（§3.1 重試表），但無 requestId 去重（§8 Later）；上層 workflow 若人手或自動重發同 target，Worker 無冪等鍵擋 → 重複信；收件方對重複 ID 無冪等說明。OUTCOME_UNKNOWN 只係 CLI 本機語義，Worker 唔知 CLI 會唔會再嚟。首版可接受，但要明文寫「重發必然重複，禁止任何形式重試」。

### N8（補）其他缺失

- **N8a** 無 POST-only / Content-Type 檢查 / CORS 政策（r01 S09）：公開端點可被 GET 探針、瀏覽器跨域濫用，契約空白。（P1）
- **N8b** 無 fetch redirect manual（r05 C8）：endpoint 配置錯誤被 302 改寫時，Bearer token 會跟去新 host。（P1）
- **N8c** KV 讀取例外無 fail-closed 分支（r04 R8）：KV timeout/不可用時若 fallback 放行即 fail-open，文件無規定。（P1）
- **N8d** viewer query 未寫死拒 caller 變數（r01 S08）：實作走樣即成 authenticated GraphQL proxy。（P1）

---

## 4. 平台事實核對（全部經 web_fetch 官方文件，唔憑記憶）

| # | 定案講法（§5） | 核對結果 | 官方來源 |
| --- | --- | --- | --- |
| F1 | KV Free 1,000 writes/日、100k reads/日 | **已核實**：Free 1,000 writes/deletes/list 每日、100,000 reads 每日，00:00 UTC 重置 | https://developers.cloudflare.com/kv/platform/pricing/ |
| F2 | DO Free 100k req/日＋100k rows/日、SQLite backend | **已核實**：Free 只限 SQLite backend；Requests 100,000/日；Rows written 100,000/日 | https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| F3 | Worker 100k req/日 | **已核實**：Free 100,000 requests/day | https://developers.cloudflare.com/workers/platform/pricing/ |
| F4 | verified destination 寄送免費、不計 monthly quota、不計 daily limit；`E_DAILY_LIMIT_EXCEEDED` 基本唔出現 | **已核實**：verified sends 不計 daily sending limit、不計 Paid included quota；但 per-zone rate/burst 對 verified 照樣生效，重 burst 會被 throttle | https://developers.cloudflare.com/email-service/platform/limits/ ；https://developers.cloudflare.com/email-service/platform/pricing/ |
| F5 | 真實會撞 `E_RATE_LIMIT_EXCEEDED`、`E_RECIPIENT_SUPPRESSED`、`E_RECIPIENT_NOT_ALLOWED`；`E_DAILY_LIMIT_EXCEEDED` 基本唔出現 | **已核實**：四碼均存在於 Workers binding error codes 表；另 `E_SENDER_NOT_VERIFIED`（sender 唔喺 `allowed_sender_addresses`）、`E_RECIPIENT_PLAN_RESTRICTED`（Free 寄非 verified）定案未列，補入錯誤分類表 | https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-codes |
| F6 | WAF Free：只有 Path/Verified Bot、只 IP、10 秒窗口、1 條規則 | **已核實**：Free 欄位 Path＋Verified Bot；計數特徵 IP；period 10s；規則數 1 | https://developers.cloudflare.com/waf/rate-limiting-rules/ |
| F7 | `workers_dev:false`＋`preview_urls:false` 封繞過入口 | **已核實**：關 workers.dev 唔會停 Version/Preview/Deployment URL；`preview_urls:false`（wrangler 欄位名仍係 preview_urls）關 Version URL；省略唔改既有設定，必須顯式寫 | https://developers.cloudflare.com/workers/configuration/routing/workers-dev/ ；https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/ ；https://developers.cloudflare.com/workers/wrangler/configuration/ |
| F8 | DMARC 只在完全無 record 時自動加 `p=reject`，已有 record 保留 | **已核實**：官方原文「Cloudflare adds a p=reject DMARC record to the sending domain if none exists. If you already have a DMARC record, Cloudflare keeps it unchanged.」 | https://developers.cloudflare.com/email-service/reference/troubleshooting/ |
| F9 | binding `allowed_destination_addresses`／`allowed_sender_addresses` | **已核實**：欄名正確；清單外收件 `E_RECIPIENT_NOT_ALLOWED`，清單外 sender `E_SENDER_NOT_VERIFIED` | https://developers.cloudflare.com/email-service/configuration/send-bindings/ |
| F10 | 「寄外部地址才需 US$5/月」 | **部分核實（表述要改）**：$5/月係 Workers Paid 月費下限（Paid 含 3,000 封/月，之後 $0.35/千封），唔係 Email Sending 獨立費；Free 只能寄已 verify destination | https://developers.cloudflare.com/email-service/platform/pricing/ |
| F11 | （本審新增）KV 最終一致性 60s+、負面查詢 cache | **已核實**：其他 PoP 最長 60 秒或以上；negative lookups 同樣被 cache | https://developers.cloudflare.com/kv/concepts/how-kv-works/ |
| F12 | Linear `viewer { organization { id urlKey } }` 欄位存在性 | **未核實**（非 Cloudflare 平台文件）；建議上線前用 Linear Apollo Studio introspection 確認，唔好憑文件寫死 | — |

---

## 5. Verdict

**不可以照做落去。**

骨架（pull 模型、KV 只存 hash、郵件只有 ID、DO 原子限流、binding 白名單、revoked 不復活）站得住，但 **P0-1 嘅 token↔收件人綁定根本未落**：現行契約下 A 嘅有效 token 可以向同 org 任何已登記人寄信，呢個係第一輪三條 P0 之中最核心嘅授權缺口，唔係實作細節。其餘 allowlist、撤銷、錯誤碼、平台配置多數已封閉或可 Later。

### Must-fix（P0，上線阻塞）

- **M1 ｜補 token↔收件人綁定（封 P0-1 / N1a / R-1）**
  二揀一：(i) mint 時把 `recipient`（及由 `userid:` 查出嘅 email）寫死入 record，`/notify` body 刪 `recipient`，To 由 record 推出；或 (ii) 保留 body recipient 但 `record.linearUserId !== recipient` 即回 403 `not_registered`，唔准只比 orgId。
  **可驗收測試**：用 A 嘅 token 打 `/notify`，body 填 B（同 org、已登記）嘅 UUID，期望 403（CLI exit 3 `FORBIDDEN`）且信箱零郵件。

- **M2 ｜ `/notify/auth` 失敗鎖定＋回應統一（封 P0-2 ③④ / N2）**
  契約寫明：失敗計數主鍵（按 key 字串 hash 或 IP）、閾值（如連續 5 次）、窗口（如 10 分鐘）、鎖定時長、統一固定延遲、錯誤 message 不外分叉；WAF 只作粗篩。
  **可驗收測試**：連續 6 次提交無效 key，第 6 次起在鎖定窗口內回相同狀態/模糊回應（或 429），且有效 key 與無效 key 嘅回應時間差不可量測區分。

- **M3 ｜修正「logout 立即失效」承諾（封 N4a）**
  要麼加 DO/edge deny-list 令撤銷即時；要麼把 §7「立即失效」改寫為「最長約 60s（KV 傳播）生效」並喺 CLI logout 提示写明窗口。
  **可驗收測試**：logout 後 5 秒內由另一地區 PoP 重放同一 token，若用 deny-list 期望 401 `token_revoked`；若接受 KV 窗口，文件與 CLI 訊息如實寫出「最長約 60s」，不得寫「立即」。

### Should-fix（P1，首版應補，唔阻塞但要入契約）

- **S1 ｜限流改按 `linearUserId` 聚合**（封 N3 / R-4）：DO 計數鍵由 keyId 改人，或 byuser 全部活 token 共享同一計數。驗收：同一人開 3 張 token 分別寄，第 201 封即 429，唔可以 3×200。
- **S2 ｜處理 409 `replay` 死碼（封 R-2）**：首版刪走 409/exit 8 replay 分支，或落地 `requestId`；唔好留契約上觸發唔到嘅碼。
- **S3 ｜補 Worker 錯誤分類與例外分支**：`E_RATE_LIMIT_EXCEEDED→429`、`E_RECIPIENT_SUPPRESSED/NOT_ALLOWED/PLAN_RESTRICTED→502 DELIVERY_FAILED`；KV 任何例外一律 fail-closed（401/503），禁 fallback 放行（封 N8c）。
- **S4 ｜收緊端點契約**：只收 POST、驗 `application/json`、唔設 CORS 反射；CLI fetch `redirect:"manual"`，3xx 中止唔送 Bearer（封 N8a/N8b）。
- **S5 ｜硬碼 viewer query、拒 caller query/variables/operationName；補 exchange 後二次 `--expect-user` assert**（封 N8d / R-5）。
- **S6 ｜`token_propagating` 503 觸發條件寫明；code 層收件 email 精確比對＋RFC 校驗；宣告 catch-all 處理**（封 P1-6 / S06）。
- **S7 ｜target regex 抽共用 schema 做 contract test，保 CLI/Worker 唔漂移**（封 N5 前提）。

### 可 Later（唔擋首版）

- D1 audit log（Phase 2，但首版要自知無取證能力）；requestId 去重；TTL 縮短；外部寄件；Linear OAuth 取代 exchange。

### 備註（非安全，但上線前要用戶確認）

- P0-3 收信端：定案以 U10 前提帶過，無任何「信被讀到」嘅機制或驗收（§0/§8）；呢條係通道存廢問題，安全審核唔代為答覆，但唔好當已解決。
- P1-9 同機隔離依賴 U6「10 部不同機」前提，r2-understanding A6 已指出原話只講「唔共用一部」，若實際同機，0600 模型失效。

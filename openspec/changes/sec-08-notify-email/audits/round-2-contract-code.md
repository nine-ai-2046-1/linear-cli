# R2 契約一致性審核：final-spec §3.1 / §3.4 / §7 vs `feat/notify-email` HEAD `c5c25f8`

> 範圍：只對「定案文件寫嘅契約」同「已寫好嘅 CLI 代碼」逐項核對。Worker 未寫，§3.2／§3.3／§3.4 屬 Worker 職責，CLI 側只核對請求形狀。
> 查證環境：VM，repo `/home/user/.local/opt/linear-cli`，分支 `feat/notify-email`，HEAD `c5c25f8`；`npx tsc --noEmit` 乾淨（exit 0）；`npx vitest run tests/sec-08-notify/notify-cli.test.ts` 16/16 通過。無改動任何檔案。
> 分類：【一致】／【代碼缺】／【代碼多餘或偏離】／【文件寫錯】。

---

## 1. 契約對照表

### 1.1 子命令、參數、全域旗標（spec §3.1，文件 L65–L72）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-01 | `linear notify email <target> <linearUserId>`，位置參數次序 target 先、recipient 後 | 【一致】 | commands.ts:270–271 定義兩個 positional；action 簽名 `(rawTarget, rawRecipient, opts)` commands.ts:274 |
| C-02 | email flags：`[--endpoint <url>] [--timeout <ms>]` | 【一致】 | commands.ts:272–273 |
| C-03 | `notify login [--endpoint <url>] [--force]` | 【一致】 | commands.ts:313–314；`--force` 丟棄舊 token 重換 commands.ts:326–342 |
| C-04 | `notify status`（無旗標） | 【一致】 | commands.ts:363–366 |
| C-05 | `notify logout [--endpoint <url> \| --all]`，二選一 | 【一致】 | commands.ts:398–399；缺一即 `VALIDATION_ERROR` commands.ts:404–406 |
| C-06 | 全域：`--json`、`--dry-run`、`--cwd`、`--expect-workspace`、`--expect-user` | 【一致】 | app.ts:49–54 |
| C-07 | 全域另有 `--non-interactive`，§3.1 清單無列 | 【代碼多餘或偏離】 | app.ts:50；屬既有全域旗標（非 notify 引入），低風險，僅記錄 |

### 1.2 `target` 驗證（spec §3.1，文件 L74）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-08 | issue identifier `^[A-Za-z][A-Za-z0-9]*-\d+$` → 大寫 | 【一致】 | regex commands.ts:23；大寫化 commands.ts:62–64 |
| C-09 | project UUID → 小寫 | 【一致】 | commands.ts:59–61 |
| C-10 | ≤64 字元 | 【一致】 | commands.ts:25（常數）、53–55 |
| C-11 | 拒 `\r\n\t` | 【一致】 | commands.ts:56–58 |
| C-12 | 其他一律 `VALIDATION_ERROR` | 【一致】 | commands.ts:65–68 |

### 1.3 `linearUserId`（spec §3.1，文件 L76）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-13 | 必須 UUID，大小寫不敏感 → 小寫 | 【一致】 | UUID regex commands.ts:24；小寫化 commands.ts:89 |
| C-14 | 非 UUID → `VALIDATION_ERROR`，訊息指示用 `linear team members <team> --json` | 【一致】 | commands.ts:83–88（訊息含 `linear team members`） |
| C-15 | 不提供 username fallback | 【一致】 | 代碼無任何 username 分支；失敗只看 UUID regex |

### 1.4 token 檔案（spec §3.1，文件 L78）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-16 | 路徑 `${XDG_CONFIG_HOME:-~/.config}/linear-cli/notify.json` | 【一致】 | token-store.ts:48–55 |
| C-17 | `LINEAR_NOTIFY_TOKEN_FILE` 可覆寫 | 【一致】 | token-store.ts:49–52 |
| C-18 | schema `{version:1, tokens:{<endpoint>:{token,linearUserId,linearUserName,orgId?,createdAt,expiresAt?}}}` | 【一致】 | token-store.ts:14–26；寫入 record commands.ts:178–185 |
| C-19 | dir 0700 | 【一致】 | `mkdirSync(..., {mode:0o700})` token-store.ts:84；`chmodSync(dir,0o700)` token-store.ts:86 |
| C-20 | 檔案 0600 | 【一致】 | writeFileSync mode 0o600 token-store.ts:91；chmod token-store.ts:93；測試斷言 test:132 |
| C-21 | tmp + rename 原子寫入 | 【一致】 | tmp 檔名 token-store.ts:90；`renameSync` token-store.ts:97 |

### 1.5 endpoint 解析（spec §3.1，文件 L80）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-22 | 優先次序：`--endpoint` > `LINEAR_NOTIFY_ENDPOINT` > 只存一條自動取用 > 報錯 | 【一致】 | commands.ts:92–108 |
| C-23 | 必須 https；僅 loopback 允許 http | 【一致】 | token-store.ts:35–43（`127.0.0.1`／`localhost` 豁免） |

### 1.6 重試語義（spec §3.1，文件 L82–L91）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-24 | 無 token → 自動 exchange 一次 | 【一致】 | commands.ts:210–213 |
| C-25 | 401 `invalid_token`/`missing_token`：先原地退避 1s/2s/5s（`LINEAR_NOTIFY_BACKOFF_MS` 覆寫）重試同一 token → 仍失敗才 re-exchange 一次 → 重放一次 | 【一致】 | 預設 backoff commands.ts:26；解析 commands.ts:125–135；退避重試 commands.ts:220–228；重換＋重放 commands.ts:231–238 |
| C-26 | 401 `token_revoked`：不重試、不重換，直接 `AUTH_REQUIRED` | 【一致】 | 重換條件排除 token_revoked commands.ts:231；註解 commands.ts:240；映射 client.ts:215–221；測試 test:188–210 斷言無第二次 auth |
| C-27 | 503 `token_propagating`：退避重試，不重換 | 【代碼多餘或偏離】 | commands.ts:241–249 對**所有 503** 都退避重試，不限 `token_propagating` code；屬超集，語義無害但契約未寫 |
| C-28 | 寄送逾時 → `OUTCOME_UNKNOWN`（禁止盲重試） | 【一致】 | `timeoutIsUnknownOutcome` client.ts:53,71–77,159；測試 test:324–364 |
| C-29 | 連不上 → `NETWORK_ERROR` | 【一致】 | client.ts:78–84 |

### 1.7 HTTP → CLI code → exit code 全表（spec §3.1，文件 L95–L108）

| # | 契約點（HTTP / Worker code → CLI code / exit） | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-30 | 401 `linear_key_revoked`/`missing_linear_credential` → `AUTH_REQUIRED` / 2 | 【一致】 | client.ts:203–214；exchange 友好訊息 commands.ts:166–173（注意：此分支只認 `linear_key_revoked`/`invalid_linear_credential`，`missing_linear_credential` 落通用訊息，exit code 仍 2） |
| C-31 | 401 `invalid_token`/`missing_token` 重試後仍敗 → `AUTH_REQUIRED` / 2 | 【一致】 | client.ts:222（通用 401 分支） |
| C-32 | 401 `token_revoked` → `AUTH_REQUIRED` / 2（不重換） | 【一致】 | client.ts:215–221 |
| C-33 | 403 `workspace_not_allowed`/`not_registered` → `FORBIDDEN` / 3 | 【一致】 | client.ts:226–239 |
| C-34 | 404 `user_not_mapped` → `NOT_FOUND` / 4 | 【一致】 | client.ts:241–249；測試 test:212–228 |
| C-35 | 400 `bad_target`/`bad_recipient`/`unsupported_channel` → `VALIDATION_ERROR` / 5 | 【一致】 | client.ts:264–267（不細分 code，全 400 統一映射，可接受） |
| C-36 | 409 `replay` → `OUTCOME_UNKNOWN` / 8 | 【一致】（無測試） | client.ts:251–257；**測試檔無對應 case** |
| C-37 | 429 `rate_limited` → `RATE_LIMITED` / 7，**附 retryAfterMs** | 【代碼缺】 | 收取 retryAfterMs client.ts:258–263、errors.ts:67；但 `OutputWriter.error` JSON envelope（output.ts:194–201）只輸出 code/exitCode/message/details，**唔輸出 `retryAfterMs`**，human 版亦無；agent 用 `--json` 讀唔到等待秒數 |
| C-38 | 502 `email_failed`/`recipient_not_verified`/`recipient_suppressed` → `DELIVERY_FAILED` / 11 | 【一致】 | client.ts:269–287；測試只覆 `recipient_not_verified`（test:245–262） |
| C-39 | 5xx 其他 → `INTERNAL_ERROR` / 1 | 【一致】 | client.ts:288–297（503 耗盡退避後亦落此） |
| C-40 | 逾時（已送出）→ `OUTCOME_UNKNOWN` / 8 | 【一致】 | client.ts:71–77 |
| C-41 | 連不上 → `NETWORK_ERROR` / 10 | 【一致】 | client.ts:78–84（**無 notify 測試**） |
| C-42 | `DELIVERY_FAILED=11` 新增值；`AMBIGUOUS_RESOURCE=6` 保持不動 | 【一致】 | errors.ts:10（6 保留）、errors.ts:15（11）；CODE_TO_EXIT errors.ts:33–45 |

### 1.8 `--dry-run` / `--json`（spec §3.1 全域；文件 L72）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-43 | `--dry-run` 唔發送、零網絡請求 | 【一致】 | email commands.ts:283–286；測試 test:366–376（calls=0） |
| C-44 | login/logout 同樣支援 dry-run | 【一致】 | login commands.ts:320–323；logout commands.ts:407–410 |
| C-45 | `--dry-run --json` 出 deterministic JSON | 【一致】 | output.ts:164–188（jsonMode 出 `{ok:true,dryRun:true,operation,data}`） |
| C-46 | dry-run 前仍做 target/recipient/endpoint 驗證 | 【代碼多餘或偏離】（可接受） | commands.ts:276–283 先 normalize/resolve 再進 dry-run 分支；契約未寫，行為合理，僅記錄 |

### 1.9 install.sh（spec §6.1，文件 L217–L226）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-47 | 解析 ref → 40 字元 immutable commit | 【一致】 | install.sh:82–106 |
| C-48 | 下載 archive → 路徑安全檢查（擋 `..`／絕對路徑） | 【一致】 | install.sh:138、145 |
| C-49 | staging build → `npm prune --omit=dev` | 【一致】 | build install.sh:156；prune install.sh:159 |
| C-50 | 安裝目錄 `${XDG_DATA_HOME:-~/.local/share}/linear-cli/<sha12>/` | 【一致】 | install.sh:18、161（`${REF:0:12}`） |
| C-51 | `~/.local/bin/linear` 為 symlink | 【一致】 | install.sh:169（`ln -sfn`） |
| C-52 | Node 20.19+、npm、curl、tar；無 sudo、不寫 `$HOME` 以外 | 【一致】 | install.sh:41–51 |
| C-53 | clone 內跑 `bash ./install.sh` = build 工作區（開發路徑） | 【一致】 | install.sh:121–125（IS_LOCAL_GIT 分支） |
| C-54 | 「成功後才切換 symlink」 | 【代碼多餘或偏離】 | install.sh:169 先 `ln -sfn` 換鏈，install.sh:173 先至跑 `--version` 驗證；順序與 §6.1 相反 |
| C-55 | 失敗升級唔應留半套、應可回退 | 【代碼多餘或偏離】 | 舊版於 install.sh:162–165 移入 `$stage/previous`，而 trap 於 EXIT 清走整個 stage（install.sh:109）；若 173 驗證失敗，舊版隨之被刪，新鏈又已指向未驗證產物 |

### 1.10 §3.2 logout 語義（文件 L137）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-56 | 「CLI 先打 `/notify/logout`，成功才刪本地；打不到就明確警告」 | 【文件寫錯／待裁】（代碼實為另一行為） | 代碼無論撤銷成功與否都執行 `removeNotifyToken`（commands.ts:440 無條件），失敗只加 warning（commands.ts:445–448）；測試 test:398–416 已固化「失敗仍清本地＋警告」嘅寬鬆行為。§3.2「成功才刪本地」與 code/test 矛盾，需二選一 |

### 1.11 §3.4 郵件格式（文件 L153–L158）

| # | 契約點 | 判斷 | 證據 |
| --- | --- | --- | --- |
| C-57 | Subject/Body 只有 ID，無其他文字、無簽名、無連結 | 【N/A — Worker 職責】 | CLI 唔組郵件；送出 body 只含 `channel/target/recipient`（client.ts:155），無 CLI 代碼可對。此條屬 Worker＋真寄驗收 |

---

## 2. §7 驗收標準逐條核對（文件 L254–L264）

| §7 條目 | 可測？ | 現成測試？ | 對應 test 名（tests/sec-08-notify/notify-cli.test.ts）／缺 |
| --- | --- | --- | --- |
| `notify email NIN-1 <非 UUID>` → exit 5，零網絡請求 | 可測（本地驗證） | 有 | 「rejects a username or email as recipient and points to the member lookup」（test:295，calls=0）；target 畸形由「rejects malformed targets before any network call」（test:283）覆蓋 |
| `notify email NIN-1 <未登記 UUID>` → exit 4（`user_not_mapped`） | 可測 | 有 | 「surfaces unmapped recipients as NOT_FOUND without retrying the exchange」（test:212） |
| 撤銷 token 後再寄 → exit 2（`token_revoked`），不會自動重換 | 可測 | 有 | 「never resurrects a revoked token: token_revoked fails without re-exchange」（test:188），斷言無第二次 `/notify/auth` |
| Linear key 被 revoke → exit 2，訊息講「key 已失效，請 `linear auth login`」 | 可測（mock `/notify/auth` 401） | **缺** | code 有此分支（commands.ts:166–173），但測試檔無 401 `linear_key_revoked` on auth 的 case |
| 收件地址未 verify → exit 11（`DELIVERY_FAILED`） | 可測 | 有 | 「distinguishes delivery failures from internal errors」（test:245，`recipient_not_verified`） |
| 寄送逾時 → exit 8（`OUTCOME_UNKNOWN`），訊息提示「可能已寄出」 | 可測 | 部分 | 「reports a timed-out send as OUTCOME_UNKNOWN instead of inviting a retry」（test:324）；只斷 code，**未斷言訊息文字**（code 訊息 client.ts:74 已含「may already have been delivered」） |
| 收到信的 Subject / Body 只有 ID，無其他文字 | 非 CLI 可測（Worker＋真寄） | 缺 | 無單元測試；待 Worker 完成後人工／真寄核對 |
| 原始 header：`spf=pass`、`dkim=pass`、`dmarc=pass` | 非 CLI 可測（infra＋真寄） | 缺 | 無測試；屬 §5 配置＋E1 實驗 |
| `notify logout` 後伺服器端該 token 立即失效 | 半可測 | 部分 | 「revokes server-side before dropping the local token on logout」（test:378）只 mock 回應；無真 Worker 整合驗證伺服器端失效 |
| `curl notify.gee2046.com` 的 workers.dev／preview URL 全部 404 | 非 CLI 可測（部署配置） | 缺 | 無測試；屬 §5 Worker route 配置核對 |
| `linear --version` 經 install.sh 安裝後可執行 | 腳本自檢 | 腳本內保證 | install.sh:173 安裝後立即跑 `--version`，失敗即 exit 7；無單元測試 |

**附錄：錯誤表有映射但無測試嘅 code 路徑**
- 409 `replay` → OUTCOME_UNKNOWN（client.ts:251–257）：缺。
- 503 退避重試循環（commands.ts:241–249）：缺。
- `NETWORK_ERROR` 連不上（client.ts:78–84）：缺。
- 403 `not_registered`（client.ts:232–236）：缺（只測 `workspace_not_allowed`，test:230）。
- 502 `recipient_suppressed`／generic `email_failed`（client.ts:277–286）：缺。
- 429 `retryAfterMs` 輸出（見 C-37）：缺且未輸出。
- `LINEAR_NOTIFY_ENDPOINT` env 兜底、`LINEAR_NOTIFY_TOKEN_FILE` 覆寫、dir 0700 權限斷言：缺測試。

---

## 3. 差異影響評估（agent 用起上嚟會唔會出事）

- **P0 — C-37（429 唔出 retryAfterMs）**：agent 用 `--json` 解析 429 時讀唔到 `retryAfterMs`，唔知等幾耐，隨時即刻重試撞穿 DO 限流（每分鐘 20）。契約明文寫「附 retryAfterMs」，屬功能缺漏，唔係文風問題。
- **P1 — C-56（logout 失敗仍清本地）**：§3.2 寫「成功才刪本地」，code 係失敗都刪。警告訊息（commands.ts:447）話「The token stays valid until it expires」，但本地 record 已無，agent 无法再對呢個 endpoint 重試撤銷，只可靠下次 email 自動重換；同契約語義矛盾，排查撤銷狀態時會誤導。
- **P1 — C-54/C-55（install.sh 先換鏈後驗證、舊版隨 stage 清走）**：升級流程若喺最後 `--version` 自檢失敗，symlink 已指向未驗證產物，舊版又被 trap 刪走，agent 機器上嘅 `linear` 直接壞且無舊版可回退，違反 §6.1「成功後才切換」同 README「failed upgrade never leaves a half-written CLI behind」。
- **P1 — 缺測試路徑（409 / 503 / NETWORK_ERROR / key-revoked）**：呢幾條係 §3.1 錯誤表列明嘅正式語義，無測試兜底，日後重構 `deliver()` 好容易 regression 而唔發覺；尤其 409 replay 同逾時同屬「唔好盲重試」嘅安全語義。
- **P2 — C-27（所有 503 都退避重試）**：超集行為，本身無害，但契約只授權 `token_propagating`；若 Worker 日後對其他 503 語義不同（例如永久故障），CLI 會照退避三輪先放棄，延誤失敗回報。
- **P3 — C-07 / C-46 / 401 alias（client.ts:206 `invalid_linear_credential`）**：既有旗標、驗證次序、額外 code alias，全部低風險，僅需文件收齊。
- **無影響**：exit code 全表（1/2/3/4/5/7/8/10/11）同 `DELIVERY_FAILED=11`、`AMBIGUOUS_RESOURCE=6` 對齊無誤；token 檔 0600／dir 0700／tmp+rename、endpoint 優先次序、token_revoked 不重換、逾時 OUTCOME_UNKNOWN 呢幾條安全關鍵點全部一致。

---

## 4. 建議清單

### 先修代碼

| # | 指示（一句可執行） |
| --- | --- |
| F-1 | 喺 `OutputWriter.error` 嘅 JSON／human 輸出補上 `err.retryAfterMs`（output.ts:194–201），令 429 `--json` 含 `retryAfterMs`，對應 C-37。 |
| F-2 | install.sh 改為：先喺 staging 完成 `--version` 自檢成功，先至 `ln -sfn` 換鏈，且失敗時將 `$stage/previous` 回復原位而唔好隨 trap 清走（install.sh:162–173），對應 C-54/C-55。 |
| F-3 | 補測試：409 `replay`→OUTCOME_UNKNOWN、503 退避重試、`NETWORK_ERROR` 連不上、`/notify/auth` 401 `linear_key_revoked`→exit 2 友好訊息、403 `not_registered`、502 `recipient_suppressed`。 |
| F-4 | 補 `LINEAR_NOTIFY_ENDPOINT` env 兜底、`LINEAR_NOTIFY_TOKEN_FILE` 覆寫、dir 0700 權限嘅測試斷言。 |
| F-5（待裁） | 若決定跟 §3.2，logout 撤銷失敗時保留本地 token、唔刪除（commands.ts:440 改為只在 `revoked===true` 時 `removeNotifyToken`）；否則見 D-1。 |

### 先修文件

| # | 指示（一句可執行） |
| --- | --- |
| D-1 | §3.2 logout 句改寫為「撤銷失敗仍清除本地記錄並附警告（token 於伺服器端仍有效至過期，可重跑 logout）」，令文件對齊 code＋test:398，對應 C-56。 |
| D-2 | §6.1 補寫 install.sh 真實次序（或等 F-2 改 code 後保留原句）；並註明失敗回退行為，對應 C-54/C-55。 |
| D-3 | §3.1 錯誤表 401 行補 `invalid_linear_credential` alias（client.ts:206），或叫 code 移除該 alias。 |
| D-4 | §3.1 503 行寫明「所有 503 均先退避重試，耗盡歸 INTERNAL_ERROR」，或收窄 code 至只認 `token_propagating`，對應 C-27。 |
| D-5 | §3.1 全域旗標清單補 `--non-interactive`（既有旗標，app.ts:50），或註明為前置全域。 |
| D-6 | §7 第 7/8/10 條標註「非 CLI 單元測試覆蓋，待 Worker／部署後人工核對」，避免審核誤判為缺測。 |

---

## 5. 查證紀錄

- `git branch --show-current` = `feat/notify-email`；HEAD = `c5c25f8`（install.sh + README 一行安裝），前一版 `2b60fe6`（v0.2 CLI）、`95a3990`（v0.1）。
- `npx tsc --noEmit`：exit 0，無型別錯誤。
- `npx vitest run tests/sec-08-notify/notify-cli.test.ts`：16 passed。
- 未修改任何檔案，無 git commit／push。

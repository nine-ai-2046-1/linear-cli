# sec-08 notify（email channel）

`linear notify` 用 Cloudflare Worker + Email Sending，把一個 Linear issue／project ID 寄到指定 Linear user 的信箱，郵件內容只有 ID。

## 這個資料夾有什麼

| 檔案 | 內容 |
| --- | --- |
| `design.md` | **定案 v1.1a**：決策登記冊（U1–U18，每條可追溯到用戶原話；U16–U18 為 2026-12-12 用戶當面確認的三條前提）、元件契約、安全守衛、Cloudflare 配置、驗收標準、前提確認（已結 3 項） |
| `understanding-alignment.md` | 「用戶原話 → 我的理解 → 落地機制」對照表；給第三方審核「兩者有無講同一件事」用 |
| `audits/round-1-summary.md` | 第一輪 10 人獨立審核匯總與裁決（3 條 P0、7 條事實更正、9 條 P1） |
| `audits/round-2-understanding.md` | 第二輪①：外部視角判斷「原話 vs 理解」是否同一件事（結論：0 條「兩件事」、7 條「偏了一點」） |
| `audits/round-2-security.md` | 第二輪②：安全 delta 覆核，逐條核第一輪 P0／P1 是否機制上封閉＋平台事實核實（附官方 URL） |
| `audits/round-2-contract-code.md` | 第二輪③：定案契約 vs 已實作 CLI 逐項對比（file:line），列 F-1…F-5 待修 |
| `../../worker/` | Worker 實作（三端點 + KV/DO/Email）＋44 條單元測試；`wrangler.jsonc` 全佔位符，**未部署** |

## 實作狀態

- CLI：`feat/notify-email`（`95a3990` → `2b60fe6` → `c5c25f8` → `6084237`），F-1／F-2／F-3／F-5 已修（見 `design.md` §6.4、§10.6）；餘 F-4（P2）。
- Worker：已寫（`worker/`），`npm run test:worker` 44 條全綠；**未部署**。
- Cloudflare 側：未配置（`wrangler.jsonc` 內全部 `<PLACEHOLDER_*>`）。
- CLI 測試：`npm test` 54 條全綠；`npm run typecheck` 乾淨。

## 讀的順序

要知「為什麼這樣設計」→ `design.md` §1 決策登記冊。
要知「有無聽錯用戶」→ `understanding-alignment.md` + `audits/round-2-understanding.md`。
要知「有無安全漏洞」→ `audits/round-2-security.md` §5（must-fix 三條、should-fix 七條）。
要知「文件同代碼有無走樣」→ `audits/round-2-contract-code.md` §4。

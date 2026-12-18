[English](README.md)

# 賽事系統（Tournament System）

賽事系統是一款網頁賽事管理應用，提供比賽後台、主控板與公開頁三種介面，支援瑞士制（瑞士輪）、循環賽與淘汰賽三種賽制。開源版預設停用推播。

## 功能

公開版提供網頁介面：

- **比賽後台**（需主辦登入）：建立賽事、管理比賽日與場地、匯入或編輯隊伍、設定組別與階段、抽籤與排程、確認晉級、發布賽程、落地頁及競賽規程。
- **主控板**（需主辦登入）：依場地查看場次、叫場、開始比賽、記錄及更正比分、處理棄權和退賽、查看操作紀錄。
- **公開頁**（可直接瀏覽）：提供賽事介紹、競賽規程、公告、賽程、比分、排名與晉級、賽事代碼及分享 QR code。隊伍追蹤存在目前的瀏覽器。

支援賽制：

- **瑞士制**：依已完成輪次配對，支援輪空與下一輪安排。
- **循環賽**：在分組內安排隊伍互相對戰，支援組內排名比序及晉級。
- **淘汰賽**：提供單敗與分組雙敗，支援冠軍路徑、名次路徑與依設定推導最終名次。

帳號與角色範圍：每場賽事只有一個主辦擁有者帳號，沒有網站自助註冊入口，也不設獨立協辦／記分員角色。

## 截圖

> 以下截圖只使用虛構示範資料。

![比賽後台介面截圖（示範資料）](screenshots/admin.png)

![主控板介面截圖（示範資料）](screenshots/control-board.png)

![公開頁介面截圖（示範資料）](screenshots/public.png)

## 本機架設

本機 Supabase 只供開發試用，預設金鑰與密碼公開已知，本機金鑰不得用於雲端。請使用拋棄式開發專案，並將所有 Supabase 對外埠限制綁定在 `127.0.0.1`。

1. **環境需求與安裝**：準備 Node.js 24、npm、Docker（macOS 使用 Colima）。下列指令用 `npx supabase@2.111.0` 執行固定版本的 CLI，無須另行安裝。在專案根目錄執行：
   ```sh
   npm ci
   cp .env.example .env.local
   ```
   Supabase 使用開源版已附的 `supabase/config.toml`。

2. **埠號設定**：沿用 `supabase/config.toml` 的預設埠，API 為 `54321`，PostgreSQL 為 `54322`。依下一步設定 Docker 網路，讓所有 Supabase 對外埠只綁定 `127.0.0.1`。

3. **啟動本機 Supabase 並驗證 `127.0.0.1` 綁定**：Colima 先建立與 `project_id` 對應的網路並檢查選項；啟動前若已有同名網路而選項不符，先暫停。啟動後逐一核對 Docker 埠與主機實際監聽位址；若有對外埠顯示萬用位址（例如 `0.0.0.0` 或 `::`），立即停用該堆疊。Docker Desktop 若無法依相同步驟限制綁定，先設定防火牆阻擋對外連入。
   ```sh
   docker network create --driver bridge \
     --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
     supabase_network_tournament-management
   docker network inspect supabase_network_tournament-management \
     --format '{{index .Options "com.docker.network.bridge.host_binding_ipv4"}}'
   # 上一步應輸出 127.0.0.1
   npx supabase@2.111.0 start
   docker ps --filter network=supabase_network_tournament-management --format '{{.Names}} {{.Ports}}'
   lsof -nP -iTCP -sTCP:LISTEN | grep -E ':5432[1-9][[:space:]]'
   ```
   核對 `docker ps` 列出的每個對外埠。54321–54329 範圍內的埠應在 `lsof` 的 `NAME` 欄顯示 `127.0.0.1`，不可是 `*`、`0.0.0.0` 或 `[::]`。Colima 上的監聽程序顯示為 `ssh` 或 Lima 程序是正常的。若沒有輸出，請先確認堆疊已啟動及埠號正確。

   參考文件：[Docker bridge 綁定設定](https://docs.docker.com/engine/network/drivers/bridge/#default-host-binding-address) · [Supabase CLI 本機架設](https://supabase.com/docs/guides/local-development/cli/getting-started)

4. **設定 `.env.local`**：本機堆疊依 `supabase/migrations/` 初始化。從 CLI 啟動輸出取得本機 API origin 和公開 anon key，填入 `.env.local` 的 `NEXT_PUBLIC_SUPABASE_URL` 與 `NEXT_PUBLIC_SUPABASE_ANON_KEY`，並設定：
   ```sh
   NEXT_PUBLIC_SITE_ORIGIN=http://127.0.0.1:3000
   ```
   本機金鑰不得用於雲端。

5. **建立主辦帳號並啟動開發伺服器**：依下方「[建立主辦帳號](#建立主辦帳號)」操作，接著執行：
   ```sh
   NODE_OPTIONS=--max-old-space-size=2048 npm run dev -- --hostname 127.0.0.1
   ```
   開啟 `http://127.0.0.1:3000` 並登入。使用完畢可執行：
   ```sh
   npx supabase@2.111.0 stop
   ```

## 第一場賽事

1. 快速建立精靈只提供「預賽分組循環＋決賽單敗」與「預賽分組雙敗＋決賽單敗」兩種範本。
   要辦瑞士輪、單一循環或單敗淘汰，請選「賽制之後再選」，完成建立。
2. 匯入隊伍時，「貼上名單」的第一欄是「單位」，第二欄是隊名。只有隊名時，每行開頭加一個逗號，例如 `,紅隊`。
3. 到「賽制」選「瑞士制」、「單一循環」或「單敗淘汰」。
4. 完成抽籤後，產生賽程並發布。
5. 在「主控板」按「叫場」，開始比賽後記分。
   場地少、場次緊接時，若出現「休息提醒」，請先確認隊伍已準備好，再勾選「我已確認以上情況，仍要叫場」並按「叫場」。
6. 瑞士制每輪結束後，為下一輪抽籤並排程。全部比賽結束後，確認名次，到公開頁查看結果。

## 雲端架設

1. **建立 Supabase 專案並關閉註冊**：在 Supabase 後台的 Authentication 一般設定關閉 **Allow new users to sign up** 和 **Allow anonymous sign-ins**。Email provider 保持啟用，將雲端最低密碼長度設為至少 `12`。從雲端後台管理 Auth 設定。**不要執行 `supabase config push`**，避免用本機設定覆蓋雲端。參考文件：[Supabase Auth 一般設定](https://supabase.com/docs/guides/auth/general-configuration)

2. **套用資料庫 migration**：以 Supabase CLI 將公開版的 `supabase/migrations/` 套用到自己的新專案。從專案根目錄登入 CLI 後執行 `link`，確認連到正確專案後再執行 `db push`：
   ```sh
   npx supabase@2.111.0 login
   npx supabase@2.111.0 link --project-ref "<自己的專案 ref>"
   npx supabase@2.111.0 db push
   ```
   在 Authentication 設定 Web 應用的 Site URL。

3. **部署到 Vercel**：在 Vercel 從公開儲存庫建立 Next.js 專案，設定 `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY` 和自己的正式站 origin `NEXT_PUBLIC_SITE_ORIGIN`。部署網址使用 HTTPS。更改公開變數後需重新建置。你可以在 `vercel.json` 加上 `regions`，讓 Vercel Functions 在靠近 Supabase 專案的區域執行。

   內附的 cron 每天在 `0 19 * * *`（19:00 UTC）執行，使用 `CRON_SECRET` 呼叫 `/api/internal/intro-asset-cleanup`。這個路由會將已過期且未被引用的賽事介紹圖片排入刪除佇列，並處理佇列中待從 Supabase Storage 刪除的圖片。可以在 `vercel.json` 調整排程。如果沒有使用圖片上傳，可以移除這條 cron。先前上傳、仍待清理的圖片需等到下次有清理程序執行才會處理。

4. **建立主辦帳號**：從自己的電腦執行建帳號腳本（指向自己的雲端專案），並用新帳號驗證網站可登入。

5. **驗證註冊已被拒絕**：使用已安裝 `jq` 的 Bash 或 Zsh，將範例網址和**公開 anon key** 換成自己的專案值，信箱換成專供驗證、未曾使用的測試信箱。出現提示時，輸入符合政策的測試密碼。指令只在 API 回傳 `signup_disabled` 時成功結束。也請到後台確認沒有建立使用者。若錯誤原因是金鑰或輸入格式，請修正後再驗證。

   ```bash
   (
     set -o pipefail
     unset signup_password
     printf 'Test password: ' >&2
     read -rs signup_password || exit 1
     printf '\n' >&2
     signup_result=0
     printf '%s' "$signup_password" \
       | jq -Rs --arg email 'signup-check@example.invalid' '{email:$email,password:.}' \
       | curl --silent --show-error --request POST \
           --header 'apikey: <public-anon-key>' \
           --header 'Content-Type: application/json' \
           --data-binary @- \
           'https://example.com/auth/v1/signup' \
       | jq -e '.error_code == "signup_disabled"' || signup_result=$?
     unset signup_password
     exit "$signup_result"
   )
   ```

   也可以讀取 `GET /auth/v1/settings`。將範例網址和 anon key 換成自己的專案值。只有註冊和匿名登入都已關閉時，指令才會輸出 `true` 並成功結束。

   ```sh
   curl --fail --silent --show-error --request GET \
     --header 'apikey: <public-anon-key>' \
     'https://example.com/auth/v1/settings' \
     | jq -e '.disable_signup == true and .external.anonymous_users == false'
   ```

## 建立主辦帳號

請在互動式終端機執行腳本，以便在提示時輸入密碼。

腳本只讀取 `process.env`，不會自動載入 `.env.organizer` 或 `.env.local`。只在執行腳本的電腦和 shell 環境中提供 legacy `service_role` key，切勿放進網站環境（包括 `.env.local`、Vercel）或任何 `NEXT_PUBLIC_` 變數。執行前核對網址與兩把金鑰屬於同一個預期的本機或雲端專案。

第一種做法是在本機建立限制讀取權限的 `.env.organizer`，填入三個變數：

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://example.com
NEXT_PUBLIC_SUPABASE_ANON_KEY=<public-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<legacy-service-role-key>
```

執行時明確將該檔案交給 Node.js：

```sh
node --env-file=.env.organizer scripts/create-organizer.mjs \
  --email organizer@example.invalid
```

也可以在目前的 Bash 或 Zsh 設定相同的環境變數，並在不回顯的提示中貼上 service role key：

```sh
export NEXT_PUBLIC_SUPABASE_URL='https://example.com'
export NEXT_PUBLIC_SUPABASE_ANON_KEY='<public-anon-key>'
printf 'Legacy service role key: ' >&2
read -rs SUPABASE_SERVICE_ROLE_KEY
printf '\n' >&2
export SUPABASE_SERVICE_ROLE_KEY
node scripts/create-organizer.mjs --email organizer@example.invalid
unset SUPABASE_SERVICE_ROLE_KEY
```

將範例信箱 `organizer@example.invalid` 換成主辦自己的信箱。腳本確認兩項 Auth 設定都已關閉後，終端機才會提示輸入密碼，最低 12 個字元且不回顯；密碼不寫在任何指令或環境檔裡。腳本會先用公開 anon key 讀取 Auth 設定，再用 service role key 呼叫管理 API 建立帳號，並於建立時直接確認 Email。

## 環境變數、選用圖片上傳與示範資料

### 環境變數重點

- 公開前綴是 `NEXT_PUBLIC_`，這些值會編入瀏覽器程式。
- 必要變數：`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`。
- 建議設定：`NEXT_PUBLIC_SITE_ORIGIN`，分享連結和 QR code 才有正確的正式網址。
- 選填的舊站、另行部署的參賽 App、公開聯絡方式、署名和自有標誌設定列在 `.env.example`。
- Next.js 從套件版本和部署環境產生 `NEXT_PUBLIC_APP_VERSION`、`NEXT_PUBLIC_DEPLOY_ENV`。
- 樣式檢查頁由開發環境的 `ENABLE_STYLE_CHECK` 控制。
- 開源版維持 `PUSH_GATEWAY_SECRET` 空白。

### 選用的介面圖片上傳

圖片上傳是選用功能，供主辦編輯落地頁主視覺與「宣傳與活動」區塊。

- 部署 `intro-assets` Edge Function 至已連結的 Supabase 專案。函式自行驗權（`supabase/config.toml` 設為 `verify_jwt=false`）。
- 上傳與清理分別需要兩把長且不同的密鑰：`INTRO_ASSET_GATEWAY_SECRET` 和 `INTRO_ASSET_CLEANUP_SECRET`。同一把密鑰分別填在網站的伺服器端環境與 Supabase 函式機密（本機函式可在 `supabase/functions/.env` 放功能密鑰）。
- 定期清理另外使用第三把且獨立的 `CRON_SECRET`，只放網站伺服器端。
- 每把密鑰都可各自執行一次以下指令產生：
  ```sh
  openssl rand -hex 32
  ```
- 雲端部署時，將兩把 `INTRO_ASSET_*` 密鑰填入私有的 `.env.intro-assets`。連結專案後，在專案根目錄執行：
  ```sh
  npx supabase@2.111.0 secrets set --env-file .env.intro-assets
  npx supabase@2.111.0 functions deploy intro-assets --no-verify-jwt
  ```
- Supabase 自動為函式提供其內部的服務金鑰，架設者不要轉填建帳號腳本的金鑰。
- 參考文件：[Supabase 函式環境變數](https://supabase.com/docs/guides/functions/secrets)

### 選用示範資料

產生器 `scripts/demo/seed-test-all.ts` 只產生 SQL，不連資料庫。產生的 SQL 需要對應的本機主辦帳號已存在於資料庫。Node 執行器 `tsx` 可由 npm 取得，與一般應用相依套件分開。在專案根目錄執行以下兩行（第二行只連確認過的拋棄式本機資料庫）：

```sh
npx --yes --package=tsx@4.21.0 -- tsx scripts/demo/seed-test-all.ts \
  --out tmp/demo --owner-email organizer@example.invalid
psql -v ON_ERROR_STOP=1 '<Supabase CLI 顯示的本機資料庫連線字串>' -f tmp/demo/test-all.sql
```

## 授權與安全性

- 本專案採 [MIT 授權](LICENSE)，第三方授權見 `NOTICE`。
- 安全問題請使用儲存庫的 GitHub Private vulnerability reporting 回報，詳見 [SECURITY.md](SECURITY.md)。

## 維護方式

這個公開儲存庫由維護者從私有來源同步；公開儲存庫的 PR 不直接合併，詳見 [CONTRIBUTING.md](CONTRIBUTING.md)。

Designed and built by 5071

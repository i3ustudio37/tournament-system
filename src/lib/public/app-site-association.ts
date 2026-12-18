import { deployment } from '../deployment';
/**
 * #137 通用連結：`/.well-known/apple-app-site-association` 的內容。
 *
 * 用系統相機掃賽事海報 QR（`/p/<代碼>`）時，iPhone／iPad 有裝參賽者 App 就開 App，
 * 沒裝或 Android 照常開網頁。只認一個 App，只交出公開看板 `/p/<代碼>`：
 *
 * - 規程列印頁 `/p/<代碼>/rules`，以及 `/p/<代碼>/` 以下任何更深的路徑都留在網頁
 *   （排除規則寫在前面，Apple 依序比對、第一個符合的生效）；
 * - 主辦方頁（`/t/…`、`/login` 等）不在 `/p/` 之下，本來就不會交給 App。
 *
 * 格式用 iOS 13 起的 `components`，不另附舊的 `paths`：`paths` 只給 iOS 12 以前讀，
 * 而參賽者 App（Expo SDK 57）的最低系統版本遠高於 iOS 13；兩者並存時 iOS 13 起
 * 只讀 `components`，多一份只會多一處要保持一致。
 *
 * 純資料，路由與測試共用。
 */

export const PARTICIPANT_APP_ID = `${deployment.teamId}.${deployment.bundleId}`;

export const APPLE_APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: [PARTICIPANT_APP_ID],
        components: [
          { '/': '/p/*/rules', exclude: true, comment: '規程列印頁留在網頁' },
          { '/': '/p/*/*', exclude: true, comment: '看板以下的其他頁面留在網頁' },
          { '/': '/p/*', comment: '公開看板 /p/<代碼> 開 App' },
        ],
      },
    ],
  },
} as const;

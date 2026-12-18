# 貢獻指南 / Contributing

## 繁體中文

歡迎在公開 GitHub 儲存庫提交 Issue 或 Pull Request（PR）。

### 同步與合併方式

這個公開儲存庫由維護者從私有來源同步。公開儲存庫的 PR 不會直接合併；維護者會將可採用的變更納入私有來源，並於下次同步回公開儲存庫。

### 送出前檢查

送出 PR 前，請在專案根目錄依序執行以下檢查（不需要資料庫或機密）：

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

### 安全問題回報

安全問題請使用儲存庫的 GitHub Private vulnerability reporting 回報，不要在公開 Issue 或 PR 揭露細節，詳見 [SECURITY.md](SECURITY.md)。

### 示範資料規範

公開文件、截圖與 fixture 一律只使用虛構示範資料，請勿包含真實個人資料、單位、賽事名稱、聯絡方式或網域。範例信箱請使用 `organizer@example.invalid`。

---

## English

Issues and Pull Requests (PRs) are welcome on this public GitHub repository.

### Sync and Merge Workflow

This public repository is synced by the maintainer from a private source repository. PRs are not merged directly in this public repository; the maintainer integrates accepted changes into the private source repository and publishes them back on the next sync.

### Pre-submission Checks

Before submitting a PR, run the following checks in order from the repository root (no database or secrets required):

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

### Security Reporting

Report security vulnerabilities through GitHub Private vulnerability reporting rather than public issues or PRs. See [SECURITY.md](SECURITY.md) for details.

### Demo Data Policy

All public documentation, screenshots, and fixtures must use fictional demo data only. Do not include real personal information, organizations, tournament names, contact details, or domains. Use `organizer@example.invalid` for example email addresses.

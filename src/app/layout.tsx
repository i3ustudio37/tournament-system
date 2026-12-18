import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Saira, Saira_Condensed } from "next/font/google";
import "@/ds/styles.css";
import "./globals.css";
import { InlineScript } from "@/components/InlineScript";
import { ThemeRecovery } from "@/components/ThemeRecovery";

const saira = Saira({
  subsets: ["latin"],
  variable: "--font-saira",
  display: "swap",
});
const sairaCondensed = Saira_Condensed({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-saira-condensed",
  display: "swap",
});
const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

/*
 * Runs during HTML parsing so the saved theme applies before first paint.
 * `bocce-theme` is light, dark or system; no record (or anything else) is
 * system, which follows the device and keeps following it while the page is
 * open. `<html data-theme>` always holds the resolved light or dark value.
 * `resolveTheme` in `@/lib/ui/theme` implements the same rule for the
 * components, and `startThemeSync` for pages where this script did not run.
 */
const THEME_INIT_SCRIPT = `(() => {
              window.__bocceThemeReady = true;
              const root = document.documentElement;
              let query = null;
              try { query = window.matchMedia('(prefers-color-scheme: dark)'); } catch {}
              const resolve = () => {
                let saved = null;
                try { saved = localStorage.getItem('bocce-theme'); } catch {}
                if (saved === 'light' || saved === 'dark') return saved;
                return query && query.matches ? 'dark' : 'light';
              };
              let screenTheme;
              root.dataset.theme = resolve();
              if (query) {
                const onSystemChange = () => {
                  if (screenTheme !== undefined) screenTheme = resolve();
                  else root.dataset.theme = resolve();
                };
                if (query.addEventListener) query.addEventListener('change', onSystemChange);
                else if (query.addListener) query.addListener(onSystemChange);
              }
              window.addEventListener('beforeprint', () => {
                screenTheme ??= root.dataset.theme;
                root.dataset.theme = 'light';
              });
              window.addEventListener('afterprint', () => {
                if (screenTheme) root.dataset.theme = screenTheme;
                screenTheme = undefined;
              });
            })();`;

export const metadata: Metadata = {
  title: "賽事資訊",
  applicationName: "賽事資訊",
  description: "隊伍、賽制、場地與時間一次設定，自動產出賽程圖、賽程表與即時積分榜。",
  /* 加到主畫面（#121）：iOS 以全螢幕開啟，主畫面名稱與 App 一致。 */
  appleWebApp: { capable: true, title: "賽事資訊", statusBarStyle: "default" },
  // Next emits only `mobile-web-app-capable`; older iOS still reads the apple- name.
  other: { "apple-mobile-web-app-capable": "yes" },
};

/* <meta name="theme-color"> cannot read CSS variables: the literals are --n-50 and --n-950. */
export const viewport: Viewport = {
  themeColor: [
    // eslint-disable-next-line no-restricted-syntax -- see above
    { media: "(prefers-color-scheme: light)", color: "#F6F6F5" },
    // eslint-disable-next-line no-restricted-syntax -- see above
    { media: "(prefers-color-scheme: dark)", color: "#0E0E0D" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-Hant"
      className={`${saira.variable} ${sairaCondensed.variable} ${jetBrainsMono.variable}`}
      data-theme="light"
      suppressHydrationWarning
    >
      <head>
        <InlineScript id="bocce-theme-init" html={THEME_INIT_SCRIPT} />
      </head>
      <body>
        <ThemeRecovery />
        {children}
      </body>
    </html>
  );
}

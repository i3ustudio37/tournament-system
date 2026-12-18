import { deployment } from '@/lib/deployment';
import { Logo } from "@/ds";
import styles from "./AppIdentity.module.css";

const DEFAULT_PRODUCT_NAME = "賽事資訊";
const PRODUCT_ICON = "/app-icons/tournament-manager.png";

export type AppIdentityProps = {
  /** Use the smaller header treatment while keeping a 44px overall hit area. */
  compact?: boolean;
  /** Product label displayed beside the app icon. */
  productName?: string;
  className?: string;
};

export function AppIdentity({
  compact = false,
  productName = DEFAULT_PRODUCT_NAME,
  className,
}: AppIdentityProps) {
  const identityClassName = [
    styles.identity,
    compact ? styles.compact : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={identityClassName}>
      {/* eslint-disable-next-line @next/next/no-img-element -- local app artwork is already sized and needs no image optimization. */}
      <img
        className={styles.appIcon}
        src={PRODUCT_ICON}
        alt=""
        width={512}
        height={512}
        aria-hidden="true"
      />
      <span className={styles.productName}>{productName}</span>
    </div>
  );
}

export type BrandFooterProps = {
  className?: string;
};

export function BrandFooter({ className }: BrandFooterProps) {
  if (!deployment.credit && !deployment.showLogo) return null;
  const footerClassName = [styles.brandFooter, className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <footer className={footerClassName}>
      {deployment.credit && <span className={styles.studioName}>{deployment.credit}</span>}
      {deployment.showLogo && <>
      <span className={styles.studioLogoLight}>
        <Logo variant="horizontal" tone="ink" style={{ height: "var(--fs-sm)" }} alt="" />
      </span>
      <span className={styles.studioLogoDark}>
        <Logo variant="horizontal" tone="white" style={{ height: "var(--fs-sm)" }} alt="" />
      </span>
      </>}
    </footer>
  );
}

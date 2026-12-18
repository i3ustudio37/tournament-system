export interface DeploymentConfig {
  readonly origin: string;
  readonly legacyOrigin: string;
  readonly appStoreUrl: string;
  readonly appName: string;
  readonly teamId: string;
  readonly bundleId: string;
  readonly contactEmail: string;
  readonly credit: string;
  readonly showLogo: boolean;
  readonly logoAlt: string;
  readonly usePreviewOrigin: boolean;
  readonly missingOriginWarning: boolean;
  readonly styleCheck: boolean;
}

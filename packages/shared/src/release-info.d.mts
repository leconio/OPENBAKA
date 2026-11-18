export const releaseInfo: Readonly<{
  origin: string;
  repository: string;
  version: string;
  stage: string;
  windows: { status: string; storeId: string | null; downloadUrl: string | null };
  mac: { status: string; downloadUrl: string | null };
  privacyRevision: string;
  supportEmail: string;
  publisher: string;
}>;

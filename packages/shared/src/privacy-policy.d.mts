export interface PrivacyProfile {
  supportEmail?: string;
  supportUrl?: string;
  publisherDisplayName?: string;
  privacyRevision?: string;
}
export function privacyPolicy(
  locale: string,
  profile: PrivacyProfile,
): {
  title: string;
  revision?: string;
  sections: string[][];
};
export function privacyHtml(profile: PrivacyProfile): string;
export function privacyText(profile: PrivacyProfile): string;

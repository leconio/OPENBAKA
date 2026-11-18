import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot } from './layout.mjs';

export async function storeProfile({ submission = false } = {}) {
  const profile = JSON.parse(await fs.readFile(path.join(projectRoot, 'config/windows-store.json'), 'utf8'));
  return validateStoreProfile(profile, { submission });
}

export function validateStoreProfile(profile, { submission = false } = {}) {
  if (
    !/^[A-Za-z0-9.-]{3,50}$/.test(profile.identityName) ||
    !/^CN=[A-F0-9-]{36}$/.test(profile.publisher) ||
    !/^[A-Z0-9]{12}$/.test(profile.storeId) ||
    !profile.publisherDisplayName ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.supportEmail) ||
    !profile.disabledChannels?.includes('whatsapp')
  )
    throw Error('The Store identity and public support contact must be configured');
  if (submission && (profile.storeId === '000000000000' || profile.supportEmail.endsWith('@example.com')))
    throw Error('Replace the Store template with your Partner Center identity and support contact');
  if (profile.privacyPolicyUrl != null) {
    const url = new URL(profile.privacyPolicyUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      throw Error('The public privacy policy must have an HTTPS URL');
  }
  if (submission && !['store-text', 'url'].includes(profile.privacyPolicyMode))
    throw Error('Select the Store privacy policy text or HTTPS URL option');
  if (submission && profile.privacyPolicyMode === 'url' && !profile.privacyPolicyUrl)
    throw Error('A published HTTPS privacy policy URL is required for URL mode');
  return profile;
}

const xml = (value) =>
  String(value).replace(
    /[<>&"']/g,
    (s) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[s],
  );

export function storeManifest(profile, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.split('.').some((n) => Number(n) > 65535))
    throw Error('The Store package requires a three-part numeric app version');
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap uap10 rescap">
 <Identity Name="${xml(profile.identityName)}" Publisher="${xml(profile.publisher)}" Version="${version}.0" ProcessorArchitecture="x64" />
 <Properties><DisplayName>OPENBAKA</DisplayName><PublisherDisplayName>${xml(profile.publisherDisplayName)}</PublisherDisplayName><Description>AI assistant for Android phones and local workspace tasks</Description><Logo>StoreAssets\\StoreLogo.png</Logo></Properties>
 <Resources><Resource Language="en-US" /><Resource Language="zh-CN" /></Resources>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26100.0" /></Dependencies>
 <Applications><Application Id="OPENBAKA" Executable="OPENBAKA.exe" uap10:RuntimeBehavior="packagedClassicApp" uap10:TrustLevel="mediumIL">
 <uap:VisualElements DisplayName="OPENBAKA" Description="AI assistant for Android phones and local workspace tasks" Square150x150Logo="StoreAssets\\Square150x150Logo.png" Square44x44Logo="StoreAssets\\Square44x44Logo.png" BackgroundColor="transparent" />
 </Application></Applications>
 <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>
</Package>
`;
}

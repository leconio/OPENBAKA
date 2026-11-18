import { validPackage } from './app-info.mjs';

export function storeListingUri(source, packageName) {
  if (!validPackage(packageName)) throw Error('Resolve the app package before opening a listing.');
  if (source.id === 'play') return 'https://play.google.com/store/apps/details?id=' + packageName;
  if (source.id === 'galaxy') return 'samsungapps://ProductDetail/' + packageName;
  return 'market://details?id=' + packageName;
}

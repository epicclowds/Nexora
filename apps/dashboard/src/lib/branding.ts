import { BRANDING_ASSET_LIMITS, type BrandingAssetKind } from '@mnm/shared-types';

/** Chosen images: a file to upload, or null to remove the stored one. */
export type AssetDraft = Partial<Record<BrandingAssetKind, File | null>>;

const TYPES = ['image/png', 'image/webp', 'image/gif', 'image/jpeg'];
const ICON_TYPES = [...TYPES, 'image/x-icon', 'image/vnd.microsoft.icon'];

/** Quick check before the upload; the backend checks the real content. Returns a translation key. */
export function checkImage(kind: BrandingAssetKind, file: { size: number; type: string }): 'imageTooLarge' | 'imageInvalid' | null {
  if (!(kind === 'favicon' ? ICON_TYPES : TYPES).includes(file.type)) return 'imageInvalid';
  return file.size > BRANDING_ASSET_LIMITS[kind] ? 'imageTooLarge' : null;
}

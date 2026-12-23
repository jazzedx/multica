// Ambient asset declarations so files imported from @multica/views that
// reference bundled images type-check under this package's tsconfig.
interface StaticImageAsset {
  src: string;
  height?: number;
  width?: number;
  blurDataURL?: string;
}

declare module "*.png" {
  const src: string | StaticImageAsset;
  export default src;
}
declare module "*.svg" {
  const src: string | StaticImageAsset;
  export default src;
}
declare module "*.css";

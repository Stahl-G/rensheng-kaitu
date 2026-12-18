declare module "*.css";
declare module "*.module.css" {
  const classes: Record<string, string>;
  export default classes;
}
declare module "maplibre-gl/dist/maplibre-gl-worker.mjs" {
  const source: string;
  export default source;
}
declare module "*.md" {
  const text: string;
  export default text;
}

declare module "*.svg" {
  const url: string;
  export default url;
}

declare module "*.png" {
  const url: string;
  export default url;
}

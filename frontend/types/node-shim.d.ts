// Minimal ambient declarations so `vite.config.ts` type-checks without @types/node.
// The project is built for air-gapped deployment, so no additional npm packages are added.
declare module 'node:path' {
  const path: {
    resolve(...segments: string[]): string;
    join(...segments: string[]): string;
    dirname(p: string): string;
  };
  export default path;
}
declare const __dirname: string;
declare const process: { env: Record<string, string | undefined> };
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
}

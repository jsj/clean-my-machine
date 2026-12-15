declare module '@jsjackson/cli-notify' {
  export function notifyFromManifest(
    manifest: URL,
    request: { title: string; message: string; milestone: 'finished'; override: 'notify' },
  ): import('node:child_process').ChildProcess;
}

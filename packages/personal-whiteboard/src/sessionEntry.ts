// The desktop uses this bundle in both the interactive sidebar and isolated draft views.
if (document.getElementById('native-scene-renderer')) {
  const channel = 'whiteboard-renderer';
  const post = (payload: Record<string, unknown>) =>
    (window as Window & { nsh?: { postMessage(raw: string): void } }).nsh?.postMessage(
      JSON.stringify({ channel, ...payload }),
    );
  let started = false;
  window.addEventListener('message', async event => {
    if (started || typeof event.data !== 'string') return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message?.channel !== channel || message.type !== 'render' || typeof message.id !== 'number') return;
    started = true;
    try {
      const { executeSceneTool } = await import('./sceneTools.js');
      const result = await executeSceneTool(message.request);
      post({ type: 'result', id: message.id, result });
    } catch (error) {
      post({ type: 'error', id: message.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
  post({ type: 'ready' });
} else {
  void import('./SessionBoard');
}

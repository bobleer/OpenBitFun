// Reuse the same embedded SDK and fonts for the editor and the offline Agent renderer.
const request = document.getElementById('offline-scene-request');
if (request) {
  void import('./sceneTools.js').then(({ runOfflineSceneTool }) => runOfflineSceneTool(request));
} else {
  void import('./App');
}

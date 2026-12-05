export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  });

  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab?.windowId) return;
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch {
      /* ignore */
    }
  });
});

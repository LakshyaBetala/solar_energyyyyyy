// On Solara's own page only. "Connect the Chrome helper" there hands this browser's helper the address and a
// fresh key, so nothing is copied by hand. Only this page's own message is taken; the address is always this page's.
window.addEventListener('message', e => {
  // a customer's details were saved in Solara: the open portal pages fill again with what is now on file
  if (e.source === window && e.origin === location.origin && e.data && e.data.solara === 'saved' && /^[A-Z]{2}-\d{3,6}$/.test(e.data.cid || '')) {
    chrome.storage.local.set({ saved: { cid: e.data.cid, at: Date.now() } }).catch(() => {});
    return;
  }
  // "Register on PM Surya Ghar" on a customer: that customer is the one the helper fills for, starting now
  if (e.source === window && e.origin === location.origin && e.data && e.data.solara === 'pick' && /^[A-Z]{2}-\d{3,6}$/.test(e.data.cid || '')) {
    const at = Date.now();
    chrome.storage.local.set({ current: { cid: e.data.cid, at, picked: true }, run: { cid: e.data.cid, at } }).catch(() => {});
    return;
  }
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.solara !== 'connect' || typeof e.data.key !== 'string') return;
  chrome.storage.local.set({ url: location.origin, key: e.data.key }).then(() => window.postMessage({ solara: 'connected' }, location.origin), () => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "ask_in_sidebar",
    title: "Ask in Sidebar (Meta Chat)",
    contexts: ["selection"],
    documentUrlPatterns: ["https://chatgpt.com/*"]
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "ask_in_sidebar") return;
  const text = (info.selectionText || "").trim();
  if (!text || !tab?.id) return;

  chrome.tabs.sendMessage(tab.id, {
    type: "SIDEBAR_ADD_SELECTION",
    payload: { text }
  });
});

// Relay calls to OpenAI from content script via background (keeps key out of page context)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "OPENAI_CHAT") return;

  (async () => {
    const { apiKey, model, messages, maxOutputTokens } = msg.payload;

    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxOutputTokens,
        temperature: 0.2
      })
    });

    if (!r.ok) {
      const errText = await r.text();
      throw new Error(`OpenAI error ${r.status}: ${errText}`);
    }

    const data = await r.json();
    const content = data?.choices?.[0]?.message?.content ?? "";
    sendResponse({ ok: true, content });
  })().catch(err => {
    sendResponse({ ok: false, error: String(err?.message || err) });
  });

  return true; // keep channel open
});

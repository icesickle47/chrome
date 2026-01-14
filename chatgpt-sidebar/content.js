const SIDEBAR_ID = "cgpt-sidebar-root";
const STORAGE_KEY = "cgptSidebarState_v1";
const WIDTH_KEY = "cgptSidebarWidth_v1";

const MIN_W = 280;
const MAX_W = 560;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else node.setAttribute(k, v);
  });
  children.forEach(c => node.appendChild(c));
  return node;
}

function clampLines(text, maxLines = 5) {
  const lines = String(text || "").split("\n");
  return lines.slice(0, maxLines).join("\n");
}

async function loadLocal(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}
async function saveLocal(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

async function loadState() {
  const res = await loadLocal([STORAGE_KEY]);
  return res[STORAGE_KEY] || { messages: [], scope: "" };
}
async function saveState(state) {
  await saveLocal({ [STORAGE_KEY]: state });
}

async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(["openaiApiKey", "openaiModel"], (res) => {
      resolve({
        apiKey: res.openaiApiKey || "",
        model: res.openaiModel || "gpt-4o-mini"
      });
    });
  });
}

async function getWidth() {
  const res = await loadLocal([WIDTH_KEY]);
  const w = Number(res[WIDTH_KEY] || 360);
  return Math.min(MAX_W, Math.max(MIN_W, w));
}

function applyDock(width) {
  // Make room so the page doesn't hide beneath the sidebar
  document.documentElement.style.setProperty("--cgpt-sidebar-width", `${width}px`);
  document.documentElement.style.paddingRight = `${width}px`;

  // In case some layouts use body width constraints
  document.body.style.boxSizing = "border-box";
}

function removeDock() {
  document.documentElement.style.paddingRight = "";
  document.documentElement.style.removeProperty("--cgpt-sidebar-width");
}

function ensureSidebar() {
  if (document.getElementById(SIDEBAR_ID)) return;

  const root = el("div", { id: SIDEBAR_ID });

  const resizeHandle = el("div", { id: "cgpt-resize-handle", title: "Drag to resize" });

  const header = el("div", { id: "cgpt-sidebar-header" }, [
    el("div", { class: "title" }, [
      // icon optional; will resolve if you add icon files in extension
      el("img", { id: "cgpt-sidebar-icon", src: chrome.runtime.getURL("icon.png"), alt: "icon" }),
      el("span", { text: "Meta Sidebar" })
    ]),
    el("div", { class: "btns" }, [
      el("button", { class: "cgpt-btn", id: "cgpt-clear", text: "Clear" }),
      el("button", { class: "cgpt-btn", id: "cgpt-hide", text: "Hide" })
    ])
  ]);

  const messages = el("div", { id: "cgpt-sidebar-messages" });

  const scope = el("div", { id: "cgpt-sidebar-scope" });
  scope.textContent = "Scope: (none yet)";

  const input = el("textarea", {
    id: "cgpt-sidebar-input",
    placeholder: "Ask a meta-question about what you’re reading…"
  });

  const send = el("button", { class: "cgpt-btn", id: "cgpt-sidebar-send", text: "Send" });

  const status = el("div", { id: "cgpt-sidebar-status", text: "" });

  const inputRow = el("div", { id: "cgpt-sidebar-inputRow" }, [input, send]);
  const footer = el("div", { id: "cgpt-sidebar-footer" }, [scope, inputRow, status]);

  root.append(resizeHandle, header, messages, footer);
  document.documentElement.appendChild(root);

  // Events
  document.getElementById("cgpt-hide").addEventListener("click", () => {
    root.remove();
    removeDock();
  });

  document.getElementById("cgpt-clear").addEventListener("click", async () => {
    const state = { messages: [], scope: "" };
    await saveState(state);
    render(state);
  });

  send.addEventListener("click", () => onSend());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  });

  // Resizing
  initResizer(resizeHandle, root);
}

function initResizer(handle, root) {
  let dragging = false;

  const onMove = async (e) => {
    if (!dragging) return;
    // distance from right edge
    const w = Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - e.clientX));
    applyDock(w);
    root.style.width = `${w}px`;
    await saveLocal({ [WIDTH_KEY]: w });
  };

  const onUp = () => {
    dragging = false;
    document.body.style.userSelect = "";
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };

  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function render(state) {
  ensureSidebar();
  const msgWrap = document.getElementById("cgpt-sidebar-messages");
  const scopeEl = document.getElementById("cgpt-sidebar-scope");
  msgWrap.innerHTML = "";

  for (const m of state.messages) {
    const b = el("div", { class: `cgpt-bubble ${m.role}` });
    b.textContent = m.content;
    msgWrap.appendChild(b);
  }

  scopeEl.textContent = state.scope
    ? `Scope (current):\n${clampLines(state.scope, 5)}`
    : "Scope: (none yet)";

  msgWrap.scrollTop = msgWrap.scrollHeight;
}

async function addSelectionToInput(text) {
  ensureSidebar();
  const input = document.getElementById("cgpt-sidebar-input");
  const snippet = text.length > 600 ? text.slice(0, 600) + "…" : text;

  input.value = input.value
    ? `${input.value}\n\nSelected:\n${snippet}`
    : `Selected:\n${snippet}`;

  input.focus();
}

async function setStatus(txt) {
  const s = document.getElementById("cgpt-sidebar-status");
  if (s) s.textContent = txt;
}

function buildSystemPrompt(scopeText) {
  return `You are a sidebar "meta assistant" helping the user ask questions about the main ChatGPT conversation they are reading.

RULES:
- Keep replies short and sharp: 3–5 lines max (roughly 60–120 words).
- Stay strictly within the user's current scope unless they ask a new question.
- Ask at most ONE clarifying question if needed.

CURRENT SCOPE:
${scopeText || "(none yet)"}`;
}

function buildScope(userText) {
  const t = userText.replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length > 240 ? t.slice(0, 240) + "…" : t;
}

async function onSend() {
  const input = document.getElementById("cgpt-sidebar-input");
  const userText = (input.value || "").trim();
  if (!userText) return;

  const settings = await getSettings();
  if (!settings.apiKey) {
    await setStatus("Missing API key. Open extension Options and set it.");
    return;
  }

  const state = await loadState();

  // New question resets scope tightly
  state.scope = buildScope(userText);

  state.messages.push({ role: "user", content: clampLines(userText, 12) });
  await saveState(state);
  render(state);

  input.value = "";
  await setStatus("Thinking…");

  const recent = state.messages.slice(-8).map(m => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: m.content
  }));

  const messages = [
    { role: "system", content: buildSystemPrompt(state.scope) },
    ...recent
  ];

  chrome.runtime.sendMessage({
    type: "OPENAI_CHAT",
    payload: {
      apiKey: settings.apiKey,
      model: settings.model,
      messages,
      maxOutputTokens: 180
    }
  }, async (resp) => {
    if (!resp?.ok) {
      await setStatus(resp?.error || "Error calling OpenAI.");
      return;
    }

    const answer = (resp.content || "").trim();
    state.messages.push({ role: "assistant", content: clampLines(answer, 8) });
    await saveState(state);
    render(state);
    await setStatus("");
  });
}

// Listen for context-menu selection
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "SIDEBAR_ADD_SELECTION") {
    addSelectionToInput(msg.payload.text);
  }
});

// Boot
(async function init() {
  const w = await getWidth();
  applyDock(w);
  ensureSidebar();
  const root = document.getElementById(SIDEBAR_ID);
  if (root) root.style.width = `${w}px`;

  const state = await loadState();
  render(state);
})();
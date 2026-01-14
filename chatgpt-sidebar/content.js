const SIDEBAR_ID = "cgpt-sidebar-root";
const STORAGE_KEY = "cgptSidebarState_v1";

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, v);
  });
  children.forEach(c => node.appendChild(c));
  return node;
}

function clampLines(text, maxLines = 5) {
  const lines = text.split("\n");
  return lines.slice(0, maxLines).join("\n");
}

async function loadState() {
  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      resolve(res[STORAGE_KEY] || { messages: [], scope: "" });
    });
  });
}

async function saveState(state) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: state }, resolve);
  });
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

function ensureSidebar() {
  if (document.getElementById(SIDEBAR_ID)) return;

  const root = el("div", { id: SIDEBAR_ID });

  const header = el("div", { id: "cgpt-sidebar-header" }, [
    el("div", { class: "title", text: "Meta Sidebar" }),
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

  root.append(header, messages, footer);
  document.documentElement.appendChild(root);

  // Events
  document.getElementById("cgpt-hide").addEventListener("click", () => root.remove());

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
- If the user asks for more depth, respond with a tighter explanation but still within 3–5 lines.
- If you need to ask a clarifying question, ask only ONE.

CURRENT SCOPE:
${scopeText || "(none yet)"}`
}

function buildScope(userText) {
  // A simple heuristic: compress into a one-paragraph scope.
  // In v2 we’d call the model to rewrite scope; MVP keeps it local.
  const t = userText.replace(/\s+/g, " ").trim();
  if (!t) return "";
  const capped = t.length > 240 ? t.slice(0, 240) + "…" : t;
  return capped;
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

  // New question resets scope tightly around it (your requirement)
  state.scope = buildScope(userText);

  state.messages.push({ role: "user", content: clampLines(userText, 12) });
  await saveState(state);
  render(state);

  input.value = "";
  await setStatus("Thinking…");

  // Send limited context: last few turns only (keeps it snappy and cheap)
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
      maxOutputTokens: 160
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
  // Only run on chatgpt.com pages
  ensureSidebar();
  const state = await loadState();
  render(state);
})();

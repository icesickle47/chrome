(() => {
  const STORAGE_KEY = "cmc_memory_v1";
  const MAX_MEMORY = 50;

  // ---------- Utilities ----------
  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }
  
  //random line added to test git diff
  function showToast(msg, ms = 1600) {
    let toast = document.getElementById("cmc-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "cmc-toast";
      document.documentElement.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.display = "block";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => (toast.style.display = "none"), ms);
  }

  function normalizeWhitespace(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function getSelectionText() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "";
    return normalizeWhitespace(sel.toString());
  }

  function getSelectionRect() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return rect;
  }

  function isInsideChatGPTComposer(el) {
    if (!el) return false;
    // Try to avoid triggering selection UI from inside the input composer.
    // ChatGPT input is often a <textarea> or contenteditable div.
    const textarea = el.closest("textarea");
    if (textarea) return true;

    const ce = el.closest("[contenteditable='true']");
    if (ce) return true;

    return false;
  }

  function findClosestMessageTextFromNode(node) {
    // Best-effort: find the closest "assistant message" container and return its text.
    // ChatGPT DOM changes often, so we keep selectors flexible.
    if (!node) return "";

    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el) return "";

    // Common patterns: articles, markdown blocks, message containers.
    const candidates = [
      el.closest("article"),
      el.closest("[data-message-author-role]"),
      el.closest(".markdown"),
      el.closest("[class*='message']"),
      el.closest("main")
    ].filter(Boolean);

    const container = candidates[0] || document.querySelector("main") || document.body;
    const text = normalizeWhitespace(container.innerText || "");
    // We only want a reasonable window, not the entire page.
    return text.slice(0, 4000);
  }

  async function loadMemory() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        resolve(Array.isArray(res[STORAGE_KEY]) ? res[STORAGE_KEY] : []);
      });
    });
  }

  async function saveMemory(item) {
    const mem = await loadMemory();
    mem.unshift(item);
    const trimmed = mem.slice(0, MAX_MEMORY);
    return new Promise((resolve) => {
      chrome.storage.local.set({ [STORAGE_KEY]: trimmed }, resolve);
    });
  }

  // ---------- Prompt Builder ----------
  function buildPrompt({ selectedText, question, memory }) {
    // Keep it short, scoped, and consistent.
    // memory is used only to avoid repetition.
    const recent = (memory || [])
      .slice(0, 6)
      .map((m, i) => `(${i + 1}) Selected: "${m.selectedText}" | Q: "${m.question}" | A: "${m.answerHint || "N/A"}"`)
      .join("\n");

    return [
      "You are a strict micro-clarifier.",
      "Task: Answer ONLY the user's question about the selected text.",
      "Rules:",
      "- Max 5 sentences.",
      "- Use simple words. Assume the user is smart but doesn't know jargon.",
      "- Do NOT introduce new concepts unless absolutely necessary (if you must, define in 1 short phrase).",
      "- Do NOT re-explain the entire topic; focus narrowly on the selected text.",
      "- If the question is ambiguous, give the most likely interpretation AND ask ONE short clarification question at the end.",
      "",
      `Selected text: "${selectedText}"`,
      `User question: "${question}"`,
      "",
      recent ? "Recent clarifications (avoid repeating these ideas verbatim):\n" + recent : ""
    ]
      .filter(Boolean)
      .join("\n");
  }

  // ---------- ChatGPT Input Injection ----------
  function findComposer() {
    // ChatGPT commonly uses a textarea.
    const ta = document.querySelector("textarea");
    if (ta) return { type: "textarea", el: ta };

    // Fallback: contenteditable composer
    const ce = document.querySelector("[contenteditable='true']");
    if (ce) return { type: "contenteditable", el: ce };

    return null;
  }

  function setComposerText(composer, text) {
    if (!composer) return false;

    if (composer.type === "textarea") {
      const ta = composer.el;
      ta.focus();
      ta.value = text;

      // Trigger React-ish input events
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    if (composer.type === "contenteditable") {
      const ce = composer.el;
      ce.focus();
      // Replace content
      ce.textContent = text;
      ce.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }

    return false;
  }

  function clickSendButton() {
    // Try a few common patterns for the send button
    const selectors = [
      "button[data-testid='send-button']",
      "button[aria-label*='Send']",
      "button[aria-label*='send']",
      "form button[type='submit']"
    ];

    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && !btn.disabled) {
        btn.click();
        return true;
      }
    }

    // Fallback: press Enter in textarea (often works)
    const ta = document.querySelector("textarea");
    if (ta) {
      const evt = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
        code: "Enter"
      });
      ta.dispatchEvent(evt);
      return true;
    }

    return false;
  }

  // ---------- UI ----------
  function createFAB() {
    let fab = document.getElementById("cmc-fab");
    if (fab) return fab;

    fab = document.createElement("div");
    fab.id = "cmc-fab";

    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Ask a micro-question… (e.g., define this in 2 lines)";

    const askBtn = document.createElement("button");
    askBtn.textContent = "Ask";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "✕";
    closeBtn.className = "cmc-close";
    closeBtn.title = "Close";

    fab.appendChild(input);
    fab.appendChild(askBtn);
    fab.appendChild(closeBtn);

    document.documentElement.appendChild(fab);

    closeBtn.addEventListener("click", () => hideFAB());

    // Press Enter to ask
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        askBtn.click();
      } else if (e.key === "Escape") {
        e.preventDefault();
        hideFAB();
      }
    });

    askBtn.addEventListener("click", async () => {
      const selectedText = state.selectedText;
      const q = normalizeWhitespace(input.value);
      if (!selectedText || selectedText.length < 2) {
        showToast("Select some text first.");
        return;
      }
      if (!q) {
        showToast("Type a short question.");
        return;
      }

      const memory = await loadMemory();
      const prompt = buildPrompt({ selectedText, question: q, memory });

      const composer = findComposer();
      if (!composer) {
        showToast("Couldn't find ChatGPT input box.");
        return;
      }

      setComposerText(composer, prompt);

      // Store memory item (answerHint will be filled later if you want to add parsing)
      await saveMemory({
        ts: Date.now(),
        selectedText,
        question: q,
        answerHint: "" // optional future enhancement
      });

      hideFAB(true);

      // Send
      const sent = clickSendButton();
      if (sent) showToast("Sent micro-question to ChatGPT.");
      else showToast("Prompt inserted. Press Send manually.");
    });

    return fab;
  }

  function showFABAt(rect) {
    const fab = createFAB();
    const input = fab.querySelector("input");

    // Place near selection rectangle
    const padding = 10;
    const top = clamp(rect.bottom + window.scrollY + padding, padding, window.scrollY + window.innerHeight - 80);
    const left = clamp(rect.left + window.scrollX, padding, window.scrollX + window.innerWidth - 540);

    fab.style.top = `${top}px`;
    fab.style.left = `${left}px`;
    fab.style.display = "flex";

    input.value = "";
    input.focus();
  }

  function hideFAB(clearSelection = false) {
    const fab = document.getElementById("cmc-fab");
    if (fab) fab.style.display = "none";
    state.selectedText = "";
    state.parentContext = "";

    if (clearSelection) {
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    }
  }

  // ---------- State ----------
  const state = {
    selectedText: "",
    parentContext: ""
  };

  // ---------- Event Wiring ----------
  function handleMouseUp(e) {
    const target = e.target;
    if (isInsideChatGPTComposer(target)) return;

    const selected = getSelectionText();
    if (!selected || selected.length < 4) {
      // If user clicked elsewhere, hide UI
      hideFAB(false);
      return;
    }

    // Save selection + context
    state.selectedText = selected;
    state.parentContext = findClosestMessageTextFromNode(target);

    const rect = getSelectionRect();
    if (!rect) return;

    showFABAt(rect);
  }

  function handleScrollOrResize() {
    // Hide on scroll/resize to avoid floating wrong place
    const fab = document.getElementById("cmc-fab");
    if (fab && fab.style.display !== "none") {
      hideFAB(false);
    }
  }

  // Close if clicking outside the FAB
  function handleDocumentClick(e) {
    const fab = document.getElementById("cmc-fab");
    if (!fab) return;
    if (fab.style.display === "none") return;
    if (fab.contains(e.target)) return;

    // If clicking elsewhere and no selection, hide
    const selected = getSelectionText();
    if (!selected) hideFAB(false);
  }

  // Boot
  window.addEventListener("mouseup", handleMouseUp);
  window.addEventListener("scroll", handleScrollOrResize, { passive: true });
  window.addEventListener("resize", handleScrollOrResize);
  document.addEventListener("click", handleDocumentClick, true);

  showToast("Micro Clarifier loaded. Select text to ask.");
})();

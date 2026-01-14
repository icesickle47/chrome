const apiKeyEl = document.getElementById("apiKey");
const modelEl = document.getElementById("model");
const statusEl = document.getElementById("status");

chrome.storage.sync.get(["openaiApiKey", "openaiModel"], (res) => {
  if (res.openaiApiKey) apiKeyEl.value = res.openaiApiKey;
  if (res.openaiModel) modelEl.value = res.openaiModel;
});

document.getElementById("save").addEventListener("click", async () => {
  const openaiApiKey = apiKeyEl.value.trim();
  const openaiModel = modelEl.value;

  await chrome.storage.sync.set({ openaiApiKey, openaiModel });
  statusEl.textContent = "Saved.";
  setTimeout(() => statusEl.textContent = "", 1500);
});

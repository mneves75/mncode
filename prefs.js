// Loaded in <head> without defer: it picks the language and theme before the first paint.
// The reader's saved choice wins; without one, both follow the system.
const isEn = document.documentElement.lang.toLowerCase().startsWith("en");

const SECTION_NAMES = [
  ["visao-geral", "overview"],
  ["aurora", "aurora"],
  ["novidades", "whats-new"],
  ["instalacao", "install"],
  ["primeiros-passos", "first-steps"],
  ["provedores", "providers"],
  ["rotacao-de-contas", "account-rotation"],
  ["delegacao", "delegation"],
  ["organizacao", "workspace"],
  ["ferramentas", "everyday-tools"],
  ["controle", "control-plane"],
  ["bots", "bots"],
  ["equipe", "agent-team"],
  ["relembra", "relembra"],
  ["integracoes", "integrations"],
  ["acesso-remoto", "remote-access"],
  ["openconnect", "openconnect"],
  ["inferencia", "inference"],
  ["atualizacoes", "updates"],
  ["notas-de-versao", "release-notes"],
  ["comparativo", "comparison"],
];
// This page's section link, to the same section in the other language.
const SECTION_HASH_MAP = Object.fromEntries(
  SECTION_NAMES.map(([pt, en]) => (isEn ? ["#" + en, "#" + pt] : ["#" + pt, "#" + en])),
);

const systemLight = matchMedia("(prefers-color-scheme: light)");

// A browser can block storage; a choice then lasts until the page is closed.
const unsaved = {};
function readPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return unsaved[key] ?? null;
  }
}
function savePreference(key, value) {
  unsaved[key] = value;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

(() => {
  const params = new URLSearchParams(location.search);
  const asked = /^(pt|en)\b/i.exec(params.get("lang") || "");
  if (asked) savePreference("mncode-docs-lang", /^pt/i.test(asked[0]) ? "pt-BR" : "en-US");
  const system = (navigator.languages || [navigator.language || ""]).find((lang) => /^(pt|en)\b/i.test(lang));
  const wanted = asked ? asked[0] : readPreference("mncode-docs-lang") || system || "en";
  if (/^en/i.test(wanted) !== isEn) {
    // Keeps ?lang, so a browser that blocks storage does not send the reader back.
    location.replace((isEn ? "../" : "./en/") + location.search + (SECTION_HASH_MAP[location.hash] || ""));
    return;
  }
  if (asked) {
    params.delete("lang");
    const rest = params.toString();
    history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  }
})();

function applyTheme() {
  const saved = readPreference("mncode-docs-theme");
  const light = saved ? saved === "light" : systemLight.matches;
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]').content = light ? "#FFFFFF" : "#0D0A09";
}
applyTheme();

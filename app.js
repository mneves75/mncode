const isEn = document.documentElement.lang.toLowerCase().startsWith("en");
const copy = isEn
  ? {
      darkTheme: "Use dark theme",
      lightTheme: "Use light theme",
      terminal: "Terminal",
      copy: "Copy",
      copied: "Copied!",
      selectFallback: "Selection ready to copy",
      foundOne: "1 section found",
      foundMany: (n) => n + " sections found",
    }
  : {
      darkTheme: "Usar tema escuro",
      lightTheme: "Usar tema claro",
      terminal: "Terminal",
      copy: "Copiar",
      copied: "Copiado!",
      selectFallback: "Seleção pronta para copiar",
      foundOne: "1 seção encontrada",
      foundMany: (n) => n + " seções encontradas",
    };

const SECTION_HASH_MAP = isEn
  ? {
      "#overview": "#visao-geral",
      "#whats-new": "#novidades",
      "#install": "#instalacao",
      "#first-steps": "#primeiros-passos",
      "#providers": "#provedores",
      "#account-rotation": "#rotacao-de-contas",
      "#delegation": "#delegacao",
      "#workspace": "#organizacao",
      "#everyday-tools": "#ferramentas",
      "#control-plane": "#controle",
      "#bots": "#bots",
      "#integrations": "#integracoes",
      "#remote-access": "#acesso-remoto",
      "#openconnect": "#openconnect",
      "#inference": "#inferencia",
      "#updates": "#atualizacoes",
      "#release-notes": "#notas-de-versao",
      "#comparison": "#comparativo",
    }
  : {
      "#visao-geral": "#overview",
      "#novidades": "#whats-new",
      "#instalacao": "#install",
      "#primeiros-passos": "#first-steps",
      "#provedores": "#providers",
      "#rotacao-de-contas": "#account-rotation",
      "#delegacao": "#delegation",
      "#organizacao": "#workspace",
      "#ferramentas": "#everyday-tools",
      "#controle": "#control-plane",
      "#bots": "#bots",
      "#integracoes": "#integrations",
      "#acesso-remoto": "#remote-access",
      "#openconnect": "#openconnect",
      "#inferencia": "#inference",
      "#atualizacoes": "#updates",
      "#notas-de-versao": "#release-notes",
      "#comparativo": "#comparison",
    };

const body = document.body;
const theme = document.querySelector("#tema");
const langSwitch = document.querySelector(".lang-switch");
const menu = document.querySelector("#menu");
const sidebar = document.querySelector("#indice");
const shade = document.querySelector(".shade");
const search = document.querySelector("#busca");
const statusLine = document.querySelector("#resultados");
const links = [...sidebar.querySelectorAll("nav a")];
const mobile = matchMedia("(max-width: 900px)");
const sections = links.map((link) => document.querySelector(link.hash));

function setTheme(light) {
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]').content = light ? "#FFFFFF" : "#0D0A09";
  theme.setAttribute("aria-label", light ? copy.darkTheme : copy.lightTheme);
}

try {
  setTheme(localStorage.getItem("mncode-docs-theme") === "light");
} catch {
  setTheme(false);
}
theme.hidden = false;
theme.addEventListener("click", () => {
  setTheme(document.documentElement.dataset.theme !== "light");
  try {
    localStorage.setItem("mncode-docs-theme", document.documentElement.dataset.theme);
  } catch {
    // A browser can block storage while still allowing theme changes.
  }
});

function setDrawer(open) {
  body.classList.toggle("open", open);
  shade.hidden = !open;
  menu.setAttribute("aria-expanded", String(open));
  document.querySelectorAll("header, main, .skip").forEach((element) => { element.inert = open; });
  if (open) sidebar.querySelector("button").focus();
  else if (mobile.matches) menu.focus();
}

menu.hidden = false;
menu.addEventListener("click", () => setDrawer(true));
shade.addEventListener("click", () => setDrawer(false));
sidebar.querySelector(".drawer-title button").addEventListener("click", () => setDrawer(false));
mobile.addEventListener("change", () => {
  if (!shade.hidden) setDrawer(false);
});

function setupTabs(group) {
  const bar = document.createElement("div");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", group.dataset.label);
  const panels = [...group.children];
  const buttons = panels.map((panel, index) => {
    const heading = panel.querySelector("h3");
    const button = document.createElement("button");
    button.textContent = heading.textContent;
    heading.hidden = true;
    panel.id = group.closest("section").id + "-painel-" + index;
    button.id = panel.id + "-aba";
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", panel.id);
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", button.id);
    panel.tabIndex = 0;
    button.addEventListener("click", () => activate(index));
    button.addEventListener("keydown", (event) => {
      const next = {
        ArrowLeft: (index + panels.length - 1) % panels.length,
        ArrowRight: (index + 1) % panels.length,
        Home: 0,
        End: panels.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      activate(next);
      buttons[next].focus();
    });
    bar.append(button);
    return button;
  });

  function activate(selected) {
    panels.forEach((panel, index) => {
      panel.hidden = index !== selected;
      buttons[index].tabIndex = panel.hidden ? -1 : 0;
      buttons[index].setAttribute("aria-selected", String(!panel.hidden));
    });
  }
  group.prepend(bar);
  activate(0);
}

document.querySelectorAll(".tabs").forEach(setupTabs);

for (const pre of document.querySelectorAll("pre")) {
  const toolbar = document.createElement("div");
  toolbar.className = "toolbar";
  toolbar.textContent = pre.dataset.kind || copy.terminal;
  const button = document.createElement("button");
  button.innerHTML = '<svg class="i" aria-hidden="true"><use href="#copy"/></svg><span aria-live="polite">' + copy.copy + "</span>";
  const label = button.querySelector("span");
  let timer;
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(pre.textContent);
      label.textContent = copy.copied;
    } catch {
      window.getSelection().selectAllChildren(pre);
      label.textContent = copy.selectFallback;
    }
    timer = setTimeout(() => { label.textContent = copy.copy; }, 2400);
  });
  toolbar.append(button);
  pre.before(toolbar);
}

let current;
function highlight() {
  const top = document.querySelector("header").offsetHeight + 48;
  let next;
  for (const section of sections) {
    if (section.hidden) continue;
    if (next && section.getBoundingClientRect().top > top) break;
    next = section;
  }
  if (next === current) return;
  sidebar.querySelector("[aria-current]")?.removeAttribute("aria-current");
  current = next;
  links[sections.indexOf(current)]?.setAttribute("aria-current", "location");
}

function normalize(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const indexed = sections.map((section, index) => ({
  text: normalize(links[index].textContent + " " + section.textContent),
  panels: [...section.querySelectorAll(".tabs > article")].map((panel) => normalize(panel.textContent)),
}));
const expanded = new Set();
function filter() {
  const query = normalize(search.value);
  const terms = query.split(" ");
  const matches = (text) => terms.every((term) => text.includes(term));
  let count = 0;
  for (const item of expanded) item.open = false;
  expanded.clear();
  sections.forEach((section, index) => {
    const { text, panels } = indexed[index];
    const visible = matches(text);
    section.hidden = !visible;
    links[index].hidden = !visible;
    if (!visible) return;
    count++;
    if (!query) return;
    const match = panels.findIndex(matches);
    if (match >= 0) section.querySelectorAll('[role="tab"]')[match]?.click();
    for (const item of section.querySelectorAll("details:not([open])")) {
      if (!matches(normalize(item.textContent))) continue;
      expanded.add(item);
      item.open = true;
    }
  });
  sidebar.querySelectorAll("nav > div").forEach((group) => {
    group.hidden = !group.querySelector("a:not([hidden])");
  });
  statusLine.textContent = query ? (count === 1 ? copy.foundOne : copy.foundMany(count)) : "";
  document.querySelectorAll(".empty").forEach((empty) => { empty.hidden = count !== 0; });
  document.querySelector(".block-cta").hidden = count === 0;
  window.scrollTo(0, 0);
  highlight();
}

function resetSearch() {
  search.value = "";
  filter();
}

search.closest(".search").hidden = false;
search.addEventListener("input", filter);
document.querySelectorAll(".empty button").forEach((button) => {
  button.addEventListener("click", () => {
    resetSearch();
    if (!mobile.matches || body.classList.contains("open")) search.focus();
    else menu.focus();
  });
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !shade.hidden) {
    event.preventDefault();
    setDrawer(false);
  }
  if (event.key !== "/" || event.target === search || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  if (mobile.matches) setDrawer(true);
  search.focus();
  search.select();
});
document.addEventListener("click", (event) => {
  const anchor = event.target.closest('a[href^="#"]');
  if (!anchor) return;
  if (!shade.hidden) setDrawer(false);
  const target = document.querySelector(anchor.hash);
  if (target?.hidden) resetSearch();
});
if (langSwitch) {
  langSwitch.addEventListener("click", () => {
    highlight();
    try {
      if (langSwitch.dataset.targetLang) {
        localStorage.setItem("mncode-docs-lang", langSwitch.dataset.targetLang);
      }
    } catch {
      // A browser can block storage while still allowing navigation.
    }
    const baseHref = langSwitch.getAttribute("href").split("#")[0];
    const hashTarget = location.hash ? document.querySelector(location.hash) : null;
    const hashTop = hashTarget ? hashTarget.getBoundingClientRect().top : Infinity;
    const nearHashTarget = hashTarget && hashTop >= 0 && hashTop < window.innerHeight * 0.45;
    const activeSection = nearHashTarget ? hashTarget : current;
    const currentHash = activeSection ? "#" + activeSection.id : location.hash;
    const keepHash = currentHash && (activeSection !== sections[0] || location.hash === currentHash);
    const mappedHash = keepHash ? (SECTION_HASH_MAP[currentHash] || "") : "";
    langSwitch.setAttribute("href", baseHref + mappedHash);
  });
}

body.classList.add("enhanced");
window.addEventListener("scroll", highlight, { passive: true });
window.addEventListener("resize", highlight);
window.addEventListener("hashchange", highlight);
window.addEventListener("load", highlight);
highlight();

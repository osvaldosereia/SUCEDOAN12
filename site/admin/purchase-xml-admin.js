// Aba "Compras (XML)" do Admin: arraste os XMLs (ou o ZIP) das notas de entrada baixados do Bling;
// o sistema importa, mostra o que entrou e deixa baixar o XML de cada nota. Não mexe em estoque nem no financeiro.
import { monthKeyOf, monthLabel, shiftMonth } from "./postsale-report.mjs?v=1";
import { BATCH, chunk, collectXmlFiles, dayText, fileOutcome, filterDocuments, groupByIssueDay, reasonText, summarizeDocuments, summarizeRun } from "./purchase-xml-report.mjs?v=1";

(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const adminFunction = String(config.adminFunction || "site-admin-v1");
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const state = { month: monthKeyOf(), docs: [], query: "", loading: false, error: "", requestId: 0, importing: false, toastTimer: 0 };

  function toast(message) {
    const node = $("admin-toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => node.classList.remove("show"), 3800);
  }

  async function call(action, { method = "GET", params = {}, body = null } = {}) {
    const url = new URL(base + "/functions/v1/" + adminFunction);
    url.searchParams.set("action", action);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const response = await fetch(url.toString(), {
      method, cache: "no-store",
      headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.message || data.error || "Não foi possível concluir.");
    return data;
  }

  function renderList() {
    $("pxml-month").textContent = monthLabel(state.month);
    $("pxml-next").disabled = state.month >= monthKeyOf();
    const sum = summarizeDocuments(state.docs);
    $("pxml-summary").innerHTML = [
      [plural(sum.count, "nota", "notas"), "Notas no mês"],
      [money(sum.total), "Total das compras"],
      [plural(sum.suppliers, "fornecedor", "fornecedores"), "Fornecedores"],
    ].map(([value, label]) => `<div><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join("");
    const visible = filterDocuments(state.docs, state.query);
    const status = $("pxml-status");
    if (state.error) status.textContent = state.error;
    else if (state.loading && !state.docs.length) status.textContent = "Carregando…";
    else if (!state.docs.length) status.textContent = "Nenhuma nota de compra guardada neste mês. Arraste os XMLs na área acima para importar.";
    else if (!visible.length) status.textContent = "Nenhuma nota com esta busca.";
    else status.textContent = `${plural(visible.length, "nota", "notas")}${visible.length !== state.docs.length ? " de " + state.docs.length : ""}.`;
    $("pxml-days").innerHTML = groupByIssueDay(visible).map((group) => `<section class="pxml-day">
      <h3><span>${esc(dayText(group.day))}</span><small>${esc(plural(group.docs.length, "nota", "notas"))} · ${esc(money(group.total))}</small></h3>
      <ul>${group.docs.map(rowMarkup).join("")}</ul>
    </section>`).join("");
  }

  function rowMarkup(doc) {
    return `<li class="pxml-row">
      <div class="pxml-main"><strong>${esc(doc.supplier_name || "Fornecedor sem nome")}</strong><span class="pxml-value">${esc(money(doc.total))}</span></div>
      <div class="pxml-meta"><span class="pxml-number">NF ${esc(doc.number || "—")}${doc.series ? " · série " + esc(doc.series) : ""}</span><span>${esc(plural(doc.items, "item", "itens"))}</span>${doc.personal ? '<span class="pxml-chip">Emitida para CPF</span>' : ""}</div>
      <div class="pxml-actions"><button type="button" class="button button-outline" data-xml="${esc(doc.id)}">Baixar XML</button></div>
    </li>`;
  }

  async function load(month = state.month) {
    const request = ++state.requestId;
    state.month = month;
    state.loading = true;
    state.error = "";
    renderList();
    try {
      const data = await call("purchase_xml_list", { params: { month } });
      if (request !== state.requestId) return;
      state.docs = data.documents || [];
    } catch (error) {
      if (request !== state.requestId) return;
      state.docs = [];
      state.error = error.message || "Não foi possível carregar as notas.";
    }
    state.loading = false;
    renderList();
  }

  function showRun(rows, headline) {
    const sum = summarizeRun(rows);
    const parts = [];
    if (sum.created) parts.push(`${plural(sum.created, "nota importada", "notas importadas")}`);
    if (sum.duplicate) parts.push(`${plural(sum.duplicate, "já estava", "já estavam")} no sistema`);
    if (sum.error) parts.push(`${plural(sum.error, "com problema", "com problema")}`);
    const problems = rows.filter((row) => fileOutcome(row).kind === "error");
    $("pxml-result").hidden = false;
    $("pxml-result").className = "pxml-result " + (sum.error ? "has-error" : "is-ok");
    $("pxml-result").innerHTML = `<strong>${esc(headline || "Pronto")}</strong><p>${esc(parts.join(" · ") || "Nenhum arquivo.")}</p>` +
      (problems.length ? `<ul>${problems.slice(0, 20).map((row) => `<li><b>${esc(row.name)}</b>: ${esc(fileOutcome(row).label)}</li>`).join("")}${problems.length > 20 ? `<li>…e mais ${problems.length - 20}.</li>` : ""}</ul>` : "");
  }

  async function importFiles(fileList) {
    if (state.importing || !fileList.length) return;
    state.importing = true;
    const drop = $("pxml-drop");
    drop.classList.add("is-busy");
    const rows = [];
    try {
      const collected = await collectXmlFiles(fileList);
      const bad = collected.filter((item) => item.error).map((item) => ({ name: item.name, ok: false, error: item.error }));
      const good = collected.filter((item) => !item.error);
      rows.push(...bad);
      if (!good.length && !bad.length) { showRun([], "Nenhum XML encontrado"); return; }
      const batches = chunk(good, BATCH);
      let done = 0;
      for (const batch of batches) {
        $("pxml-progress").textContent = `Importando ${Math.min(done + batch.length, good.length)} de ${good.length}…`;
        try {
          const data = await call("purchase_xml_import", { method: "POST", body: { files: batch } });
          rows.push(...(data.results || []));
        } catch (error) {
          rows.push(...batch.map((item) => ({ name: item.name, ok: false, error: error.message || "erro" })));
        }
        done += batch.length;
      }
      showRun(rows, summarizeRun(rows).error ? "Importação concluída com avisos" : "Importação concluída");
      await load(state.month);
    } catch (error) {
      const code = String(error?.message || "");
      showRun([], code === "too_many_files" ? "Muitos arquivos de uma vez (máximo 300)" : code === "zip_invalid" ? "Não consegui abrir esse ZIP" : "Não foi possível ler os arquivos");
    } finally {
      state.importing = false;
      drop.classList.remove("is-busy");
      $("pxml-progress").textContent = "";
      $("pxml-file").value = "";
    }
  }

  const drop = $("pxml-drop");
  ["dragenter", "dragover"].forEach((name) => drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach((name) => drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.remove("is-over"); }));
  drop.addEventListener("drop", (event) => void importFiles([...(event.dataTransfer?.files || [])]));
  $("pxml-pick").addEventListener("click", () => $("pxml-file").click());
  $("pxml-file").addEventListener("change", (event) => void importFiles([...(event.target.files || [])]));
  $("pxml-search").addEventListener("input", (event) => { state.query = event.target.value; renderList(); });
  document.querySelectorAll("[data-pxml-step]").forEach((button) => button.addEventListener("click", () => {
    const next = shiftMonth(state.month, Number(button.dataset.pxmlStep));
    if (next > monthKeyOf()) return;
    void load(next);
  }));
  $("pxml-days").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-xml]");
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const data = await call("purchase_xml_download", { params: { id: button.dataset.xml } });
      const link = document.createElement("a");
      link.href = data.url;
      link.download = data.filename || "nota.xml";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      toast(error.message || "Não foi possível baixar o XML.");
    }
    button.disabled = false;
  });

  window.DonaPurchaseXmlAdmin = { load: () => load(state.month) };
})();

// Resume, para o Admin, o resultado da integração Bling/NF-e gravado ao concluir
// a separação (order_separation_completions_v1.metadata). Só leitura.

const REASONS = [
  [/^order_not_write_eligible$/, "O Bling recusou gravar o pedido: confira se os produtos estão vinculados ao Bling e se o cliente tem CPF e endereço."],
  [/^transition_has_actions$/, "No Bling o pedido ficou em \"Em aberto\", e a passagem direta para \"Verificado\" dispara ações automáticas. O sistema não muda a situação nesse caso."],
  [/^required_transition_missing$/, "Falta no Bling uma transição de situação até \"Verificado\"."],
  [/basket_stock_allocations/, "Erro interno ao ler os lotes de cesta."],
  [/^oauth_http_|bling_bridge_not_configured|^oauth_/, "A conexão com o Bling expirou ou não está configurada. Reautorize o Bling."],
  [/^post_update_order_mismatch$/, "O Bling gravou o pedido com dados diferentes do Admin."],
  [/^bling_hub_unavailable$|^invalid_bling_response$/, "O Bling não respondeu a tempo."],
  [/^fiscal_dispatch_not_eligible$|^fiscal_preflight_blocked$/, "A pré-checagem fiscal bloqueou a nota (cadastro fiscal do produto ou do cliente incompleto)."],
  [/^invoice_generation_failed$/, "O Bling não conseguiu gerar a nota."],
  [/^invoice_generation_uncertain$|^fiscal_result_not_confirmed$/, "O Bling não confirmou se a nota foi gerada. Confira no Bling antes de tentar de novo."],
  [/^fiscal_operation_in_progress$/, "A emissão está em andamento."],
  [/^fiscal_invoice_sending_disabled$|^fiscal_auto_issue_not_enabled$|^fiscal_send_config_unavailable$/, "A emissão automática de NF-e está desligada."],
  [/^bling_not_verified$/, "O pedido não chegou ao Bling como \"Verificado\"."],
];

const BLOCKER_TEXT = {
  final_total_mismatch: "o valor final da separação não bate com o valor do pedido",
  canonical_total_not_balanced: "produtos, desconto e despesas não fecham com o valor do pedido",
  fiscal_subtotal_item_sum_mismatch: "a soma dos produtos não bate com o subtotal fiscal",
  separation_not_completed: "a separação não foi concluída",
  separation_has_pending_items: "ainda há produto sem conferir na separação",
  bling_order_not_verified: "o pedido ainda não está como Verificado no Bling",
  bling_order_not_linked: "o pedido não está ligado ao Bling",
  order_not_ready: "o pedido não está pronto para expedição",
};

export function fiscalBlockersText(list) {
  const items = [...new Set((Array.isArray(list) ? list : []).map((code) => BLOCKER_TEXT[String(code)] || ""))].filter(Boolean);
  return items.length ? " Motivo: " + items.join("; ") + "." : "";
}

export function fiscalReasonText(code) {
  const text = String(code || "").trim();
  if (!text) return "";
  const match = REASONS.find(([pattern]) => pattern.test(text));
  return match ? match[1] : "Motivo técnico: " + text.slice(0, 120);
}

export function orderFiscalStatus(metadata) {
  if (!metadata || typeof metadata !== "object") return null;
  const stage = String(metadata.fiscal_auto_stage || "").toLowerCase();
  const at = metadata.fiscal_auto_at || metadata.verified_at || metadata.bling_verify_failed_at || null;
  if (metadata.fiscal_auto_authorized === true || stage === "authorized") {
    return { state: "ok", label: "NF-e autorizada", detail: "", at };
  }
  if (metadata.bling_verified !== true) {
    const missing = (Array.isArray(metadata.bling_verify_unresolved) ? metadata.bling_verify_unresolved : [])
      .filter((row) => row && row.reason === "product_not_linked")
      .map((row) => String(row.name || row.sku || "").trim()).filter(Boolean);
    const detail = fiscalReasonText(metadata.bling_verify_error || "bling_not_verified")
      + (missing.length ? " Sem cadastro no Bling: " + missing.slice(0, 4).join(", ") + (missing.length > 4 ? " e mais " + (missing.length - 4) : "") + "." : "");
    return { state: "attention", label: "Não enviado ao Bling", detail, at, can_resend: true, can_create_products: missing.length > 0 };
  }
  if (["processing", "queued", "generating", "generated", "authorizing"].includes(stage)) {
    return { state: "pending", label: "NF-e em processamento", detail: "", at };
  }
  if (stage === "paused" || metadata.fiscal_auto_skipped === true) {
    return { state: "attention", label: "NF-e não emitida", detail: fiscalReasonText(metadata.fiscal_auto_error || "fiscal_invoice_sending_disabled"), at };
  }
  if (metadata.fiscal_auto_attempted !== undefined || stage) {
    return { state: "attention", label: "NF-e com pendência", detail: fiscalReasonText(metadata.fiscal_auto_error || stage) + fiscalBlockersText(metadata.fiscal_auto_blockers) + (metadata.fiscal_auto_blocked_by ? " " + String(metadata.fiscal_auto_blocked_by) : ""), at, can_resend: true, resend_label: "Tentar a nota de novo" };
  }
  return { state: "pending", label: "No Bling, aguardando NF-e", detail: "", at };
}

// Dados extras do card "cesta entregue" no Admin (Alertas).

// Compara o dia combinado com o dia em que foi entregue (AAAA-MM-DD, horário de Cuiabá).
// kind: "on_time" | "late" | "early" | "unknown"; days: diferença em dias (sempre positiva).
export function punctuality(plannedDay, deliveredDay) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(String(plannedDay || "")) || !re.test(String(deliveredDay || ""))) return { kind: "unknown", days: 0 };
  const diff = Math.round((Date.parse(`${deliveredDay}T12:00:00Z`) - Date.parse(`${plannedDay}T12:00:00Z`)) / 86400000);
  if (diff === 0) return { kind: "on_time", days: 0 };
  return diff > 0 ? { kind: "late", days: diff } : { kind: "early", days: -diff };
}

// Quantas vezes o cliente já pediu (contando este). Só pedidos que não foram cancelados.
export function customerOrderCounts(rows) {
  const counts = new Map();
  for (const row of rows || []) {
    if (!row || !row.customer_id || row.status === "cancelled") continue;
    counts.set(row.customer_id, (counts.get(row.customer_id) || 0) + 1);
  }
  return counts;
}

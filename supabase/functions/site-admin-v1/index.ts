import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { applyNormalizedSearch } from "../_shared/search-norm-v1.mjs";
import { verifyAdminRequest } from "../_shared/admin-access-v1.ts";
import { sendTextViaMeta, sendMediaViaMeta, MetaTransportError } from "../_shared/whatsapp-meta-transport-v1.mjs";
import { canonicalOutboundMetaMime, outboundMetaMaxBytes, validateOutboundMetaMediaContent, uploadMetaMedia, fetchMetaMediaInfo, fetchMetaMediaResponse, MetaMediaError } from "../_shared/whatsapp-meta-media-v1.mjs";
import { cacheInboundMetaMedia } from "../_shared/whatsapp-inbound-media-cache-v1.mjs";
import { ANA_DRY_RUN_INSTRUCTIONS, ANA_DRY_RUN_SCHEMA, buildAnaDryRunInput, normalizeAnaDryRunResult, isSimpleAnaGreeting } from "../_shared/ana-policy-v1.mjs";
import { shippingLabelInfo, labelSizeKey, DEFAULT_LABEL_VOLUMES } from "../_shared/shipping-label-v1.mjs";
import { MALE_VOICES, DEFAULT_VOICE_NAME, DEFAULT_VOICE_MODEL, VOICE_SAMPLE_TEXT, synthesizeSample } from "../_shared/ana-voice-v1.mjs";
import { ANA_SWITCHES, isSwitchKey, effectiveSwitchMode } from "../_shared/ana-switches-v1.mjs";
import { validateAnaConfiguration, buildAnaRuntimeInstructions, routeAnaMessage } from "../_shared/ana-admin-config-v1.mjs";
import { fetchBasketCatalog, mentionsBasketOrPrice } from "../_shared/ana-catalog-context-v1.mjs";
import { shouldSendAnaLiveReply } from "../_shared/ana-live-policy-v1.mjs";
import { basketSellableStock, todayInCuiaba } from "../_shared/basket-sellable-stock-v1.mjs";
import { orderFiscalStatus } from "../_shared/order-fiscal-status-v1.mjs";
import { publicQuantitiesFromMold, comparePublicComposition } from "../_shared/basket-public-check-v1.mjs";
import { cartFromOrderItems, remapBasketRow } from "../_shared/order-duplicate-basket-v1.mjs";
import { basketGridTypeVersion, basketGridPriceVersion, mergeBasketGrid, basketGridChangedTitles } from "../_shared/basket-grid-merge-v1.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const META_WHATSAPP_ACCESS_TOKEN = (Deno.env.get("META_WHATSAPP_ACCESS_TOKEN") || "").trim();
const META_WHATSAPP_GRAPH_VERSION = (Deno.env.get("META_WHATSAPP_GRAPH_VERSION") || "").trim();
const OPENAI_API_KEY = (Deno.env.get("OPENAI_API_KEY") || "").trim();
const ANA_MODEL = (Deno.env.get("ANA_OPENAI_MODEL") || "gpt-6-luna").trim();
const attendanceMetaConfigReady = () => Boolean(META_WHATSAPP_ACCESS_TOKEN && /^v\d+\.\d+$/.test(META_WHATSAPP_GRAPH_VERSION));
const ALLOWED_ORIGINS = new Set([
  "https://donaantonia.com.br",
  "https://www.donaantonia.com.br",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PRODUCT_COLUMNS = [
  "id", "name", "brand", "sku", "gtin", "ncm", "price", "offer_price", "cost", "stock", "min_stock",
  "image_url", "whatsapp_category", "is_offer", "is_active", "packaging", "unit",
  "supplier", "validity_date", "gondola", "shelf", "category", "subcategory", "subsubcategory",
  "description_short", "description_long", "tags", "sort_order", "is_upsell", "storefront_featured",
  "storefront_category", "sales_category", "customer_category", "customer_subcategory", "customer_subsubcategory",
].join(",");

const EDITABLE_TEXT_FIELDS = [
  "sku", "gtin", "ncm", "brand", "category", "subcategory", "subsubcategory", "packaging", "unit",
  "supplier", "validity_date", "gondola", "shelf", "image_url", "whatsapp_category", "description_short",
  "description_long", "storefront_category", "sales_category", "customer_category", "customer_subcategory",
  "customer_subsubcategory",
];
const EDITABLE_NUMBER_FIELDS = ["price", "offer_price", "cost", "stock", "min_stock"];
const EDITABLE_BOOLEAN_FIELDS = ["is_active", "is_offer", "is_upsell", "storefront_featured"];
const MOST_SOLD_TAG = "mais-vendidos";
function isMostSoldTag(value: unknown) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") === MOST_SOLD_TAG;
}

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://donaantonia.com.br",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-admin-code, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function clean(value: unknown, max = 500) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function uuid(value: unknown) {
  const text = clean(value, 64);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text) ? text : "";
}

function normalizeBrazilPhone(value: unknown) {
  let digits = clean(value, 30).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  let local = "";
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) local = digits.slice(2);
  else if (digits.length === 10 || digits.length === 11) local = digits;
  else if (digits.length === 8 || digits.length === 9) local = "65" + digits;
  else return "";
  if (local.length === 10 && /[6-9]/.test(local.charAt(2))) local = local.slice(0, 2) + "9" + local.slice(2);
  return "+55" + local;
}

async function customerLookup(input: any) {
  const lookupDocument = clean(input.document, 30).replace(/\D/g, "");
  const phone = normalizeBrazilPhone(input.phone);
  const directId = uuid(input.customer_id);
  if (!directId && !phone && ![11, 14].includes(lookupDocument.length)) return { found: false };
  let customerId = directId;

  if (!customerId && [11, 14].includes(lookupDocument.length)) {
    const match = await db.rpc("ops2_site_admin_customer_by_document_v1", { p_document: lookupDocument });
    if (match.error) throw match.error;
    customerId = uuid(match.data);
  } else if (!customerId) {
    const match = await db.rpc("lookup_customer_by_phone", { p_phone: phone });
    if (match.error) throw match.error;
    customerId = uuid(match.data?.[0]?.customer_id);
    if (!customerId) {
      const exact = await db.from("customers").select("id")
        .eq("primary_whatsapp_e164", phone).eq("is_active", true).limit(2);
      if (exact.error) throw exact.error;
      if (exact.data?.length === 1) customerId = uuid(exact.data[0].id);
    }
  }
  if (!customerId) return { found: false };

  const [customerResult, addressResult] = await Promise.all([
    db.from("customers").select("id,name,cpf_cnpj,primary_whatsapp_e164,updated_at")
      .eq("id", customerId).eq("is_active", true).maybeSingle(),
    db.from("customer_addresses")
      .select("id,street,number,complement,neighborhood,city,state,postal_code,reference,updated_at")
      .eq("customer_id", customerId).eq("is_active", true)
      .order("is_default", { ascending: false }).order("updated_at", { ascending: false })
      .limit(1).maybeSingle(),
  ]);
  if (customerResult.error) throw customerResult.error;
  if (addressResult.error) throw addressResult.error;
  if (!customerResult.data) return { found: false };

  const document = String(customerResult.data.cpf_cnpj || "").replace(/\D+/g, "");
  const address = addressResult.data ? {
    id: addressResult.data.id,
    updated_at: addressResult.data.updated_at,
    street: addressResult.data.street || "",
    number: addressResult.data.number || "",
    complement: addressResult.data.complement || "",
    neighborhood: addressResult.data.neighborhood || "",
    city: addressResult.data.city || "",
    state: addressResult.data.state || "MT",
    postal_code: addressResult.data.postal_code || "",
    reference: addressResult.data.reference || "",
  } : null;

  return {
    found: true,
    customer: {
      id: customerResult.data.id,
      updated_at: customerResult.data.updated_at,
      display_name: customerResult.data.name || "",
      phone: customerResult.data.primary_whatsapp_e164 || phone,
      document_last4: document ? document.slice(-4) : "",
      document,
      address,
    },
  };
}


async function customerSearchName(input: any) {
  const name = clean(input.name, 120).replace(/[%_\\]/g, "").trim();
  if (name.length < 2) return { customers: [] };
  const found = await applyNormalizedSearch(db.from("customers")
    .select("id,name,primary_whatsapp_e164,cpf_cnpj")
    .eq("is_active", true), name).order("name").limit(30);
  if (found.error) throw found.error;
  return { customers: (found.data || []).map((c: any) => ({
    id: c.id,
    display_name: c.name || "",
    phone: String(c.primary_whatsapp_e164 || "").replace(/^\+55/, ""),
    document_last4: String(c.cpf_cnpj || "").replace(/\D/g, "").slice(-4)
  })) };
}

async function customerAddressesList(input: any) {
  const customerId = uuid(input.customer_id);
  if (!customerId) return { error: "invalid_customer_id", status: 400 };
  const result = await db.from("customer_addresses")
    .select("id,customer_id,label,street,number,complement,neighborhood,city,state,postal_code,reference,is_default,is_active,updated_at,created_at")
    .eq("customer_id", customerId)
    .order("is_active", { ascending: false })
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(100);
  if (result.error) throw result.error;
  return { ok: true, addresses: result.data || [] };
}

async function customerAddressManage(input: any) {
  const customerId = uuid(input.customer_id);
  const action = clean(input.address_action, 30).toLowerCase();
  const addressId = uuid(input.address_id);
  const address = input.address && typeof input.address === "object" ? input.address : {};
  if (!customerId) return { error: "invalid_customer_id", status: 400 };
  if (!["create", "update", "set_default", "deactivate"].includes(action)) {
    return { error: "invalid_address_action", status: 400 };
  }
  const saved = await db.rpc("ops3_site_admin_customer_address_manage_v1", {
    p_action: action,
    p_customer_id: customerId,
    p_address_id: addressId || null,
    p_expected_updated_at: clean(input.expected_updated_at, 80) || null,
    p_label: clean(input.label, 60) || null,
    p_address: {
      street: clean(address.street, 180),
      number: clean(address.number, 40),
      complement: clean(address.complement, 180),
      neighborhood: clean(address.neighborhood, 120),
      city: clean(address.city, 100),
      state: clean(address.state, 2) || "MT",
      postal_code: clean(address.postal_code, 20),
      reference: clean(address.reference, 220),
    },
  });
  if (saved.error) throw saved.error;
  if (saved.data?.ok !== true) {
    const code = clean(saved.data?.error, 80) || "address_save_failed";
    const status = code === "customer_not_found" || code === "customer_address_not_found" ? 404
      : code === "address_changed" ? 409 : 400;
    return { error: code, status };
  }
  return { ok: true, created: saved.data.created === true, address: saved.data.address || null };
}

async function customerCreate(input: any) {
  const name = clean(input.name, 180);
  const normalizedPhone = normalizeBrazilPhone(input.phone);
  const documentRaw = clean(input.document, 22);
  const document = documentRaw.replace(/\D/g, "");
  if (name.length < 2) return { error: "customer_name_required", status: 400 };
  if (!normalizedPhone) return { error: "invalid_phone", status: 400 };
  if (documentRaw && ![11, 14].includes(document.length)) {
    return { error: "invalid_document", status: 400 };
  }

  const created = await db.rpc("ops2_admin_customer_save_v2", {
    p_payload: {
      display_name: name,
      phone: normalizedPhone,
      cpf: document,
      status: "active",
    },
  });
  if (created.error?.code === "23505") return { error: "duplicate_customer_identity", status: 409 };
  if (created.error) throw created.error;
  if (created.data?.ok !== true) {
    const code = clean(created.data?.error, 80) || "customer_create_failed";
    const status = ["phone_already_in_use", "cpf_already_in_use", "duplicate_customer_identity"].includes(code) ? 409 : 400;
    return { error: code, status };
  }
  const customerId = uuid(created.data?.customer_id);
  if (!customerId) return { error: "customer_create_failed", status: 500 };
  return { customer_id: customerId };
}

async function customerSave(input: any) {
  const customerId = uuid(input.customer_id);
  const expectedCustomerUpdatedAt = clean(input.customer_updated_at, 80);
  const name = clean(input.name, 180);
  const normalizedPhone = normalizeBrazilPhone(input.phone);
  if (!normalizedPhone) return { error: "invalid_phone", status: 400 };
  const documentRaw = clean(input.document, 22);
  const document = documentRaw.replace(/\D/g, "");
  if (documentRaw && ![11, 14].includes(document.length)) {
    return { error: "invalid_document", status: 400 };
  }
  if (!customerId || !expectedCustomerUpdatedAt || Number.isNaN(Date.parse(expectedCustomerUpdatedAt))) {
    return { error: "invalid_customer_snapshot", status: 400 };
  }
  if (name.length < 2) return { error: "customer_name_required", status: 400 };

  const addressId = uuid(input.address_id);
  const expectedAddressUpdatedAt = clean(input.address_updated_at, 80);
  if (addressId && (!expectedAddressUpdatedAt || Number.isNaN(Date.parse(expectedAddressUpdatedAt)))) {
    return { error: "invalid_address_snapshot", status: 400 };
  }

  const rawAddress = input.address && typeof input.address === "object" ? input.address : {};
  const address = {
    street: clean(rawAddress.street, 180),
    number: clean(rawAddress.number, 40),
    complement: clean(rawAddress.complement, 140),
    neighborhood: clean(rawAddress.neighborhood, 140),
    city: clean(rawAddress.city, 120),
    state: clean(rawAddress.state, 2).toUpperCase(),
    postal_code: clean(rawAddress.postal_code, 20),
    reference: clean(rawAddress.reference, 220),
  };
  const updated = await db.rpc("ops2_site_admin_customer_update_v3", {
    p_customer_id: customerId,
    p_expected_customer_updated_at: expectedCustomerUpdatedAt,
    p_name: name,
    p_address_id: addressId || null,
    p_expected_address_updated_at: addressId ? expectedAddressUpdatedAt : null,
    p_address: address,
    p_document: document,
    p_phone: normalizedPhone,
  });
  if (updated.error?.code === "23505") return { error: "phone_or_document_already_in_use", status: 409 };
  if (updated.error) throw updated.error;
  if (updated.data?.ok !== true) {
    const code = clean(updated.data?.error, 60) || "customer_save_failed";
    const status = code === "customer_not_found" || code === "customer_address_not_found" ? 404
      : code === "customer_changed" ? 409 : 400;
    return { error: code, status };
  }
  return {
    saved: true,
    customer_id: customerId,
    customer_updated_at: updated.data.customer_updated_at,
    address_id: updated.data.address_id || null,
    address_updated_at: updated.data.address_updated_at || null,
  };
}

async function customerDelete(input: any) {
  const customerId = uuid(input.customer_id);
  const expectedUpdatedAt = clean(input.customer_updated_at, 80);
  if (!customerId || !expectedUpdatedAt || Number.isNaN(Date.parse(expectedUpdatedAt))) {
    return { error: "invalid_customer_snapshot", status: 400 };
  }
  const result = await db.rpc("ops2_site_admin_customer_delete_v1", {
    p_customer_id: customerId,
    p_expected_customer_updated_at: expectedUpdatedAt,
  });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) {
    const error = clean(result.data?.error, 80) || "customer_delete_failed";
    const status = error === "customer_not_found" ? 404 : error === "customer_changed" ? 409 : 400;
    return { error, status };
  }
  return { deleted: true, customer_id: customerId };
}

function integer(value: unknown, min: number, max: number) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : null;
}

function numeric(value: unknown, min = 0, max = 9999999) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) && number >= min && number <= max ? Math.round(number * 100) / 100 : null;
}

function cents(value: unknown) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Math.round(number * 100) : 0;
}

function basketFixedPriceCents(metadata: any): number | null {
  const value = metadata?.site_admin_default_price_cents;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function productPriceCents(product: any) {
  const price = product?.is_offer === true && product?.offer_price != null && Number(product.offer_price) >= 0
    ? Number(product.offer_price)
    : Number(product?.price || 0);
  return cents(price);
}

function errorResponse(error: any, action = "") {
  const code = String(error?.code || "");
  if (code === "23505") return { status: 409, error: "duplicate_product_identifier", message: "SKU ou GTIN já cadastrado em outro produto." };
  const detail = clean(error?.message || error, 400);
  const lowerDetail = detail.toLowerCase();
  if (lowerDetail.includes("stock authority") || lowerDetail.includes("separation_stock")) return { status: 409, error: "separation_stock_update", message: "Não foi possível atualizar o saldo do Supabase ao concluir a separação. Revise os itens e tente novamente." };
  if (lowerDetail.includes("fiscal") || lowerDetail.includes("authorize document") || lowerDetail.includes("authorize_document")) return { status: 409, error: "delivery_fiscal_gate", message: "Entrega bloqueada: autorize o documento fiscal e confirme o saldo registrado no Supabase antes de marcar como entregue." };
  if (lowerDetail.includes("payment") || lowerDetail.includes("settlement") || lowerDetail.includes("captured")) return { status: 409, error: "delivery_payment_gate", message: "Entrega bloqueada: o pagamento precisa estar confirmado no sistema." };
  if (lowerDetail.includes("separator")) return { status: 409, error: "separator_required", message: "Selecione o responsável pela separação para continuar." };
  if (lowerDetail.includes("expected_order_updated_at") || lowerDetail.includes("concurrent") || lowerDetail.includes("updated_at_mismatch")) return { status: 409, error: "separation_changed", message: "A separação mudou em outra tela. Atualize e tente novamente." };
  if (detail.includes("site_basket_grid_price_invalid")) return { status: 400, error: "basket_grid_price_invalid", message: "Informe um valor padrão válido para cada cesta." };
  if (detail.includes("site_basket_grid_empty_basket")) return { status: 400, error: "basket_grid_empty_basket", message: "Cada cesta ativa precisa ter pelo menos um tipo com quantidade maior que zero." };
  if (lowerDetail.includes("site_basket_grid")) return { status: 400, error: "basket_grid_invalid", message: "Revise os títulos, as variações e as quantidades da grade." };
  if (detail.includes("basket_mold_basket_not_found")) return { status: 404, error: "basket_not_found", message: "Cesta não encontrada." };
  if (detail.includes("basket_mold_positions_required")) return { status: 400, error: "basket_positions_required", message: "A cesta precisa ter pelo menos um produto." };
  if (detail.includes("basket_mold_position_options_required")) return { status: 400, error: "basket_options_required", message: "Cada produto precisa ter ao menos uma opção." };
  if (detail.includes("basket_mold_duplicate_option")) return { status: 400, error: "duplicate_basket_option", message: "Remova marcas repetidas da mesma posição." };
  if (detail.includes("basket_mold_product_not_found")) return { status: 404, error: "product_not_found", message: "Um produto selecionado não existe mais." };
  if (action === "basket_grid") return { status: 503, error: "basket_grid_unavailable", message: "Não foi possível carregar a grade de cestas. Tente novamente em instantes." };
  return { status: 500, error: "catalog_operation_failed", message: "Não foi possível salvar. Confira os campos e tente novamente." };
}

async function mapLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function normalizeQuickBalanceEan(value: unknown) {
  const scanned = clean(value, 40).replace(/\D/g, "");
  return scanned.length >= 8 && scanned.length <= 14 ? scanned : "";
}

function quickBalanceEanCandidates(value: string) {
  const scanned = String(value || "").replace(/\D/g, "");
  const canonical = scanned.replace(/^0+/, "") || "0";
  const candidates = new Set<string>([scanned, canonical]);
  for (const length of [8, 12, 13, 14]) {
    if (canonical.length <= length) candidates.add(canonical.padStart(length, "0"));
  }
  return [...candidates];
}

async function quickBalanceLookup(input: any) {
  const ean = normalizeQuickBalanceEan(input.ean);
  if (!ean) return { status: 400, error: "invalid_ean", message: "Leia um código EAN válido." };

  const candidates = quickBalanceEanCandidates(ean);
  const productFields = "id,name,brand,sku,gtin,image_url,stock,validity_date,gondola,is_active";
  const [gtinResult, captureResult, gondolaResult] = await Promise.all([
    db.from("products").select(productFields).in("gtin", candidates).limit(50),
    db.from("ean_capture_records_v1").select("matched_product_id").in("ean", candidates).eq("sync_status", "found").not("matched_product_id", "is", null).limit(100),
    db.from("vitrine_gondolas").select("number").eq("active", true).order("number"),
  ]);
  if (gtinResult.error) throw gtinResult.error;
  if (captureResult.error) throw captureResult.error;
  if (gondolaResult.error) throw gondolaResult.error;

  const byId = new Map<string, any>();
  for (const product of gtinResult.data || []) byId.set(String(product.id), product);
  const mappedIds = [...new Set((captureResult.data || []).map((row: any) => clean(row.matched_product_id, 80)).filter(Boolean))];
  const missingIds = mappedIds.filter((id) => !byId.has(id));
  if (missingIds.length) {
    const mapped = await db.from("products").select(productFields).in("id", missingIds).limit(50);
    if (mapped.error) throw mapped.error;
    for (const product of mapped.data || []) byId.set(String(product.id), product);
  }

  const products = [...byId.values()];
  if (!products.length) return { found: false, message: "Produto não encontrado para este EAN." };
  if (products.length > 1) {
    return { status: 409, error: "ambiguous_ean", message: "Este EAN está ligado a mais de um produto. Confira o cadastro antes de continuar." };
  }

  let product = products[0];
  let activatedOnRead = false;
  if (product.is_active !== true) {
    const activation = await db.from("products")
      .update({ is_active: true })
      .eq("id", product.id)
      .select(productFields)
      .single();
    if (activation.error) throw activation.error;
    product = activation.data;
    activatedOnRead = true;
  }
  const stock = product.stock === null || product.stock === undefined ? null : Number(product.stock);
  const stockReady = Number.isFinite(stock);
  return {
    found: true,
    activated_on_read: activatedOnRead,
    gondolas: (gondolaResult.data || []).map((row: any) => String(row.number)),
    product: {
      id: product.id,
      name: product.name || "",
      brand: product.brand || "",
      sku: product.sku || "",
      gtin: product.gtin || "",
      image_url: product.image_url || "",
      is_active: product.is_active === true,
      validity_date: product.validity_date || null,
      gondola: product.gondola ?? null,
      current_stock: stockReady ? stock : null,
      stock_ready: stockReady,
      stock_source: "supabase",
    },
  };
}

async function quickBalanceSave(input: any) {
  const productId = uuid(input.product_id);
  const ean = normalizeQuickBalanceEan(input.ean);
  const rawQuantity = String(input.counted_quantity ?? "").trim().replace(",", ".");
  const quantity = rawQuantity === "" ? NaN : Number(rawQuantity);
  if (!productId) return { status: 400, error: "invalid_product_id", message: "Produto inválido. Leia o EAN novamente." };
  if (!ean) return { status: 400, error: "invalid_ean", message: "Leia o código EAN novamente." };
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > 999999.999 || (rawQuantity.split(".")[1] || "").length > 3) {
    return { status: 400, error: "invalid_count", message: "Informe uma quantidade válida, com até três casas decimais." };
  }
  if (!Object.prototype.hasOwnProperty.call(input, "expected_stock")) {
    return { status: 400, error: "invalid_product_snapshot", message: "Atualize o produto antes de salvar." };
  }
  const expectedStock = input.expected_stock === null ? null : Number(input.expected_stock);
  if (expectedStock !== null && (!Number.isFinite(expectedStock) || expectedStock < 0)) {
    return { status: 400, error: "invalid_product_snapshot", message: "Atualize o produto antes de salvar." };
  }
  const countedQuantity = Math.round(quantity * 1000) / 1000;
  const parseDate = (value: unknown) => {
    if (value === null || value === undefined || value === "") return null;
    const date = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) return undefined;
    return date;
  };
  const validityDate = parseDate(input.validity_date);
  const expectedValidityDate = parseDate(input.expected_validity_date);
  if (validityDate === undefined || expectedValidityDate === undefined
    || !Object.prototype.hasOwnProperty.call(input, "expected_gondola")) {
    return { status: 400, error: "invalid_product_snapshot", message: "Atualize o produto antes de salvar." };
  }
  const gondola = clean(input.gondola, 24);
  const expectedGondola = input.expected_gondola === null ? null : clean(input.expected_gondola, 24);

  const [productResult, gondolaResult] = await Promise.all([
    db.from("products").select("id,gondola").eq("id", productId).maybeSingle(),
    db.from("vitrine_gondolas").select("number").eq("active", true),
  ]);
  if (productResult.error) throw productResult.error;
  if (gondolaResult.error) throw gondolaResult.error;
  if (!productResult.data) return { status: 404, error: "product_not_found", message: "Produto não encontrado. Leia o EAN novamente." };
  const currentGondola = productResult.data.gondola ?? null;
  const activeGondolas = new Set((gondolaResult.data || []).map((row: any) => String(row.number)));
  if (gondola && gondola !== currentGondola && !activeGondolas.has(gondola)) {
    return { status: 400, error: "invalid_gondola", message: "Selecione uma gôndola ativa." };
  }

  const saved = await db.rpc("ops_quick_balance_save_v1", {
    p_product_id: productId,
    p_scanned_ean: ean,
    p_counted_quantity: countedQuantity,
    p_validity_date: validityDate,
    p_gondola: gondola || null,
    p_expected_stock: expectedStock,
    p_expected_validity_date: expectedValidityDate,
    p_expected_gondola: expectedGondola,
    p_operator_label: "Admin · Balanço rápido",
  });
  if (saved.error) throw saved.error;
  if (saved.data?.ok !== true) {
    const code = clean(saved.data?.error, 60) || "quick_balance_save_failed";
    const status = code === "product_not_found" ? 404
      : code === "product_changed" || code === "ean_mismatch" ? 409 : 400;
    const messages: Record<string, string> = {
      product_not_found: "Produto não encontrado. Leia o EAN novamente.",
      product_changed: "O produto mudou em outra tela. Leia o EAN novamente antes de salvar.",
      ean_mismatch: "O EAN não corresponde a este produto. Leia o código novamente.",
      invalid_count: "Informe uma quantidade válida.",
      invalid_gondola: "Selecione uma gôndola ativa.",
    };
    return { status, error: code, message: messages[code] || "Não foi possível salvar o balanço." };
  }
  return { saved: true, ...saved.data };
}

async function productSearch(input: any) {
  const limit = integer(input.limit ?? 24, 1, 50) || 24;
  const offset = integer(input.offset ?? 0, 0, 100000) || 0;
  const status = ["active", "inactive"].includes(input.status) ? input.status : "all";
  const segment = ["no_photo", "zero_stock", "recently_edited", "recently_added", "no_ean", "no_ncm", "substitution", "on_offer"].includes(input.segment)
    ? input.segment
    : "all";
  const queryText = clean(input.q, 80).replace(/[^\p{L}\p{N}\s._-]/gu, " ").replace(/\s+/g, " ").trim();
  if (segment === "on_offer") {
    const now = Date.now();
    const pageSize = 500;
    const matchingIds: string[] = [];
    const isCurrentOffer = (product: any) => {
      const regularPrice = Number(product.price);
      const offerPrice = Number(product.offer_price);
      if (product.is_offer !== true || product.offer_price == null
        || !Number.isFinite(regularPrice) || !Number.isFinite(offerPrice)
        || offerPrice < 0 || offerPrice >= regularPrice) return false;
      if (product.metadata?.offer_source === "auto_rotation") {
        const startsAt = Date.parse(String(product.metadata.offer_starts_at || ""));
        const endsAt = Date.parse(String(product.metadata.offer_ends_at || ""));
        return Number.isFinite(startsAt) && Number.isFinite(endsAt)
          && startsAt <= now && endsAt > now;
      }
      return true;
    };
    for (let from = 0; from < 100000; from += pageSize) {
      let offerQuery: any = db.from("products")
        .select("id,price,offer_price,is_offer,is_active,metadata")
        .eq("is_offer", true)
        .not("offer_price", "is", null);
      if (status === "active") offerQuery = offerQuery.eq("is_active", true);
      if (status === "inactive") offerQuery = offerQuery.eq("is_active", false);
      if (queryText) offerQuery = applyNormalizedSearch(offerQuery, queryText);
      const { data, error } = await offerQuery
        .order("is_active", { ascending: false })
        .order("name", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const page = data || [];
      page.forEach((product: any) => {
        if (isCurrentOffer(product)) matchingIds.push(String(product.id));
      });
      if (page.length < pageSize) break;
    }

    const selectedIds = matchingIds.slice(offset, offset + limit);
    let products: any[] = [];
    if (selectedIds.length) {
      const details = await db.from("products").select(PRODUCT_COLUMNS).in("id", selectedIds);
      if (details.error) throw details.error;
      const byId = new Map((details.data || []).map((product: any) => [String(product.id), product]));
      products = selectedIds.map((id) => byId.get(id)).filter(Boolean);
    }
    const sellableById = new Map<string, number>();
    if (selectedIds.length) {
      const stockResult = await db.from("storefront_product_sellable_stock_v1")
        .select("product_id,sellable_stock,is_active")
        .in("product_id", selectedIds);
      if (stockResult.error) throw stockResult.error;
      (stockResult.data || []).forEach((row: any) => sellableById.set(String(row.product_id),
        row.is_active === true ? Math.max(0, Number(row.sellable_stock || 0)) : 0));
    }
    return {
      products: products.map((product: any) => ({
        ...product,
        sellable_stock: sellableById.get(String(product.id)) || 0,
      })),
      total: matchingIds.length,
      offset,
      limit,
    };
  }
  let query = db.from("products").select(PRODUCT_COLUMNS, { count: "exact" });
  if (status === "active") query = query.eq("is_active", true);
  if (status === "inactive") query = query.eq("is_active", false);

  if (queryText) query = applyNormalizedSearch(query, queryText);
  const logicGroups: string[] = [];
  if (segment === "no_photo") logicGroups.push('or(image_url.is.null,image_url.eq."")');
  if (segment === "no_ean") logicGroups.push('or(gtin.is.null,gtin.eq."")');
  if (segment === "no_ncm") logicGroups.push('or(ncm.is.null,ncm.eq."")');
  if (logicGroups.length === 1) query = query.or(logicGroups[0].slice(3, -1));
  else if (logicGroups.length > 1) query = query.or(`and(${logicGroups.join(",")})`);

  const recentAfter = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  if (segment === "zero_stock") query = query.eq("stock", 0);
  if (segment === "substitution") query = query.gt("stock", 0);
  if (segment === "recently_added") query = query.gte("created_at", recentAfter);
  if (segment === "recently_edited") query = query.gte("metadata->>admin_last_edited_at", recentAfter);

  if (segment === "recently_added") query = query.order("created_at", { ascending: false });
  else if (segment === "recently_edited") query = query.order("metadata->>admin_last_edited_at", { ascending: false });
  else query = query.order("is_active", { ascending: false }).order("name", { ascending: true });
  const result = await query.range(offset, offset + limit - 1);
  if (result.error) throw result.error;
  const products = result.data || [];
  const productIds = products.map((product: any) => String(product.id));
  const sellableById = new Map<string, number>();
  if (productIds.length) {
    const stockResult = await db.from("storefront_product_sellable_stock_v1")
      .select("product_id,sellable_stock,is_active")
      .in("product_id", productIds);
    if (stockResult.error) throw stockResult.error;
    (stockResult.data || []).forEach((row: any) => sellableById.set(String(row.product_id),
      row.is_active === true ? Math.max(0, Number(row.sellable_stock || 0)) : 0));
  }
  return {
    products: products.map((product: any) => ({ ...product, sellable_stock: sellableById.get(String(product.id)) || 0 })),
    total: result.count || 0, offset, limit
  };
}
async function adminProductMetadataForEdit(productId: string) {
  const result = await db.from("products").select("metadata").eq("id", productId).maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return null;
  const existing = result.data.metadata && typeof result.data.metadata === "object" && !Array.isArray(result.data.metadata)
    ? result.data.metadata
    : {};
  return { ...existing, admin_last_edited_at: new Date().toISOString() };
}

const MAX_PRODUCT_IMAGE_BYTES = 50 * 1024;
function decodeProductImageUpload(input: any) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { status: 400, error: "invalid_product_image", message: "Arquivo de imagem inválido." };
  }
  const contentType = String(input.content_type || "");
  if (!["image/webp", "image/jpeg"].includes(contentType)) {
    return { status: 415, error: "product_image_type_not_allowed", message: "A imagem precisa estar em WebP ou JPEG." };
  }
  const base64 = String(input.base64 || "");
  if (!base64 || base64.length > 68268 || base64.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    return { status: 400, error: "invalid_product_image", message: "O arquivo de imagem está inválido." };
  }

  let binary: string;
  try { binary = atob(base64); }
  catch { return { status: 400, error: "invalid_product_image", message: "O arquivo de imagem está inválido." }; }
  if (!binary.length || binary.length > MAX_PRODUCT_IMAGE_BYTES) {
    return { status: 413, error: "product_image_too_large", message: "A imagem precisa ter no máximo 50 KB." };
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const isWebp = contentType === "image/webp"
    && bytes.length >= 12
    && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF"
    && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  const isJpeg = contentType === "image/jpeg"
    && bytes.length >= 3
    && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isWebp && !isJpeg) {
    return { status: 415, error: "product_image_content_invalid", message: "O conteúdo do arquivo não corresponde a uma imagem JPEG ou WebP." };
  }
  return { bytes, contentType };
}

async function dailyOffers(input: any) {
  const operation = clean(input.operation || "get", 24);
  if (!["get", "save", "generate", "remove"].includes(operation)) {
    return { status: 400, error: "daily_offer_action_invalid", message: "Ação de oferta diária inválida." };
  }
  const payload: Record<string, unknown> = {};
  if (operation === "save") {
    const dailyProductCount = integer(input.daily_product_count, 1, 100);
    const minDiscountPercent = integer(input.min_discount_percent, 5, 15);
    const maxDiscountPercent = integer(input.max_discount_percent, 5, 15);
    const minimumGrossMarginPercent = numeric(input.min_gross_margin_percent, 0, 50);
    if (dailyProductCount === null || minDiscountPercent === null || maxDiscountPercent === null
      || minimumGrossMarginPercent === null || minDiscountPercent > maxDiscountPercent) {
      return { status: 400, error: "daily_offer_settings_invalid", message: "Confira quantidade, descontos e margem mínima." };
    }
    payload.enabled = input.enabled === true || String(input.enabled).toLowerCase() === "true";
    payload.daily_product_count = dailyProductCount;
    payload.min_discount_percent = minDiscountPercent;
    payload.max_discount_percent = maxDiscountPercent;
    payload.min_gross_margin_percent = minimumGrossMarginPercent;
  } else if (operation === "remove") {
    const productId = uuid(input.product_id);
    if (!productId) return { status: 400, error: "invalid_product_id", message: "Produto inválido." };
    payload.product_id = productId;
  }
  const { data, error } = await db.rpc("da_offer_rotation_admin_v1", {
    p_action: operation,
    p_payload: payload,
  });
  if (error) throw error;
  return data && typeof data === "object" ? data : {};
}

async function productRename(input: any) {
  const id = uuid(input.id ?? input.product_id);
  const name = clean(input.name, 240);
  if (!id) return { status: 400, error: "invalid_product_id", message: "Produto inválido." };
  if (!name) return { status: 400, error: "product_name_required", message: "Informe o nome do produto." };

  const metadata = await adminProductMetadataForEdit(id);
  if (!metadata) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };
  const result = await db.from("products")
    .update({ name, metadata })
    .eq("id", id)
    .select(PRODUCT_COLUMNS)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };
  return { product: result.data };
}

async function productSave(input: any) {
  const id = input.id ? uuid(input.id) : "";
  if (input.id && !id) return { status: 400, error: "invalid_product_id", message: "Produto inválido." };
  const name = clean(input.name, 240);
  if (!name) return { status: 400, error: "product_name_required", message: "Informe o nome do produto." };

  const payload: Record<string, unknown> = { name };
  for (const field of EDITABLE_TEXT_FIELDS) payload[field] = clean(input[field], field.includes("description") ? 4000 : 500) || null;
  for (const field of EDITABLE_NUMBER_FIELDS) {
    const value = numeric(input[field]);
    if (input[field] !== "" && input[field] !== null && input[field] !== undefined && value === null) {
      return { status: 400, error: "invalid_product_number", message: `Valor inválido no campo ${field}.` };
    }
    payload[field] = value;
  }
  for (const field of EDITABLE_BOOLEAN_FIELDS) payload[field] = input[field] === true || String(input[field]).toLowerCase() === "true";
  const sortOrder = integer(input.sort_order ?? 0, 0, 2147483647);
  if (sortOrder === null) return { status: 400, error: "invalid_sort_order", message: "Ordem inválida." };
  payload.sort_order = sortOrder;
  const inputTags = Array.isArray(input.tags)
    ? input.tags.map((tag: unknown) => clean(tag, 60)).filter(Boolean).slice(0, 40)
    : clean(input.tags, 1000).split(",").map((tag) => clean(tag, 60)).filter(Boolean).slice(0, 40);
  const showInMostSold = payload.storefront_featured === true || inputTags.some(isMostSoldTag);
  const regularTags = inputTags.filter((tag) => !isMostSoldTag(tag)).slice(0, 40);
  payload.storefront_featured = showInMostSold;
  payload.tags = showInMostSold && regularTags.length < 40
    ? [...regularTags, MOST_SOLD_TAG]
    : regularTags;

  if (id) {
    const metadata = await adminProductMetadataForEdit(id);
    if (!metadata) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };
    if (metadata.offer_source === "auto_rotation") {
      const previous = await db.from("products").select("price,cost,is_offer,offer_price").eq("id", id).maybeSingle();
      if (previous.error) throw previous.error;
      const current = previous.data;
      if (current) {
        const fieldCents = (value: unknown) => Math.round(Number(value || 0) * 100);
        const offerChanged = payload.is_offer !== (current.is_offer === true)
          || fieldCents(payload.offer_price) !== fieldCents(current.offer_price);
        const baseChanged = fieldCents(payload.price) !== fieldCents(current.price)
          || fieldCents(payload.cost) !== fieldCents(current.cost);
        const clearRotationMetadata = () => {
          delete metadata.offer_source;
          delete metadata.offer_discount_percent;
          delete metadata.offer_starts_at;
          delete metadata.offer_ends_at;
          delete metadata.offer_rotation_date;
        };
        if (offerChanged && payload.is_offer === true && payload.offer_price != null
          && Number(payload.offer_price) < Number(payload.price || 0)) {
          metadata.offer_source = "manual";
          delete metadata.offer_discount_percent;
          delete metadata.offer_starts_at;
          delete metadata.offer_ends_at;
          delete metadata.offer_rotation_date;
        } else if (offerChanged || baseChanged) {
          payload.is_offer = false;
          payload.offer_price = null;
          clearRotationMetadata();
        }
      }
    }
    payload.metadata = metadata;
  } else {
    payload.metadata = { admin_last_edited_at: new Date().toISOString() };
  }

  let gridBefore: any = null;
  const deactivatingExistingProduct = !!id && payload.is_active === false;
  if (deactivatingExistingProduct) {
    try {
      gridBefore = await basketGridList();
    } catch (error) {
      console.error("basket_default_grid_read_failed", String((error as any)?.message || error));
    }
  }

  let uploadedImagePath: string | null = null;
  if (input.image_upload !== undefined && input.image_upload !== null) {
    const decodedImage = decodeProductImageUpload(input.image_upload);
    if ("status" in decodedImage) return decodedImage;
    const fileExtension = decodedImage.contentType === "image/webp" ? "webp" : "jpg";
    uploadedImagePath = "admin-products/" + crypto.randomUUID() + "." + fileExtension;
    const storage = db.storage.from("product-images");
    const upload = await storage.upload(
      uploadedImagePath,
      new Blob([decodedImage.bytes], { type: decodedImage.contentType }),
      { contentType: decodedImage.contentType, cacheControl: "31536000", upsert: false },
    );
    if (upload.error) throw upload.error;
    payload.image_url = storage.getPublicUrl(uploadedImagePath).data.publicUrl;
  }

  let savedProduct: any;
  try {
    const query = id
      ? db.from("products").update(payload).eq("id", id)
      : db.from("products").insert({ ...payload, is_active: input.is_active !== false });
    const result = await query.select(PRODUCT_COLUMNS).single();
    if (result.error) throw result.error;
    savedProduct = result.data;
  } catch (error) {
    if (uploadedImagePath) {
      const cleanup = await db.storage.from("product-images").remove([uploadedImagePath]);
      if (cleanup.error) console.error("site-admin-v1 product image cleanup failed", uploadedImagePath, cleanup.error);
    }
    throw error;
  }
  const adjustment = deactivatingExistingProduct && gridBefore
    ? await reassignBasketDefaultsForInactiveProduct(id, gridBefore)
    : { changes: 0, warning: false };
  const stockResult = await db.from("storefront_product_sellable_stock_v1")
    .select("sellable_stock,is_active")
    .eq("product_id", String(savedProduct.id))
    .maybeSingle();
  if (stockResult.error) throw stockResult.error;
  savedProduct = {
    ...savedProduct,
    sellable_stock: stockResult.data?.is_active === true
      ? Math.max(0, Number(stockResult.data.sellable_stock || 0))
      : 0,
  };
  return {
    product: savedProduct,
    default_product_changes: adjustment.changes,
    default_adjustment_warning: adjustment.warning,
  };
}

async function productSetMostSold(input: any) {
  const id = uuid(input.id ?? input.product_id);
  const isMostSold = input.is_most_sold;
  if (!id || typeof isMostSold !== "boolean") {
    return { status: 400, error: "invalid_most_sold_status", message: "Produto ou situação inválida." };
  }

  const current = await db.from("products").select("id,name,tags").eq("id", id).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };

  const tags = (Array.isArray(current.data.tags) ? current.data.tags : [])
    .map((tag: unknown) => clean(tag, 60)).filter(Boolean).filter((tag: string) => !isMostSoldTag(tag)).slice(0, 40);
  if (isMostSold && tags.length < 40) tags.push(MOST_SOLD_TAG);
  const metadata = await adminProductMetadataForEdit(id);
  if (!metadata) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };

  const result = await db.from("products")
    .update({ storefront_featured: isMostSold, tags, metadata })
    .eq("id", id)
    .select("id,name,storefront_featured,tags")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };
  return { product: result.data };
}

// Quando um produto da composição é desativado, a quantidade dele em cada cesta passa para
// o substituto mais parecido da mesma sessão (ativo, com saldo, preço mais próximo).
// Sem substituto disponível, nada muda e o Admin recebe um aviso.
async function reassignBasketDefaultsForInactiveProduct(id: string, gridBefore: any) {
  if (!Array.isArray(gridBefore?.types) || !Array.isArray(gridBefore?.baskets)) {
    return { changes: 0, warning: false };
  }
  const hasQuantity = (option: any) => Object.values(option?.quantities || {}).some((quantity: any) => Number(quantity || 0) > 0);
  const affected = gridBefore.types.filter((type: any) =>
    (type.options || []).some((option: any) => String(option.product_id) === id && hasQuantity(option))
  );
  if (!affected.length) return { changes: 0, warning: false };

  const candidateIds = [...new Set(affected.flatMap((type: any) =>
    (type.options || []).map((option: any) => String(option.product_id || ""))
      .filter((productId: string) => productId && productId !== id)
  ))];
  const sellableStock = new Map<string, number>();
  if (candidateIds.length) {
    try {
      const stockResult = await db.from("storefront_product_sellable_stock_v1")
        .select("product_id,sellable_stock,is_active")
        .in("product_id", candidateIds);
      if (!stockResult.error) {
        (stockResult.data || []).forEach((row: any) => {
          sellableStock.set(String(row.product_id), row.is_active === true
            ? Math.max(0, Number(row.sellable_stock || 0))
            : 0);
        });
      }
    } catch (_) {
      // Use regular product stock if the sellable-stock view is unavailable.
    }
  }

  let changes = 0;
  let unresolved = false;
  const updatedTypes = gridBefore.types.map((type: any) => {
    const oldOption = (type.options || []).find((option: any) => String(option.product_id) === id);
    if (!oldOption || !hasQuantity(oldOption)) return type;
    const oldProduct = oldOption.product || {};
    const referencePrice = Number(oldProduct.effective_price_cents ?? productPriceCents(oldProduct));
    const stockFor = (option: any) => sellableStock.has(String(option.product_id))
      ? Number(sellableStock.get(String(option.product_id)) || 0)
      : Math.max(0, Number(option.product?.sellable_stock ?? option.product?.stock ?? 0));
    const candidates = (type.options || [])
      .filter((option: any) => String(option.product_id) !== id && option.product?.is_active === true && stockFor(option) > 0)
      .sort((a: any, b: any) => {
        const aPrice = Number(a.product?.effective_price_cents ?? productPriceCents(a.product || {}));
        const bPrice = Number(b.product?.effective_price_cents ?? productPriceCents(b.product || {}));
        return Math.abs(aPrice - referencePrice) - Math.abs(bPrice - referencePrice)
          || stockFor(b) - stockFor(a)
          || String(a.product?.name || "").localeCompare(String(b.product?.name || ""), "pt-BR");
      });
    const replacement = candidates[0];
    if (!replacement) {
      unresolved = true;
      return type;
    }
    changes++;
    const replacementId = String(replacement.product_id);
    return {
      ...type,
      options: (type.options || []).map((option: any) => {
        const productId = String(option.product_id);
        if (productId === id) {
          return { ...option, quantities: Object.fromEntries(Object.keys(option.quantities || {}).map((basketId) => [basketId, 0])) };
        }
        if (productId !== replacementId) return option;
        const quantities = { ...(option.quantities || {}) };
        for (const [basketId, quantity] of Object.entries(oldOption.quantities || {})) {
          quantities[basketId] = Math.min(999, Number(quantities[basketId] || 0) + Number(quantity || 0));
        }
        return { ...option, quantities };
      }),
    };
  });

  if (changes > 0) {
    try {
      const basketPrices = Object.fromEntries(gridBefore.baskets.map((basket: any) => [
        String(basket.id).toLowerCase(),
        Number(basket.default_price_cents || 0),
      ]));
      const saved = await basketGridSave({ types: updatedTypes, basket_prices: basketPrices }, {
        operator: "Ajuste automático (produto desativado)",
        source: "product_deactivated",
      });
      if (saved?.error || saved?.status >= 400) {
        console.error("basket_default_adjustment_failed", saved?.error || saved?.message || "unknown");
        return { changes, warning: true };
      }
    } catch (error) {
      console.error("basket_default_adjustment_failed", String((error as any)?.message || error));
      return { changes, warning: true };
    }
  }
  return { changes, warning: unresolved };
}

async function productSetActive(input: any) {
  const id = uuid(input.id ?? input.product_id);
  if (!id || typeof input.is_active !== "boolean") {
    return { status: 400, error: "invalid_product_status", message: "Produto ou situação inválida." };
  }
  const metadata = await adminProductMetadataForEdit(id);
  if (!metadata) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };

  let gridBefore: any = null;
  if (input.is_active === false) {
    try {
      gridBefore = await basketGridList();
    } catch (error) {
      console.error("basket_default_grid_read_failed", String((error as any)?.message || error));
    }
  }
  const result = await db.from("products")
    .update({ is_active: input.is_active, metadata })
    .eq("id", id)
    .select("id,name,is_active")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: 404, error: "product_not_found", message: "Produto não encontrado." };

  const adjustment = input.is_active === false && gridBefore
    ? await reassignBasketDefaultsForInactiveProduct(id, gridBefore)
    : { changes: 0, warning: false };
  return {
    product: result.data,
    default_product_changes: adjustment.changes,
    default_adjustment_warning: adjustment.warning,
  };
}

async function basketList(status = "active") {
  const templateQuery = db.from("basket_templates")
    .select("id,name,description,image_url,is_active,sort_order,base_price,category_id,subcategory_id")
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (status === "active") templateQuery.eq("is_active", true);
  else if (status === "inactive") templateQuery.eq("is_active", false);
  const templates = await templateQuery;
  if (templates.error) throw templates.error;
  const basketIds = (templates.data || []).map((basket: any) => String(basket.id));
  const moldMetadataPromise = basketIds.length
    ? db.from("basket_molds").select("basket_id,metadata").in("basket_id", basketIds)
    : Promise.resolve({ data: [], error: null } as any);
  const [categoriesResult, sharedItemsResult, moldMetadataResult] = await Promise.all([
    db.from("basket_categories").select("id,slug"),
    db.from("basket_mold_shared_items").select("id,label").eq("scope", "cestas-completas"),
    moldMetadataPromise,
  ]);
  if (categoriesResult.error) throw categoriesResult.error;
  if (sharedItemsResult.error) throw sharedItemsResult.error;
  if (moldMetadataResult.error) throw moldMetadataResult.error;
  const categorySlugById = new Map((categoriesResult.data || []).map((category: any) => [String(category.id), String(category.slug || "")]));
  const sharedItemByLabel = new Map((sharedItemsResult.data || []).map((item: any) => [String(item.label), item]));
  const moldMetadataByBasket = new Map((moldMetadataResult.data || []).map((mold: any) => [String(mold.basket_id), mold.metadata || {}]));
  const editors = await mapLimit(templates.data || [], 5, async (basket: any) => {
    const result = await db.rpc("basket_mold_editor_v1", { p_basket_id: basket.id });
    return { basket, editor: result.error ? null : result.data };
  });
  const valid = editors.filter(Boolean) as Array<{ basket: any; editor: any }>;
  const ids = [...new Set(valid.flatMap(({ editor }) => (editor?.positions || []).flatMap((position: any) => (position.options || []).map((option: any) => option.product_id))))];
  let productById = new Map<string, any>();
  if (ids.length) {
    const productIdBatches = Array.from(
      { length: Math.ceil(ids.length / 80) },
      (_, index) => ids.slice(index * 80, (index + 1) * 80),
    );
    const productRowsByBatch = await mapLimit(productIdBatches, 4, async (batch: string[]) => {
      const result = await db.from("products").select(PRODUCT_COLUMNS).in("id", batch);
      if (result.error) throw result.error;
      return result.data || [];
    });
    productById = new Map(productRowsByBatch.flat().map((product: any) => [String(product.id), product]));
  }
  const manualReviewResult = await db.rpc("basket_mold_manual_replacement_review_v1", {
    p_basket_ids: (templates.data || []).map((basket: any) => basket.id),
  });
  if (manualReviewResult.error) throw manualReviewResult.error;
  const manualReviewByOption = new Map<string, string>(
    (Array.isArray(manualReviewResult.data) ? manualReviewResult.data : []).map((row: any) => [
      String(row.position_id) + ":" + String(row.product_id),
      String(row.reason || "manual_review_required"),
    ] as [string, string]),
  );

  const baskets = valid.map(({ basket, editor: rawEditor }) => {
    const editor = rawEditor || {};
    const shareableCategory = categorySlugById.get(String(basket.category_id)) === "cestas-completas";
    const positions = (editor.positions || []).slice().sort((a: any, b: any) => Number(a.sort_order || 0) - Number(b.sort_order || 0)).map((position: any) => {
      const sharedItem = shareableCategory ? sharedItemByLabel.get(String(position.label || "")) : null;
      return {
        id: position.position_id,
        label: position.label,
        quantity: Number(position.quantity || 0),
        sort_order: Number(position.sort_order || 0),
        metadata: position.metadata || {},
        shared_item_id: sharedItem?.id || null,
        options: (position.options || []).slice().sort((a: any, b: any) => Number(a.sort_order || 0) - Number(b.sort_order || 0)).map((option: any) => {
          const product = productById.get(String(option.product_id)) || {};
          const manualReason = manualReviewByOption.get(String(position.position_id) + ":" + String(option.product_id));
          return {
            option_id: option.option_id,
            product_id: option.product_id,
            sort_order: Number(option.sort_order || 0),
            metadata: manualReason
              ? { ...(option.metadata || {}), manual_replacement_required: true, manual_replacement_reason: manualReason }
              : option.metadata || {},
            product: { ...product, effective_price_cents: productPriceCents(product) },
          };
        }),
      };
    });
    const productTotal = positions.reduce((sum: number, position: any) => {
      const defaultProduct = position.options[0]?.product;
      return sum + Math.round(Number(defaultProduct?.effective_price_cents || 0) * position.quantity);
    }, 0);
    const conditionalApplied = editor.conditional_hidden_enabled && editor.conditional_hidden_product_id && positions.some((position: any) =>
      String(position.options[0]?.product_id) === String(editor.conditional_hidden_product_id) && position.quantity > 0
    ) ? cents(editor.conditional_hidden_adjustment) : 0;
    const hiddenAdjustment = cents(editor.hidden_adjustment);
    return {
      id: basket.id,
      name: basket.name,
      description: basket.description || "",
      image_url: basket.image_url || "",
      is_active: basket.is_active,
      shareable: shareableCategory,
      mold_id: editor.mold_id,
      public_composition_count: Number(editor.public_composition_count || 1),
      hidden_adjustment_cents: hiddenAdjustment,
      conditional_hidden_enabled: editor.conditional_hidden_enabled === true,
      conditional_hidden_product_id: editor.conditional_hidden_product_id || null,
      conditional_hidden_adjustment_cents: cents(editor.conditional_hidden_adjustment),
      display_price_cents: basketFixedPriceCents(moldMetadataByBasket.get(String(basket.id)))
        ?? Math.max(0, productTotal + hiddenAdjustment + conditionalApplied),
      positions,
    };
  });
  return { baskets };
}

async function basketGridProductMap(productIds: string[]) {
  const productById = new Map<string, any>();
  if (productIds.length) {
    const productIdBatches = Array.from(
      { length: Math.ceil(productIds.length / 80) },
      (_, index) => productIds.slice(index * 80, (index + 1) * 80),
    );
    const [productsByBatch, stockByBatch, checkoutStockByBatch] = await Promise.all([
      mapLimit(productIdBatches, 4, async (batch: string[]) => {
        const result = await db.from("products").select(PRODUCT_COLUMNS).in("id", batch);
        if (result.error) throw result.error;
        return result.data || [];
      }),
      mapLimit(productIdBatches, 4, async (batch: string[]) => {
        const result = await db.from("storefront_product_sellable_stock_v1")
          .select("product_id,sellable_stock,is_active,price,validity_date")
          .in("product_id", batch);
        if (result.error) throw result.error;
        return result.data || [];
      }),
      mapLimit(productIdBatches, 4, async (batch: string[]) => {
        const result = await db.from("storefront_ean_sellable_stock_v1")
          .select("product_id,is_active,stock_authority,loose_sellable_stock,ean_sellable_stock")
          .in("product_id", batch);
        if (result.error) throw result.error;
        return result.data || [];
      }),
    ]);
    const websiteById = new Map(stockByBatch.flat().map((row: any) => [String(row.product_id), row]));
    const checkoutById = new Map(checkoutStockByBatch.flat().map((row: any) => [String(row.product_id), row]));
    const today = todayInCuiaba();
    productsByBatch.flat().forEach((product: any) => {
      const id = String(product.id);
      const availability = basketSellableStock(websiteById.get(id), checkoutById.get(id), today);
      productById.set(id, { ...product, sellable_stock: availability.quantity,
        basket_stock_reason: availability.reason, effective_price_cents: productPriceCents(product) });
    });
  }
  return productById;
}

// Refaz as cestas ativas no site a partir da grade (o mesmo passo que o Salvar do Admin dá no final).
async function basketPublicSync() {
  const synced = await db.rpc("site_admin_sync_basket_grid_public_projection_v1");
  if (synced.error) {
    return { status: 409, error: "basket_public_sync_failed", message: "Não foi possível refazer as cestas no site agora. Tente de novo em instantes." };
  }
  return { synced: true, ...(synced.data && typeof synced.data === "object" ? synced.data : {}) };
}

// O que o site público mostra de cada cesta ativa: preço de hoje e diferenças em relação à grade.
// Se a leitura falhar, a grade abre normalmente, só sem essa conferência.
async function basketPublicChecks(baskets: any[], moldByBasket: Map<string, any>, types: any[]) {
  const result = new Map<string, any>();
  if (!baskets.length) return result;
  try {
    const moldIds = baskets.map((basket: any) => String(moldByBasket.get(String(basket.id))?.id || "")).filter(Boolean);
    const positionsResult = await db.from("basket_mold_positions").select("id,mold_id,quantity,metadata").in("mold_id", moldIds);
    if (positionsResult.error) throw positionsResult.error;
    const positions = positionsResult.data || [];
    const positionIds = positions.map((row: any) => String(row.id));
    const options: any[] = [];
    for (let from = 0; positionIds.length; from += 1000) {
      const page = await db.from("basket_mold_position_options")
        .select("position_id,product_id,sort_order,metadata")
        .in("position_id", positionIds)
        .order("position_id", { ascending: true }).order("sort_order", { ascending: true })
        .range(from, from + 999);
      if (page.error) throw page.error;
      options.push(...(page.data || []));
      if ((page.data || []).length < 1000) break;
    }
    let sitePrices = new Map<string, number>();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(SUPABASE_URL.replace(/\/+$/, "") + "/functions/v1/storefront-v2?action=home_catalog_cards", {
        headers: { Origin: "https://donaantonia.com.br" }, signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const data = await response.json();
        sitePrices = new Map((data?.baskets || []).map((card: any) => [String(card.id), Number(card.display_price_cents)]));
      }
    } catch (_) { /* sem o preço do site, a conferência de produtos continua valendo */ }
    for (const basket of baskets) {
      const id = String(basket.id);
      const moldId = String(moldByBasket.get(id)?.id || "");
      const basketPositions = positions.filter((row: any) => String(row.mold_id) === moldId);
      const ids = new Set(basketPositions.map((row: any) => String(row.id)));
      const siteQuantities = publicQuantitiesFromMold(basketPositions, options.filter((row: any) => ids.has(String(row.position_id))));
      const price = sitePrices.get(id);
      result.set(id, {
        site_price_cents: Number.isFinite(price) ? price : null,
        site_differences: comparePublicComposition(types, id, siteQuantities),
        site_checked: true,
      });
    }
  } catch (error) {
    console.error("basket_public_check_failed", String((error as Error)?.message || error).slice(0, 200));
  }
  return result;
}

async function basketGridList(options: { publicCheck?: boolean } = {}) {
  const categoryResult = await db.from("basket_categories").select("id").eq("slug", "cestas-completas").maybeSingle();
  if (categoryResult.error) throw categoryResult.error;
  if (!categoryResult.data) return { baskets: [], types: [], basket_drafts_enabled: true };

  const templatesResult = await db.from("basket_templates")
    .select("id,name,sort_order,is_active")
    .eq("category_id", categoryResult.data.id)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (templatesResult.error) throw templatesResult.error;
  const templateRows = templatesResult.data || [];
  if (!templateRows.length) return { baskets: [], types: [], basket_drafts_enabled: true };

  const moldResult = await db.from("basket_molds")
    .select("id,basket_id,hidden_adjustment,metadata,conditional_hidden_enabled,conditional_hidden_product_id,conditional_hidden_adjustment")
    .in("basket_id", templateRows.map((row: any) => row.id));
  if (moldResult.error) throw moldResult.error;
  const moldByBasket = new Map((moldResult.data || []).map((row: any) => [String(row.basket_id), row]));
  const baskets = templateRows.filter((row: any) => {
    const mold: any = moldByBasket.get(String(row.id));
    return !!mold && (row.is_active === true || mold.metadata?.site_admin_basket_grid_draft === true);
  });
  const basketIds = baskets.map((row: any) => String(row.id));
  if (!basketIds.length) return { baskets: [], types: [], basket_drafts_enabled: true };

  const pageSize = 500;
  const readAllPages = async (buildPage: (from: number, to: number) => any) => {
    const rows: any[] = [];
    for (let from = 0; ; from += pageSize) {
      const result = await buildPage(from, from + pageSize - 1);
      if (result.error) throw result.error;
      const page = result.data || [];
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  };
  const [typesResult, optionRows, quantitiesResult, optionQuantityPages] = await Promise.all([
    db.from("site_basket_product_types").select("id,title,session_id,slot_order,sort_order,aisle_key").order("sort_order", { ascending: true }).order("title", { ascending: true }),
    readAllPages((from, to) => db.from("site_basket_product_type_options")
      .select("product_type_id,product_id,sort_order,metadata")
      .order("product_type_id", { ascending: true })
      .order("sort_order", { ascending: true })
      .order("product_id", { ascending: true })
      .range(from, to)),
    db.from("site_basket_product_type_quantities").select("product_type_id,basket_id,quantity").in("basket_id", basketIds),
    Promise.all(basketIds.map((basketId: string) => readAllPages((from, to) => db
      .from("site_basket_product_type_option_quantities")
      .select("product_type_id,product_id,basket_id,quantity")
      .eq("basket_id", basketId)
      .order("product_type_id", { ascending: true })
      .order("product_id", { ascending: true })
      .range(from, to)))),
  ]);
  if (typesResult.error) throw typesResult.error;
  if (quantitiesResult.error) throw quantitiesResult.error;

  const quantityRows = quantitiesResult.data || [];
  const optionQuantityRows = optionQuantityPages.flat();
  const productIds = [...new Set(optionRows.map((row: any) => String(row.product_id)))];
  const productById = await basketGridProductMap(productIds);

  const optionQuantitiesByProduct = new Map<string, Record<string, number>>();
  optionQuantityRows.forEach((row: any) => {
    const key = String(row.product_type_id) + ":" + String(row.product_id);
    const quantities = optionQuantitiesByProduct.get(key) || {};
    quantities[String(row.basket_id)] = Number(row.quantity || 0);
    optionQuantitiesByProduct.set(key, quantities);
  });

  const optionsByType = new Map<string, any[]>();
  optionRows.forEach((row: any) => {
    const typeId = String(row.product_type_id);
    const options = optionsByType.get(typeId) || [];
    const quantities = optionQuantitiesByProduct.get(typeId + ":" + String(row.product_id)) || {};
    options.push({
      product_id: String(row.product_id),
      sort_order: Number(row.sort_order || 0),
      metadata: row.metadata || {},
      quantities,
      product: productById.get(String(row.product_id)) || {},
    });
    optionsByType.set(typeId, options);
  });
  const quantitiesByType = new Map<string, Record<string, number>>();
  quantityRows.forEach((row: any) => {
    const typeId = String(row.product_type_id);
    const quantities = quantitiesByType.get(typeId) || {};
    quantities[String(row.basket_id)] = Number(row.quantity || 0);
    quantitiesByType.set(typeId, quantities);
  });
  const types = (typesResult.data || []).map((row: any) => {
    const type = {
      id: String(row.id),
      title: String(row.title || ""),
      session_id: String(row.session_id || row.id),
      slot_order: Number(row.slot_order || 1),
      sort_order: Number(row.sort_order || 0),
      aisle_key: row.aisle_key ? String(row.aisle_key) : null,
      options: optionsByType.get(String(row.id)) || [],
      quantities: quantitiesByType.get(String(row.id)) || {},
    };
    return { ...type, version: basketGridTypeVersion(type) };
  });
  const basketsWithPrices = baskets.map((row: any) => {
    const mold: any = moldByBasket.get(String(row.id)) || {};
    const productTotalCents = types.reduce((total: number, type: any) => total + (type.options || []).reduce((subtotal: number, option: any) => {
      const quantity = Number(option.quantities?.[String(row.id)] || 0);
      const price = Number(option.product?.effective_price_cents || 0);
      return subtotal + (quantity > 0 ? Math.round(price * quantity) : 0);
    }, 0), 0);
    const conditionalApplied = mold.conditional_hidden_enabled === true
      && mold.conditional_hidden_product_id
      && types.some((type: any) => (type.options || []).some((option: any) =>
        Number(option.quantities?.[String(row.id)] || 0) > 0
        && String(option.product_id) === String(mold.conditional_hidden_product_id)
      ))
      ? cents(mold.conditional_hidden_adjustment)
      : 0;
    const defaultPriceCents = basketFixedPriceCents(mold.metadata) ?? Math.max(0,
      productTotalCents + cents(mold.hidden_adjustment) + conditionalApplied
    );
    return {
      id: String(row.id),
      name: String(row.name || ""),
      sort_order: Number(row.sort_order || 0),
      is_active: row.is_active === true,
      default_price_cents: defaultPriceCents,
      price_version: basketGridPriceVersion(defaultPriceCents),
    };
  });
  if (options.publicCheck) {
    const activeBaskets = basketsWithPrices.filter((basket: any) => basket.is_active === true);
    const checks = await basketPublicChecks(activeBaskets, moldByBasket, types);
    basketsWithPrices.forEach((basket: any) => {
      const check = checks.get(String(basket.id));
      if (check) Object.assign(basket, check);
    });
  }
  // Corredores do site. Se a leitura falhar, a grade abre sem o campo de corredor
  // (e o Admin não envia corredores, então nada salvo é apagado).
  let aisles: Array<{ key: string; title: string }> | undefined;
  try {
    const aislesResult = await db.from("site_basket_aisles").select("key,title,sort_order").order("sort_order", { ascending: true });
    if (!aislesResult.error) aisles = (aislesResult.data || []).map((row: any) => ({ key: String(row.key), title: String(row.title || "") }));
  } catch (_) {
    aisles = undefined;
  }
  return { baskets: basketsWithPrices, types, ...(aisles ? { aisles } : {}), basket_drafts_enabled: true };
}


type BasketGridSaveContext = { operator?: string; source?: string };

async function basketGridSave(input: any, context: BasketGridSaveContext = {}) {
  let inputTypes = Array.isArray(input.types) ? input.types : null;
  if (!inputTypes?.length) return { status: 400, error: "basket_grid_types_required", message: "Adicione pelo menos uma sessão de produtos." };

  const grid = await basketGridList();
  const knownBasketIds = new Set(grid.baskets.map((basket: any) => String(basket.id).toLowerCase()));
  const basketIdByKey = new Map(grid.baskets.map((basket: any) => [String(basket.id).toLowerCase(), String(basket.id)]));
  if (!knownBasketIds.size) return { status: 409, error: "basket_grid_baskets_missing", message: "Não há cestas configuradas para editar." };

  // Com "base", o Admin informa a versão de cada sessão e preço que carregou. A gravação
  // mescla por sessão: o que outra pessoa salvou nesse meio-tempo é preservado e só há
  // conflito quando os dois mexeram na mesma sessão ou no mesmo preço.
  let keptRemote = 0;
  if (input.base && typeof input.base === "object" && !Array.isArray(input.base)) {
    const merged = mergeBasketGrid(grid, { types: inputTypes, basket_prices: input.basket_prices }, input.base);
    if (merged.conflicts.length) {
      const names = merged.conflicts.slice(0, 5).map((conflict: any) => "“" + conflict.title + "”").join(", ");
      return {
        status: 409,
        error: "basket_grid_conflict",
        conflicts: merged.conflicts,
        message: "Outra pessoa salvou mudanças em " + names + " depois que você abriu a tela. Nada foi gravado. Atualize a grade para ver a versão atual e refaça sua alteração nessas sessões.",
      };
    }
    inputTypes = merged.types;
    input = { ...input, types: merged.types, basket_prices: merged.basket_prices };
    keptRemote = merged.kept_remote;
    if (!inputTypes.length) return { status: 400, error: "basket_grid_types_required", message: "Adicione pelo menos uma sessão de produtos." };
  }

  const normalized = [] as Array<Record<string, any>>;
  const gridAisles = (grid as any).aisles as Array<{ key: string }> | undefined;
  const aisleKeys = new Set((gridAisles || []).map((aisle: any) => String(aisle.key)));
  const typeIds = new Set<string>();
  const sessionIds = new Set<string>();
  for (const type of inputTypes) {
    const rawId = type?.id;
    const typeId = rawId == null || rawId === "" ? crypto.randomUUID() : uuid(rawId);
    const title = clean(type?.title, 180);
    const rawSessionId = type?.session_id;
    const sessionId = rawSessionId == null || rawSessionId === "" ? typeId : uuid(rawSessionId);
    const rawOptionInput = Array.isArray(type?.options) ? type.options : null;
    const rawQuantities = type?.quantities && typeof type.quantities === "object" && !Array.isArray(type.quantities) ? type.quantities : {};
    if (!typeId || !sessionId || !title || !rawOptionInput) {
      return { status: 400, error: "invalid_basket_grid_type", message: "Revise os títulos, as quantidades e os produtos de cada sessão." };
    }
    if (rawOptionInput.length > 500) return { status: 400, error: "basket_grid_too_many_options", message: "Uma sessão pode ter até 500 produtos." };
    if (typeIds.has(typeId)) return { status: 400, error: "duplicate_basket_grid_type", message: "Há sessões repetidas na grade." };
    if (sessionIds.has(sessionId)) return { status: 400, error: "duplicate_basket_grid_session", message: "Cada sessão deve aparecer uma única vez. Atualize a grade antes de salvar." };
    typeIds.add(typeId);
    sessionIds.add(sessionId);

    const optionInputs: Array<Record<string, any>> = [];
    const productIds = new Set<string>();
    for (const option of rawOptionInput) {
      const productId = uuid(option?.product_id);
      if (!productId || productIds.has(productId)) {
        return { status: 400, error: "invalid_basket_grid_option", message: "Remova produtos inválidos ou repetidos da sessão." };
      }
      productIds.add(productId);
      const rawMetadata = option?.metadata && typeof option.metadata === "object" && !Array.isArray(option.metadata) ? option.metadata : {};
      const metadata = { ...rawMetadata };
      delete metadata.preferred;
      delete metadata.base_quantity;
      delete metadata.quantities;
      delete metadata.basket_quantities;
      // Papel do produto no site: "troca" (padrão), "leve" (Leve também), "ambos" (troca e Leve também) ou "oculto".
      if (!["troca", "leve", "ambos", "oculto"].includes(String(metadata.site_role))) delete metadata.site_role;
      optionInputs.push({ product_id: productId, metadata });
    }
    // Substituto: outro produto da mesma sessão que entra no lugar quando este acabar.
    for (const option of optionInputs) {
      const substituteId = uuid(option.metadata.substitute_product_id);
      if (substituteId && substituteId !== option.product_id && productIds.has(substituteId)) option.metadata.substitute_product_id = substituteId;
      else delete option.metadata.substitute_product_id;
    }
    if (!optionInputs.length) return { status: 400, error: "basket_grid_session_products_required", message: "Cada sessão precisa ter ao menos um produto cadastrado." };

    const legacyDefault = uuid(type?.default_product_id)
      || optionInputs[0]?.product_id;
    let optionQuantityError = "";
    const options = optionInputs.map((option: any, index: number) => {
      const source = rawOptionInput[index];
      const rawOptionQuantities = source?.quantities && typeof source.quantities === "object" && !Array.isArray(source.quantities)
        ? source.quantities
        : null;
      const quantities: Record<string, number> = {};
      for (const [basketKey, basketId] of basketIdByKey) {
        let value: unknown = rawOptionQuantities
          ? (rawOptionQuantities[basketId] ?? rawOptionQuantities[basketKey] ?? 0)
          : (option.product_id === legacyDefault ? rawQuantities[basketId] ?? rawQuantities[basketKey] ?? 0 : 0);
        const quantity = integer(value, 0, 999);
        if (quantity === null) {
          optionQuantityError = "invalid_option_quantity";
          quantities[basketId] = 0;
        } else {
          quantities[basketId] = quantity;
        }
      }
      if (rawOptionQuantities) {
        const keys = Object.keys(rawOptionQuantities).map((key) => key.toLowerCase());
        if (keys.length !== knownBasketIds.size || keys.some((key) => !knownBasketIds.has(key))) {
          optionQuantityError = "invalid_option_quantity_map";
        }
      }
      return { ...option, quantities };
    });
    if (optionQuantityError) {
      return { status: 400, error: optionQuantityError, message: "Informe uma quantidade inteira de 0 a 999 para cada produto e cesta." };
    }

    const quantities: Record<string, number> = {};
    for (const basket of grid.baskets) {
      const basketId = String(basket.id);
      const quantity = options.reduce((sum: number, option: any) => sum + Number(option.quantities[basketId] || 0), 0);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 999) {
        return { status: 400, error: "invalid_basket_grid_quantity", message: "A soma das quantidades por sessão deve ficar entre 0 e 999 em cada cesta." };
      }
      const rawValue = rawQuantities[basketId] ?? rawQuantities[basketId.toLowerCase()];
      if (rawValue != null) {
        const declared = integer(rawValue, 0, 999);
        if (declared === null || declared !== quantity) {
          return { status: 400, error: "basket_grid_quantity_mismatch", message: "A quantidade total da sessão não corresponde à soma dos produtos. Atualize a página e tente novamente." };
        }
      }
      quantities[basketId] = quantity;
    }
    // Corredor da sessão no site. Sem o campo (Admin antigo, histórico), o corredor salvo não muda.
    const aisleKey = !gridAisles || !type || !Object.hasOwn(type, "aisle_key") || type.aisle_key === undefined
      ? undefined
      : (type.aisle_key && aisleKeys.has(String(type.aisle_key)) ? String(type.aisle_key) : null);
    normalized.push({ id: typeId, session_id: sessionId, slot_order: 1, title, aisle_key: aisleKey, options, quantities });
  }

  const basketPricesInput = input.basket_prices && typeof input.basket_prices === "object" && !Array.isArray(input.basket_prices)
    ? input.basket_prices
    : null;
  if (!basketPricesInput) return { status: 400, error: "basket_grid_price_invalid", message: "Informe um valor válido para cada cesta." };
  const basketPrices: Record<string, number> = {};
  for (const [basketId, value] of Object.entries(basketPricesInput)) {
    const normalizedBasketId = uuid(basketId);
    const priceCents = integer(value, 0, 100000000);
    if (!normalizedBasketId || priceCents === null) {
      return { status: 400, error: "basket_grid_price_invalid", message: "Informe um valor válido para cada cesta." };
    }
    basketPrices[normalizedBasketId.toLowerCase()] = priceCents;
  }
  if (Object.keys(basketPrices).length !== knownBasketIds.size
    || Object.keys(basketPrices).some((id) => !knownBasketIds.has(id.toLowerCase()))) {
    return { status: 400, error: "basket_grid_price_invalid", message: "Informe o preço de cada cesta exibida na grade." };
  }

  const activeBaskets = grid.baskets.filter((basket: any) => basket.is_active === true);
  const draftBaskets = grid.baskets.filter((basket: any) => basket.is_active !== true);
  if (!activeBaskets.length) {
    return { status: 409, error: "active_baskets_missing", message: "É preciso ter ao menos uma cesta ativa para salvar a composição." };
  }

  const activeIds = activeBaskets.map((basket: any) => String(basket.id));
  const activeRows = normalized.map((type) => ({
    ...type,
    quantities: Object.fromEntries(activeIds.map((id) => [id, Number(type.quantities?.[id] || 0)])),
    options: type.options.map((option: any) => ({
      product_id: option.product_id,
      metadata: option.metadata || {},
      quantities: Object.fromEntries(activeIds.map((id) => [id, Number(option.quantities?.[id] || 0)])),
    })),
  }));
  const activePrices = Object.fromEntries(activeBaskets.map((basket: any) => [
    String(basket.id).toLowerCase(),
    basketPrices[String(basket.id).toLowerCase()],
  ]));

  const operator = clean(context.operator, 120) || "Admin site Dona Antônia";
  const saved = await db.rpc("site_admin_save_basket_grid_with_prices_v2", {
    p_rows: activeRows,
    p_basket_prices: activePrices,
    p_operator: operator,
  });
  if (saved.error) throw saved.error;

  const typeIdsByAisle = new Map<string, string[]>();
  for (const type of normalized) {
    if (type.aisle_key === undefined) continue;
    const aisleKey = type.aisle_key || "";
    typeIdsByAisle.set(aisleKey, [...(typeIdsByAisle.get(aisleKey) || []), String(type.id)]);
  }
  for (const [aisleKey, ids] of typeIdsByAisle) {
    const aisleSaved = await db.from("site_basket_product_types").update({ aisle_key: aisleKey || null }).in("id", ids);
    if (aisleSaved.error) throw aisleSaved.error;
  }

  for (const basket of draftBaskets) {
    const positions = normalized.map((type, positionIndex) => ({
      label: type.title,
      quantity: Number(type.quantities?.[basket.id] || 0),
      sort_order: positionIndex,
      metadata: {
        site_basket_product_type_id: type.id,
        site_basket_product_session_id: type.session_id,
        site_basket_product_slot_order: 1,
      },
      options: type.options.map((option: any) => ({
        product_id: option.product_id,
        metadata: { ...(option.metadata || {}), base_quantity: Number(option.quantities?.[basket.id] || 0) },
      })),
    }));
    const result = await basketSave({
      basket_id: basket.id,
      target_price_cents: basketPrices[String(basket.id).toLowerCase()],
      positions,
      share_changes: [],
    });
    if (result?.error) {
      return { ...result, partial_save: true, message: result.message || "A composição das cestas ativas foi salva, mas houve erro ao salvar o rascunho “" + basket.name + "”." };
    }
  }

  if (draftBaskets.length) {
    const quantityRows = draftBaskets.flatMap((basket: any) => normalized.map((type) => ({
      product_type_id: type.id,
      basket_id: basket.id,
      quantity: Number(type.quantities?.[basket.id] || 0),
      updated_at: new Date().toISOString(),
    })));
    const quantitiesSaved = await db.from("site_basket_product_type_quantities")
      .upsert(quantityRows, { onConflict: "product_type_id,basket_id" });
    if (quantitiesSaved.error) throw quantitiesSaved.error;
    const optionQuantityRows = draftBaskets.flatMap((basket: any) => normalized.flatMap((type) => type.options.map((option: any) => ({
      product_type_id: type.id,
      product_id: option.product_id,
      basket_id: basket.id,
      quantity: Number(option.quantities?.[basket.id] || 0),
      updated_at: new Date().toISOString(),
    }))));
    if (optionQuantityRows.length) {
      const optionQuantitiesSaved = await db.from("site_basket_product_type_option_quantities")
        .upsert(optionQuantityRows, { onConflict: "product_type_id,product_id,basket_id" });
      if (optionQuantitiesSaved.error) throw optionQuantitiesSaved.error;
    }
  }

  const history = await recordBasketGridVersion(grid, normalized, basketPrices, operator, context.source || "editor");
  return {
    saved: true,
    kept_remote_changes: keptRemote,
    history_saved: history,
    result: { ...(saved.data || {}), draft_baskets_saved: draftBaskets.length },
  };
}

// Histórico da grade: cada gravação guarda a grade resultante, quem salvou e o que mudou.
// A tabela pode ainda não existir (migração pendente); nesse caso a gravação segue normal.
const BASKET_GRID_HISTORY_LIMIT = 200;

function basketGridSnapshot(types: any[], basketPrices: Record<string, number>, baskets: any[]) {
  return {
    types: types.map((type: any) => ({
      id: String(type.id),
      session_id: String(type.session_id || type.id),
      title: String(type.title || ""),
      ...(type.aisle_key === undefined ? {} : { aisle_key: type.aisle_key || null }),
      options: (type.options || []).map((option: any) => ({
        product_id: String(option.product_id),
        metadata: option.metadata || {},
        quantities: Object.fromEntries(Object.entries(option.quantities || {}).map(([id, quantity]) => [String(id).toLowerCase(), Number(quantity || 0)])),
      })),
    })),
    basket_prices: Object.fromEntries(Object.entries(basketPrices).map(([id, value]) => [String(id).toLowerCase(), Number(value || 0)])),
    baskets: baskets.map((basket: any) => ({ id: String(basket.id).toLowerCase(), name: String(basket.name || "") })),
  };
}

async function recordBasketGridVersion(before: any, savedTypes: any[], basketPrices: Record<string, number>, operator: string, source: string) {
  try {
    const existing = await db.from("site_basket_grid_versions").select("id").order("id", { ascending: false }).limit(1);
    if (existing.error) throw existing.error;
    const rows: any[] = [];
    if (!(existing.data || []).length) {
      // Primeira gravação: guarda também o estado anterior, para poder voltar a ele.
      const beforePrices = Object.fromEntries((before.baskets || []).map((basket: any) => [String(basket.id).toLowerCase(), Number(basket.default_price_cents || 0)]));
      rows.push({
        operator: "Estado anterior",
        source: "baseline",
        summary: { changed_sessions: [], sessions: (before.types || []).length },
        snapshot: basketGridSnapshot(before.types || [], beforePrices, before.baskets || []),
      });
    }
    const changed = basketGridChangedTitles(before, { types: savedTypes });
    const priceChanges = (before.baskets || [])
      .filter((basket: any) => Number(basket.default_price_cents || 0) !== Number(basketPrices[String(basket.id).toLowerCase()] ?? basket.default_price_cents ?? 0))
      .map((basket: any) => ({ name: String(basket.name || ""), from: Number(basket.default_price_cents || 0), to: Number(basketPrices[String(basket.id).toLowerCase()] || 0) }));
    rows.push({
      operator,
      source,
      summary: {
        changed_sessions: changed.slice(0, 40),
        changed_session_count: changed.length,
        price_changes: priceChanges,
        sessions: savedTypes.length,
        products: savedTypes.reduce((sum: number, type: any) => sum + (type.options || []).length, 0),
      },
      snapshot: basketGridSnapshot(savedTypes, basketPrices, before.baskets || []),
    });
    const inserted = await db.from("site_basket_grid_versions").insert(rows);
    if (inserted.error) throw inserted.error;
    const cutoff = await db.from("site_basket_grid_versions").select("id").order("id", { ascending: false }).range(BASKET_GRID_HISTORY_LIMIT, BASKET_GRID_HISTORY_LIMIT);
    const cutoffId = cutoff.error ? null : cutoff.data?.[0]?.id;
    if (cutoffId != null) await db.from("site_basket_grid_versions").delete().lte("id", cutoffId);
    return true;
  } catch (error) {
    console.error("basket_grid_history_failed", String((error as any)?.message || error));
    return false;
  }
}

async function basketGridHistoryList() {
  const result = await db.from("site_basket_grid_versions")
    .select("id,created_at,operator,source,summary")
    .order("id", { ascending: false })
    .limit(40);
  if (result.error) {
    console.error("basket_grid_history_list_failed", result.error.message || result.error);
    return { versions: [], history_available: false };
  }
  return { versions: result.data || [], history_available: true };
}

async function basketGridHistoryGet(input: any) {
  const id = integer(input.id, 1, Number.MAX_SAFE_INTEGER);
  if (id === null) return { status: 400, error: "invalid_basket_grid_version", message: "Versão inválida." };
  const result = await db.from("site_basket_grid_versions")
    .select("id,created_at,operator,source,summary,snapshot")
    .eq("id", id)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: 404, error: "basket_grid_version_not_found", message: "Essa versão não existe mais." };
  const productIds = [...new Set((result.data.snapshot?.types || []).flatMap((type: any) =>
    (type.options || []).map((option: any) => String(option.product_id))))] as string[];
  const productById = await basketGridProductMap(productIds);
  return { version: result.data, products: Object.fromEntries(productById) };
}


async function cleanupBasketGridDraft(basketId: string) {
  const moldResult = await db.from("basket_molds").select("id").eq("basket_id", basketId);
  if (moldResult.error) throw moldResult.error;
  const moldIds = (moldResult.data || []).map((row: any) => String(row.id));
  if (moldIds.length) {
    const positionResult = await db.from("basket_mold_positions").select("id").in("mold_id", moldIds);
    if (positionResult.error) throw positionResult.error;
    const positionIds = (positionResult.data || []).map((row: any) => String(row.id));
    if (positionIds.length) {
      const deleteOptions = await db.from("basket_mold_position_options").delete().in("position_id", positionIds);
      if (deleteOptions.error) throw deleteOptions.error;
      const deletePositions = await db.from("basket_mold_positions").delete().in("id", positionIds);
      if (deletePositions.error) throw deletePositions.error;
    }
    const deleteMolds = await db.from("basket_molds").delete().in("id", moldIds);
    if (deleteMolds.error) throw deleteMolds.error;
  }
  const itemResult = await db.from("basket_template_items").select("id").eq("basket_id", basketId);
  if (itemResult.error) throw itemResult.error;
  const itemIds = (itemResult.data || []).map((row: any) => String(row.id));
  if (itemIds.length) {
    const deleteAlternatives = await db.from("basket_template_item_alternatives").delete().in("template_item_id", itemIds);
    if (deleteAlternatives.error) throw deleteAlternatives.error;
    const deleteItems = await db.from("basket_template_items").delete().in("id", itemIds);
    if (deleteItems.error) throw deleteItems.error;
  }
  const deleteQuantities = await db.from("site_basket_product_type_quantities").delete().eq("basket_id", basketId);
  if (deleteQuantities.error) throw deleteQuantities.error;
  const deleteBasket = await db.from("basket_templates").delete().eq("id", basketId);
  if (deleteBasket.error) throw deleteBasket.error;
}

async function basketGridCreate(input: any) {
  const rawName = String(input?.name || "").trim();
  const name = clean(rawName, 120);
  const sourceBasketId = uuid(input?.source_basket_id);
  if (!name || rawName.length > 120 || !sourceBasketId) {
    return { status: 400, error: "invalid_basket_draft", message: "Informe um nome de até 120 caracteres e uma cesta válida para copiar." };
  }

  const categoryResult = await db.from("basket_categories").select("id").eq("slug", "cestas-completas").maybeSingle();
  if (categoryResult.error) throw categoryResult.error;
  if (!categoryResult.data) return { status: 404, error: "basket_category_not_found", message: "Categoria de cestas não encontrada." };

  const sourceResult = await db.from("basket_templates")
    .select("id,description,image_url,base_price,rules,hidden_adjustment,category_id,subcategory_id,is_whatsapp_active")
    .eq("id", sourceBasketId)
    .eq("category_id", categoryResult.data.id)
    .eq("is_active", true)
    .maybeSingle();
  if (sourceResult.error) throw sourceResult.error;
  if (!sourceResult.data) return { status: 400, error: "invalid_basket_source", message: "Escolha uma cesta ativa para copiar." };
  const source = sourceResult.data;

  const [namesResult, orderResult, moldResult] = await Promise.all([
    db.from("basket_templates").select("name").eq("category_id", categoryResult.data.id),
    db.from("basket_templates").select("sort_order").eq("category_id", categoryResult.data.id).order("sort_order", { ascending: false }).limit(1).maybeSingle(),
    db.from("basket_molds")
      .select("id,hidden_adjustment,public_composition_count,metadata,conditional_hidden_enabled,conditional_hidden_product_id,conditional_hidden_adjustment")
      .eq("basket_id", sourceBasketId)
      .maybeSingle(),
  ]);
  if (namesResult.error) throw namesResult.error;
  if (orderResult.error) throw orderResult.error;
  if (moldResult.error) throw moldResult.error;
  if ((namesResult.data || []).some((row: any) => String(row.name || "").trim().toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
    return { status: 409, error: "basket_name_exists", message: "Já existe uma cesta com esse nome." };
  }
  if (!moldResult.data) return { status: 400, error: "invalid_basket_source", message: "A cesta escolhida não possui composição para copiar." };
  const sourceMold = moldResult.data;

  const [positionsResult, quantitiesResult, optionQuantitiesResult, itemsResult] = await Promise.all([
    db.from("basket_mold_positions").select("id,label,quantity,sort_order,metadata").eq("mold_id", sourceMold.id).order("sort_order", { ascending: true }),
    db.from("site_basket_product_type_quantities").select("product_type_id,quantity").eq("basket_id", sourceBasketId),
    db.from("site_basket_product_type_option_quantities").select("product_type_id,product_id,quantity").eq("basket_id", sourceBasketId),
    db.from("basket_template_items")
      .select("id,product_id,quantity,removable,quantity_editable,min_quantity,max_quantity,substitution_group,pricing_rule,sort_order,remove_unit_delta,add_unit_delta")
      .eq("basket_id", sourceBasketId)
      .order("sort_order", { ascending: true }),
  ]);
  if (positionsResult.error) throw positionsResult.error;
  if (quantitiesResult.error) throw quantitiesResult.error;
  if (optionQuantitiesResult.error) throw optionQuantitiesResult.error;
  if (itemsResult.error) throw itemsResult.error;
  const sourcePositions = positionsResult.data || [];
  const sourceItems = itemsResult.data || [];
  if (!sourcePositions.length) return { status: 400, error: "empty_basket_source", message: "A cesta escolhida não tem itens para copiar." };

  const positionIds = sourcePositions.map((row: any) => String(row.id));
  const itemIds = sourceItems.map((row: any) => String(row.id));
  const [optionsResult, alternativesResult] = await Promise.all([
    positionIds.length
      ? db.from("basket_mold_position_options").select("position_id,product_id,sort_order,metadata").in("position_id", positionIds).order("sort_order", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    itemIds.length
      ? db.from("basket_template_item_alternatives").select("template_item_id,product_id,priority,is_active").in("template_item_id", itemIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (optionsResult.error) throw optionsResult.error;
  if (alternativesResult.error) throw alternativesResult.error;
  const sourceOptions = optionsResult.data || [];
  if (sourcePositions.some((position: any) => !sourceOptions.some((option: any) => String(option.position_id) === String(position.id)))) {
    return { status: 400, error: "incomplete_basket_source", message: "A cesta escolhida tem uma posição sem produto vinculado." };
  }

  let newBasketId = "";
  try {
    const templateResult = await db.from("basket_templates").insert({
      sku: null,
      name,
      description: source.description,
      image_url: source.image_url,
      base_price: source.base_price,
      is_active: false,
      sort_order: Number(orderResult.data?.sort_order ?? -1) + 1,
      rules: source.rules || {},
      is_whatsapp_active: source.is_whatsapp_active === true,
      is_featured: false,
      internal_notes: null,
      hidden_adjustment: source.hidden_adjustment,
      category_id: source.category_id,
      subcategory_id: source.subcategory_id,
    }).select("id,name,is_active").single();
    if (templateResult.error) throw templateResult.error;
    newBasketId = String(templateResult.data.id);

    const newMoldMetadata = {
      ...(sourceMold.metadata && typeof sourceMold.metadata === "object" ? sourceMold.metadata : {}),
      site_admin_basket_grid_draft: true,
    };
    const newMoldResult = await db.from("basket_molds").insert({
      basket_id: newBasketId,
      hidden_adjustment: sourceMold.hidden_adjustment,
      public_composition_count: 1,
      metadata: newMoldMetadata,
      conditional_hidden_enabled: sourceMold.conditional_hidden_enabled,
      conditional_hidden_product_id: sourceMold.conditional_hidden_product_id,
      conditional_hidden_adjustment: sourceMold.conditional_hidden_adjustment,
    }).select("id").single();
    if (newMoldResult.error) throw newMoldResult.error;
    const newMoldId = String(newMoldResult.data.id);

    const positionMap = new Map<string, string>();
    const newPositions = sourcePositions.map((position: any) => {
      const newId = crypto.randomUUID();
      positionMap.set(String(position.id), newId);
      return {
        id: newId,
        mold_id: newMoldId,
        label: position.label,
        quantity: position.quantity,
        sort_order: position.sort_order,
        metadata: position.metadata || {},
      };
    });
    const insertPositions = await db.from("basket_mold_positions").insert(newPositions);
    if (insertPositions.error) throw insertPositions.error;

    const newOptions = sourceOptions.map((option: any) => ({
      position_id: positionMap.get(String(option.position_id)),
      product_id: option.product_id,
      sort_order: option.sort_order,
      metadata: option.metadata || {},
    }));
    if (newOptions.length) {
      const insertOptions = await db.from("basket_mold_position_options").insert(newOptions);
      if (insertOptions.error) throw insertOptions.error;
    }

    const newQuantities = (quantitiesResult.data || []).map((row: any) => ({
      product_type_id: row.product_type_id,
      basket_id: newBasketId,
      quantity: row.quantity,
    }));
    if (newQuantities.length) {
      const insertQuantities = await db.from("site_basket_product_type_quantities").insert(newQuantities);
      if (insertQuantities.error) throw insertQuantities.error;
    }
    const newOptionQuantities = (optionQuantitiesResult.data || []).map((row: any) => ({
      product_type_id: row.product_type_id,
      product_id: row.product_id,
      basket_id: newBasketId,
      quantity: row.quantity,
    }));
    if (newOptionQuantities.length) {
      const insertOptionQuantities = await db.from("site_basket_product_type_option_quantities").insert(newOptionQuantities);
      if (insertOptionQuantities.error) throw insertOptionQuantities.error;
    }

    const itemMap = new Map<string, string>();
    const newItems = sourceItems.map((item: any) => {
      const newId = crypto.randomUUID();
      itemMap.set(String(item.id), newId);
      return {
        id: newId,
        basket_id: newBasketId,
        product_id: item.product_id,
        quantity: item.quantity,
        removable: item.removable,
        quantity_editable: item.quantity_editable,
        min_quantity: item.min_quantity,
        max_quantity: item.max_quantity,
        substitution_group: item.substitution_group,
        pricing_rule: item.pricing_rule || {},
        sort_order: item.sort_order,
        remove_unit_delta: item.remove_unit_delta,
        add_unit_delta: item.add_unit_delta,
      };
    });
    if (newItems.length) {
      const insertItems = await db.from("basket_template_items").insert(newItems);
      if (insertItems.error) throw insertItems.error;
    }

    const newAlternatives = (alternativesResult.data || []).map((alternative: any) => ({
      template_item_id: itemMap.get(String(alternative.template_item_id)),
      product_id: alternative.product_id,
      priority: alternative.priority,
      is_active: alternative.is_active,
    }));
    if (newAlternatives.length) {
      const insertAlternatives = await db.from("basket_template_item_alternatives").insert(newAlternatives);
      if (insertAlternatives.error) throw insertAlternatives.error;
    }

    return { created: true, basket: { ...templateResult.data, source_basket_id: sourceBasketId } };
  } catch (error) {
    if (newBasketId) {
      try { await cleanupBasketGridDraft(newBasketId); }
      catch (cleanupError) { console.error("basket_grid_draft_cleanup_failed", cleanupError); }
    }
    throw error;
  }
}

async function basketCompleteCategoryId() {
  const categoryResult = await db.from("basket_categories").select("id").eq("slug", "cestas-completas").maybeSingle();
  if (categoryResult.error) throw categoryResult.error;
  return categoryResult.data ? String(categoryResult.data.id) : "";
}

async function setBasketGridDraftFlag(basketId: string, metadata: any) {
  const next = { ...(metadata && typeof metadata === "object" ? metadata : {}), site_admin_basket_grid_draft: true };
  const result = await db.from("basket_molds").update({ metadata: next }).eq("basket_id", basketId);
  if (result.error) throw result.error;
}

async function basketSetActive(input: any, context: BasketGridSaveContext = {}) {
  const basketId = uuid(input.basket_id);
  if (!basketId || typeof input.is_active !== "boolean") {
    return { status: 400, error: "invalid_basket_status", message: "Cesta ou situação inválida." };
  }

  const [moldResult, templateResult] = await Promise.all([
    db.from("basket_molds").select("metadata").eq("basket_id", basketId).maybeSingle(),
    db.from("basket_templates").select("id,name,is_active,category_id").eq("id", basketId).maybeSingle(),
  ]);
  if (moldResult.error) throw moldResult.error;
  if (templateResult.error) throw templateResult.error;
  if (!templateResult.data) return { status: 404, error: "basket_not_found", message: "Cesta não encontrada." };
  if (!moldResult.data) {
    return { status: 409, error: "basket_without_composition", message: "Esta cesta não tem composição na grade. Ela não pode ser ativada por aqui." };
  }

  if (input.is_active === false) {
    if (templateResult.data.is_active !== true) return { basket: templateResult.data };
    const others = await db.from("basket_templates")
      .select("id")
      .eq("category_id", templateResult.data.category_id)
      .eq("is_active", true);
    if (others.error) throw others.error;
    if ((others.data || []).filter((row: any) => String(row.id) !== basketId).length === 0) {
      return { status: 409, error: "last_active_basket", message: "Esta é a única cesta ativa. Ative outra antes de tirar esta da loja." };
    }
    // Continua na grade como rascunho: a composição é preservada para reativar depois.
    await setBasketGridDraftFlag(basketId, moldResult.data.metadata);
  }

  const result = await db.from("basket_templates")
    .update({ is_active: input.is_active })
    .eq("id", basketId)
    .select("id,name,is_active")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: 404, error: "basket_not_found", message: "Cesta não encontrada." };

  // Ativar sempre valida a composição gravando a grade: uma cesta sem nenhum produto com
  // quantidade não pode entrar na loja (e travaria as próximas gravações da grade).
  if (input.is_active && templateResult.data.is_active !== true) {
    try {
      if (moldResult.data.metadata?.site_admin_basket_grid_draft !== true) await setBasketGridDraftFlag(basketId, moldResult.data.metadata);
      const grid = await basketGridList();
      const saved = await basketGridSave({
        types: (grid.types || []).map((type: any) => ({
          id: type.id,
          session_id: type.session_id,
          title: type.title,
          options: (type.options || []).map((option: any) => ({
            product_id: option.product_id,
            metadata: option.metadata || {},
            quantities: option.quantities || {},
          })),
          quantities: type.quantities || {},
        })),
        basket_prices: Object.fromEntries((grid.baskets || []).map((basket: any) => [
          basket.id,
          basket.default_price_cents,
        ])),
      }, { operator: context.operator, source: "basket_activated" });
      if (saved?.error) throw new Error(saved.message || "Não foi possível validar a composição da cesta.");
    } catch (error) {
      const rollback = await db.from("basket_templates").update({ is_active: false }).eq("id", basketId);
      if (rollback.error) console.error("basket_activation_rollback_failed", rollback.error);
      throw error;
    }
  }

  return { basket: result.data };
}

// Gestão das cestas: nome, descrição, foto e ordem na loja, separados da composição.
async function basketManageList() {
  const categoryId = await basketCompleteCategoryId();
  if (!categoryId) return { baskets: [] };
  const templates = await db.from("basket_templates")
    .select("id,name,description,image_url,sort_order,is_active")
    .eq("category_id", categoryId)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (templates.error) throw templates.error;
  const ids = (templates.data || []).map((row: any) => String(row.id));
  const molds = ids.length
    ? await db.from("basket_molds").select("basket_id,metadata").in("basket_id", ids)
    : { data: [], error: null };
  if (molds.error) throw molds.error;
  const moldByBasket = new Map((molds.data || []).map((row: any) => [String(row.basket_id), row]));
  return {
    baskets: (templates.data || []).map((row: any) => {
      const mold: any = moldByBasket.get(String(row.id));
      return {
        id: String(row.id),
        name: String(row.name || ""),
        description: String(row.description || ""),
        image_url: String(row.image_url || ""),
        sort_order: Number(row.sort_order || 0),
        is_active: row.is_active === true,
        has_composition: !!mold,
        in_grid: !!mold && (row.is_active === true || mold.metadata?.site_admin_basket_grid_draft === true),
      };
    }),
  };
}

async function basketMetaSave(input: any) {
  const basketId = uuid(input.basket_id);
  const rawName = String(input.name ?? "").trim();
  const name = clean(rawName, 120);
  const description = String(input.description ?? "").replace(/\r\n/g, "\n").trim().slice(0, 1000);
  if (!basketId) return { status: 400, error: "invalid_basket_id", message: "Cesta inválida." };
  if (name.length < 2 || rawName.length > 120) return { status: 400, error: "invalid_basket_name", message: "Informe um nome de 2 a 120 caracteres." };
  const categoryId = await basketCompleteCategoryId();
  const current = await db.from("basket_templates").select("id,image_url,category_id").eq("id", basketId).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data || String(current.data.category_id) !== categoryId) return { status: 404, error: "basket_not_found", message: "Cesta não encontrada." };
  const names = await db.from("basket_templates").select("id,name").eq("category_id", categoryId);
  if (names.error) throw names.error;
  if ((names.data || []).some((row: any) => String(row.id) !== basketId
    && String(row.name || "").trim().toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
    return { status: 409, error: "basket_name_exists", message: "Já existe uma cesta com esse nome." };
  }

  const payload: Record<string, unknown> = { name, description: description || null };
  let uploadedImagePath: string | null = null;
  if (input.image_upload !== undefined && input.image_upload !== null) {
    const decodedImage = decodeProductImageUpload(input.image_upload);
    if ("status" in decodedImage) return decodedImage;
    const fileExtension = decodedImage.contentType === "image/webp" ? "webp" : "jpg";
    uploadedImagePath = "admin-baskets/" + crypto.randomUUID() + "." + fileExtension;
    const storage = db.storage.from("product-images");
    const upload = await storage.upload(
      uploadedImagePath,
      new Blob([decodedImage.bytes], { type: decodedImage.contentType }),
      { contentType: decodedImage.contentType, cacheControl: "31536000", upsert: false },
    );
    if (upload.error) throw upload.error;
    payload.image_url = storage.getPublicUrl(uploadedImagePath).data.publicUrl;
  }
  const result = await db.from("basket_templates").update(payload).eq("id", basketId)
    .select("id,name,description,image_url,sort_order,is_active").maybeSingle();
  if (result.error) {
    if (uploadedImagePath) await db.storage.from("product-images").remove([uploadedImagePath]);
    throw result.error;
  }
  return { basket: result.data };
}

async function basketReorder(input: any) {
  const ids = Array.isArray(input.basket_ids) ? input.basket_ids.map((value: unknown) => uuid(value)) : null;
  if (!ids?.length || ids.some((id: string | null) => !id) || new Set(ids).size !== ids.length) {
    return { status: 400, error: "invalid_basket_order", message: "Ordem de cestas inválida." };
  }
  const categoryId = await basketCompleteCategoryId();
  const current = await db.from("basket_templates").select("id").eq("category_id", categoryId);
  if (current.error) throw current.error;
  const known = new Set((current.data || []).map((row: any) => String(row.id).toLowerCase()));
  if (ids.length !== known.size || ids.some((id: string) => !known.has(String(id).toLowerCase()))) {
    return { status: 409, error: "basket_order_stale", message: "A lista de cestas mudou. Atualize e tente novamente." };
  }
  for (const [index, id] of ids.entries()) {
    const result = await db.from("basket_templates").update({ sort_order: index }).eq("id", id);
    if (result.error) throw result.error;
  }
  return basketManageList();
}

async function basketGridInclude(input: any) {
  const basketId = uuid(input.basket_id);
  if (!basketId) return { status: 400, error: "invalid_basket_id", message: "Cesta inválida." };
  const mold = await db.from("basket_molds").select("metadata").eq("basket_id", basketId).maybeSingle();
  if (mold.error) throw mold.error;
  if (!mold.data) return { status: 409, error: "basket_without_composition", message: "Esta cesta não tem composição para trazer à grade." };
  await setBasketGridDraftFlag(basketId, mold.data.metadata);
  return basketManageList();
}

// Alertas para o menu: produtos da composição padrão das cestas ativas que a loja não
// consegue vender agora ou que vencem nos próximos 7 dias.
const BASKET_ALERT_EXPIRING_DAYS = 7;

async function basketAlerts() {
  const grid = await basketGridList();
  const today = todayInCuiaba();
  const limitDate = new Date(today + "T12:00:00Z");
  limitDate.setUTCDate(limitDate.getUTCDate() + BASKET_ALERT_EXPIRING_DAYS);
  const limit = limitDate.toISOString().slice(0, 10);
  const baskets = (grid.baskets || []).filter((basket: any) => basket.is_active === true).map((basket: any) => {
    const unavailable: any[] = [];
    const expiring: any[] = [];
    for (const type of grid.types || []) {
      for (const option of type.options || []) {
        const quantity = Number(option.quantities?.[basket.id] || 0);
        if (!(quantity > 0)) continue;
        const product = option.product || {};
        const reason = String(product.basket_stock_reason || "");
        const name = String(product.name || "Produto");
        if (product.is_active === false || (reason && reason !== "available")) {
          unavailable.push({ name, reason: reason || "inactive", session: type.title });
          continue;
        }
        const validity = String(product.validity_date || "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(validity) && validity >= today && validity <= limit) {
          expiring.push({ name, validity, session: type.title });
        }
      }
    }
    return { id: basket.id, name: basket.name, unavailable, expiring };
  }).filter((basket: any) => basket.unavailable.length || basket.expiring.length);
  return {
    unavailable_count: baskets.reduce((sum: number, basket: any) => sum + basket.unavailable.length, 0),
    expiring_count: baskets.reduce((sum: number, basket: any) => sum + basket.expiring.length, 0),
    baskets,
  };
}

async function basketSave(input: any) {
  const basketId = uuid(input.basket_id);
  const targetPriceCents = integer(input.target_price_cents, 0, 100000000);
  const positions = Array.isArray(input.positions) ? input.positions : null;
  const shareChangesInput = input.share_changes == null ? [] : input.share_changes;
  if (!basketId) return { status: 400, error: "invalid_basket_id", message: "Cesta inválida." };
  if (targetPriceCents === null) return { status: 400, error: "invalid_basket_price", message: "Informe um valor válido para a cesta." };
  if (!positions?.length) return { status: 400, error: "basket_positions_required", message: "A cesta precisa ter pelo menos um produto." };
  if (!Array.isArray(shareChangesInput) || shareChangesInput.length > 80) {
    return { status: 400, error: "invalid_basket_share_changes", message: "Não foi possível interpretar as alterações de compartilhamento." };
  }

  const editorResult = await db.rpc("basket_mold_editor_v1", { p_basket_id: basketId });
  if (editorResult.error || !editorResult.data) return { status: 404, error: "basket_not_found", message: "Cesta não encontrada." };
  const editor = editorResult.data;
  const publicCount = integer(input.public_composition_count ?? editor.public_composition_count, 1, 6);
  if (publicCount === null) return { status: 400, error: "invalid_composition_count", message: "Número de composições inválido." };

  const normalized = [] as Array<Record<string, any>>;
  const productIds = new Set<string>();
  for (const [positionIndex, position] of positions.entries()) {
    const label = clean(position.label, 180);
    const quantity = numeric(position.quantity, 0, 999);
    const options = Array.isArray(position.options) ? position.options.slice(0, 500) : [];
    if (Array.isArray(position.options) && position.options.length > 500) return { status: 400, error: "basket_too_many_options", message: "Cada sessão pode ter até 500 produtos." };
    if (!label || quantity === null || !options.length) return { status: 400, error: "invalid_basket_position", message: "Cada posição precisa de nome, quantidade e pelo menos uma marca." };
    const normalizedOptions = [];
    const seen = new Set<string>();
    for (const [optionIndex, option] of options.entries()) {
      const productId = uuid(option.product_id);
      if (!productId || seen.has(productId)) return { status: 400, error: "invalid_basket_option", message: "Remova produtos inválidos ou repetidos." };
      seen.add(productId);
      productIds.add(productId);
      normalizedOptions.push({ product_id: productId, metadata: option.metadata || {}, sort_order: optionIndex });
    }
    normalized.push({ label, quantity, metadata: position.metadata || {}, sort_order: positionIndex, options: normalizedOptions });
  }

  const normalizedShareChanges = [] as Array<Record<string, any>>;
  for (const change of shareChangesInput) {
    const action = String(change?.action || "");
    if (action === "disable") {
      const sharedItemId = uuid(change.shared_item_id);
      if (!sharedItemId) return { status: 400, error: "invalid_basket_share_item", message: "Item compartilhado inválido." };
      normalizedShareChanges.push({ action, shared_item_id: sharedItemId });
      continue;
    }
    if (action !== "upsert") return { status: 400, error: "invalid_basket_share_action", message: "Ação de compartilhamento inválida." };

    const rawId = change.shared_item_id;
    const sharedItemId = rawId == null || rawId === "" ? null : uuid(rawId);
    const label = clean(change.label, 180);
    const matchingPosition = normalized.find((position: any) => position.label === label);
    if ((rawId != null && rawId !== "" && !sharedItemId) || !label || !matchingPosition?.options?.length) {
      return { status: 400, error: "invalid_basket_share_item", message: "Revise o nome e as marcas do item que será compartilhado." };
    }
    normalizedShareChanges.push({
      action,
      shared_item_id: sharedItemId,
      old_label: clean(change.old_label || label, 180),
      label,
      options: matchingPosition.options.map((option: any) => ({ product_id: option.product_id })),
    });
  }

  const productsResult = await db.from("products").select("id,price,offer_price,is_offer,is_active").in("id", [...productIds]);
  if (productsResult.error) throw productsResult.error;
  const productById = new Map((productsResult.data || []).map((product: any) => [String(product.id), product]));
  if (productById.size !== productIds.size) return { status: 404, error: "product_not_found", message: "Um produto escolhido não existe mais." };

  let productTotal = 0;
  let conditionalProductPresent = false;
  for (const position of normalized as any[]) {
    for (const [optionIndex, option] of position.options.entries()) {
      const product = productById.get(String(option.product_id));
      const configuredQuantity = option.metadata?.base_quantity == null
        ? (optionIndex === 0 ? Number(position.quantity) : 0)
        : Math.max(0, Number(option.metadata.base_quantity || 0));
      if (!Number.isFinite(configuredQuantity) || configuredQuantity > 999) {
        return { status: 400, error: "invalid_basket_option_quantity", message: "Informe uma quantidade válida para cada produto." };
      }
      productTotal += Math.round(productPriceCents(product) * configuredQuantity);
      if (configuredQuantity > 0 && String(option.product_id) === String(editor.conditional_hidden_product_id)) {
        conditionalProductPresent = true;
      }
    }
  }
  const conditionalApplied = editor.conditional_hidden_enabled
    && editor.conditional_hidden_product_id
    && conditionalProductPresent
    ? cents(editor.conditional_hidden_adjustment)
    : 0;
  const hiddenAdjustment = (targetPriceCents - productTotal - conditionalApplied) / 100;

  const saved = await db.rpc("site_admin_save_basket_mold_shared_with_fixed_price_v1", {
    p_basket_id: basketId,
    p_hidden_adjustment: hiddenAdjustment,
    p_public_composition_count: publicCount,
    p_positions: normalized,
    p_operator: "Admin site Dona Antônia",
    p_share_changes: normalizedShareChanges,
    p_default_price_cents: targetPriceCents,
  });
  if (saved.error) throw saved.error;
  const savedData = saved.data || {};
  return {
    editor: savedData.editor || savedData,
    display_price_cents: targetPriceCents,
    hidden_adjustment_cents: Number(savedData.hidden_adjustment_cents ?? cents(hiddenAdjustment)),
    shared_item_updates: Array.isArray(savedData.share_changes) ? savedData.share_changes.length : 0,
  };
}

const ORDER_SOURCES = ["vitrine", "storefront_v2"];
const SEPARATOR_KEYS = new Set(["jose", "claudio", "jovenil", "kelly"]);

function supportedOrder(order: any) {
  return Boolean(order && ORDER_SOURCES.includes(String(order.source || "")));
}


async function attachPublicOrderCodes(orders: any[]) {
  if (!orders.length) return orders;
  const ids = orders.map((order) => uuid(order.id)).filter(Boolean);
  if (!ids.length) return orders;
  const result = await db.from("order_public_snapshots_v1")
    .select("order_id,public_code")
    .in("order_id", ids);
  if (result.error) throw result.error;
  const codes = new Map((result.data || []).map((row: any) => [String(row.order_id), row.public_code]));
  return orders.map((order) => ({ ...order, public_code: codes.get(String(order.id)) || null }));
}

async function attachOrderWhatsappSource(orders: any[]) {
  if (!orders.length) return orders;
  const needsConversationLookup = [...new Set(orders
    .filter((order) => !uuid(order.whatsapp_account_id))
    .map((order) => uuid(order.conversation_id))
    .filter(Boolean))];
  const accountByConversation = new Map<string, string>();
  if (needsConversationLookup.length) {
    const conversationResult = await db.from("conversations")
      .select("id,whatsapp_account_id")
      .in("id", needsConversationLookup);
    if (conversationResult.error) throw conversationResult.error;
    for (const conversation of conversationResult.data || []) {
      accountByConversation.set(uuid(conversation.id), uuid(conversation.whatsapp_account_id));
    }
  }
  const accountIds = [...new Set(orders.map((order) =>
    uuid(order.whatsapp_account_id) || accountByConversation.get(uuid(order.conversation_id)) || "",
  ).filter(Boolean))];
  const accountResult = accountIds.length
    ? await db.from("whatsapp_accounts").select("id,display_name,slug,phone_e164").in("id", accountIds)
    : { data: [], error: null };
  if (accountResult.error) throw accountResult.error;
  const accounts = new Map((accountResult.data || []).map((account: any) => [uuid(account.id), account]));
  return orders.map((order) => {
    const accountId = uuid(order.whatsapp_account_id) || accountByConversation.get(uuid(order.conversation_id)) || "";
    const account: any = accounts.get(accountId) || {};
    return {
      ...order,
      conversation_id: uuid(order.conversation_id) || null,
      source_whatsapp_phone_e164: clean(account.phone_e164, 32) || null,
      source_whatsapp_channel: clean(account.display_name || account.slug || "", 120) || null,
    };
  });
}

async function attachOrderWhatsappNotices(orders: any[]) {
  const rows = Array.isArray(orders) ? orders : [];
  const ids = rows.map((order) => uuid(order.id)).filter(Boolean);
  if (!ids.length) return rows.map((order) => ({
    ...order, whatsapp_notice_tracking_available: true, whatsapp_notices: {},
  }));

  const result = await db.rpc("site_order_whatsapp_notice_status_v1", { p_order_ids: ids });
  if (result.error) {
    console.error("order_whatsapp_notice_status", clean(result.error.message || "status_lookup_failed", 180));
    return rows.map((order) => ({ ...order, whatsapp_notice_tracking_available: false }));
  }

  const byOrder = new Map<string, Record<string, any>>();
  for (const notice of Array.isArray(result.data) ? result.data : []) {
    const orderId = uuid(notice?.order_id);
    const stage = String(notice?.stage || "");
    if (!orderId || !["received", "separation"].includes(stage)) continue;
    const notices = byOrder.get(orderId) || {};
    notices[stage] = {
      status: clean(notice.status, 32).toLowerCase(),
      error_code: clean(notice.error_code, 32),
      channel_origin: clean(notice.channel_origin, 4),
    };
    byOrder.set(orderId, notices);
  }

  return rows.map((order) => ({
    ...order,
    whatsapp_notice_tracking_available: true,
    whatsapp_notices: byOrder.get(uuid(order.id)) || {},
  }));
}

async function attachOrderFiscalStatus(orders: any[]) {
  const rows = Array.isArray(orders) ? orders : [];
  const ids = rows.map((order) => uuid(order.id)).filter(Boolean);
  if (!ids.length) return rows;
  const result = await db.from("order_separation_completions_v1")
    .select("order_id,metadata").in("order_id", ids);
  if (result.error) {
    console.error("order_fiscal_status", clean(result.error.message, 200));
    return rows.map((order) => ({ ...order, fiscal_status: null }));
  }
  const byOrder = new Map((result.data || []).map((row: any) => [uuid(row.order_id), orderFiscalStatus(row.metadata)]));
  return rows.map((order) => ({ ...order, fiscal_status: byOrder.get(uuid(order.id)) || null }));
}

// Situação do envio da nota fiscal ao WhatsApp do cliente (fila invoice-whatsapp-v1).
async function attachOrderInvoiceWhatsapp(orders: any[]) {
  const rows = Array.isArray(orders) ? orders : [];
  const ids = rows.map((order) => uuid(order.id)).filter(Boolean);
  if (!ids.length) return rows;
  const result = await db.from("invoice_whatsapp_events_v1")
    .select("order_id,status,detail,channel,sent_at,invoice_number,updated_at").in("order_id", ids).order("updated_at", { ascending: true });
  if (result.error) {
    console.error("order_invoice_whatsapp", clean(result.error.message, 200));
    return rows;
  }
  const byOrder = new Map<string, any>();
  for (const row of result.data || []) byOrder.set(uuid(row.order_id), {
    status: clean(row.status, 20), detail: clean(row.detail, 160) || null, channel: clean(row.channel, 20) || null,
    sent_at: row.sent_at || null, invoice_number: clean(row.invoice_number, 20),
  });
  return rows.map((order) => ({ ...order, invoice_whatsapp: byOrder.get(uuid(order.id)) || null }));
}

async function resendInvoiceWhatsapp(input: any) {
  const orderId = uuid(input?.order_id);
  if (!orderId) throw new Error("order_required");
  const control = await db.from("order_fiscal_controls")
    .select("dispatch_fiscal_status,bling_invoice_number").eq("order_id", orderId).maybeSingle();
  if (control.error) throw control.error;
  const invoiceNumber = clean(control.data?.bling_invoice_number, 20);
  if (control.data?.dispatch_fiscal_status !== "authorized" || !invoiceNumber) {
    return { sent: false, message: "A nota fiscal deste pedido ainda não foi autorizada." };
  }
  const setting = await db.from("invoice_whatsapp_settings_v1").select("mode").eq("id", 1).maybeSingle();
  const mode = String(setting.data?.mode || "off");
  if (mode === "off") return { sent: false, message: "O envio da nota pelo WhatsApp está desligado. Ele liga depois que a Meta aprovar o modelo da nota." };
  const order = await db.from("orders").select("phone_e164,customers(primary_whatsapp_e164)").eq("id", orderId).maybeSingle();
  const phone = clean((order.data as any)?.customers?.primary_whatsapp_e164 || order.data?.phone_e164, 30);
  if (!phone) return { sent: false, message: "O pedido não tem WhatsApp do cliente." };
  const now = new Date().toISOString();
  const existing = await db.from("invoice_whatsapp_events_v1").select("id,status").eq("order_id", orderId).eq("invoice_number", invoiceNumber).maybeSingle();
  if (existing.data?.id) {
    if (existing.data.status === "sending") return { sent: false, message: "A nota está sendo enviada agora. Aguarde alguns minutos." };
    const update = await db.from("invoice_whatsapp_events_v1").update({ status: "pending", attempts: 0, manual: true, detail: null, phone, updated_at: now }).eq("id", existing.data.id);
    if (update.error) throw update.error;
  } else {
    const insert = await db.from("invoice_whatsapp_events_v1").insert({ order_id: orderId, invoice_number: invoiceNumber, phone, status: "pending", manual: true });
    if (insert.error) throw insert.error;
  }
  return { sent: true, queued: true, message: "A nota fiscal entrou na fila e sai para o WhatsApp do cliente em até 3 minutos." };
}

// Editar produtos do pedido (trocar, mudar quantidade, retirar, incluir) antes da separação começar.
// Uma mudança por chamada; se algo falhar, volta tudo. Vale para avulsos e para os produtos de dentro da cesta.
async function editOrderItem(input: any, editedBy = "Admin") {
  const id = uuid(input.order_id);
  const itemId = uuid(input.item_id);
  const newProductId = uuid(input.product_id);
  const quantity = Number(input.quantity);
  if (!id || (!itemId && !newProductId) || !Number.isInteger(quantity) || quantity < 0 || quantity > 999 || (!itemId && quantity < 1)) {
    return { error: "invalid_request", status: 400, message: "Informe o produto e uma quantidade de 1 a 999." };
  }
  const found = await db.from("orders")
    .select("id,order_number,status,cancelled_at,total,subtotal,fiscal_subtotal,updated_at,checkout_snapshot,bling_order_id,sync_status")
    .eq("id", id).maybeSingle();
  if (found.error) throw found.error;
  const order = found.data;
  if (!order) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  if (order.cancelled_at || !["storefront_received", "received", "confirmed"].includes(String(order.status))
    || order.bling_order_id || String(order.sync_status || "local") !== "local") {
    return { error: "order_not_editable", status: 409, message: "Este pedido não pode mais ser editado. Só dá para mudar produtos antes da separação." };
  }
  const started = await Promise.all(["order_separation_assignments_v1", "order_separation_items_v1", "order_separation_completions_v1"]
    .map((table) => db.from(table).select("order_id").eq("order_id", id).limit(1)));
  for (const check of started) if (check.error) throw check.error;
  if (started.some((check) => (check.data || []).length)) {
    return { error: "separation_started", status: 409, message: "A separação deste pedido já começou. Troque o produto pela tela de separação." };
  }
  const listed = await db.from("order_items")
    .select("id,product_id,sku_snapshot,name_snapshot,quantity,unit_price,line_total,metadata,updated_at").eq("order_id", id);
  if (listed.error) throw listed.error;
  const items: any[] = listed.data || [];
  const kindOf = (item: any) => String(item?.metadata?.history_kind || "product");
  const editable = items.filter((item) => item.product_id && ["product", "basket_mold_component"].includes(kindOf(item)));
  let current = itemId ? editable.find((item) => String(item.id) === itemId) : null;
  if (itemId && !current) return { error: "item_not_found", status: 409, message: "Este produto mudou em outra tela. Abra a edição de novo." };

  let product: any = null;
  let unit = Number(current?.unit_price || 0);
  if (quantity > 0 && newProductId && newProductId !== String(current?.product_id || "")) {
    const read = await db.from("products").select("id,name,sku,image_url,is_active,price,offer_price,is_offer,metadata").eq("id", newProductId).maybeSingle();
    if (read.error) throw read.error;
    product = read.data;
    if (!product || product.is_active !== true) return { error: "product_inactive", status: 409, message: "O produto escolhido está inativo." };
    const priced = product.price == null ? { data: null, error: null } : await db.rpc("storefront_order_unit_price_v1", {
      p_price: product.price, p_offer_price: product.offer_price, p_is_offer: product.is_offer, p_metadata: product.metadata || {}, p_at: new Date().toISOString(),
    });
    if (priced.error) throw priced.error;
    unit = Math.round(Number(priced.data ?? NaN) * 100) / 100;
    if (!Number.isFinite(unit) || unit <= 0) return { error: "product_unavailable", status: 409, message: "O produto escolhido está sem preço." };
  }
  // Incluir um produto que já está avulso no pedido só aumenta a quantidade dele.
  let nextQuantity = quantity;
  if (!current) {
    const same = editable.find((item) => kindOf(item) === "product" && String(item.product_id) === newProductId && Number(item.unit_price) === unit);
    if (same) { current = same; product = null; nextQuantity = Number(same.quantity) + quantity; }
    if (nextQuantity > 999) return { error: "invalid_quantity", status: 400, message: "A quantidade máxima é 999." };
  }
  if (current && !product && nextQuantity === Number(current.quantity)) return { edited: false, total: order.total, message: "Nada mudou neste produto." };
  if (nextQuantity === 0) {
    if (editable.length <= 1) return { error: "last_item", status: 409, message: "O pedido precisa ter pelo menos um produto. Para desistir dele, use Excluir." };
    if (kindOf(current) === "basket_mold_component"
      && !editable.some((item) => item !== current && kindOf(item) === "basket_mold_component" && item.metadata?.basket_id === current.metadata?.basket_id)) {
      return { error: "last_basket_item", status: 409, message: "Este é o último produto da cesta. Troque por outro em vez de retirar." };
    }
  }

  const money2 = (value: number) => Math.round(value * 100) / 100;
  const lineTotal = money2(unit * nextQuantity);
  const delta = money2(lineTotal - Number(current?.line_total || 0));
  const total = money2(Number(order.total || 0) + delta);
  if (total < 0) return { error: "negative_total", status: 409, message: "O desconto do pedido ficaria maior que o valor. Ajuste o valor antes." };
  const snapshot = order.checkout_snapshot && typeof order.checkout_snapshot === "object" ? order.checkout_snapshot : {};
  const entry = {
    from: current ? clean(current.name_snapshot, 160) : null, from_quantity: current ? Number(current.quantity) : 0,
    to: nextQuantity ? clean(product?.name || current?.name_snapshot, 160) : null, to_quantity: nextQuantity,
    by: clean(editedBy, 80), at: new Date().toISOString(),
  };
  // Primeiro o total, condicionado à versão lida: duas telas não conseguem editar ao mesmo tempo.
  const claimed = await db.from("orders").update({
    total,
    subtotal: money2(Number(order.subtotal ?? order.total ?? 0) + delta),
    fiscal_subtotal: money2(Number(order.fiscal_subtotal ?? order.subtotal ?? order.total ?? 0) + delta),
    checkout_snapshot: { ...snapshot, admin_item_edits: [...(Array.isArray(snapshot.admin_item_edits) ? snapshot.admin_item_edits : []), entry].slice(-60) },
    updated_at: new Date().toISOString(),
  }).eq("id", id).eq("updated_at", order.updated_at).eq("status", order.status).select("id").maybeSingle();
  if (claimed.error) throw claimed.error;
  if (!claimed.data) return { error: "order_changed", status: 409, message: "O pedido mudou em outra tela. Abra a edição de novo." };

  // A linha da cesta guarda o valor dela inteiro; acompanha os produtos de dentro.
  const header = current && kindOf(current) === "basket_mold_component"
    ? items.find((item) => kindOf(item) === "basket_mold" && item.metadata?.basket_id === current.metadata?.basket_id) : null;
  const columns = (item: any) => ({
    product_id: item.product_id, sku_snapshot: item.sku_snapshot, name_snapshot: item.name_snapshot,
    quantity: item.quantity, unit_price: item.unit_price, line_total: item.line_total, metadata: item.metadata,
  });
  let insertedId = "";
  let removed = false;
  const rollback = async () => {
    const undo = [
      insertedId ? await db.from("order_items").delete().eq("id", insertedId) : null,
      current && removed ? await db.from("order_items").insert({ id: current.id, order_id: id, ...columns(current) }) : null,
      current && !removed ? await db.from("order_items").update(columns(current)).eq("id", current.id) : null,
      header ? await db.from("order_items").update(columns(header)).eq("id", header.id) : null,
      await db.from("orders").update({
        total: order.total, subtotal: order.subtotal, fiscal_subtotal: order.fiscal_subtotal, checkout_snapshot: snapshot,
      }).eq("id", id),
      await syncReservations(),
    ];
    for (const step of undo) if (step?.error) console.error("order_edit_rollback", id, clean(step.error.message, 200));
  };
  const syncReservations = async () => {
    const rows = await db.from("order_items").select("id,product_id,quantity,metadata").eq("order_id", id);
    if (rows.error) return { error: rows.error, data: null };
    const kept = [...new Set((rows.data || []).map((row: any) => row.product_id).filter(Boolean).map(String))];
    // Apaga em vez de marcar "released": uma reserva liberada impede a baixa de estoque do pedido na separação.
    let gone = db.from("vitrine_stock_reservations").delete().eq("order_id", id).eq("status", "reserved");
    if (kept.length) gone = gone.not("product_id", "in", "(" + kept.join(",") + ")");
    const cleaned = await gone;
    if (cleaned.error) return { error: cleaned.error, data: null };
    return await db.rpc("reserve_vitrine_order_stock_v1", { p_order_id: id });
  };
  const productName = clean(product?.name || current?.name_snapshot, 100);
  try {
    if (nextQuantity === 0) {
      const gone = await db.from("order_items").delete().eq("id", current.id).select("id").maybeSingle();
      if (gone.error || !gone.data) throw gone.error || new Error("item_changed");
      removed = true;
    } else if (current) {
      const metadata: any = { ...(current.metadata || {}), manual_replacement_required: false, manual_replacement_reason: null };
      if (kindOf(current) === "basket_mold_component") {
        metadata.selected_quantity = nextQuantity / Math.max(1, Number(metadata.basket_quantity || 1));
      }
      if (product) Object.assign(metadata, {
        image_url: product.image_url || "", replaces_product_id: current.product_id, replaces_name: clean(current.name_snapshot, 160),
        ...(kindOf(current) === "basket_mold_component" ? { selected_product_id: product.id } : {}),
      });
      const changed = await db.from("order_items").update({
        quantity: nextQuantity, unit_price: unit, line_total: lineTotal, metadata,
        ...(product ? { product_id: product.id, sku_snapshot: product.sku || null, name_snapshot: product.name } : {}),
      }).eq("id", current.id).select("id").maybeSingle();
      if (changed.error || !changed.data) throw changed.error || new Error("item_changed");
    } else {
      const inserted = await db.from("order_items").insert({
        order_id: id, product_id: product.id, sku_snapshot: product.sku || null, name_snapshot: product.name,
        quantity: nextQuantity, unit_price: unit, line_total: lineTotal,
        metadata: { source: "admin_edit", history_kind: "product", image_url: product.image_url || "" },
      }).select("id").single();
      if (inserted.error) throw inserted.error;
      insertedId = String(inserted.data.id);
    }
    if (header && delta) {
      const headerTotal = money2(Number(header.line_total) + delta);
      const changed = await db.from("order_items")
        .update({ line_total: headerTotal, unit_price: money2(headerTotal / Math.max(1, Number(header.quantity))) }).eq("id", header.id);
      if (changed.error) throw changed.error;
    }
    const reserved = await syncReservations();
    if (reserved.error) throw reserved.error;
    const lineId = insertedId || String(current?.id || "");
    const needsMore = Boolean(product) || !current || nextQuantity > Number(current.quantity);
    let short = reserved.data?.ok !== true;
    if (!short && needsMore) {
      // Falta de estoque em produto de cesta não dá erro na reserva: vem marcada no item.
      const line = await db.from("order_items").select("metadata").eq("id", lineId).maybeSingle();
      if (line.error) throw line.error;
      short = line.data?.metadata?.manual_replacement_required === true;
    }
    // Outro produto do pedido sem estoque não impede diminuir ou retirar este.
    if (short && needsMore) {
      const blockedId = String(reserved.data?.product_id || "");
      const other = blockedId ? items.find((item) => String(item.product_id) === blockedId && blockedId !== String(product?.id || current?.product_id)) : null;
      await rollback();
      return { error: "insufficient_stock", status: 409, message: other
        ? "O produto \"" + clean(other.name_snapshot, 100) + "\" deste pedido está sem estoque. Troque ou retire ele primeiro."
        : "Sem estoque suficiente de \"" + productName + "\" para " + nextQuantity + " unidade(s). Escolha outro produto ou uma quantidade menor." };
    }
    if (reserved.data?.ok !== true && current && nextQuantity > 0) {
      const sameProduct = items.filter((item) => item !== current && String(item.product_id) === String(current.product_id) && kindOf(item) !== "basket_mold")
        .reduce((sum, item) => sum + Number(item.quantity), 0);
      const lowered = await db.from("vitrine_stock_reservations").update({ quantity: sameProduct + nextQuantity, updated_at: new Date().toISOString() })
        .eq("order_id", id).eq("product_id", current.product_id).eq("status", "reserved");
      if (lowered.error) throw lowered.error;
    }
  } catch (error) {
    console.error("order_edit_failed", id, clean((error as any)?.message || error, 200));
    await rollback();
    return { error: "order_edit_failed", status: 502, message: "Não foi possível mudar este produto. O pedido ficou como estava." };
  }
  const refreshed = await db.rpc("ops2_refresh_order_public_snapshot_v1", { p_order_id: id });
  if (refreshed.error) console.error("order_edit_snapshot", clean(refreshed.error.message, 180));
  return { edited: true, total, message: nextQuantity === 0 ? "\"" + productName + "\" retirado do pedido."
    : product && current ? "Trocado por \"" + productName + "\"." : !current || insertedId ? "\"" + productName + "\" incluído." : "Quantidade atualizada." };
}

// Botão "Enviar pedido ao cliente": a mesma mensagem que o checkout do site manda (admin-orders-v1).
// Pedido criado no Admin não passa pelo checkout, então o aviso fica parado na fila até alguém enviar.
async function sendOrderToCustomer(input: any) {
  const orderId = uuid(input?.order_id);
  if (!orderId) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const found = await db.from("orders").select("id,status,cancelled_at,checkout_snapshot").eq("id", orderId).maybeSingle();
  if (found.error) throw found.error;
  if (!found.data) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  if (found.data.cancelled_at || String(found.data.status) === "cancelled") {
    return { error: "order_cancelled", status: 409, message: "Este pedido foi cancelado." };
  }
  const pending = found.data.checkout_snapshot?.pending_replacements;
  if (Array.isArray(pending) && pending.length) {
    return { error: "replacements_pending", status: 409, message: "Ainda há produtos para substituir. Resolva isso antes de enviar o pedido ao cliente." };
  }
  const queued = await db.from("ops2_whatsapp_outbox_v1").select("id,status,sent_at,updated_at")
    .eq("order_id", orderId).eq("recipient_kind", "customer").eq("message_kind", "order_received").maybeSingle();
  if (queued.error) throw queued.error;
  const row = queued.data;
  if (!row) return { error: "order_message_missing", status: 409, message: "Este pedido não tem mensagem preparada. Envie pela conversa do cliente." };
  if (row.status === "sending" && Date.now() - Date.parse(row.updated_at) < 15 * 60000) {
    return { error: "order_message_sending", status: 409, message: "A mensagem está sendo enviada agora. Aguarde e atualize a lista." };
  }
  if (["sent", "accepted"].includes(row.status)) {
    if (input.resend !== true) return { error: "order_message_already_sent", status: 409, message: "O pedido já foi enviado ao cliente. Atualize a lista para reenviar." };
    if (Date.now() - Date.parse(row.sent_at || row.updated_at) < 2 * 60000) {
      return { error: "order_message_just_sent", status: 409, message: "O pedido acabou de ser enviado. Aguarde 2 minutos para reenviar." };
    }
  }
  // A troca só vale se ninguém mexeu na linha: dois cliques não viram duas mensagens.
  const reset = await db.from("ops2_whatsapp_outbox_v1").update({
    status: "pending", attempt_count: 0, external_message_id: null, last_error: null, locked_at: null, sent_at: null,
    available_at: new Date(Date.now() - 1000).toISOString(), updated_at: new Date().toISOString(),
  }).eq("id", row.id).eq("status", row.status).eq("updated_at", row.updated_at).select("id").maybeSingle();
  if (reset.error) throw reset.error;
  if (!reset.data) return { error: "order_message_changed", status: 409, message: "O envio mudou em outra tela. Atualize a lista." };
  // O link "ver meu pedido" precisa mostrar os produtos já trocados.
  const refreshed = await db.rpc("ops2_refresh_order_public_snapshot_v1", { p_order_id: orderId });
  if (refreshed.error) console.error("order_message_snapshot", clean(refreshed.error.message, 180));
  let result: any = null;
  try {
    const response = await fetch(SUPABASE_URL.replace(/\/+$/, "") + "/functions/v1/admin-orders-v1", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-key": SERVICE_ROLE_KEY },
      body: JSON.stringify({ order_id: orderId, dispatch_scope: "admin_manual" }),
      signal: AbortSignal.timeout(45000),
    });
    result = await response.json().catch(() => null);
  } catch (error) {
    console.error("order_message_send", clean((error as Error)?.message || error, 180));
  }
  if (result?.ok === true && result.status === "sent") return { sent: true, message: "Pedido enviado ao WhatsApp do cliente." };
  if (result?.status === "suppressed") return { error: "order_message_paused", status: 409, message: "O envio da mensagem de pedido está desligado neste número." };
  if (!result || result.uncertain === true) {
    return { error: "order_message_uncertain", status: 502, message: "O WhatsApp não confirmou o envio. Confira a conversa do cliente antes de tentar de novo." };
  }
  return { error: "order_message_failed", status: 502, message: "Não foi possível enviar o pedido ao cliente (" + (clean(result.error || result.status, 80) || "erro") + ")." };
}

// Pós-venda: quem comprou em cada dia do mês (relatório compacto do Admin). A consulta fica no banco.
async function postsaleReport(input: any) {
  const month = clean(input?.month, 7) || todayInCuiaba().slice(0, 7);
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match || Number(match[1]) < 2020 || Number(match[1]) > 2100) return { error: "invalid_month", status: 400, message: "Mês inválido." };
  const lastDay = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  const from = `${match[1]}-${match[2]}-01`;
  const to = `${match[1]}-${match[2]}-${String(lastDay).padStart(2, "0")}`;
  const result = await db.rpc("ops_postsale_report_v1", { p_from: from, p_to: to });
  if (result.error) throw result.error;
  return { month: `${match[1]}-${match[2]}`, from, to, orders: Array.isArray(result.data?.orders) ? result.data.orders : [] };
}

// Aba "Notas fiscais": só leitura. As notas vêm do Bling pelo hub; nada é emitido, alterado ou cancelado aqui.
const INVOICE_ERRORS: Record<string, string> = {
  invalid_range: "Período inválido.",
  range_too_long: "Escolha um período de até 3 meses.",
  bling_nfe_scope_missing: "O Bling não liberou a leitura de notas fiscais para este acesso.",
  bling_rate_limited: "O Bling pediu para esperar um pouco. Tente de novo em instantes.",
  bling_bridge_not_configured: "A ligação com o Bling não está configurada.",
  invalid_access_key: "Esta nota não tem chave de acesso.",
};
async function fiscalInvoicesList(input: any) {
  const call = await separationFiscalHubCall("fiscal_invoices_list", {
    from: clean(input?.from, 10), to: clean(input?.to, 10), page: Number(input?.page) || 1, situation: clean(input?.situation, 2),
    tipo: clean(input?.tipo, 1),
  });
  if (call.error) {
    return { error: call.error, status: call.status || 502, message: INVOICE_ERRORS[call.error] || "Não foi possível consultar as notas no Bling agora." };
  }
  const { ok: _ok, external_write: _write, ...data } = call.data || {};
  return data;
}
async function fiscalInvoicePdf(input: any) {
  const call = await separationFiscalHubCall("fiscal_invoice_pdf", { access_key: clean(input?.access_key, 60) });
  if (call.error) {
    return { error: call.error, status: call.status || 502, message: INVOICE_ERRORS[call.error] || "O PDF desta nota ainda não está disponível no Bling." };
  }
  return { filename: call.data?.filename || "DANFE.pdf", content_type: "application/pdf", content: call.data?.content || "" };
}

// Aba "Compras (XML)": notas de entrada (compras de fornecedores) guardadas no sistema a partir dos XMLs importados.
const PURCHASE_XML_MAX_FILES = 10;
const PURCHASE_XML_MAX_CHARS = 2_000_000;
function purchaseXmlMonth(value: unknown) {
  const month = clean(value, 7) || todayInCuiaba().slice(0, 7);
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match || Number(match[1]) < 2020 || Number(match[1]) > 2100) return null;
  const year = Number(match[1]), mon = Number(match[2]);
  const next = mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, "0")}`;
  return { month: `${match[1]}-${match[2]}`, from: `${match[1]}-${match[2]}-01T00:00:00-03:00`, to: `${next}-01T00:00:00-03:00` };
}
async function purchaseXmlList(input: any) {
  const range = purchaseXmlMonth(input?.month);
  if (!range) return { error: "invalid_month", status: 400, message: "Mês inválido." };
  const found = await db.from("purchase_xml_documents")
    .select("id,document_key,issued_at,supplier_name,supplier_document,recipient_kind,total_amount,item_count,source,created_at,metadata")
    .gte("issued_at", range.from).lt("issued_at", range.to)
    .order("issued_at", { ascending: false }).limit(500);
  if (found.error) throw found.error;
  const documents = (found.data || []).map((row: any) => {
    const key = clean(row.document_key, 60);
    return {
      id: uuid(row.id),
      number: clean(row.metadata?.invoice_number, 20) || (key.length === 44 ? key.slice(25, 34).replace(/^0+/, "") : null),
      series: clean(row.metadata?.series, 8) || (key.length === 44 ? key.slice(22, 25).replace(/^0+/, "") : null),
      access_key: key.length === 44 ? key : null,
      issued_at: row.issued_at,
      supplier_name: clean(row.supplier_name, 140) || null,
      supplier_document: clean(row.supplier_document, 20) || null,
      total: Number(row.total_amount) || 0,
      items: Number(row.item_count) || 0,
      imported_at: row.created_at,
      personal: row.recipient_kind === "CPF",
    };
  });
  return { month: range.month, documents };
}
async function purchaseXmlDownload(input: any) {
  const id = uuid(input?.id);
  if (!id) return { error: "invalid_id", status: 400, message: "Nota inválida." };
  const doc = await db.from("purchase_xml_documents").select("storage_path,document_key").eq("id", id).maybeSingle();
  if (doc.error) throw doc.error;
  if (!doc.data?.storage_path) return { error: "xml_not_found", status: 404, message: "O XML desta nota não está guardado." };
  const filename = (clean(doc.data.document_key, 60) || id) + ".xml";
  const signed = await db.storage.from("purchase-xml").createSignedUrl(doc.data.storage_path, 300, { download: filename });
  if (signed.error) throw signed.error;
  return { url: signed.data.signedUrl, filename };
}
async function purchaseXmlImport(input: any) {
  const files = Array.isArray(input?.files) ? input.files : [];
  if (!files.length || files.length > PURCHASE_XML_MAX_FILES) {
    return { error: "files_1_to_10_required", status: 400, message: "Envie de 1 a 10 arquivos por vez." };
  }
  const clearFiles = files.map((file: any) => ({ name: clean(file?.name, 160), xml: String(file?.xml ?? "").slice(0, PURCHASE_XML_MAX_CHARS + 1) }));
  if (clearFiles.some((file: any) => !file.xml || file.xml.length > PURCHASE_XML_MAX_CHARS)) {
    return { error: "xml_size_invalid", status: 400, message: "Um dos arquivos está vazio ou é grande demais para um XML de nota." };
  }
  const call = await separationFiscalHubCall("purchase_xml_inbox_import", { files: clearFiles });
  if (call.error) return { error: call.error, status: call.status || 502, message: "Não foi possível importar agora. Tente de novo em instantes." };
  const data = call.data || {};
  return {
    processed: Number(data.processed) || 0, duplicates: Number(data.duplicates) || 0, failed: Number(data.failed) || 0,
    products_created: Number(data.products_created) || 0, products_updated: Number(data.products_updated_count) || 0,
    results: (Array.isArray(data.results) ? data.results : []).map((row: any) => ({
      name: clean(row?.name, 160), ok: row?.ok === true, duplicate: row?.duplicate === true, items: Number(row?.items) || 0,
      error: row?.ok === true ? null : clean(row?.error, 160) || "erro",
    })),
  };
}

// Pedido que saiu para entrega e voltou (cliente ausente etc.) fica em "Não entregues", não em "Expedição".
async function attachOpenReturnCases(rows: any[]) {
  const ids = rows.filter((order) => order.status === "out_for_delivery").map((order) => uuid(order.id)).filter(Boolean);
  if (!ids.length) return rows;
  const result = await db.from("order_delivery_return_cases")
    .select("order_id,status,reason_label,failed_at").in("order_id", ids).neq("status", "closed");
  if (result.error) {
    console.error("order_return_cases", clean(result.error.message, 200));
    return rows;
  }
  const byOrder = new Map((result.data || []).map((row: any) => [uuid(row.order_id), row]));
  return rows.map((order) => byOrder.has(uuid(order.id)) ? { ...order, delivery_failure_case: byOrder.get(uuid(order.id)) } : order);
}

async function ordersList(input: any) {
  const stage = ["new", "separating", "expedition"].includes(input.stage) ? input.stage : "new";
  const statuses = stage === "new"
    ? ["storefront_received", "received"]
    : stage === "separating"
      ? ["confirmed", "processing"]
      : ["ready", "out_for_delivery", "delivered"];
  const result = await db.from("orders")
    .select("id,order_number,status,total,created_at,updated_at,phone_e164,delivery_address,checkout_snapshot,customer_snapshot,source,payment_method,bling_order_id,sync_status,conversation_id,whatsapp_account_id")
    .in("source", ORDER_SOURCES)
    .in("status", statuses)
    .order("created_at", { ascending: false })
    .limit(200);
  if (result.error) throw result.error;
  const orders = await attachOrderInvoiceWhatsapp(await attachOrderFiscalStatus(await attachOrderWhatsappNotices(await attachPublicOrderCodes(await attachOrderWhatsappSource(result.data || [])))));
  return { orders: stage === "expedition" ? await attachOpenReturnCases(orders) : orders, stage };
}

async function orderById(value: unknown): Promise<any> {
  const id = uuid(value);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const result = await db.from("orders")
    .select("id,order_number,status,total,created_at,updated_at,phone_e164,delivery_address,checkout_snapshot,customer_snapshot,source,payment_method")
    .eq("id", id)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data || !supportedOrder(result.data)) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  const orders = await attachPublicOrderCodes([result.data]);
  return { order: orders[0] };
}

async function orderDetail(input: any) {
  const found = await orderById(input.order_id || input.id);
  if (found.error) return found;
  const order = found.order;
  const result = await db.from("order_items")
    .select("id,order_id,product_id,sku_snapshot,name_snapshot,quantity,unit_price,line_total,metadata")
    .eq("order_id", order.id)
    .order("created_at", { ascending: true });
  if (result.error) throw result.error;
  const allItems = result.data || [];
  const hasComponents = allItems.some((item: any) => item.metadata?.history_kind === "basket_mold_component");
  const items = allItems
    .filter((item: any) => !(hasComponents && item.metadata?.history_kind === "basket_mold"))
    .map((item: any) => ({
      id: item.id,
      name: item.name_snapshot || "Produto",
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      image_url: item.metadata?.image_url || "",
      sku: item.sku_snapshot || "",
      product_id: item.product_id || null,
      basket_name: item.metadata?.basket_name || "",
      editable: Boolean(item.product_id) && ["product", "basket_mold_component"].includes(String(item.metadata?.history_kind || "product")),
    }));
  const [trackedOrder] = await attachOrderWhatsappNotices([order]);
  return { order: trackedOrder, items, label: shippingLabelInfo(allItems, await labelVolumeSettings()) };
}

// Volumes de cada tipo de cesta: o que o Admin salvou, ou os números de sempre quando não há nada salvo.
async function labelVolumeSettings(): Promise<Record<string, number>> {
  const result = await db.from("basket_label_volumes_v1").select("size_key,volumes");
  if (result.error) {
    console.error("label_volumes_load", clean(result.error.message, 200));
    return { ...DEFAULT_LABEL_VOLUMES };
  }
  const saved = Object.fromEntries((result.data || []).map((row: any) => [String(row.size_key), Number(row.volumes)]));
  return Object.keys(saved).length ? saved : { ...DEFAULT_LABEL_VOLUMES };
}

// Tipos de cesta com o número de volumes (etiquetas) de cada um: salvos + tipos ativos ainda sem número.
async function labelVolumesGet() {
  const [saved, types] = await Promise.all([
    db.from("basket_label_volumes_v1").select("size_key,label,volumes"),
    db.from("basket_admin_basket_types").select("name,sort_order,metadata").eq("is_active", true).order("sort_order", { ascending: true }),
  ]);
  if (saved.error) throw saved.error;
  if (types.error) throw types.error;
  const byKey = new Map<string, any>();
  for (const type of types.data || []) {
    if (type.metadata?.flow_v1?.enabled !== true) continue;
    const key = labelSizeKey(type.name);
    if (key.length < 2) continue;
    byKey.set(key, { key, label: clean(type.name, 60), volumes: (DEFAULT_LABEL_VOLUMES as Record<string, number>)[key] || 1, order: Number(type.sort_order || 0) });
  }
  for (const row of saved.data || []) {
    const key = String(row.size_key);
    const base = byKey.get(key) || { key, label: clean(row.label, 60) || key, order: 1000 };
    byKey.set(key, { ...base, volumes: Number(row.volumes) });
  }
  const list = [...byKey.values()].sort((a, b) => a.order - b.order || String(a.label).localeCompare(String(b.label), "pt-BR"));
  return { types: list.map(({ key, label, volumes }) => ({ key, label, volumes })) };
}

async function labelVolumesSave(input: any) {
  const list = Array.isArray(input.types) ? input.types.slice(0, 30) : [];
  if (!list.length) return { error: "invalid_label_volumes", status: 400, message: "Nada para salvar." };
  const known = new Map<string, string>((await labelVolumesGet()).types.map((type: any) => [type.key, type.label]));
  const rows: any[] = [];
  for (const entry of list) {
    const key = clean(entry?.key, 40);
    const volumes = Math.round(Number(entry?.volumes));
    if (!known.has(key) || !Number.isFinite(volumes) || volumes < 1 || volumes > 6) {
      return { error: "invalid_label_volumes", status: 400, message: "Use de 1 a 6 volumes por cesta." };
    }
    rows.push({ size_key: key, label: known.get(key), volumes, updated_at: new Date().toISOString() });
  }
  const saved = await db.from("basket_label_volumes_v1").upsert(rows, { onConflict: "size_key" });
  if (saved.error) throw saved.error;
  return await labelVolumesGet();
}

// Pedido pelo código completo (letras e números, sem diferenciar maiúscula), em qualquer etapa.
async function orderFindByCode(input: any) {
  const code = clean(input.code, 40);
  if (code.replace(/[^A-Za-z0-9]/g, "").length < 3) return { error: "invalid_order_code", status: 400, message: "Digite o código completo do pedido." };
  const found = await db.rpc("ops_desk_find_orders_v1", { p_code: code });
  if (found.error) throw found.error;
  const ids = (Array.isArray(found.data) ? found.data : []).map((value: unknown) => uuid(value)).filter(Boolean);
  for (const id of ids) {
    const detail = await orderDetail({ order_id: id });
    if (!detail.error) return detail;
  }
  return { error: "order_not_found", status: 404, message: "Pedido não encontrado. Confira o código." };
}


async function confirmStorefrontOrder(input: any) {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const result = await db.from("orders")
    .update({ status: "confirmed", confirmed_at: new Date().toISOString() })
    .eq("id", id)
    .in("source", ORDER_SOURCES)
    .in("status", ["storefront_received", "received"])
    .select("id,order_number,status,total,source")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { error: "order_not_confirmable", status: 409, message: "O pedido já foi confirmado ou não está aguardando confirmação." };
  return { order: result.data };
}

async function orderSeparation(input: any) {
  const found = await orderById(input.order_id || input.id);
  if (found.error) return found;
  if (!["confirmed", "processing"].includes(String(found.order.status))) {
    return { error: "order_not_separable", status: 409, message: "Este pedido não está aguardando separação." };
  }
  const result = await db.rpc("ops2_get_order_separation_v2", { p_order_id: found.order.id });
  if (result.error) throw result.error;
  const separation = result.data || {};
  const rows = Array.isArray(separation.items) ? separation.items : [];
  const itemIds = rows.map((item: any) => uuid(item.order_item_id)).filter(Boolean);
  if (!itemIds.length) return { separation };
  const metadataResult = await db.from("order_items").select("id,metadata").in("id", itemIds);
  if (metadataResult.error) throw metadataResult.error;
  const substitutions = new Map<string, any>();
  for (const row of metadataResult.data || []) {
    const substitution = row.metadata?.separation_substitution;
    if (substitution) substitutions.set(String(row.id), substitution);
  }
  return {
    separation: Object.assign({}, separation, {
      items: rows.map((item: any) => {
        const substitution = substitutions.get(String(item.order_item_id));
        return substitution ? Object.assign({}, item, { state: "substituted", substitution }) : item;
      }),
    }),
  };
}

async function setOrderSeparator(input: any) {
  const id = uuid(input.order_id || input.id);
  const key = clean(input.separator_key, 40).toLowerCase();
  if (!id || !SEPARATOR_KEYS.has(key)) return { error: "invalid_separator", status: 400, message: "Selecione um separador válido." };
  const found = await orderById(id);
  if (found.error) return found;
  if (!["confirmed", "processing"].includes(String(found.order.status))) {
    return { error: "order_not_separable", status: 409, message: "Este pedido não está aguardando separação." };
  }
  const result = await db.rpc("ops2_set_order_separator_v2", { p_order_id: id, p_separator_key: key });
  if (result.error) throw result.error;
  return { assignment: result.data, separator_key: key };
}

async function setOrderSeparationItem(input: any) {
  const id = uuid(input.order_id);
  const itemId = uuid(input.order_item_id);
  const state = ["missing", "separated", "substituted"].includes(input.state) ? input.state : "";
  const replacementProductId = state === "substituted" ? uuid(input.replacement_product_id) : "";
  const separatorKey = clean(input.separator_key, 40).toLowerCase();
  const expected = clean(input.expected_order_updated_at, 80);
  if (!id || !itemId || !state || (state === "substituted" && !replacementProductId) || !expected || !SEPARATOR_KEYS.has(separatorKey)) {
    return { error: "invalid_separation_update", status: 400, message: "Não foi possível conferir este produto. Atualize a separação." };
  }
  // Corrigir uma conferência já feita (Encontrado <-> Não encontrado), inclusive desfazendo substituição.
  if (input.change === true && state !== "substituted") {
    const changed = await db.rpc("ops2_admin_change_order_separation_item_v1", {
      p_order_id: id, p_order_item_id: itemId, p_new_state: state, p_expected_order_updated_at: expected, p_separator_key: separatorKey,
    });
    if (changed.error) throw changed.error;
    if (changed.data?.ok !== true) {
      const code = String(changed.data?.error || "separation_change_failed");
      const messages: Record<string, string> = {
        stale_order_version: "A separação mudou em outra tela. Atualize e tente novamente.",
        separation_already_completed: "A separação já foi concluída. Não dá mais para mudar.",
        replacement_stock_already_consumed: "O estoque deste pedido já foi aplicado. Atualize a separação.",
        item_not_checked_yet: "Este produto ainda não foi conferido.",
      };
      return { error: code, status: 409, message: messages[code] || "Não foi possível mudar este produto. Atualize a separação." };
    }
    return { update: changed.data };
  }
  const result = await db.rpc("ops2_admin_set_order_separation_item_v1", {
    p_order_id: id,
    p_order_item_id: itemId,
    p_state: state,
    p_expected_order_updated_at: expected,
    p_separator_key: separatorKey,
    p_replacement_product_id: replacementProductId || null,
  });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) {
    const code = String(result.data?.error || "separation_update_failed");
    const messages: Record<string, string> = {
      insufficient_replacement_stock: "O estoque disponível desse produto é insuficiente para substituir esta quantidade.",
      replacement_product_unavailable: "O produto substituto está inativo ou sem estoque. Escolha outro produto.",
      replacement_stock_already_consumed: "O estoque deste pedido já foi aplicado. Atualize a separação.",
      item_already_checked: "Este produto já foi conferido em outra tela. Atualize a separação.",
      stale_order_version: "A separação mudou em outra tela. Atualize e tente novamente.",
    };
    return { error: code, status: 409, message: messages[code] || "A separação mudou em outra tela. Atualize e tente novamente." };
  }
  return { update: result.data };
}

async function cancelSiteOrder(input: any, cancelledBy = "Admin") {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const found = await orderById(id);
  if (found.error) return found;
  const result = await db.rpc("ops2_admin_cancel_site_order_v1", { p_order_id: id });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) {
    const code = String(result.data?.error || "order_cancel_failed");
    return {
      error: code,
      status: 409,
      message: code === "order_cancel_not_allowed"
        ? "Este pedido já foi enviado ao Bling ou avançou para expedição e não pode ser excluído por aqui."
        : "O pedido mudou em outra tela. Atualize a lista e tente novamente.",
    };
  }
  // Motivo e autor ficam gravados no pedido. Se a gravação falhar, o cancelamento já feito vale.
  const reason = clean(input.reason, 200);
  const saved = await db.from("orders")
    .update({ cancel_reason: reason || null, cancelled_by: clean(cancelledBy, 80) || "Admin" })
    .eq("id", id);
  if (saved.error) console.error("order_cancel_reason_save_failed", saved.error.message);
  return { cancelled: true, order_id: id, order_number: found.order.order_number || null };
}

async function separationFiscalHubCall(subaction: string, extra: any = {}) {
  const key = await db.rpc("get_bling_hub_key_v2");
  if (key.error || !key.data) return { error: "bling_bridge_not_configured", status: 503 };
  try {
    const response = await fetch(SUPABASE_URL.replace(/\/+$/, "") + "/functions/v1/admin-service-intelligence-v1", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-dona-antonia-bling-hub-key": String(key.data) },
      body: JSON.stringify({ action: "vitrine_bling_hub_internal", subaction, ...extra }),
      signal: AbortSignal.timeout(120000),
    });
    const data = await response.json().catch(() => ({ ok: false, error: "invalid_bling_response" }));
    if (!response.ok || data?.ok === false) {
      return { error: String(data?.error || "bling_hub_unavailable"), status: response.status || 502, detail: data?.detail || null, data };
    }
    return { data };
  } catch (error) {
    return { error: "bling_hub_unavailable", status: 502, detail: clean((error as Error)?.message || error, 240) };
  }
}

async function openSeparationNotificationAttention(orderId: string, evidence: any = {}) {
  try {
    await db.rpc("ops_open_attention_v1", {
      p_type: "order_separation_notification_pending",
      p_summary: "Separação concluída; a confirmação ao cliente precisa ser conferida.",
      p_entity_type: "order", p_entity_id: orderId, p_correlation_id: orderId,
      p_priority: "high", p_owner_role: "supervisor",
      p_recommended_action: "Confira o status da mensagem de separação antes de tentar reenviar.",
      p_evidence: evidence || {}, p_source_system: "whatsapp",
      p_idempotency_key: "order-separation-whatsapp-auto-v1:" + orderId, p_due_at: null,
    });
  } catch {}
}

async function runSeparationCustomerNotification(orderId: string) {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error("whatsapp_internal_key_unavailable");
  const response = await fetch(
    SUPABASE_URL.replace(/\/+$/, "") + "/functions/v1/order-separation-notify-v1",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-key": SERVICE_ROLE_KEY },
      body: JSON.stringify({ order_id: orderId }),
      signal: AbortSignal.timeout(30000),
    },
  );
  const result = await response.json().catch(() => ({ ok: false, error: "invalid_notification_response" }));
  if (!response.ok || result?.ok !== true) {
    throw new Error(String(result?.error || "separation_notification_failed"));
  }

  const status = clean(result.status, 40).toLowerCase() || "unknown";
  const saved = {
    attempted: true, status, meta_accepted: status === "accepted",
    notification_id: uuid(result.notification_id) || null,
    template_name: clean(result.template_name, 160) || null,
    provider_message_id: clean(result.provider_message_id, 160) || null,
    reason: clean(result.reason, 120) || null,
    updated_at: new Date().toISOString(),
  };
  await markSeparationFiscalMetadata(orderId, { customer_notification: saved });
  if (status === "pending") await openSeparationNotificationAttention(orderId, saved);
  return saved;
}

function separationFiscalObject(value: any) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function buildSeparationFiscalSnapshot(orderId: string) {
  const [orderResult, itemsResult, completionResult, reservationsResult] = await Promise.all([
    db.from("orders").select("*").eq("id", orderId).maybeSingle(),
    db.from("order_items").select("id,product_id,sku_snapshot,name_snapshot,quantity,unit_price,metadata,created_at")
      .eq("order_id", orderId).order("created_at", { ascending: true }),
    db.from("order_separation_completions_v1")
      .select("deliverable_order_item_ids,completed_at,metadata").eq("order_id", orderId).maybeSingle(),
    db.from("vitrine_stock_reservations").select("status,expires_at").eq("order_id", orderId),
  ]);
  if (orderResult.error) throw orderResult.error;
  if (itemsResult.error) throw itemsResult.error;
  if (completionResult.error) throw completionResult.error;
  if (reservationsResult.error) throw reservationsResult.error;
  const order = orderResult.data;
  const completion = completionResult.data;
  if (!order) throw new Error("order_not_found");
  if (!completion?.completed_at || completion.metadata?.stock_applied !== true) {
    throw new Error("separation_completion_not_recorded");
  }

  let ids = Array.isArray(completion.deliverable_order_item_ids)
    ? completion.deliverable_order_item_ids.map((value: any) => String(value))
    : [];
  if (!ids.length) {
    const separated = await db.from("order_separation_items_v1").select("order_item_id")
      .eq("order_id", orderId).eq("state", "separated");
    if (separated.error) throw separated.error;
    ids = (separated.data || []).map((row: any) => String(row.order_item_id)).filter(Boolean);
  }
  const idSet = new Set(ids);
  const rows = (itemsResult.data || []).filter((item: any) => idSet.has(String(item.id)));
  const productIds = [...new Set(rows.map((item: any) => String(item.product_id || "")).filter(Boolean))];
  const products = new Map<string, any>();
  if (productIds.length) {
    const result = await db.from("products").select("id,sku,gtin,name").in("id", productIds);
    if (result.error) throw result.error;
    for (const product of result.data || []) products.set(String(product.id), product);
  }

  const grouped = new Map<string, any>();
  for (const item of rows) {
    if (!item.product_id) continue;
    const metadata = separationFiscalObject(item.metadata);
    const kind = String(metadata.history_kind || "");
    const centsFromMetadata = Number(metadata.unit_price_cents);
    const unit = kind.includes("component") && Number.isFinite(centsFromMetadata)
      ? Math.round(centsFromMetadata) : Math.round(Number(item.unit_price || 0) * 100);
    const quantity = Number(item.quantity || 0);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const product = products.get(String(item.product_id));
    const key = String(item.product_id) + "|" + unit;
    const current = grouped.get(key);
    if (current) current.quantity = Math.round((current.quantity + quantity) * 1000) / 1000;
    else grouped.set(key, {
      product_id: item.product_id, sku: item.sku_snapshot || product?.sku || "",
      gtin: product?.gtin || "", name: item.name_snapshot || product?.name || "Produto",
      quantity, unit_price_cents: unit, source_kind: kind.includes("component") ? "basket_component" : "product",
    });
  }

  const items = [...grouped.values()];
  const itemCents = items.reduce((sum: number, item: any) =>
    sum + Math.round(Number(item.quantity) * Number(item.unit_price_cents)), 0);
  const customer = separationFiscalObject(order.customer_snapshot);
  const delivery = separationFiscalObject(order.delivery_address);
  const totalCents = cents(order.total);
  const reservations = reservationsResult.data || [];
  const stockConsumed = reservations.some((row: any) => row.status === "consumed");
  const stockReserved = stockConsumed || reservations.some((row: any) =>
    row.status === "reserved" && (!row.expires_at || Date.parse(row.expires_at) > Date.now())
  );
  const stockReleased = !stockReserved && reservations.some((row: any) => row.status === "released");
  const paymentMethod = clean(order.payment_method, 80);
  return {
    source_order_id: orderId, order_number: order.order_number || "",
    status: order.status || "ready", created_at: order.created_at,
    queue_reason: "separation_completed", issues: [],
    customer: {
      source_customer_id: order.customer_id || delivery.source_customer_id || customer.customer_id || null,
      name: customer.name || customer.full_name || delivery.customer_name || delivery.recipient_name || "",
    },
    delivery,
    payment: {
      method: paymentMethod, label: paymentMethod, timing: "on_delivery", source: clean(order.source, 80) || "vitrine",
      stock_reserved: stockReserved, stock_consumed: stockConsumed, stock_released: stockReleased,
      stock_model: "canonical_vitrine_v1",
    },
    items,
    totals: { individual_products_cents: itemCents, commercial_order_cents: totalCents, commercial_delta_cents: totalCents - itemCents },
  };
}

async function markSeparationFiscalMetadata(orderId: string, metadata: any) {
  const result = await db.rpc("ops2_mark_order_separation_completion_v2", {
    p_order_id: orderId, p_phase: "completed", p_metadata: metadata,
  });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) throw new Error(String(result.data?.error || "separation_completion_update_failed"));
}

async function openSeparationFiscalAttention(orderId: string, type: string, summary: string, action: string, evidence: any = {}) {
  try {
    await db.rpc("ops_open_attention_v1", {
      p_type: type, p_summary: summary, p_entity_type: "order", p_entity_id: orderId,
      p_correlation_id: orderId, p_priority: "high", p_owner_role: "supervisor",
      p_recommended_action: action, p_evidence: evidence || {}, p_source_system: "bling",
      p_idempotency_key: "order-fiscal-auto-v5:" + type + ":" + orderId, p_due_at: null,
    });
  } catch {}
}

async function runSeparationFiscalIntegration(orderId: string) {
  let blingVerified: any = { attempted: true, ok: false };
  try {
    const snapshot = await buildSeparationFiscalSnapshot(orderId);
    const verified = await separationFiscalHubCall("ops2_ensure_order_state", {
      payload: snapshot, target_key: "verified", canary: false,
    });
    if (verified.error || verified.data?.ok !== true) {
      const failure: any = new Error(String(verified.error || verified.data?.error || "bling_order_verification_failed"));
      failure.unresolved = blingUnresolvedProducts(verified.data);
      failure.blockers = blingBlockerCodes(verified.data);
      throw failure;
    }
    blingVerified = { attempted: true, ok: true, bling_order_id: verified.data?.bling_order_id || null };
    await markSeparationFiscalMetadata(orderId, {
      bling_verified: true, bling_order_id: blingVerified.bling_order_id, verified_at: new Date().toISOString(),
      bling_verify_error: null, bling_verify_unresolved: [], bling_verify_blockers: [],
    });
  } catch (error) {
    const reason = clean((error as Error)?.message || error, 300) || "bling_order_verification_failed";
    const unresolved = Array.isArray((error as any)?.unresolved) ? (error as any).unresolved : [];
    const blockers = Array.isArray((error as any)?.blockers) ? (error as any).blockers : [];
    blingVerified = { attempted: true, ok: false, error: reason, unresolved_products: unresolved, blockers };
    try {
      await markSeparationFiscalMetadata(orderId, {
        bling_verified: false, bling_verify_error: reason, bling_verify_failed_at: new Date().toISOString(),
        bling_verify_unresolved: unresolved, bling_verify_blockers: blockers,
      });
    } catch {}
    await openSeparationFiscalAttention(orderId, "order_bling_verified_pending",
      "Separação concluída; sincronização Verificado no Bling está pendente.",
      "Revise a integração do pedido com o Bling. A separação física já foi concluída.", blingVerified);
    return { bling_verified: blingVerified, fiscal_auto: { attempted: false, ok: false, error: "bling_not_verified" } };
  }

  const fiscalConfig = await db.from("fiscal_runtime_config")
    .select("enabled,execution_mode,bling_invoice_send_enabled")
    .eq("id", 1).maybeSingle();
  const invoiceSendingEnabled = !fiscalConfig.error
    && fiscalConfig.data?.enabled === true
    && String(fiscalConfig.data?.execution_mode || "").toLowerCase() === "live"
    && fiscalConfig.data?.bling_invoice_send_enabled === true;
  if (!invoiceSendingEnabled) {
    const reason = fiscalConfig.error ? "fiscal_send_config_unavailable" : "fiscal_invoice_sending_disabled";
    let fiscal: any = { attempted: false, ok: false, authorized: false, skipped: true, stage: "paused", error: reason };
    try {
      await markSeparationFiscalMetadata(orderId, {
        bling_verified: true, bling_order_id: blingVerified.bling_order_id || null,
        fiscal_auto_attempted: false, fiscal_auto_ok: false, fiscal_auto_authorized: false,
        fiscal_auto_skipped: true, fiscal_auto_stage: "paused", fiscal_auto_error: reason,
        fiscal_auto_at: new Date().toISOString(), external_integrations_pending: true,
      });
    } catch (error) {
      fiscal = { ...fiscal, metadata_persisted: false, metadata_error: clean((error as Error)?.message || error, 240) };
    }
    return { bling_verified: blingVerified, fiscal_auto: fiscal };
  }

  let fiscal: any;
  try {
    const preflight = await db.rpc("ops2_fiscal_dispatch_preflight_v1", { p_order_id: orderId });
    if (preflight.error) {
      fiscal = { attempted: false, ok: false, error: "fiscal_preflight_unavailable", detail: clean(preflight.error.message, 240) };
    } else if (preflight.data?.ready !== true) {
      fiscal = { attempted: false, ok: false, error: "fiscal_preflight_blocked", blockers: preflight.data?.blockers || [] };
    } else {
      const preview = await separationFiscalHubCall("fiscal_dispatch_preview", { source_order_id: orderId });
      if (preview.error || preview.data?.ok !== true) {
        fiscal = { attempted: false, ok: false, error: String(preview.error || preview.data?.error || "fiscal_dispatch_preview_unavailable") };
      } else if (preview.data?.already_authorized === true || preview.data?.invoice?.situation?.authorized === true) {
        fiscal = { attempted: false, ok: true, authorized: true, stage: "authorized", idempotent_replay: true };
      } else if (Array.isArray(preview.data?.hard_blockers) && preview.data.hard_blockers.length) {
        fiscal = { attempted: false, ok: false, error: "fiscal_dispatch_not_eligible", blockers: preview.data.hard_blockers };
      } else if (preview.data?.config?.human_issue_enabled !== true || preview.data?.config?.dispatch_gate_mode !== "enforce") {
        fiscal = { attempted: false, ok: false, error: "fiscal_auto_issue_not_enabled" };
      } else {
        const issued = await separationFiscalHubCall("fiscal_dispatch_canary_human_execute", {
          source_order_id: orderId, confirmation: "EMITIR_NFE",
        });
        if (issued.error || issued.data?.ok !== true) {
          fiscal = { attempted: true, ok: false, error: String(issued.error || issued.data?.error || "fiscal_issue_failed"), detail: issued.detail || null };
        } else {
          const invoice = issued.data?.invoice || null;
          const authorized = issued.data?.authorized === true || invoice?.situation?.authorized === true;
          const jobStatus = String(issued.data?.job?.status || "").toLowerCase();
          const failed = invoice?.situation?.failed === true || ["failed", "error", "review_required", "rejected"].includes(jobStatus);
          const processing = issued.data?.pending === true || issued.data?.generated === true
            || Number(issued.data?.invoice_id || invoice?.id || 0) > 0
            || ["generating", "generated", "authorizing", "processing"].includes(jobStatus);
          const accepted = authorized || (!failed && processing);
          fiscal = {
            attempted: true, ok: accepted, authorized,
            stage: authorized ? "authorized" : accepted ? "processing" : "blocked",
            error: accepted ? null : String(issued.data?.error || "fiscal_result_not_confirmed"),
            invoice_id: Number(issued.data?.invoice_id || invoice?.id || 0) || null,
            invoice_number: invoice?.numero || null,
          };
        }
      }
    }
  } catch (error) {
    fiscal = { attempted: true, ok: false, error: clean((error as Error)?.message || error, 300) || "fiscal_issue_failed" };
  }

  let fiscalBlockedBy = "";
  if (fiscal?.ok !== true && String(fiscal?.error || "") === "fiscal_operation_in_progress") {
    fiscalBlockedBy = await fiscalLockHolderNote(orderId);
  }

  try {
    await markSeparationFiscalMetadata(orderId, {
      fiscal_auto_blocked_by: fiscalBlockedBy || null,
      bling_verified: true, bling_order_id: blingVerified.bling_order_id || null,
      fiscal_auto_attempted: fiscal?.attempted === true, fiscal_auto_ok: fiscal?.ok === true,
      fiscal_auto_authorized: fiscal?.authorized === true, fiscal_auto_stage: fiscal?.stage || null,
      fiscal_auto_error: fiscal?.ok === true ? null : String(fiscal?.error || "fiscal_issue_failed"),
      fiscal_auto_blockers: fiscal?.ok === true ? [] : (Array.isArray(fiscal?.blockers) ? fiscal.blockers.map((value: any) => clean(typeof value === "string" ? value : value?.code || "", 80)).filter(Boolean).slice(0, 12) : []),
      fiscal_auto_at: new Date().toISOString(), external_integrations_pending: fiscal?.ok !== true,
    });
  } catch (error) {
    fiscal = { ...fiscal, metadata_persisted: false, metadata_error: clean((error as Error)?.message || error, 240) };
  }

  if (fiscal?.ok !== true) {
    await openSeparationFiscalAttention(orderId, "order_fiscal_auto_issue_pending",
      "Pedido separado; a NF-e automática precisa de atenção.",
      "Abra o pedido e revise a pendência fiscal antes de liberar a expedição.", fiscal);
  }
  return { bling_verified: blingVerified, fiscal_auto: fiscal };
}

// Quando a fila fiscal está presa por outro pedido, diz qual é para o Admin mostrar ao dono.
async function fiscalLockHolderNote(currentOrderId: string): Promise<string> {
  try {
    const cfg = await db.from("fiscal_runtime_config").select("dispatch_fiscal_canary_enabled,dispatch_invoice_canary_source_order_id").eq("id", 1).maybeSingle();
    const holderId = uuid(cfg.data?.dispatch_invoice_canary_source_order_id);
    if (!holderId || cfg.data?.dispatch_fiscal_canary_enabled !== true || holderId === currentOrderId) return "";
    const [order, job] = await Promise.all([
      db.from("orders").select("order_number").eq("id", holderId).maybeSingle(),
      db.from("dispatch_fiscal_jobs").select("bling_invoice_number,status").eq("order_id", holderId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const number = clean(order.data?.order_number, 20);
    if (!number) return "";
    const invoice = clean(job.data?.bling_invoice_number, 20);
    return "Aguardando a nota" + (invoice ? " " + invoice : "") + " do pedido " + number + ", que ainda não foi autorizada no Bling. Abra essa nota no Bling, veja o erro e corrija; depois use \"Tentar a nota de novo\".";
  } catch (_error) {
    return "";
  }
}

function blingUnresolvedProducts(data: any) {
  const rows = Array.isArray(data?.unresolved_products) ? data.unresolved_products : [];
  return rows.slice(0, 20).map((row: any) => ({
    product_id: uuid(row?.product_id) || null, name: clean(row?.name, 160), sku: clean(row?.sku, 80),
    reason: clean(row?.reason, 60),
  }));
}

function blingBlockerCodes(data: any) {
  const rows = [...(Array.isArray(data?.blockers) ? data.blockers : []), ...(Array.isArray(data?.write_blockers) ? data.write_blockers : [])];
  return [...new Set(rows.map((row: any) => clean(typeof row === "string" ? row : row?.code || row?.error || "", 80)).filter(Boolean))].slice(0, 20);
}

async function separationCompletedFor(orderId: string) {
  const result = await db.from("order_separation_completions_v1")
    .select("completed_at,metadata").eq("order_id", orderId).maybeSingle();
  if (result.error) throw result.error;
  const done = Boolean(result.data?.completed_at) && result.data?.metadata?.stock_applied === true;
  return { done, metadata: result.data?.metadata || {} };
}

// Cadastra no Bling os produtos do pedido que ainda não têm vínculo (mesmo caminho do cadastro automático de produtos).
async function createMissingBlingProducts(productIds: string[], orderId: string) {
  const ids = [...new Set(productIds.map((value) => uuid(value)).filter(Boolean))];
  if (!ids.length) return { queued: 0 };
  const found = await db.from("products").select("*").in("id", ids);
  if (found.error) throw found.error;
  const jobs = (found.data || []).map((product: any) => ({
    domain: "product", operation: "create_product", source_id: product.id,
    idempotency_key: "vitrine_canonical:product:create:" + product.id + ":" + String(product.updated_at),
    payload: { product: {
      id: product.id, sku: product.sku || "", gtin: product.gtin || "", name: product.name || "",
      description: product.description_short || product.description_long || "", active: product.is_active !== false,
      sale_price_cents: Math.round(Number(product.price || 0) * 100), stock_quantity: Number(product.stock || 0),
      image_url: product.image_url || "", metadata: product.metadata || {}, expiration_date: product.validity_date || null,
    }, requested_from: "admin_resend", source_order_id: orderId },
  }));
  if (!jobs.length) return { queued: 0 };
  const queued = await separationFiscalHubCall("enqueue_jobs", { jobs });
  if (queued.error) return { error: queued.error, queued: 0 };
  const processed = await separationFiscalHubCall("process_product_jobs", { limit: Math.min(10, jobs.length) });
  return { queued: Number(queued.data?.queued || jobs.length), processed: processed.error ? { error: processed.error } : processed.data };
}

async function resendOrderToBling(input: any) {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const found = await orderById(id);
  if (found.error) return found;
  const separation = await separationCompletedFor(id);
  if (!separation.done) {
    return { error: "separation_not_completed", status: 409,
      message: "O pedido só vai ao Bling quando a separação é concluída. Conclua a separação primeiro." };
  }
  if (separation.metadata?.fiscal_auto_authorized === true) {
    return { error: "invoice_already_authorized", status: 409, message: "A nota fiscal deste pedido já foi autorizada. Não é preciso reenviar." };
  }
  // Se o pedido já tem nota no Bling, só consulta a situação dela (sem emitir nada). A consulta também libera a trava
  // de emissão quando a nota termina autorizada ou rejeitada, para o próximo pedido poder emitir.
  const consulted = await separationFiscalHubCall("fiscal_dispatch_reconcile", { source_order_id: id });
  const consult: any = consulted.data || {};
  if (!consulted.error && consult.ok !== false && consult.reason !== "invoice_not_found" && consult.reason !== "fiscal_dispatch_not_eligible"
    && (consult.reconciled === true || consult.invoice_id)) {
    const situation = clean(consult.invoice_situation?.label || consult.invoice_situation?.description || "", 80);
    if (consult.authorized === true) {
      try {
        await markSeparationFiscalMetadata(id, {
          bling_verified: true, fiscal_auto_authorized: true, fiscal_auto_ok: true, fiscal_auto_stage: "authorized",
          fiscal_auto_error: null, fiscal_auto_blockers: [], fiscal_auto_at: new Date().toISOString(), external_integrations_pending: false,
        });
      } catch {}
      return { sent: true, order_id: id, invoice_checked: true, message: "A nota fiscal deste pedido está autorizada no Bling." };
    }
    return {
      sent: false, order_id: id, invoice_checked: true, invoice_situation: situation || null, terminal: consult.terminal === true,
      message: consult.terminal === true
        ? "A nota deste pedido está " + (situation ? "\"" + situation + "\"" : "encerrada") + " no Bling. Corrija o motivo no Bling e emita a nota de novo por lá. A trava de emissão foi liberada para os outros pedidos."
        : "A nota deste pedido ainda não foi autorizada no Bling" + (situation ? " (situação: " + situation + ")" : "") + ". Aguarde e consulte de novo.",
    };
  }
  let result: any = await runSeparationFiscalIntegration(id);
  let createdProducts: any = null;
  const unresolved = (result?.bling_verified?.unresolved_products || []).filter((row: any) => row.reason === "product_not_linked" && row.product_id);
  if (result?.bling_verified?.ok !== true && input.create_missing_products === true && unresolved.length) {
    createdProducts = await createMissingBlingProducts(unresolved.map((row: any) => row.product_id), id);
    result = await runSeparationFiscalIntegration(id);
  }
  const ok = result?.bling_verified?.ok === true;
  const stillUnresolved = result?.bling_verified?.unresolved_products || [];
  return {
    sent: ok, order_id: id, bling_order_id: result?.bling_verified?.bling_order_id || null,
    fiscal_auto: result?.fiscal_auto || null, created_products: createdProducts,
    unresolved_products: stillUnresolved,
    can_create_products: !ok && stillUnresolved.some((row: any) => row.reason === "product_not_linked" && row.product_id),
    error_code: ok ? null : String(result?.bling_verified?.error || "bling_order_verification_failed"),
    message: ok ? (result?.fiscal_auto?.ok === false && result?.fiscal_auto?.attempted !== false || result?.fiscal_auto?.error === "fiscal_preflight_blocked"
      ? "Pedido está no Bling, mas a nota fiscal ainda tem pendência. Veja o motivo no cartão do pedido."
      : "Pedido enviado ao Bling.") : "O Bling não aceitou o pedido. " + (stillUnresolved.length
      ? "Produtos sem cadastro no Bling: " + stillUnresolved.map((row: any) => row.name || row.sku).filter(Boolean).slice(0, 5).join(", ") + "."
      : "Veja o motivo no cartão do pedido."),
  };
}

// Desconto (entra como desconto na nota) ou acréscimo (entra como despesa extra). O Bling recebe a diferença entre
// o valor do pedido e a soma dos produtos, então basta ajustar o total e reenviar quando o pedido já foi ao Bling.
async function adjustOrderTotal(input: any, adjustedBy = "Admin") {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const kind = String(input.kind || "").toLowerCase();
  if (kind !== "discount" && kind !== "extra") return { error: "invalid_adjustment_kind", status: 400, message: "Escolha desconto ou acréscimo." };
  const amountCents = Math.round(Number(input.amount_cents));
  if (!Number.isFinite(amountCents) || amountCents <= 0 || amountCents > 5000000) {
    return { error: "invalid_adjustment_amount", status: 400, message: "Informe um valor maior que zero." };
  }
  const found = await db.from("orders")
    .select("id,order_number,status,total,discount,other_expenses,updated_at,checkout_snapshot")
    .eq("id", id).maybeSingle();
  if (found.error) throw found.error;
  const order = found.data;
  if (!order) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  if (!["storefront_received", "confirmed", "processing", "ready"].includes(String(order.status))) {
    return { error: "order_adjust_not_allowed", status: 409, message: "Este pedido já saiu para entrega ou foi encerrado. O valor não pode mais ser mudado aqui." };
  }
  const separation = await separationCompletedFor(id);
  if (separation.metadata?.fiscal_auto_authorized === true) {
    return { error: "invoice_already_authorized", status: 409, message: "A nota fiscal já foi autorizada. Cancele ou corrija a nota no Bling antes de mudar o valor." };
  }
  const beforeCents = cents(order.total);
  const afterCents = kind === "discount" ? beforeCents - amountCents : beforeCents + amountCents;
  if (afterCents < 0) return { error: "adjustment_exceeds_total", status: 409, message: "O desconto é maior que o valor do pedido." };

  const snapshot = order.checkout_snapshot && typeof order.checkout_snapshot === "object" ? order.checkout_snapshot : {};
  const history = Array.isArray(snapshot.admin_adjustments) ? snapshot.admin_adjustments : [];
  const entry = {
    kind, amount_cents: amountCents, before_cents: beforeCents, after_cents: afterCents,
    reason: clean(input.reason, 160) || null, by: clean(adjustedBy, 80), at: new Date().toISOString(),
  };
  const saved = await db.from("orders").update({
    total: afterCents / 100,
    discount: kind === "discount" ? Math.round((Number(order.discount || 0) + amountCents / 100) * 100) / 100 : order.discount,
    other_expenses: kind === "extra" ? Math.round((Number(order.other_expenses || 0) + amountCents / 100) * 100) / 100 : order.other_expenses,
    checkout_snapshot: { ...snapshot, admin_adjustments: [...history, entry].slice(-20) },
    updated_at: new Date().toISOString(),
  }).eq("id", id).eq("updated_at", order.updated_at).select("id").maybeSingle();
  if (saved.error) throw saved.error;
  if (!saved.data) return { error: "order_changed", status: 409, message: "O pedido mudou em outra tela. Atualize a lista e tente de novo." };

  // A checagem fiscal compara o valor final gravado na separação com o valor do pedido: os dois precisam andar juntos.
  const completionUpdate = await db.from("order_separation_completions_v1")
    .update({ final_total: afterCents / 100, updated_at: new Date().toISOString() }).eq("order_id", id);
  if (completionUpdate.error) console.error("order_adjust_completion_total", clean(completionUpdate.error.message, 200));

  let bling: any = null;
  if (separation.done) {
    try {
      const result: any = await runSeparationFiscalIntegration(id);
      bling = { sent: result?.bling_verified?.ok === true, error: result?.bling_verified?.ok === true ? null : String(result?.bling_verified?.error || "") };
    } catch (error) {
      bling = { sent: false, error: clean((error as Error)?.message || error, 200) };
    }
  }
  return {
    order_id: id, order_number: order.order_number, kind, before_cents: beforeCents, after_cents: afterCents,
    bling, message: bling && bling.sent !== true
      ? "Valor ajustado, mas o Bling não aceitou o pedido. Use \"Reenviar ao Bling\"."
      : "Valor do pedido ajustado.",
  };
}

const DUPLICATE_PAYMENT_LABELS: Record<string, string> = {
  pix: "PIX", cash: "Dinheiro", credit_card: "Cartão de crédito", food_card: "Cartão alimentação/refeição",
};

// As posições das cestas são recriadas a cada vez que a grade é salva: encaixa os produtos do pedido antigo nas de hoje
// e troca os indisponíveis por um compatível da própria cesta.
async function adaptBasketsToCurrentMold(rows: any[]) {
  const basketIds = [...new Set(rows.filter((row) => row.type === "basket_mold").map((row) => uuid(row.id)).filter(Boolean))];
  if (!basketIds.length) return { items: rows, swaps: [] as any[] };
  const molds = await db.from("basket_molds")
    .select("basket_id,basket_mold_positions(id,sort_order,basket_mold_position_options(product_id,sort_order,metadata))")
    .in("basket_id", basketIds);
  if (molds.error) throw molds.error;
  const bySort = (a: any, b: any) => Number(a.sort_order || 0) - Number(b.sort_order || 0);
  const positionsByBasket = new Map((molds.data || []).map((mold: any) => [String(mold.basket_id),
    [...(mold.basket_mold_positions || [])].sort(bySort).map((position: any) => ({
      id: position.id,
      options: [...(position.basket_mold_position_options || [])].sort(bySort).map((option: any) => ({
        product_id: option.product_id, base: Number(option.metadata?.base_quantity || 0),
      })),
    }))]));
  const productIds = new Set<string>();
  const addId = (value: unknown) => { const id = uuid(value); if (id) productIds.add(id); };
  for (const positions of positionsByBasket.values()) for (const position of positions) position.options.forEach((option: any) => addId(option.product_id));
  for (const row of rows) for (const component of Array.isArray(row.components) ? row.components : []) {
    addId(component?.product_id);
    (Array.isArray(component?.options) ? component.options : []).forEach((option: any) => addId(option?.product_id));
  }
  const products = await basketGridProductMap([...productIds]);
  const demand = new Map<string, number>();
  for (const row of rows) if (row.type !== "basket_mold" && uuid(row.id)) {
    demand.set(String(uuid(row.id)), (demand.get(String(uuid(row.id))) || 0) + Number(row.qty || 0));
  }
  const swaps: any[] = [];
  const result: any[] = [];
  for (const row of rows) {
    const positions = row.type === "basket_mold" ? positionsByBasket.get(String(uuid(row.id))) : null;
    if (!positions) { result.push(row); continue; }
    const adapted = remapBasketRow(row, positions, products, demand);
    result.push(adapted.row, ...adapted.loose);
    swaps.push(...adapted.swaps);
  }
  return { items: result, swaps };
}

// Cria um pedido novo (normal, em "Novo") com os mesmos produtos de um pedido anterior, multiplicando as quantidades.
// Passa pelo mesmo caminho do checkout: preço e estoque de hoje, mínimo do pedido e reserva de estoque.
async function duplicateOrder(input: any, createdBy = "Admin") {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const multiplier = Math.round(Number(input.quantity));
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > 50) {
    return { error: "invalid_quantity", status: 400, message: "Informe a quantidade de 1 a 50." };
  }
  const date = clean(input.delivery_date, 12);
  const todayCuiaba = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
  const lastDay = new Date(Date.now() - 4 * 3600 * 1000 + 60 * 86400000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < todayCuiaba || date > lastDay) {
    return { error: "invalid_delivery_date", status: 400, message: "Escolha uma data de entrega de hoje até os próximos 60 dias." };
  }
  const found = await db.from("orders")
    .select("id,order_number,status,phone_e164,payment_method,checkout_snapshot,cancelled_at")
    .eq("id", id).maybeSingle();
  if (found.error) throw found.error;
  const source = found.data;
  if (!source) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  if (source.cancelled_at || String(source.status) === "cancelled") {
    return { error: "order_cancelled", status: 409, message: "Este pedido foi cancelado e não pode ser duplicado." };
  }
  const snapshot = source.checkout_snapshot && typeof source.checkout_snapshot === "object" ? source.checkout_snapshot : {};
  const cart = Array.isArray(snapshot.cart) ? snapshot.cart.filter((row: any) => row && typeof row === "object") : [];
  const customer = snapshot.customer && typeof snapshot.customer === "object" ? { ...snapshot.customer } : null;
  if (!cart.length || !customer || !source.phone_e164) {
    return { error: "order_not_duplicable", status: 409, message: "Este pedido não guarda a lista original de produtos, então não dá para duplicar." };
  }
  let sourceCart = cart;
  const edited = (Array.isArray(snapshot.admin_item_edits) && snapshot.admin_item_edits.length > 0)
    || (Array.isArray(snapshot.replacements_done) && snapshot.replacements_done.some((entry: any) => entry?.auto !== true));
  if (edited) {
    const sold = await db.from("order_items").select("product_id,quantity,metadata").eq("order_id", id);
    if (sold.error) throw sold.error;
    const rebuilt = cartFromOrderItems(cart, sold.data || []);
    if (rebuilt.length) sourceCart = rebuilt;
  }
  // Pedido novo tem preço de hoje: o código da cesta compartilhada não vai junto.
  const multiplied = sourceCart.map(({ share_code: _code, ...row }: any) => ({ ...row, qty: Math.min(999, Math.round(Number(row.qty || 1) * multiplier)) }));
  const { items, swaps } = await adaptBasketsToCurrentMold(multiplied);
  delete customer.expected_total_cents;
  delete customer.coupon_code;
  customer.duplicated_from_order = source.order_number || null;
  const payment = DUPLICATE_PAYMENT_LABELS[String(source.payment_method || "")] || clean(snapshot.payment_label, 60) || "";
  const label = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" })
    .format(new Date(date + "T12:00:00Z"));
  // Produto inativo ou sem estoque não entra no pedido novo, mas fica guardado na lista "para substituir" do pedido.
  const pending: any[] = [];
  let cartItems = items;
  let created: any = null;
  for (let attempt = 0; attempt < 45; attempt++) {
    created = await db.rpc("create_vitrine_cart_order_v3", {
      p_phone: source.phone_e164, p_payment_method: payment, p_items: cartItems, p_customer_snapshot: customer,
      p_delivery: { date, label, reason: "admin_duplicate", time_zone: "America/Cuiaba", cutoff_hour: 11 },
    });
    if (!created.error) break;
    const code = clean(String(created.error.message || "").split("\n")[0], 80);
    let detail: any = {};
    try { detail = JSON.parse(String(created.error.details || "{}")); } catch {}
    const blockedId = uuid(detail?.product_id);
    const unavailable = code === "product_unavailable" || code.includes("insufficient");
    if (!unavailable || !blockedId || !cartItems.some((row: any) => uuid(row.id) === blockedId)) break;
    const removed = cartItems.filter((row: any) => uuid(row.id) === blockedId);
    cartItems = cartItems.filter((row: any) => uuid(row.id) !== blockedId);
    const product = await db.from("products").select("name,sku,image_url,is_active,price,offer_price,is_offer").eq("id", blockedId).maybeSingle();
    const quantity = removed.reduce((sum: number, row: any) => sum + Number(row.qty || 0), 0);
    pending.push({
      product_id: blockedId, name: clean(product.data?.name, 160) || "Produto", sku: clean(product.data?.sku, 80),
      image_url: clean(product.data?.image_url, 400), quantity,
      reason: product.data?.is_active === false ? "inactive" : "no_stock", available: Number(detail?.available ?? 0),
    });
    if (!cartItems.length) break;
  }
  if (created?.error || !created?.data) {
    const code = clean(String(created?.error?.message || "").split("\n")[0], 80);
    if (!cartItems.length) {
      return { error: "nothing_available", status: 409, message: "Nenhum produto deste pedido está ativo e com estoque hoje. Reponha o estoque e tente de novo." };
    }
    if (code.includes("minimum")) {
      return { error: code, status: 409, message: "Sem os produtos indisponíveis o pedido fica abaixo do valor mínimo da loja. Reponha o estoque ou aumente a quantidade." };
    }
    return { error: code || "order_duplicate_failed", status: 409, message: "Não foi possível criar o pedido novo (" + (code || "erro") + ")." };
  }
  const newId = uuid(created.data?.order_id);
  if (!newId) return { error: "order_duplicate_failed", status: 502, message: "O pedido novo não foi confirmado. Confira a lista antes de tentar de novo." };
  const row = await db.from("orders").select("order_number,checkout_snapshot").eq("id", newId).maybeSingle();
  try {
    await db.from("orders").update({
      checkout_snapshot: { ...(row.data?.checkout_snapshot || {}), duplicated_from: {
        order_id: id, order_number: source.order_number || null, quantity: multiplier, by: clean(createdBy, 80), at: new Date().toISOString() },
        ...(swaps.length ? { replacements_done: swaps.map((swap: any) => ({ ...swap, auto: true, at: new Date().toISOString() })) } : {}),
        ...(pending.length ? { pending_replacements: pending } : {}) },
    }).eq("id", newId);
  } catch {}
  return {
    order_id: newId, order_number: row.data?.order_number || null, total_cents: Number(created.data?.total_cents || 0),
    pending_count: pending.length, swaps,
    message: "Pedido " + (row.data?.order_number || "") + " criado em Novo."
      + (swaps.length ? " " + swaps.length + " produto(s) indisponíveis foram trocados por compatíveis; confira no cartão." : "")
      + (pending.length ? " " + pending.length + " produto(s) estão inativos ou sem estoque e aguardam substituição no cartão do pedido." : ""),
  };
}

// Troca (ou descarta) um produto da lista "para substituir" de um pedido novo ainda não confirmado.
async function replacePendingProduct(input: any) {
  const id = uuid(input.order_id || input.id);
  const pendingId = uuid(input.pending_product_id);
  if (!id || !pendingId) return { error: "invalid_request", status: 400, message: "Pedido ou produto inválido." };
  const found = await db.from("orders")
    .select("id,order_number,status,confirmed_at,total,subtotal,fiscal_subtotal,updated_at,checkout_snapshot,bling_order_id")
    .eq("id", id).maybeSingle();
  if (found.error) throw found.error;
  const order = found.data;
  if (!order) return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  if (String(order.status) !== "storefront_received" || order.confirmed_at || order.bling_order_id) {
    return { error: "order_already_confirmed", status: 409, message: "Este pedido já foi confirmado. A troca só vale antes de confirmar." };
  }
  const snapshot = order.checkout_snapshot && typeof order.checkout_snapshot === "object" ? order.checkout_snapshot : {};
  const list: any[] = Array.isArray(snapshot.pending_replacements) ? snapshot.pending_replacements : [];
  const entry = list.find((row: any) => uuid(row?.product_id) === pendingId);
  if (!entry) return { error: "pending_not_found", status: 404, message: "Esse produto já foi tratado. Atualize a lista." };
  const rest = list.filter((row: any) => uuid(row?.product_id) !== pendingId);
  const nextSnapshot = (extra: any = {}) => ({ ...snapshot, ...extra, pending_replacements: rest });

  if (input.dismiss === true) {
    const saved = await db.from("orders").update({ checkout_snapshot: nextSnapshot() }).eq("id", id).eq("updated_at", order.updated_at).select("id").maybeSingle();
    if (saved.error) throw saved.error;
    if (!saved.data) return { error: "order_changed", status: 409, message: "O pedido mudou em outra tela. Atualize a lista." };
    return { dismissed: true, pending_left: rest.length, message: "Produto retirado da lista." };
  }

  const replacementId = uuid(input.replacement_product_id);
  const quantity = Math.round(Number(input.quantity || entry.quantity || 1));
  if (!replacementId || !Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
    return { error: "invalid_replacement", status: 400, message: "Escolha o produto novo e a quantidade." };
  }
  const product = await db.from("products").select("id,name,sku,image_url,is_active,price,offer_price,is_offer").eq("id", replacementId).maybeSingle();
  if (product.error) throw product.error;
  const row = product.data;
  if (!row || row.is_active !== true) return { error: "product_inactive", status: 409, message: "O produto escolhido está inativo." };
  const unitRaw = row.is_offer === true && row.offer_price != null ? Number(row.offer_price) : Number(row.price);
  if (!Number.isFinite(unitRaw) || unitRaw < 0) return { error: "product_unavailable", status: 409, message: "O produto escolhido está sem preço." };
  const unit = Math.round(unitRaw * 100) / 100;
  const lineTotal = Math.round(unit * quantity * 100) / 100;

  const existing = await db.from("order_items").select("id,quantity,unit_price,metadata")
    .eq("order_id", id).eq("product_id", replacementId).eq("unit_price", unit).limit(1).maybeSingle();
  if (existing.error) throw existing.error;
  let itemId = "";
  let previousQuantity = 0;
  if (existing.data && String(existing.data.metadata?.history_kind || "product") === "product" && !existing.data.metadata?.basket_id) {
    itemId = String(existing.data.id);
    previousQuantity = Number(existing.data.quantity || 0);
    const updated = await db.from("order_items").update({
      quantity: previousQuantity + quantity, line_total: Math.round(unit * (previousQuantity + quantity) * 100) / 100,
    }).eq("id", itemId);
    if (updated.error) throw updated.error;
  } else {
    const inserted = await db.from("order_items").insert({
      order_id: id, product_id: replacementId, sku_snapshot: row.sku || null, name_snapshot: row.name, quantity,
      unit_price: unit, line_total: lineTotal,
      metadata: { source: "admin_replacement", history_kind: "product", image_url: row.image_url || "",
        replaces_product_id: pendingId, replaces_name: clean(entry.name, 160) },
    }).select("id").single();
    if (inserted.error) throw inserted.error;
    itemId = String(inserted.data.id);
  }
  const rollback = async () => {
    try {
      if (previousQuantity > 0) {
        await db.from("order_items").update({ quantity: previousQuantity, line_total: Math.round(unit * previousQuantity * 100) / 100 }).eq("id", itemId);
      } else await db.from("order_items").delete().eq("id", itemId);
    } catch (error) { console.error("replace_pending_rollback", clean((error as Error)?.message || error, 200)); }
  };
  // Os gatilhos do banco podem ter mexido no pedido ao gravar o item: relê a versão atual antes de somar.
  const fresh = await db.from("orders").select("updated_at,total,subtotal,fiscal_subtotal").eq("id", id).maybeSingle();
  if (fresh.error || !fresh.data) {
    await rollback();
    if (fresh.error) throw fresh.error;
    return { error: "order_not_found", status: 404, message: "Pedido não encontrado." };
  }
  const base = fresh.data;
  const totals = await db.from("orders").update({
    total: Math.round((Number(base.total || 0) + lineTotal) * 100) / 100,
    subtotal: Math.round((Number(base.subtotal ?? base.total ?? 0) + lineTotal) * 100) / 100,
    fiscal_subtotal: Math.round((Number(base.fiscal_subtotal ?? base.subtotal ?? base.total ?? 0) + lineTotal) * 100) / 100,
    checkout_snapshot: nextSnapshot({ replacements_done: [...(Array.isArray(snapshot.replacements_done) ? snapshot.replacements_done : []).slice(-30), {
      replaced: clean(entry.name, 160), by: clean(row.name, 160), quantity, at: new Date().toISOString() }] }),
  }).eq("id", id).eq("updated_at", base.updated_at).select("id").maybeSingle();
  if (totals.error || !totals.data) {
    await rollback();
    if (totals.error) throw totals.error;
    return { error: "order_changed", status: 409, message: "O pedido mudou em outra tela. Atualize a lista e tente de novo." };
  }
  const reserved = await db.rpc("reserve_vitrine_order_stock_v1", { p_order_id: id });
  if (reserved.error || reserved.data?.ok !== true) {
    await rollback();
    await db.from("orders").update({
      total: order.total, subtotal: order.subtotal, fiscal_subtotal: order.fiscal_subtotal, checkout_snapshot: snapshot,
    }).eq("id", id);
    const available = Number(reserved.data?.available ?? 0);
    return { error: "insufficient_stock", status: 409,
      message: "Sem estoque suficiente de \"" + clean(row.name, 120) + "\" (disponível " + available + ", precisa de " + quantity + "). Escolha outro produto ou quantidade menor." };
  }
  try { await db.rpc("ops2_refresh_order_public_snapshot_v1", { p_order_id: id }); } catch {}
  return { replaced: true, pending_left: rest.length, order_number: order.order_number,
    message: "\"" + clean(entry.name, 80) + "\" trocado por \"" + clean(row.name, 80) + "\"." };
}

async function completeOrderSeparation(input: any) {
  const id = uuid(input.order_id);
  const expected = clean(input.expected_order_updated_at, 80);
  if (!id || !expected) return { error: "invalid_separation_completion", status: 400, message: "Atualize a separação antes de confirmar." };

  const assignmentResult = await db.from("order_separation_assignments_v1")
    .select("separator_key,separator_label,assigned_at").eq("order_id", id).maybeSingle();
  if (assignmentResult.error) throw assignmentResult.error;
  if (!clean(assignmentResult.data?.separator_key, 40)) {
    return { error: "separator_required", status: 409, message: "Selecione o responsável pela separação para continuar." };
  }

  const prepared = await db.rpc("ops2_prepare_order_separation_completion_v2", {
    p_order_id: id, p_expected_order_updated_at: expected,
  });
  if (prepared.error) throw prepared.error;
  if (prepared.data?.ok !== true) {
    return { error: String(prepared.data?.error || "separation_incomplete"), status: 409,
      message: "Confira todos os produtos e selecione o separador antes de confirmar." };
  }

  const applied = await db.rpc("ops2_apply_order_separation_stock_v2", { p_order_id: id });
  if (applied.error) {
    // Saldo do produto no sistema menor do que o separado: diz qual produto é, em vez de uma mensagem genérica.
    const below = /separation_stock_below_zero:([0-9a-f-]{36}):(-?[0-9.]+)/i.exec(String(applied.error.message || ""));
    if (below) {
      const product = await db.from("products").select("name,stock").eq("id", below[1]).maybeSingle();
      const name = clean(product.data?.name, 120) || "um produto";
      const missing = Math.abs(Number(below[2]));
      return { error: "separation_stock_below_zero", status: 409, product_id: below[1],
        message: `O estoque de "${name}" está em ${Number(product.data?.stock ?? 0)} no sistema, mas a separação usou mais ${Number.isFinite(missing) ? missing : ""} unidade(s) do que há. Corrija o estoque desse produto em Produtos e conclua a separação de novo.` };
    }
    throw applied.error;
  }
  if (applied.data?.ok !== true) {
    const code = String(applied.data?.error || "separation_stock_update_failed");
    if (code.includes("stock_authority")) return { error: code, status: 409, message: "O saldo de estoque é controlado pelo cadastro de produtos do Supabase." };
    return { error: code, status: 409, message: "Não foi possível concluir a separação e atualizar o estoque." };
  }

  const orderResult = await db.from("orders").select("id,status,updated_at").eq("id", id).maybeSingle();
  if (orderResult.error) throw orderResult.error;
  if (!orderResult.data || String(orderResult.data.status) !== "ready") {
    return { error: "ready_transition_failed", status: 409,
      message: "A separação foi salva, mas o pedido não passou para expedição. Atualize a lista e revise o pedido.",
      recovery_scheduled: true };
  }

  try {
    await db.rpc("ops_sync_delivery_stop_v1", { p_order_id: id, p_order_status: "ready" });
  } catch {}

  const completed = await db.rpc("ops2_mark_order_separation_completion_v2", {
    p_order_id: id, p_phase: "completed",
    p_metadata: {
      separated_at: new Date().toISOString(), separator_key: assignmentResult.data.separator_key,
      separator_label: assignmentResult.data.separator_label || null, operational_completion: true,
      external_integrations_pending: true, physical_stock_launch_point: "dispatch",
    },
  });
  if (completed.error) throw completed.error;
  if (completed.data?.ok !== true) {
    return { error: String(completed.data?.error || "separation_completion_not_recorded"), status: 409,
      message: "A separação foi aplicada, mas não foi possível registrar sua conclusão. Atualize e revise o pedido.",
      recovery_scheduled: true };
  }

  // Fila de impressão: a estação (computador da loja) imprime a etiqueta e o pedido.
  try { await db.rpc("print_jobs_enqueue_v1", { p_order_id: id, p_source: "separation" }); } catch {}

  const fiscalTask = runSeparationFiscalIntegration(id).catch(async (error) => {
    const reason = clean((error as Error)?.message || error, 300);
    await openSeparationFiscalAttention(id, "order_post_separation_integration_pending",
      "A separação terminou; a integração fiscal precisa de revisão.",
      "Revise a sincronização do pedido no Bling e a emissão da NF-e. Não refaça a separação.", { error: reason });
    return { attempted: true, ok: false, error: reason };
  });
  const notificationTask = runSeparationCustomerNotification(id).catch(async (error) => {
    const reason = clean((error as Error)?.message || error, 300);
    const failure = { attempted: true, status: "failed", error: reason, updated_at: new Date().toISOString() };
    try { await markSeparationFiscalMetadata(id, { customer_notification: failure }); } catch {}
    await openSeparationNotificationAttention(id, failure);
    return failure;
  });
  const integrationsTask = Promise.all([fiscalTask, notificationTask]).then(([fiscalIntegration, customerNotification]) => ({
    fiscal_integration: fiscalIntegration, customer_notification: customerNotification,
  }));
  const edgeRuntime = (globalThis as any).EdgeRuntime;
  const integrationsQueued = Boolean(edgeRuntime && typeof edgeRuntime.waitUntil === "function");
  if (integrationsQueued) edgeRuntime.waitUntil(integrationsTask);
  const integrationsResult = integrationsQueued ? null : await integrationsTask;

  return {
    prepared: prepared.data, applied: applied.data, completion: completed.data,
    integrations_queued: integrationsQueued,
    fiscal_integration: integrationsResult?.fiscal_integration || null,
    customer_notification: integrationsResult?.customer_notification || null,
  };
}

async function printJobsClaim(input: any) {
  const station = clean(input.station, 60) || "estacao";
  const claimed = await db.rpc("print_jobs_claim_v1", { p_station: station, p_limit: Number(input.limit) || 6 });
  if (claimed.error) throw claimed.error;
  return { jobs: (claimed.data || []).map((row: any) => ({ id: row.id, order_id: row.order_id, kind: row.kind, attempts: row.attempts })) };
}

async function printJobsFinish(input: any) {
  const id = uuid(input.id);
  const status = clean(input.status, 12);
  if (!id || !["done", "failed"].includes(status)) return { error: "invalid_print_job", status: 400 };
  const result = await db.rpc("print_jobs_finish_v1", { p_id: id, p_status: status, p_error: clean(input.error, 200) || null });
  if (result.error) throw result.error;
  return { ok: result.data === true };
}

async function markOrderDelivered(input: any) {
  const id = uuid(input.order_id || input.id);
  if (!id) return { error: "invalid_order_id", status: 400, message: "Pedido inválido." };
  const found = await orderById(id);
  if (found.error) return found;
  if (!["ready", "out_for_delivery"].includes(String(found.order.status))) {
    if (found.order.status === "delivered") return { order: found.order, already_delivered: true };
    return { error: "order_not_ready_for_delivery", status: 409, message: "O pedido ainda não está na etapa de expedição." };
  }
  const result = await db.from("orders")
    .update({ status: "delivered", delivered_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["ready", "out_for_delivery"])
    .select("id,order_number,status,total,delivered_at")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { error: "order_delivery_changed", status: 409, message: "O status mudou em outra tela. Atualize os pedidos." };
  return { order: result.data };
}



async function whatsappMarketingConsentSummary() {
  const countQuery = () => db.from("marketing_customer_consent_current_v1")
    .select("customer_id", { count: "exact", head: true });
  const results = await Promise.all([
    countQuery().eq("consent_state", "opt_in"),
    countQuery().eq("consent_state", "opt_out"),
    countQuery().eq("consent_state", "never_consented"),
    countQuery().eq("consent_state", "opt_in").eq("latest_source", "merchant_owner_attestation"),
    countQuery().eq("consent_state", "opt_in").eq("latest_source", "historical_merchant_attestation"),
  ]);
  if (results.some((result) => result.error || typeof result.count !== "number")) {
    return { available: false };
  }
  const [optInCount, optOutCount, noConsentCount, ownerAttestationCount, historicalAttestationCount] =
    results.map((result) => Math.max(0, Number(result.count) || 0));
  return {
    available: true,
    total_count: optInCount + optOutCount + noConsentCount,
    opt_in_count: optInCount,
    opt_out_count: optOutCount,
    no_consent_count: noConsentCount,
    merchant_owner_attestation_count: ownerAttestationCount,
    historical_merchant_attestation_count: historicalAttestationCount,
    other_opt_in_source_count: Math.max(0, optInCount - ownerAttestationCount - historicalAttestationCount),
  };
}

async function whatsappOverview() {
  const [accountsResult, runtimeResult, campaignExecutionResult, templateCountResult, approvedCountResult, templateRowsResult, templateEventsResult, campaignsResult, anaResult, consentSummary] = await Promise.all([
    db.from("whatsapp_accounts").select("id,slug,display_name,phone_e164,is_active").order("display_name"),
    db.from("whatsapp_channel_runtime_v1").select("whatsapp_account_id,inbound_provider,outbound_provider,capture_enabled,send_enabled,ana_enabled,campaigns_enabled,human_send_enabled,homologated_at,updated_at"),
    db.from("marketing_campaign_execution_runtime_v1").select("whatsapp_account_id,mode,max_batch_size"),
    db.from("whatsapp_templates_v1").select("id", { count: "exact", head: true }),
    db.from("whatsapp_templates_v1").select("id", { count: "exact", head: true }).eq("status", "APPROVED"),
    db.from("whatsapp_templates_v1")
      .select("id,whatsapp_account_id,name,language,category,status,quality_rating,last_synced_at,updated_at")
      .order("updated_at", { ascending: false }).limit(100),
    db.from("whatsapp_template_events_v1")
      .select("whatsapp_account_id,template_name,language,status,reason,occurred_at")
      .ilike("status", "rejected")
      .not("reason", "is", null)
      .order("occurred_at", { ascending: false }).limit(200),
    db.from("marketing_campaigns_v1")
      .select("id,name,whatsapp_account_id,template_id,filters,status,revision,manual_batch_mode,scheduled_for,created_at,started_at,paused_at,completed_at,failed_at", { count: "exact" })
      .order("created_at", { ascending: false }).limit(100),
    db.from("whatsapp_ana_jobs_v1")
      .select("id,whatsapp_account_id,status,decision,created_at", { count: "exact" })
      .eq("dry_run", false).order("created_at", { ascending: false }).limit(50),
    whatsappMarketingConsentSummary(),
  ]);
  for (const result of [accountsResult, runtimeResult, campaignExecutionResult, templateCountResult, approvedCountResult, templateRowsResult, templateEventsResult, campaignsResult, anaResult]) {
    if (result.error) throw result.error;
  }

  const campaignIds = (campaignsResult.data || []).map((row: any) => row.id).filter(Boolean);
  const campaignStatusById = new Map<string, any>();
  let campaignDeliverySummaryAvailable = campaignIds.length === 0;
  if (campaignIds.length) {
    const campaignStatusResult = await db.rpc("site_admin_marketing_campaign_status_summary_v1", {
      p_campaign_ids: campaignIds,
    });
    if (!campaignStatusResult.error && Array.isArray(campaignStatusResult.data)) {
      for (const row of campaignStatusResult.data) {
        const campaignId = String(row.campaign_id || "");
        if (campaignId) campaignStatusById.set(campaignId, row);
      }
      campaignDeliverySummaryAvailable = campaignIds.every((campaignId: string) =>
        campaignStatusById.has(String(campaignId))
      );
      if (!campaignDeliverySummaryAvailable) campaignStatusById.clear();
    }
  }
  const latestCampaignSnapshot = new Map<string, any>();
  const snapshotPageSize = 200;
  const maxSnapshotRows = 2000;
  let snapshotOffset = 0;
  let snapshotLookupLimited = false;
  while (campaignIds.length && latestCampaignSnapshot.size < campaignIds.length) {
    const snapshotsResult = await db.from("marketing_campaign_snapshots_v1")
      .select("id,campaign_id,campaign_revision,snapshot_version,template_name,template_language,template_category,found_count,eligible_count,excluded_count,created_at")
      .in("campaign_id", campaignIds)
      .order("created_at", { ascending: false })
      .range(snapshotOffset, snapshotOffset + snapshotPageSize - 1);
    if (snapshotsResult.error) throw snapshotsResult.error;
    const rows = snapshotsResult.data || [];
    for (const snapshot of rows) {
      const campaignId = String(snapshot.campaign_id || "");
      if (campaignId && !latestCampaignSnapshot.has(campaignId)) latestCampaignSnapshot.set(campaignId, snapshot);
    }
    snapshotOffset += rows.length;
    if (rows.length < snapshotPageSize) break;
    if (snapshotOffset >= maxSnapshotRows) {
      snapshotLookupLimited = true;
      break;
    }
  }

  const accounts = accountsResult.data || [];
  const runtimeByAccount = new Map((runtimeResult.data || []).map((row: any) => [row.whatsapp_account_id, row]));
  const campaignExecutionByAccount = new Map((campaignExecutionResult.data || []).map((row: any) => [row.whatsapp_account_id, row]));
  const accountById = new Map(accounts.map((row: any) => [row.id, row]));
  const templateKey = (accountId: any, name: any, language: any) =>
    [String(accountId || ""), clean(name, 160).toLowerCase(), clean(language, 24).toLowerCase()].join("|");
  const latestRejectionByTemplate = new Map<string, string>();
  for (const event of templateEventsResult.data || []) {
    if (clean(event.status, 40).toLowerCase() !== "rejected") continue;
    const key = templateKey(event.whatsapp_account_id, event.template_name, event.language);
    if (!latestRejectionByTemplate.has(key)) latestRejectionByTemplate.set(key, clean(event.reason, 280));
  }
  const channels = accounts.map((account: any) => {
    const runtime: any = runtimeByAccount.get(account.id) || {};
    const digits = String(account.phone_e164 || "").replace(/\D/g, "");
    return {
      id: uuid(account.id),
      is_active: account.is_active === true,
      name: clean(account.display_name || account.slug || "Canal", 120),
      phone_last4: digits.slice(-4),
      inbound_provider: clean(runtime.inbound_provider, 40),
      outbound_provider: clean(runtime.outbound_provider, 40),
      capture_enabled: runtime.capture_enabled === true,
      send_enabled: runtime.send_enabled === true,
      ana_enabled: runtime.ana_enabled === true,
      campaigns_enabled: runtime.campaigns_enabled === true,
      human_send_enabled: runtime.human_send_enabled === true,
      homologated_at: runtime.homologated_at || null,
      updated_at: runtime.updated_at || null,
    };
  });
  const templates = (templateRowsResult.data || []).map((row: any) => ({
    id: uuid(row.id),
    whatsapp_account_id: uuid(row.whatsapp_account_id),
    name: clean(row.name || "Modelo sem nome", 160),
    channel: clean(accountById.get(row.whatsapp_account_id)?.display_name || "", 120),
    language: clean(row.language, 24),
    category: clean(row.category, 40),
    status: clean(row.status, 40),
    quality_rating: clean(row.quality_rating, 40),
    rejection_reason: clean(row.status, 40).toLowerCase() === "rejected"
      ? latestRejectionByTemplate.get(templateKey(row.whatsapp_account_id, row.name, row.language)) || "Motivo não disponível nos 200 eventos consultados"
      : "",
    last_synced_at: row.last_synced_at || null,
    updated_at: row.updated_at || null,
  }));
  const campaigns = (campaignsResult.data || []).map((row: any) => {
    const campaignId = String(row.id);
    const summary = campaignStatusById.get(campaignId) || {};
    let snapshot = latestCampaignSnapshot.get(campaignId) || null;
    if (campaignDeliverySummaryAvailable && summary.snapshot_available) {
      snapshot = {
        id: summary.snapshot_id || null,
        campaign_revision: summary.snapshot_campaign_revision,
        snapshot_version: summary.snapshot_version,
        template_name: summary.snapshot_template_name,
        template_language: summary.snapshot_template_language,
        template_category: summary.snapshot_template_category,
        found_count: summary.snapshot_found_count,
        eligible_count: summary.snapshot_eligible_count,
        excluded_count: summary.snapshot_excluded_count,
        created_at: summary.snapshot_created_at,
      };
    }
    const exclusionCountsAvailable = Boolean(
      snapshot && campaignDeliverySummaryAvailable && summary.snapshot_available
      && String(summary.snapshot_id || "") === String(snapshot.id || "")
    );
    return {
      id: uuid(row.id),
      whatsapp_account_id: uuid(row.whatsapp_account_id),
      template_id: uuid(row.template_id),
      draft_editable: String(row.status || "").toLowerCase() === "draft"
        && (!normalizeCampaignDraftFilters(row.filters).error
          || isLegacyCampaignDraftFilters(row.filters)
          || isEmptyCampaignDraftFilters(row.filters)),
      name: clean(row.name || "Campanha", 140),
      channel: clean(accountById.get(row.whatsapp_account_id)?.display_name || "", 120),
      status: clean(row.status, 40),
      revision: Number(row.revision) || 0,
      manual_batch_mode: row.manual_batch_mode === true,
      execution_mode: clean((campaignExecutionByAccount.get(row.whatsapp_account_id) as any)?.mode || "off", 24),
      campaigns_enabled: (runtimeByAccount.get(row.whatsapp_account_id) as any)?.campaigns_enabled === true,
      send_enabled: (runtimeByAccount.get(row.whatsapp_account_id) as any)?.send_enabled === true,
      scheduled_for: row.scheduled_for || null,
      created_at: row.created_at || null,
      started_at: row.started_at || null,
      paused_at: row.paused_at || null,
      completed_at: row.completed_at || null,
      failed_at: row.failed_at || null,
      delivery: campaignDeliverySummaryAvailable ? (() => {
        const result = summary;
        return {
          available: true,
          accepted_count: Number(result.accepted_count) || 0,
          sent_count: Number(result.sent_count) || 0,
          delivered_count: Number(result.delivered_count) || 0,
          read_count: Number(result.read_count) || 0,
          failed_count: Number(result.failed_count) || 0,
          skipped_count: Number(result.skipped_count) || 0,
          pending_count: Number(result.pending_count) || 0,
          uncertain_count: Number(result.uncertain_count) || 0,
        };
      })() : { available: false },
      snapshot_lookup_limited: !snapshot && snapshotLookupLimited,
      snapshot: snapshot ? {
        campaign_revision: Number(snapshot.campaign_revision) || 0,
        snapshot_version: Number(snapshot.snapshot_version) || 0,
        is_current_revision: Number(snapshot.campaign_revision) === Number(row.revision),
        template_name: clean(snapshot.template_name, 160),
        template_language: clean(snapshot.template_language, 24),
        template_category: clean(snapshot.template_category, 40),
        found_count: Number(snapshot.found_count) || 0,
        eligible_count: Number(snapshot.eligible_count) || 0,
        excluded_count: Number(snapshot.excluded_count) || 0,
        currently_verified_consent_count: exclusionCountsAvailable ? Number(summary.currently_verified_consent_count) || 0 : null,
        exclusion_counts: exclusionCountsAvailable ? {
          available: true,
          opted_out_count: Number(summary.excluded_opted_out_count) || 0,
          consent_evidence_unverified_count: Number(summary.excluded_consent_evidence_unverified_count) || 0,
          no_consent_count: Number(summary.excluded_no_consent_count) || 0,
          inactive_customer_count: Number(summary.excluded_inactive_customer_count) || 0,
          invalid_phone_count: Number(summary.excluded_invalid_phone_count) || 0,
          duplicate_phone_count: Number(summary.excluded_duplicate_phone_count) || 0,
        } : { available: false },
        created_at: snapshot.created_at || null,
      } : null,
    };
  });

  const ana = (anaResult.data || []).map((row: any) => ({
    channel: clean(accountById.get(row.whatsapp_account_id)?.display_name || "", 120),
    status: clean(row.status, 40),
    decision: clean(row.decision, 60),
    created_at: row.created_at || null,
  }));

  return {
    channels,
    templates: {
      total: templateCountResult.count || 0,
      approved: approvedCountResult.count || 0,
      items: templates,
      loaded: templates.length,
    },
    campaigns: { total: campaignsResult.count || 0, recent: campaigns, loaded: campaigns.length },
    ana: { total: anaResult.count || 0, recent: ana, loaded: ana.length },
    consent_summary: consentSummary,
    generated_at: new Date().toISOString(),
  };
}


function isIsoCursorTimestamp(value: string) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

async function adminFavoriteUserId() {
  const result = await db.from("admin_users").select("user_id")
    .eq("role", "owner").eq("is_active", true).limit(2);
  if (result.error) throw result.error;
  const owners = result.data || [];
  return owners.length === 1 ? uuid(owners[0].user_id) : "";
}

async function conversationFavoriteIds(adminUserId: string) {
  const ids: string[] = [];
  const pageSize = 200;
  let offset = 0;
  while (true) {
    const result = await db.from("whatsapp_conversation_favorites_v1")
      .select("conversation_id")
      .eq("admin_user_id", adminUserId)
      .order("created_at", { ascending: false })
      .order("conversation_id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (result.error) throw result.error;
    const rows = result.data || [];
    ids.push(...rows.map((row: any) => uuid(row.conversation_id)).filter(Boolean));
    if (rows.length < pageSize) break;
    offset += rows.length;
  }
  return ids;
}

async function conversationOrderOverrides(adminUserId: string) {
  const overrides = new Map<string, string>();
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await db.from("whatsapp_conversation_order_overrides_v1")
      .select("conversation_id,mode")
      .eq("admin_user_id", adminUserId)
      .order("updated_at", { ascending: false })
      .order("conversation_id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (result.error) throw result.error;
    const rows = result.data || [];
    for (const row of rows) {
      const conversationId = uuid(row.conversation_id);
      const mode = clean(row.mode, 12).toLowerCase();
      if (conversationId && ["include", "exclude"].includes(mode)) overrides.set(conversationId, mode);
    }
    if (rows.length < pageSize) break;
    offset += rows.length;
  }
  return overrides;
}

function normalizeConversationSignalText(value: unknown) {
  return clean(value, 4000).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

async function recentConversationSignals(conversationIds?: string[]) {
  const empty = () => ({
    siteOrderIds: new Set<string>(),
    directOrderIds: new Set<string>(),
    interestIds: new Set<string>(),
  });
  if (conversationIds && !conversationIds.length) return empty();

  const interestSince = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const orderSince = new Date(Date.now() - 28 * 60 * 60 * 1000).toISOString();
  let messageQuery = db.from("whatsapp_messages_v1")
    .select("conversation_id,text_body,created_at")
    .eq("direction", "inbound")
    .gte("created_at", interestSince)
    .order("created_at", { ascending: false })
    .limit(2000);
  if (conversationIds) messageQuery = messageQuery.in("conversation_id", conversationIds);
  const [messageResult, orderResult] = await Promise.all([
    messageQuery,
    db.from("orders")
      .select("conversation_id,customer_id,phone_e164,whatsapp_account_id,status,created_at,source")
      .in("source", ORDER_SOURCES)
      .gte("created_at", orderSince)
      .order("created_at", { ascending: false })
      .limit(2000),
  ]);
  if (messageResult.error) throw messageResult.error;
  if (orderResult.error) throw orderResult.error;

  const interestSignal = /\b(?:preco|precos|valor|valores|quanto|custa|custam|disponivel|estoque|tamanho|tamanhos|cor|cores|modelo|modelos|produto|produtos|entrega|retirada|retirar|buscar|interesse|interessado|interessada|gostaria|procuro|busco|quero|encomenda|encomendar|comprar|separar|reservar)\b|\btem\s+(?:aqui|ainda|disponivel|em estoque|esse|essa|esses|essas|o|a|um|uma)\b/i;
  const orderCommitment = /\b(?:vou querer|quero comprar|vou comprar|quero levar|vou levar|vou pedir|quero pedir|pode separar|separar pra mim|separar para mim|separa pra mim|separa para mim|separa|reservar pra mim|reservar para mim|reserve pra mim|reserve para mim|reservar|reserve|fico com|fica pra mim|fica para mim|pode anotar|anota meu pedido|pedido fechado|pode fechar|fechado|vou buscar|pode entregar|pode mandar|me ve|me separa|me reserva|me encomenda|quero esse|quero essa|quero esses|quero essas|quero o|quero a|quero um|quero uma|quero\s+\d{1,3})\b/i;
  const transactionDetail = /\b(?:(?:\d{1,3}|um|uma|dois|duas|tres|quatro|cinco|seis)\s+[a-z0-9-]{2,}|\d{1,3}|pix|comprovante|paguei|pagamento|transferi|entrega|retirada|retirar|buscar|endereco|horario|bolo|torta|paes?|queijo|cesta|bandeja|vinho|cafe|doce|salgado|sanduiche|kit|presunto|salame|brie|gouda|parmesao|esse|essa|esses|essas|aquele|aquela|aqueles|aquelas|isso|este|esta|item)\b/i;
  const ambiguousOrderCommitment = /\b(?:pode mandar|quero\s+(?:o|a|um|uma|esse|essa|esses|essas)|quero\s+\d{1,3})\b/i;
  const orderInformationRequest = /\b(?:precos?|valor(?:es)?|quantos?|fotos?|imagem(?:s)?|videos?|informacao(?:es)?|cardapios?|ingredientes?|medidas?|quantidades?)\b/i;
  const interestIds = new Set<string>();
  const evidenceByConversation = new Map<string, { commitment: boolean; detail: boolean }>();
  const orderSinceMs = Date.parse(orderSince);
  for (const row of messageResult.data || []) {
    const conversationId = uuid(row.conversation_id);
    if (!conversationId) continue;
    const text = normalizeConversationSignalText(row.text_body);
    if (interestSignal.test(text)) interestIds.add(conversationId);
    const evidence = evidenceByConversation.get(conversationId) || { commitment: false, detail: false };
    const ambiguousInquiry = ambiguousOrderCommitment.test(text) && orderInformationRequest.test(text);
    if (Date.parse(String(row.created_at || "")) >= orderSinceMs
      && orderCommitment.test(text)
      && !ambiguousInquiry) evidence.commitment = true;
    if (transactionDetail.test(text)) evidence.detail = true;
    evidenceByConversation.set(conversationId, evidence);
  }
  const directOrderIds = new Set<string>();
  for (const [conversationId, evidence] of evidenceByConversation) {
    if (evidence.commitment && evidence.detail) directOrderIds.add(conversationId);
  }

  const activeOrders = (orderResult.data || []).filter((order: any) =>
    !["cancelled", "canceled", "returned", "refunded", "voided"].includes(String(order.status || "").trim().toLowerCase()),
  );
  const customerIds = Array.from(new Set(activeOrders.map((order: any) => uuid(order.customer_id)).filter(Boolean)));
  const rawPhones = activeOrders.map((order: any) => clean(order.phone_e164, 40)).filter(Boolean);
  const phoneCandidates = Array.from(new Set(rawPhones.flatMap((phone: string) => [phone, normalizeBrazilPhone(phone)]).filter(Boolean)));
  const loadCandidates = async (field: string, values: string[]) => {
    const rows: any[] = [];
    for (let offset = 0; offset < values.length; offset += 100) {
      const result = await db.from("conversations")
        .select("id,customer_id,whatsapp_account_id,wa_contact_e164,updated_at,created_at")
        .in(field, values.slice(offset, offset + 100));
      if (result.error) throw result.error;
      rows.push(...(result.data || []));
    }
    return rows;
  };
  const [byCustomerRows, byPhoneRows] = await Promise.all([
    loadCandidates("customer_id", customerIds),
    loadCandidates("wa_contact_e164", phoneCandidates),
  ]);
  const candidatesById = new Map<string, any>();
  for (const row of [...byCustomerRows, ...byPhoneRows]) {
    const id = uuid(row.id);
    if (id) candidatesById.set(id, row);
  }
  const candidates = Array.from(candidatesById.values());
  const activity = (row: any) => Date.parse(String(row.updated_at || row.created_at || "")) || 0;
  const siteOrderIds = new Set<string>();
  for (const order of activeOrders) {
    const directId = uuid(order.conversation_id);
    if (directId) {
      siteOrderIds.add(directId);
      continue;
    }
    const orderPhone = normalizeBrazilPhone(order.phone_e164);
    const phoneMatches = orderPhone
      ? candidates.filter((row: any) => normalizeBrazilPhone(row.wa_contact_e164) === orderPhone)
      : [];
    const orderCustomerId = uuid(order.customer_id);
    const customerMatches = orderCustomerId
      ? candidates.filter((row: any) => uuid(row.customer_id) === orderCustomerId)
      : [];
    const matches = phoneMatches.length ? phoneMatches : customerMatches;
    if (!matches.length) continue;
    const orderAccountId = uuid(order.whatsapp_account_id);
    const sameAccount = orderAccountId
      ? matches.filter((row: any) => uuid(row.whatsapp_account_id) === orderAccountId)
      : [];
    const ranked = [...(sameAccount.length ? sameAccount : matches)].sort((left: any, right: any) => activity(right) - activity(left));
    const matchedId = uuid(ranked[0]?.id);
    if (matchedId) siteOrderIds.add(matchedId);
  }

  if (!conversationIds) return { siteOrderIds, directOrderIds, interestIds };
  const allowed = new Set(conversationIds.map((id) => uuid(id)).filter(Boolean));
  const filterAllowed = (ids: Set<string>) => new Set(Array.from(ids).filter((id) => allowed.has(id)));
  return {
    siteOrderIds: filterAllowed(siteOrderIds),
    directOrderIds: filterAllowed(directOrderIds),
    interestIds: filterAllowed(interestIds),
  };
}

async function whatsappConversationAnaMode(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  if (typeof input.enabled !== "boolean") return { error: "invalid_ana_mode", status: 400 };
  const conversationResult = await db.from("conversations")
    .select("id,mode,human_required")
    .eq("id", conversationId)
    .maybeSingle();
  if (conversationResult.error) throw conversationResult.error;
  if (!conversationResult.data) return { error: "conversation_not_found", status: 404 };

  const enabled = input.enabled === true;
  const nextMode = enabled ? "ai" : "paused";
  const nextHumanRequired = !enabled;
  const now = new Date().toISOString();
  const updated = await db.from("conversations")
    .update({
      mode: nextMode,
      human_required: nextHumanRequired,
      ai_resume_at: enabled ? now : null,
      human_takeover_at: enabled ? null : now,
      updated_at: now,
    })
    .eq("id", conversationId)
    .select("id,mode,human_required,ai_resume_at")
    .maybeSingle();
  if (updated.error) throw updated.error;
  if (!updated.data) return { error: "conversation_not_found", status: 404 };
  return {
    conversation_id: conversationId,
    mode: updated.data.mode,
    human_required: updated.data.human_required === true,
    ai_resume_at: updated.data.ai_resume_at || null,
    enabled,
    permanent: !enabled,
  };
}

async function whatsappConversationOrderOverride(input: any) {
  const mode = clean(input.mode, 12).toLowerCase();
  if (!["include", "exclude"].includes(mode)) return { error: "invalid_order_override", status: 400 };
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  const adminUserId = await adminFavoriteUserId();
  if (!adminUserId) {
    return { error: "order_override_identity_unavailable", status: 409, message: "Não foi possível identificar o administrador para salvar esta marcação." };
  }
  const conversation = await db.from("conversations").select("id").eq("id", conversationId).maybeSingle();
  if (conversation.error) throw conversation.error;
  if (!conversation.data) return { error: "conversation_not_found", status: 404 };
  const result = await db.from("whatsapp_conversation_order_overrides_v1")
    .upsert({ admin_user_id: adminUserId, conversation_id: conversationId, mode, updated_at: new Date().toISOString() }, { onConflict: "admin_user_id,conversation_id" });
  if (result.error) throw result.error;
  return { conversation_id: conversationId, mode, is_in_orders: mode === "include" };
}

async function whatsappConversationMarkRead(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  const now = new Date().toISOString();
  const result = await db.from("attendance_conversation_reads_v1")
    .upsert({ conversation_id: conversationId, last_read_at: now, updated_at: now }, { onConflict: "conversation_id" });
  if (result.error) throw result.error;
  return { conversation_id: conversationId, last_read_at: now };
}

const quickReplyPayload = (row: any) => ({ id: uuid(row.id), title: clean(row.title, 80), body: String(row.content || "").slice(0, 4000) });

async function whatsappQuickRepliesList() {
  const result = await db.from("attendance_quick_replies_v1").select("id,title,content,sort_order,created_at")
    .eq("is_active", true)
    .order("sort_order", { ascending: true }).order("created_at", { ascending: true }).limit(60);
  if (result.error) throw result.error;
  return { replies: (result.data || []).map(quickReplyPayload) };
}

async function whatsappQuickReplySave(input: any) {
  const body = String(input.body ?? "").trim().slice(0, 4000);
  const title = clean(input.title, 80) || clean(body, 30);
  if (!body) return { error: "quick_reply_empty", status: 400, message: "Escreva o texto da resposta pronta." };
  const id = input.id ? uuid(input.id) : "";
  if (input.id && !id) return { error: "invalid_quick_reply_id", status: 400 };
  if (id) {
    const updated = await db.from("attendance_quick_replies_v1").update({ title, content: body }).eq("id", id).eq("is_active", true).select("id,title,content").maybeSingle();
    if (updated.error) throw updated.error;
    if (!updated.data) return { error: "quick_reply_not_found", status: 404 };
    return { reply: quickReplyPayload(updated.data) };
  }
  const count = await db.from("attendance_quick_replies_v1").select("id", { count: "exact", head: true }).eq("is_active", true);
  if (count.error) throw count.error;
  if ((count.count || 0) >= 60) return { error: "quick_reply_limit", status: 409, message: "Limite de 60 respostas prontas." };
  const created = await db.from("attendance_quick_replies_v1").insert({ title, content: body, is_favorite: true, sort_order: 100 + (count.count || 0) * 10 }).select("id,title,content").single();
  if (created.error) throw created.error;
  return { reply: quickReplyPayload(created.data) };
}

// Apagar = desativar (a resposta some da lista, o registro fica guardado).
async function whatsappQuickReplyDelete(input: any) {
  const id = uuid(input.id);
  if (!id) return { error: "invalid_quick_reply_id", status: 400 };
  const result = await db.from("attendance_quick_replies_v1").update({ is_active: false }).eq("id", id);
  if (result.error) throw result.error;
  return { id, deleted: true };
}

async function whatsappConversationFavorite(input: any) {
  const mode = clean(input.mode, 12).toLowerCase();
  if (!["add", "remove"].includes(mode)) return { error: "invalid_favorite_action", status: 400 };
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  const adminUserId = await adminFavoriteUserId();
  if (!adminUserId) {
    return { error: "favorite_identity_unavailable", status: 409, message: "Não foi possível identificar o usuário administrador para salvar este favorito." };
  }
  const conversation = await db.from("conversations").select("id").eq("id", conversationId).maybeSingle();
  if (conversation.error) throw conversation.error;
  if (!conversation.data) return { error: "conversation_not_found", status: 404 };

  if (mode === "add") {
    const result = await db.from("whatsapp_conversation_favorites_v1")
      .upsert({ admin_user_id: adminUserId, conversation_id: conversationId }, { onConflict: "admin_user_id,conversation_id" });
    if (result.error) throw result.error;
    return { conversation_id: conversationId, is_favorite: true };
  }
  const result = await db.from("whatsapp_conversation_favorites_v1")
    .delete().eq("admin_user_id", adminUserId).eq("conversation_id", conversationId);
  if (result.error) throw result.error;
  return { conversation_id: conversationId, is_favorite: false };
}


function attendanceLabelIsSystemManaged(row: any) {
  const sortOrder = Number(row?.sort_order ?? 0);
  return Number.isFinite(sortOrder) && sortOrder >= 200 && sortOrder < 1000;
}

function attendanceLabelPayload(row: any) {
  return {
    id: uuid(row?.id),
    name: clean(row?.name || "", 80),
    color: /^#[0-9a-f]{6}$/i.test(String(row?.color || "")) ? String(row.color).toLowerCase() : "#7e3029",
    sort_order: Number(row?.sort_order || 0),
    system_managed: attendanceLabelIsSystemManaged(row),
  };
}

async function whatsappLabelsList() {
  const result = await db.from("attendance_labels_v1")
    .select("id,name,color,sort_order,is_active")
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (result.error) throw result.error;
  return { labels: (result.data || []).map(attendanceLabelPayload) };
}

async function whatsappConversationLabelMap(conversationIds: string[]) {
  const ids = Array.from(new Set((conversationIds || []).map((value) => uuid(value)).filter(Boolean)));
  const output = new Map<string, any>();
  for (const id of ids) output.set(id, { labels: [], manual_label_ids: [], auto_label_ids: [] });
  if (!ids.length) return output;

  const [allResult, manualResult, autoResult] = await Promise.all([
    db.from("attendance_conversation_labels_v1").select("conversation_id,label_id").in("conversation_id", ids),
    db.from("attendance_conversation_manual_labels_v1").select("conversation_id,label_id").in("conversation_id", ids),
    db.from("attendance_conversation_auto_labels_v1").select("conversation_id,label_id").in("conversation_id", ids),
  ]);
  if (allResult.error) throw allResult.error;
  if (manualResult.error) throw manualResult.error;
  if (autoResult.error) throw autoResult.error;

  const allRows = allResult.data || [];
  const manualRows = manualResult.data || [];
  const autoRows = autoResult.data || [];
  const labelIds = Array.from(new Set([...allRows, ...manualRows, ...autoRows]
    .map((row: any) => uuid(row.label_id)).filter(Boolean)));
  const labelResult = labelIds.length
    ? await db.from("attendance_labels_v1").select("id,name,color,sort_order,is_active").in("id", labelIds).eq("is_active", true)
    : { data: [], error: null };
  if (labelResult.error) throw labelResult.error;
  const labelsById = new Map<string, any>();
  for (const row of labelResult.data || []) labelsById.set(uuid(row.id), attendanceLabelPayload(row));
  const manualByConversation = new Map<string, Set<string>>();
  const autoByConversation = new Map<string, Set<string>>();
  const labelsByConversation = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, conversationId: string, labelId: string) => {
    if (!conversationId || !labelId || !output.has(conversationId) || !labelsById.has(labelId)) return;
    if (!map.has(conversationId)) map.set(conversationId, new Set());
    map.get(conversationId)!.add(labelId);
  };
  for (const row of manualRows) add(manualByConversation, uuid(row.conversation_id), uuid(row.label_id));
  for (const row of autoRows) add(autoByConversation, uuid(row.conversation_id), uuid(row.label_id));
  for (const row of allRows) add(labelsByConversation, uuid(row.conversation_id), uuid(row.label_id));

  for (const id of ids) {
    const manualIds = Array.from(manualByConversation.get(id) || []);
    const autoIds = Array.from(autoByConversation.get(id) || []);
    const visibleIds = Array.from(new Set([
      ...Array.from(labelsByConversation.get(id) || []),
      ...manualIds,
      ...autoIds,
    ]));
    const labels = visibleIds.map((labelId) => labelsById.get(labelId)).filter(Boolean)
      .sort((a: any, b: any) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "pt-BR"));
    output.set(id, { labels, manual_label_ids: manualIds, auto_label_ids: autoIds });
  }
  return output;
}

async function whatsappLabelSave(input: any) {
  const rawId = clean(input.id || "", 64);
  const labelId = rawId ? uuid(rawId) : "";
  const color = clean(input.color || "", 7).toLowerCase();
  if (rawId && !labelId) return { error: "invalid_label_id", status: 400, message: "Etiqueta inválida." };
  if (!/^#[0-9a-f]{6}$/.test(color)) return { error: "invalid_label_color", status: 400, message: "Escolha uma cor válida." };

  let current: any = null;
  let systemManaged = false;
  if (labelId) {
    const currentResult = await db.from("attendance_labels_v1")
      .select("id,name,color,sort_order,is_active")
      .eq("id", labelId)
      .maybeSingle();
    if (currentResult.error) throw currentResult.error;
    current = currentResult.data;
    if (!current || current.is_active !== true) {
      return { error: "label_not_found", status: 404, message: "Esta etiqueta não está ativa." };
    }
    systemManaged = attendanceLabelIsSystemManaged(current);
  }

  const requestedName = clean(input.name || "", 80).replace(/\s+/g, " ");
  if (systemManaged && requestedName && requestedName !== clean(current.name, 80)) {
    return { error: "system_label_name_locked", status: 409, message: "O nome desta etiqueta é usado por uma automação e não pode ser alterado." };
  }
  const name = systemManaged ? clean(current.name, 80) : requestedName;
  if (name.length < 2 || name.length > 60) {
    return { error: "invalid_label_name", status: 400, message: "O nome da etiqueta deve ter de 2 a 60 caracteres." };
  }
  const normalizeName = (value: unknown) => clean(value || "", 80).normalize("NFC").toLocaleLowerCase("pt-BR");
  const existingResult = await db.from("attendance_labels_v1").select("id,name").eq("is_active", true);
  if (existingResult.error) throw existingResult.error;
  const duplicate = (existingResult.data || []).some((row: any) =>
    uuid(row.id) !== labelId && normalizeName(row.name) === normalizeName(name));
  if (duplicate) return { error: "label_name_exists", status: 409, message: "Já existe uma etiqueta ativa com esse nome." };

  let saved: any;
  if (labelId) {
    const changes: any = { color, updated_at: new Date().toISOString() };
    if (!systemManaged) changes.name = name;
    const updateResult = await db.from("attendance_labels_v1")
      .update(changes)
      .eq("id", labelId)
      .select("id,name,color,sort_order,is_active")
      .single();
    if (updateResult.error) {
      if (updateResult.error.code === "23505") return { error: "label_name_exists", status: 409, message: "Já existe uma etiqueta ativa com esse nome." };
      throw updateResult.error;
    }
    saved = updateResult.data;
  } else {
    const orderResult = await db.from("attendance_labels_v1").select("sort_order")
      .order("sort_order", { ascending: false }).limit(1);
    if (orderResult.error) throw orderResult.error;
    const highestOrder = Number(orderResult.data?.[0]?.sort_order || 0);
    const insertResult = await db.from("attendance_labels_v1")
      .insert({ name, color, sort_order: Math.max(1000, highestOrder + 1), is_active: true })
      .select("id,name,color,sort_order,is_active")
      .single();
    if (insertResult.error) {
      if (insertResult.error.code === "23505") return { error: "label_name_exists", status: 409, message: "Já existe uma etiqueta ativa com esse nome." };
      throw insertResult.error;
    }
    saved = insertResult.data;
  }
  return { label: attendanceLabelPayload(saved) };
}


async function whatsappLabelDeactivate(input: any) {
  const rawId = clean(input.id || input.label_id || "", 64);
  const labelId = rawId ? uuid(rawId) : "";
  if (!labelId) return { error: "invalid_label_id", status: 400, message: "Etiqueta inválida." };

  const currentResult = await db.from("attendance_labels_v1")
    .select("id,name,color,sort_order,is_active")
    .eq("id", labelId)
    .maybeSingle();
  if (currentResult.error) throw currentResult.error;
  const current = currentResult.data;
  if (!current || current.is_active !== true) {
    return { error: "label_not_found", status: 404, message: "Esta etiqueta não está ativa." };
  }
  if (attendanceLabelIsSystemManaged(current)) {
    return {
      error: "system_label_delete_locked",
      status: 409,
      message: "Esta etiqueta é usada por uma automação e não pode ser excluída.",
    };
  }

  const updateResult = await db.from("attendance_labels_v1")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", labelId)
    .eq("is_active", true)
    .select("id,name")
    .maybeSingle();
  if (updateResult.error) throw updateResult.error;
  if (!updateResult.data) {
    return { error: "label_not_found", status: 404, message: "Esta etiqueta já foi excluída ou desativada." };
  }
  return {
    label_id: uuid(updateResult.data.id),
    name: clean(updateResult.data.name || "", 80),
    deactivated: true,
    history_preserved: true,
  };
}

async function whatsappConversationLabelsSet(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400, message: "Conversa inválida." };
  if (!Array.isArray(input.label_ids) || input.label_ids.length > 20) {
    return { error: "invalid_label_ids", status: 400, message: "Selecione até 20 etiquetas." };
  }
  const parsedIds = input.label_ids.map((value: any) => uuid(value));
  if (parsedIds.some((id: string) => !id)) {
    return { error: "invalid_label_ids", status: 400, message: "Uma das etiquetas selecionadas é inválida." };
  }
  const labelIds = Array.from(new Set(parsedIds));
  const result = await db.rpc("ops2_admin_attendance_set_labels_v1", {
    p_conversation_id: conversationId,
    p_label_ids: labelIds,
  });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) {
    const code = clean(result.data?.error || "conversation_label_save_failed", 80);
    return {
      error: code,
      status: code === "conversation_not_found" ? 404 : 400,
      message: code === "invalid_or_inactive_label"
        ? "Uma etiqueta não está mais ativa. Atualize a lista e tente novamente."
        : "Não foi possível salvar as etiquetas desta conversa.",
    };
  }
  const labelMap = await whatsappConversationLabelMap([conversationId]);
  return { conversation_id: conversationId, ...(labelMap.get(conversationId) || { labels: [], manual_label_ids: [], auto_label_ids: [] }) };
}

async function whatsappConversationList(input: any) {
  const pageSize = 30;
  const cursorSupplied = Object.prototype.hasOwnProperty.call(input, "cursor") && input.cursor !== null;
  if (cursorSupplied && (typeof input.cursor !== "object" || Array.isArray(input.cursor))) {
    return { error: "invalid_conversation_cursor", status: 400 };
  }
  const cursor = cursorSupplied ? input.cursor : null;
  const cursorDateRaw = cursor ? clean(cursor.updated_at, 64) : "";
  const cursorIdRaw = cursor ? clean(cursor.id, 64) : "";
  const cursorId = cursorIdRaw ? uuid(cursorIdRaw) : "";
  if (cursor && (!isIsoCursorTimestamp(cursorDateRaw) || !cursorId)) {
    return { error: "invalid_conversation_cursor", status: 400 };
  }
  const requestedAccount = clean(input.account_id, 64);
  let accountId = requestedAccount ? uuid(requestedAccount) : "";
  if (requestedAccount && !accountId) return { error: "invalid_account_id", status: 400 };
  const quickFilter = clean(input.quick_filter, 20).toLowerCase();
  if (!["", "all", "favorites", "0975", "1018", "orders", "interested"].includes(quickFilter)) {
    return { error: "invalid_quick_filter", status: 400 };
  }
  const search = clean(input.search, 80).replace(/\D/g, "");
  const rawLabelId = clean(input.label_id || "", 64);
  const labelId = rawLabelId ? uuid(rawLabelId) : "";
  if (rawLabelId && !labelId) return { error: "invalid_label_id", status: 400 };
  let labelConversationIds: string[] = [];
  let labelConversationIdSet = new Set<string>();
  if (labelId) {
    const activeLabelResult = await db.from("attendance_labels_v1").select("id").eq("id", labelId).eq("is_active", true).maybeSingle();
    if (activeLabelResult.error) throw activeLabelResult.error;
    if (!activeLabelResult.data) return { error: "label_not_found", status: 404, message: "Esta etiqueta não está ativa." };
    const assignmentResult = await db.from("attendance_conversation_labels_v1").select("conversation_id").eq("label_id", labelId);
    if (assignmentResult.error) throw assignmentResult.error;
    labelConversationIds = Array.from(new Set((assignmentResult.data || []).map((row: any) => uuid(row.conversation_id)).filter(Boolean)));
    labelConversationIdSet = new Set(labelConversationIds);
  }
  const filter = clean(input.filter, 20).toLowerCase();
  const onlyHuman = filter === "human";
  const onlyFavorites = quickFilter === "favorites" || filter === "favorites";
  const onlyOrders = quickFilter === "orders";
  const onlyInterested = quickFilter === "interested";
  let favoriteIds: string[] = [];
  let favoritesAvailable = false;
  let adminUserId = "";
  let orderOverrides = new Map<string, string>();
  let ordersAvailable = false;
  try { adminUserId = await adminFavoriteUserId(); } catch { adminUserId = ""; }
  if (adminUserId) {
    const [favoriteResult, orderResult] = await Promise.allSettled([
      conversationFavoriteIds(adminUserId),
      conversationOrderOverrides(adminUserId),
    ]);
    if (favoriteResult.status === "fulfilled") {
      favoriteIds = favoriteResult.value;
      favoritesAvailable = true;
    }
    if (orderResult.status === "fulfilled") {
      orderOverrides = orderResult.value;
      ordersAvailable = true;
    }
  }
  if (onlyFavorites && !favoritesAvailable) {
    return { error: "favorites_unavailable", status: 503, message: "Favoritos indisponíveis neste ambiente." };
  }

  const accountResult = await db.from("whatsapp_accounts")
    .select("id,slug,display_name,phone_e164,is_active")
    .order("display_name");
  if (accountResult.error) throw accountResult.error;
  const accounts = accountResult.data || [];
  if (["0975", "1018"].includes(quickFilter)) {
    const selectedAccount = accounts.find((row: any) => String(row.phone_e164 || "").replace(/\D/g, "").endsWith(quickFilter));
    accountId = selectedAccount ? uuid(selectedAccount.id) : "00000000-0000-0000-0000-000000000000";
  }

  let signalSets: any = null;
  let orderIds = new Set<string>();
  let interestedIds = new Set<string>();
  if (onlyOrders || onlyInterested) {
    signalSets = await recentConversationSignals();
    const automaticOrderIds = new Set<string>([
      ...signalSets.siteOrderIds,
      ...signalSets.directOrderIds,
    ]);
    for (const id of automaticOrderIds) {
      if (orderOverrides.get(id) !== "exclude") orderIds.add(id);
    }
    for (const [id, mode] of orderOverrides) {
      if (mode === "include") orderIds.add(id);
      else if (mode === "exclude") orderIds.delete(id);
    }
    interestedIds = new Set(signalSets.interestIds);
    for (const id of orderIds) interestedIds.delete(id);
  }

  let conversationQuery = db.from("conversations")
    .select("id,customer_id,whatsapp_account_id,wa_contact_e164,status,stage,human_required,mode,last_inbound_at,last_outbound_at,updated_at,created_at", { count: "exact" })
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(pageSize + 1);
  if (cursorDateRaw && cursorId) {
    conversationQuery = conversationQuery.or(
      "updated_at.lt." + cursorDateRaw + ",and(updated_at.eq." + cursorDateRaw + ",id.lt." + cursorId + ")",
    );
  }
  if (accountId) conversationQuery = conversationQuery.eq("whatsapp_account_id", accountId);
  if (search.length >= 4) conversationQuery = conversationQuery.ilike("wa_contact_e164", "%" + search + "%");
  if (onlyHuman) conversationQuery = conversationQuery.eq("human_required", true);
  if (onlyFavorites) {
    conversationQuery = favoriteIds.length
      ? conversationQuery.in("id", favoriteIds)
      : conversationQuery.eq("id", "00000000-0000-0000-0000-000000000000");
  }
  if (onlyOrders || onlyInterested) {
    const filteredIds = Array.from(onlyOrders ? orderIds : interestedIds);
    conversationQuery = filteredIds.length
      ? conversationQuery.in("id", filteredIds)
      : conversationQuery.eq("id", "00000000-0000-0000-0000-000000000000");
  }
  if (labelId) {
    conversationQuery = labelConversationIds.length
      ? conversationQuery.in("id", labelConversationIds)
      : conversationQuery.eq("id", "00000000-0000-0000-0000-000000000000");
  }

  const conversationResult = await conversationQuery;
  if (conversationResult.error) throw conversationResult.error;
  const rows = conversationResult.data || [];
  const hasMore = rows.length > pageSize;
  const pageRows = rows.slice(0, pageSize);
  const customerIds = Array.from(new Set(pageRows.map((row: any) => uuid(row.customer_id)).filter(Boolean)));
  const contactPhones = Array.from(new Set(pageRows.map((row: any) => String(row.wa_contact_e164 || "")).filter(Boolean)));
  const byIdQuery = customerIds.length
    ? db.from("customers").select("id,name,primary_whatsapp_e164").in("id", customerIds)
    : Promise.resolve({ data: [], error: null });
  const byPhoneQuery = contactPhones.length
    ? db.from("customers").select("id,name,primary_whatsapp_e164").in("primary_whatsapp_e164", contactPhones)
    : Promise.resolve({ data: [], error: null });
  const pageIds = pageRows.map((row: any) => uuid(row.id)).filter(Boolean);
  const customerPhonesQuery = contactPhones.length
    ? db.from("customer_phones").select("customer_id,phone_e164,is_primary,verified_at").in("phone_e164", contactPhones)
      .order("is_primary", { ascending: false }).order("verified_at", { ascending: false })
    : Promise.resolve({ data: [], error: null });
  const profileNamesQuery = pageIds.length
    ? db.from("whatsapp_messages_v1").select("conversation_id,metadata,created_at")
      .in("conversation_id", pageIds).eq("direction", "inbound")
      .order("created_at", { ascending: false }).limit(Math.min(pageIds.length * 8, 240))
    : Promise.resolve({ data: [], error: null });
  const recentSignalsQuery = signalSets
    ? Promise.resolve(signalSets)
    : recentConversationSignals(pageIds);
  const labelMapQuery = whatsappConversationLabelMap(pageIds);
  // Última mensagem de cada conversa (prévia da lista, como no WhatsApp). Se falhar, a lista segue sem prévia.
  const previewQuery = pageIds.length
    ? db.from("whatsapp_messages_v1").select("conversation_id,direction,message_type,text_body,status_current,created_at")
      .in("conversation_id", pageIds).order("created_at", { ascending: false }).limit(Math.min(pageIds.length * 4, 160))
    : Promise.resolve({ data: [], error: null });
  // "Lida pela equipe": marca guardada no servidor + contagem das mensagens do cliente recebidas depois dela.
  const readsQuery = pageIds.length
    ? db.from("attendance_conversation_reads_v1").select("conversation_id,last_read_at").in("conversation_id", pageIds)
    : Promise.resolve({ data: [], error: null });
  const inboundQuery = pageIds.length
    ? db.from("whatsapp_messages_v1").select("conversation_id,created_at").in("conversation_id", pageIds).eq("direction", "inbound")
      .order("created_at", { ascending: false }).limit(Math.min(pageIds.length * 30, 900))
    : Promise.resolve({ data: [], error: null });
  const [byIdResult, byPhoneResult, recentSignals, customerPhonesResult, profileNamesResult, labelMap, previewResult, readsResult, inboundResult] = await Promise.all([
    byIdQuery, byPhoneQuery, recentSignalsQuery, customerPhonesQuery, profileNamesQuery, labelMapQuery, previewQuery, readsQuery, inboundQuery,
  ]);
  const readsAvailable = !readsResult.error && !inboundResult.error;
  const lastReadByConversation = new Map<string, string>();
  for (const row of readsResult.error ? [] : readsResult.data || []) lastReadByConversation.set(uuid(row.conversation_id), String(row.last_read_at || ""));
  const unreadByConversation = new Map<string, number>();
  for (const row of inboundResult.error ? [] : inboundResult.data || []) {
    const conversationId = uuid(row.conversation_id);
    const readAt = lastReadByConversation.get(conversationId);
    if (!conversationId || (readAt && new Date(String(row.created_at)).getTime() <= new Date(readAt).getTime())) continue;
    unreadByConversation.set(conversationId, Math.min(99, (unreadByConversation.get(conversationId) || 0) + 1));
  }
  const previewByConversation = new Map<string, any>();
  for (const row of previewResult.error ? [] : previewResult.data || []) {
    const conversationId = uuid(row.conversation_id);
    if (conversationId && !previewByConversation.has(conversationId)) {
      previewByConversation.set(conversationId, {
        direction: clean(row.direction, 20),
        type: clean(row.message_type, 30),
        text: String(row.text_body || "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, 120),
        status: clean(row.status_current, 40),
        at: row.created_at || null,
      });
    }
  }
  if (byIdResult.error) throw byIdResult.error;
  if (byPhoneResult.error) throw byPhoneResult.error;
  const phoneRows = customerPhonesResult.error ? [] : customerPhonesResult.data || [];
  const phoneCustomerIds = Array.from(new Set(phoneRows.map((row: any) => uuid(row.customer_id)).filter(Boolean)));
  const knownCustomerIds = new Set([...(byIdResult.data || []), ...(byPhoneResult.data || [])].map((row: any) => uuid(row.id)).filter(Boolean));
  const missingPhoneCustomerIds = phoneCustomerIds.filter((id) => !knownCustomerIds.has(id));
  const secondaryCustomersResult = missingPhoneCustomerIds.length
    ? await db.from("customers").select("id,name,primary_whatsapp_e164").in("id", missingPhoneCustomerIds)
    : { data: [], error: null };
  const customerRows = [...(byIdResult.data || []), ...(byPhoneResult.data || []), ...(secondaryCustomersResult.data || [])];
  const customerById = new Map(customerRows.map((row: any) => [uuid(row.id), row]));
  const customerByPhone = new Map((byPhoneResult.data || []).map((row: any) => [String(row.primary_whatsapp_e164 || ""), row]));
  const customerIdByPhone = new Map<string, string>();
  for (const row of phoneRows) {
    const phone = String(row.phone_e164 || "");
    if (phone && !customerIdByPhone.has(phone)) customerIdByPhone.set(phone, uuid(row.customer_id));
  }
  const profileNameByConversation = new Map<string, string>();
  for (const row of profileNamesResult.error ? [] : profileNamesResult.data || []) {
    const conversationId = uuid(row.conversation_id);
    const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
    const name = clean(metadata.contact_name || metadata.profile_name || "", 180);
    if (conversationId && name && !profileNameByConversation.has(conversationId)) profileNameByConversation.set(conversationId, name);
  }
  const recentSiteOrderSet = recentSignals.siteOrderIds as Set<string>;
  const recentDirectOrderSet = recentSignals.directOrderIds as Set<string>;
  const recentOrderSet = new Set<string>([...recentSiteOrderSet, ...recentDirectOrderSet]);
  const recentInterestSet = recentSignals.interestIds as Set<string>;
  const accountById = new Map(accounts.map((row: any) => [row.id, row]));
  const favoriteIdSet = new Set(favoriteIds);
  const items = pageRows.map((row: any) => {
    const account: any = accountById.get(row.whatsapp_account_id) || {};
    const phoneDigits = String(row.wa_contact_e164 || "").replace(/\D/g, "");
    const accountDigits = String(account.phone_e164 || "").replace(/\D/g, "");
    const lastActivity = [row.last_inbound_at, row.last_outbound_at, row.updated_at, row.created_at]
      .filter(Boolean).sort((a: string, b: string) => new Date(b).getTime() - new Date(a).getTime())[0] || null;
    const linkedCustomer: any = customerById.get(uuid(row.customer_id))
      || customerByPhone.get(String(row.wa_contact_e164 || ""))
      || customerById.get(customerIdByPhone.get(String(row.wa_contact_e164 || "")) || "")
      || {};
    const whatsappProfileName = profileNameByConversation.get(row.id) || "";
    const hasRecentOrder = recentOrderSet.has(row.id);
    const orderOverride = orderOverrides.get(row.id) || "";
    const isInOrders = orderOverride === "include" || (orderOverride !== "exclude" && hasRecentOrder);
    const isInterested = recentInterestSet.has(row.id) && !isInOrders;
    const automaticOrderOrigin = recentSiteOrderSet.has(row.id) ? "site" : recentDirectOrderSet.has(row.id) ? "whatsapp" : "";
    const orderOrigin = isInOrders ? automaticOrderOrigin || "manual" : "";
    return {
      id: row.id,
      customer_name: clean(linkedCustomer.name || "", 180),
      whatsapp_profile_name: clean(whatsappProfileName, 180),
      channel: clean(account.display_name || account.slug || "WhatsApp", 120),
      channel_number: accountDigits.slice(-4),
      phone_last4: phoneDigits.slice(-4),
      status: clean(row.status, 40),
      stage: clean(row.stage, 40),
      mode: clean(row.mode, 40),
      human_required: row.human_required === true,
      is_favorite: favoriteIdSet.has(row.id),
      has_recent_order: hasRecentOrder,
      order_override: orderOverride,
      order_origin: orderOrigin,
      automatic_order_origin: automaticOrderOrigin,
      is_in_orders: isInOrders,
      is_interested: isInterested,
      ...(labelMap.get(uuid(row.id)) || { labels: [], manual_label_ids: [], auto_label_ids: [] }),
      last_activity_at: lastActivity,
      last_inbound_at: row.last_inbound_at || null,
      last_message: previewByConversation.get(uuid(row.id)) || null,
      unread_count: readsAvailable ? unreadByConversation.get(uuid(row.id)) || 0 : null,
      updated_at: row.updated_at,
    };
  });
  const lastRow: any = pageRows[pageRows.length - 1];
  return {
    items,
    accounts: accounts.map((row: any) => ({
      id: row.id,
      name: clean(row.display_name || row.slug || "WhatsApp", 120),
      number_last4: String(row.phone_e164 || "").replace(/\D/g, "").slice(-4),
      active: row.is_active === true,
    })),
    total: conversationResult.count || 0,
    has_more: hasMore,
    next_cursor: hasMore && lastRow ? { updated_at: lastRow.updated_at, id: lastRow.id } : null,
    favorites_available: favoritesAvailable,
    orders_available: ordersAvailable,
    filter_ids: onlyOrders
      ? Array.from(orderIds).filter((id) => !labelId || labelConversationIdSet.has(id))
      : onlyInterested
        ? Array.from(interestedIds).filter((id) => !labelId || labelConversationIdSet.has(id))
        : null,
  };
}

function normalizeWhatsappLocation(value: any) {
  const metadata = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const candidates = [metadata.location, metadata.coordinates, metadata];
  const location = candidates.find((item: any) => item && typeof item === "object" && !Array.isArray(item)) || {};
  const rawLatitude = location.latitude ?? location.lat;
  const rawLongitude = location.longitude ?? location.lng ?? location.lon;
  if (rawLatitude === undefined || rawLatitude === null || String(rawLatitude).trim() === ""
    || rawLongitude === undefined || rawLongitude === null || String(rawLongitude).trim() === "") return null;
  const latitude = Number(rawLatitude);
  const longitude = Number(rawLongitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    latitude,
    longitude,
    name: clean(location.name || location.label || "", 120),
    address: clean(location.address || "", 240),
  };
}

async function whatsappConversationMessages(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  if (clean(input.before, 64)) {
    return { error: "legacy_before_cursor_unsupported", message: "Atualize a página para continuar carregando o histórico.", status: 409 };
  }
  const beforeRaw = clean(input.before_created_at, 64);
  const beforeIdRaw = clean(input.before_id, 64);
  const beforeId = beforeIdRaw ? uuid(beforeIdRaw) : "";
  if (Boolean(beforeRaw) !== Boolean(beforeIdRaw)) return { error: "invalid_before_cursor", status: 400 };
  if (beforeIdRaw && (!isIsoCursorTimestamp(beforeRaw) || !beforeId)) {
    return { error: "invalid_before_cursor", status: 400 };
  }

  const conversationResult = await db.from("conversations")
    .select("id,whatsapp_account_id,wa_contact_e164,status,stage,mode,human_required,last_inbound_at")
    .eq("id", conversationId)
    .maybeSingle();
  if (conversationResult.error) throw conversationResult.error;
  if (!conversationResult.data) return { error: "conversation_not_found", status: 404 };
  const conversation = conversationResult.data;

  const [accountResult, messageResult, labelMap] = await Promise.all([
    db.from("whatsapp_accounts").select("id,slug,display_name,phone_e164").eq("id", conversation.whatsapp_account_id).maybeSingle(),
    (() => {
      let query = db.from("whatsapp_messages_v1")
        .select("id,direction,message_type,text_body,status_current,metadata,received_at,sent_at,created_at")
        .eq("conversation_id", conversationId)
        .eq("whatsapp_account_id", conversation.whatsapp_account_id);
      if (beforeRaw && beforeId) {
        query = query.or(
          "created_at.lt." + beforeRaw + ",and(created_at.eq." + beforeRaw + ",id.lt." + beforeId + ")",
        );
      }
      return query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(31);
    })(),
    whatsappConversationLabelMap([conversationId]),
  ]);
  if (accountResult.error) throw accountResult.error;
  if (messageResult.error) throw messageResult.error;

  const rows = messageResult.data || [];
  const hasMore = rows.length > 30;
  const pageRows = rows.slice(0, 30);
  const oldestRow: any = pageRows[pageRows.length - 1];
  // Avisos internos da equipe (ex.: comprovante de Pix lido pela ANA). Só quando a tela pede (include_notes) e sem quebrar se a tabela faltar.
  let notes: any[] = [];
  if (input.include_notes === true || input.include_notes === "1") {
    let notesQuery = db.from("attendance_notes_v1").select("id,kind,text,data,created_at").eq("conversation_id", conversationId)
      .order("created_at", { ascending: true }).limit(60);
    if (hasMore && oldestRow?.created_at) notesQuery = notesQuery.gte("created_at", oldestRow.created_at);
    if (beforeRaw) notesQuery = notesQuery.lt("created_at", beforeRaw);
    const notesResult = await notesQuery;
    if (!notesResult.error) notes = notesResult.data || [];
  }
  const account: any = accountResult.data || {};
  const phoneDigits = String(conversation.wa_contact_e164 || "").replace(/\D/g, "");
  const accountDigits = String(account.phone_e164 || "").replace(/\D/g, "");
  return {
    conversation: {
      id: conversation.id,
      channel: clean(account.display_name || account.slug || "WhatsApp", 120),
      channel_number: accountDigits.slice(-4),
      phone_last4: phoneDigits.slice(-4),
      status: clean(conversation.status, 40),
      stage: clean(conversation.stage, 40),
      mode: clean(conversation.mode, 40),
      human_required: conversation.human_required === true,
      last_inbound_at: conversation.last_inbound_at || null,
      ...(labelMap.get(conversationId) || { labels: [], manual_label_ids: [], auto_label_ids: [] }),
    },
    messages: [...pageRows.reverse().map((row: any) => ({
      id: row.id,
      direction: clean(row.direction, 20),
      message_type: clean(row.message_type, 30),
      text_body: String(row.text_body || "").replace(/\u0000/g, "").slice(0, 4000),
      media_filename: (() => {
        const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {};
        const media = metadata.media && typeof metadata.media === "object" && !Array.isArray(metadata.media) ? metadata.media : metadata;
        return ["image", "audio", "video", "document"].includes(clean(row.message_type, 30))
          ? safeWhatsappFilename(media.filename || media.file_name || metadata.media_filename || "")
          : "";
      })(),
      status_current: clean(row.status_current, 40),
      location: row.message_type === "location" ? normalizeWhatsappLocation(row.metadata) : null,
      message_at: row.received_at || row.sent_at || row.created_at,
    })), ...notes.map((note: any) => ({
      id: "note-" + note.id,
      direction: "internal",
      message_type: "note",
      note_kind: clean(note.kind, 40),
      text_body: String(note.text || "").replace(/\u0000/g, "").slice(0, 2000),
      media_filename: "",
      status_current: "",
      location: null,
      message_at: note.created_at,
    }))].sort((a: any, b: any) => String(a.message_at).localeCompare(String(b.message_at))),
    next_before: hasMore && oldestRow ? { created_at: oldestRow.created_at, id: oldestRow.id } : null,
  };
}

async function whatsappConversationMessageStatuses(input: any) {
  const conversationId = uuid(input.conversation_id);
  const rawIds = input.message_ids;
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 100) {
    return { error: "invalid_message_ids", status: 400 };
  }
  const messageIds = Array.from(new Set(rawIds.map((value: any) => uuid(value)).filter(Boolean)));
  if (!messageIds.length || messageIds.length !== rawIds.length) {
    return { error: "invalid_message_ids", status: 400 };
  }

  const conversationResult = await db.from("conversations")
    .select("id,whatsapp_account_id")
    .eq("id", conversationId)
    .maybeSingle();
  if (conversationResult.error) throw conversationResult.error;
  if (!conversationResult.data) return { error: "conversation_not_found", status: 404 };

  const result = await db.from("whatsapp_messages_v1")
    .select("id,status_current")
    .eq("conversation_id", conversationId)
    .eq("whatsapp_account_id", conversationResult.data.whatsapp_account_id)
    .eq("direction", "outbound")
    .in("id", messageIds)
    .limit(100);
  if (result.error) throw result.error;
  return {
    conversation_id: conversationId,
    statuses: (result.data || []).map((row: any) => ({
      id: uuid(row.id),
      status_current: clean(row.status_current, 40),
    })),
  };
}

async function cacheInboundWhatsappMetaMedia(message: any, messageType: string, allowedMimeTypes: Set<string>) {
  const metadata = message?.metadata && typeof message.metadata === "object" ? message.metadata : {};
  const media = metadata.media && typeof metadata.media === "object" ? metadata.media : {};
  const mediaId = clean(media.provider_media_id || metadata.provider_media_id, 240);
  if (message?.direction !== "inbound" || clean(metadata.source || media.source, 30).toLowerCase() !== "meta" || !mediaId) return null;
  if (!attendanceMetaConfigReady()) {
    return { error: "media_retrieval_failed", message: "Não foi possível recuperar esta mídia do WhatsApp.", status: 503 };
  }
  const result = await cacheInboundMetaMedia({
    db,
    message: Object.assign({}, message, { message_type: messageType }),
    accessToken: META_WHATSAPP_ACCESS_TOKEN,
    graphVersion: META_WHATSAPP_GRAPH_VERSION,
    fetchMediaInfo,
    fetchMediaResponse,
    allowedMimeTypes,
  });
  if (result?.error === "media_retrieval_failed") {
    return { ...result, message: "Não foi possível recuperar esta mídia do WhatsApp. Tente novamente." };
  }
  return result;
}

async function whatsappConversationMedia(input: any) {
  const conversationId = uuid(input.conversation_id);
  const messageId = uuid(input.message_id);
  if (!conversationId || !messageId) return { error: "invalid_media_reference", status: 400 };

  const messageResult = await db.from("whatsapp_messages_v1")
    .select("id,message_type,direction,metadata")
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .maybeSingle();
  if (messageResult.error) throw messageResult.error;
  if (!messageResult.data) return { error: "message_not_found", status: 404 };
  const messageType = clean(messageResult.data.message_type, 30);
  if (!["image", "audio", "video", "document"].includes(messageType)) {
    return { error: "message_media_unsupported", status: 415 };
  }

  const allowedMimeTypes = new Set([
    "image/jpeg", "image/png", "image/webp", "image/gif",
    "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "audio/wav", "audio/x-wav",
    "video/mp4", "video/3gpp", "text/plain",
    "application/pdf", "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/zip", "application/octet-stream",
  ]);
  let bucket = "";
  let path = "";
  let mimeType = "";
  let filename = "";
  let fileSize = 0;

  const canonicalResult = await db.from("whatsapp_media_v1")
    .select("media_type,storage_bucket,storage_path,mime_type,file_size,metadata")
    .eq("message_id", messageId)
    .eq("media_type", messageType)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (canonicalResult.error) throw canonicalResult.error;
  const canonical: any = canonicalResult.data || {};
  const canonicalPath = safeWhatsappStoragePath(canonical.storage_path);
  if (canonical.media_type === messageType && canonical.storage_bucket === "attendance-media-v1" && canonicalPath) {
    bucket = canonical.storage_bucket;
    path = canonicalPath;
    mimeType = String(canonical.mime_type || "").split(";", 1)[0].trim().toLowerCase();
    fileSize = Number(canonical.file_size) || 0;
    const metadata = canonical.metadata && typeof canonical.metadata === "object" ? canonical.metadata : {};
    filename = safeWhatsappFilename(metadata.filename || metadata.file_name || "");
  }

  if (!path) {
    const now = new Date().toISOString();
    const cacheResult = await db.from("attendance_media_cache_v1")
      .select("object_path,mime_type,filename,expires_at")
      .eq("message_id", messageId)
      .gt("expires_at", now)
      .maybeSingle();
    if (cacheResult.error) throw cacheResult.error;
    const cached: any = cacheResult.data || {};
    const cachedPath = safeWhatsappStoragePath(cached.object_path);
    if (cachedPath) {
      bucket = "attendance-media-v1";
      path = cachedPath;
      mimeType = String(cached.mime_type || "").split(";", 1)[0].trim().toLowerCase();
      filename = safeWhatsappFilename(cached.filename || "");
    }
  }

  if (!path) {
    const recovered = await cacheInboundWhatsappMetaMedia(messageResult.data, messageType, allowedMimeTypes);
    if (recovered?.error) return recovered;
    if (recovered) {
      bucket = "attendance-media-v1";
      path = recovered.path;
      mimeType = recovered.mimeType;
      filename = recovered.filename;
      fileSize = recovered.fileSize;
    }
  }

  if (!path) {
    const metadata = messageResult.data.metadata && typeof messageResult.data.metadata === "object" ? messageResult.data.metadata : {};
    const media = metadata.media && typeof metadata.media === "object" ? metadata.media : {};
    const source = clean(metadata.source || media.source, 30).toLowerCase();
    const hasMetaMediaId = Boolean(clean(media.provider_media_id || metadata.provider_media_id, 240));
    if (messageResult.data.direction === "inbound" && (source !== "meta" || !hasMetaMediaId)) {
      return { error: "media_not_available", message: "Este arquivo chegou sem um identificador recuperável. Novas mídias recebidas pelo WhatsApp oficial serão guardadas automaticamente.", status: 404 };
    }
    return { error: "media_not_cached", message: "Esta mídia ainda não está disponível no cache privado.", status: 404 };
  }
  // O bucket privado limita objetos do cache a 20 MB; attendance_media_cache_v1 não armazena file_size.
  if (fileSize > 20 * 1024 * 1024) return { error: "media_too_large", status: 413 };
  if (!allowedMimeTypes.has(mimeType)) return { error: "media_type_not_allowed", status: 415 };

  const signed = await db.storage.from(bucket).createSignedUrl(path, 600, { download: messageType === "document" });
  if (signed.error || !signed.data?.signedUrl) return { error: "media_sign_failed", status: 503 };
  return {
    url: signed.data.signedUrl,
    mime_type: mimeType,
    filename: filename || "arquivo",
    expires_at: new Date(Date.now() + 600000).toISOString(),
  };
}

function safeWhatsappStoragePath(value: any) {
  const path = String(value || "").trim();
  if (!path || path.length > 800 || path.startsWith("/") || path.includes("\\")
    || path.split("/").some((segment) => !segment || segment === "." || segment === "..")) return "";
  return path;
}

function safeWhatsappFilename(value: any) {
  const leaf = String(value || "").replace(/\\/g, "/").split("/").pop() || "arquivo";
  const safe = leaf.replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^A-Za-z0-9._()\- ]/g, "_").slice(0, 180).trim();
  return safe || "arquivo";
}

function stableAdminJson(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(stableAdminJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableAdminJson(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}



const CAMPAIGN_PURCHASE_RECENCY_VALUES = new Set(["all", "last_30", "days_31_60", "over_60"]);
const LEGACY_CAMPAIGN_FILTER_FIELDS = new Set([
  "city", "neighborhood", "brand", "category", "inactive_days", "min_order_count",
  "max_order_count", "min_lifetime_value", "max_lifetime_value",
  "last_purchase_after", "last_purchase_before",
]);

function isLegacyCampaignDraftFilters(value: any): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => LEGACY_CAMPAIGN_FILTER_FIELDS.has(key));
}

function isEmptyCampaignDraftFilters(value: any): boolean {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
}

function normalizeCampaignDraftFilters(value: any): { error?: string; filters: Record<string, unknown> } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "invalid_filters", filters: {} };
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "purchase_recency") {
    return { error: keys.length === 0 ? "campaign_filter_required" : "unsupported_campaign_filter", filters: {} };
  }
  const recency = value.purchase_recency;
  if (typeof recency !== "string" || !CAMPAIGN_PURCHASE_RECENCY_VALUES.has(recency)) {
    return { error: "invalid_campaign_filter", filters: {} };
  }
  return { filters: { purchase_recency: recency } };
}

async function validateMarketingCampaignTemplate(accountId: string, templateId: string) {
  const result = await db.from("whatsapp_templates_v1")
    .select("id,whatsapp_account_id,category,status")
    .eq("id", templateId)
    .eq("whatsapp_account_id", accountId)
    .maybeSingle();
  if (result.error) throw result.error;
  const row = result.data;
  if (!row) return { error: "template_not_found", status: 404 };
  if (String(row.category || "").toUpperCase() !== "MARKETING"
      || String(row.status || "").toUpperCase() !== "APPROVED") {
    return { error: "template_not_sendable", status: 409 };
  }
  return null;
}

async function marketingCampaignTemplateVariableIndices(accountId: string, templateId: string): Promise<{ error?: string; status?: number; indices?: number[] }> {
  const result = await db.rpc("marketing_campaign_template_snapshot_v1", {
    p_whatsapp_account_id: accountId,
    p_template_id: templateId,
  });
  if (result.error) throw result.error;
  const template: any = result.data || {};
  if (template.ok !== true) return { error: clean(template.error || "template_not_sendable", 80), status: 409, indices: [] };
  const text = (Array.isArray(template.components) ? template.components : [])
    .filter((component: any) => {
      const type = clean(component?.type, 24).toUpperCase();
      return type === "BODY" || (type === "HEADER" && clean(component?.format, 24).toUpperCase() === "TEXT");
    })
    .map((component: any) => String(component?.text || ""))
    .join(" ");
  const indices = Array.from(new Set(Array.from(text.matchAll(/{{\s*(\d{1,3})\s*}}/g), (match: any) => Number(match[1]))))
    .filter((index: number) => Number.isInteger(index) && index > 0 && index <= 999)
    .sort((a: number, b: number) => a - b);
  return { indices };
}

function normalizeCampaignTemplateVariables(input: any, indices: number[], requireAll = true): { error?: string; values?: Record<string, unknown> } {
  const isObject = input && typeof input === "object" && !Array.isArray(input);
  if (requireAll && !isObject) return { error: "invalid_campaign_variables" };
  const source = isObject ? input : {};
  const allowed = new Set(indices.map(String));
  const values: Record<string, unknown> = {};
  for (const [index, value] of Object.entries(source)) {
    if (!allowed.has(index)) {
      if (requireAll) return { error: "campaign_variable_not_in_template" };
      continue;
    }
    if (typeof value === "string") {
      const text = clean(value, 500);
      if (text) values[index] = text;
      else if (requireAll) return { error: "campaign_template_variable_required" };
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)
        && (value as any).source === "customer_first_name") {
      values[index] = {
        source: "customer_first_name",
        fallback: clean((value as any).fallback, 100) || "Cliente",
      };
      continue;
    }
    if (requireAll) return { error: "invalid_campaign_variable" };
  }
  if (requireAll && indices.some((index) => !Object.prototype.hasOwnProperty.call(values, String(index)))) {
    return { error: "campaign_template_variable_required" };
  }
  return { values };
}

async function whatsappCampaignDraftLoad(input: any) {
  const campaignId = uuid(input.campaign_id);
  if (!campaignId) return { error: "invalid_campaign_id", status: 400 };
  const result = await db.from("marketing_campaigns_v1")
    .select("id,name,status,revision,filters,variable_values,whatsapp_account_id,template_id")
    .eq("id", campaignId)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { error: "campaign_not_found", status: 404 };
  const campaign: any = result.data;
  if (String(campaign.status || "").toLowerCase() !== "draft") {
    return { error: "campaign_not_draft", status: 409 };
  }
  const normalized = normalizeCampaignDraftFilters(campaign.filters);
  const requiresAudienceReset = Boolean(normalized.error
    && (isLegacyCampaignDraftFilters(campaign.filters) || isEmptyCampaignDraftFilters(campaign.filters)));
  if (normalized.error && !requiresAudienceReset) return { error: "campaign_filters_not_editable", status: 409 };
  const variableIndices = await marketingCampaignTemplateVariableIndices(uuid(campaign.whatsapp_account_id), uuid(campaign.template_id));
  if (variableIndices.error) return variableIndices;
  const variableValues = normalizeCampaignTemplateVariables(campaign.variable_values, variableIndices.indices || [], false);
  return {
    campaign: {
      id: uuid(campaign.id),
      name: clean(campaign.name, 140),
      revision: Number(campaign.revision) || 0,
      whatsapp_account_id: uuid(campaign.whatsapp_account_id),
      template_id: uuid(campaign.template_id),
      variable_values: variableValues.values || {},
      filters: requiresAudienceReset ? {} : normalized.filters,
      requires_audience_reset: requiresAudienceReset,
    },
  };
}

async function whatsappCampaignDraftCreate(input: any) {
  const name = clean(input.name, 140);
  const accountId = uuid(input.whatsapp_account_id);
  const templateId = uuid(input.template_id);
  const idempotencyKey = uuid(input.idempotency_key);
  if (!name) return { error: "invalid_name", status: 400 };
  if (!accountId || !templateId) return { error: "invalid_campaign_channel_or_template", status: 400 };
  if (!idempotencyKey) return { error: "invalid_idempotency_key", status: 400 };
  const normalized = normalizeCampaignDraftFilters(input.filters);
  if (normalized.error) return { error: normalized.error, status: 400 };
  if (Object.keys(normalized.filters).length === 0) {
    return { error: "campaign_filter_required", status: 400, message: "Informe ao menos um filtro de público para salvar o rascunho." };
  }
  const templateError = await validateMarketingCampaignTemplate(accountId, templateId);
  if (templateError) return templateError;
  const variableIndices = await marketingCampaignTemplateVariableIndices(accountId, templateId);
  if (variableIndices.error) return variableIndices;
  const variableValues = normalizeCampaignTemplateVariables(input.variable_values, variableIndices.indices || [], true);
  if (variableValues.error) return { error: variableValues.error, status: 400, message: "Preencha todas as variáveis do modelo aprovado." };
  const result = await db.rpc("marketing_create_campaign_v1", {
    p_name: name,
    p_whatsapp_account_id: accountId,
    p_template_id: templateId,
    p_filters: normalized.filters,
    p_variable_values: variableValues.values || {},
    p_deep_link: {},
    p_idempotency_key: idempotencyKey,
  });
  if (result.error) throw result.error;
  const saved = result.data || {};
  if (saved.ok !== true) return { error: clean(saved.error || "campaign_create_failed", 100), status: 409 };
  return {
    campaign_id: uuid(saved.campaign_id),
    revision: Number(saved.revision) || 0,
    status: clean(saved.status || "draft", 40),
    idempotent: saved.idempotent === true,
  };
}

async function whatsappCampaignDraftUpdate(input: any) {
  const campaignId = uuid(input.campaign_id);
  const accountId = uuid(input.whatsapp_account_id);
  const templateId = uuid(input.template_id);
  const revision = Number(input.revision);
  const name = clean(input.name, 140);
  if (!campaignId || !accountId || !templateId || !Number.isInteger(revision) || revision < 0) {
    return { error: "invalid_campaign_draft", status: 400 };
  }
  if (!name) return { error: "invalid_name", status: 400 };
  const normalized = normalizeCampaignDraftFilters(input.filters);
  if (normalized.error) return { error: normalized.error, status: 400 };
  if (Object.keys(normalized.filters).length === 0) {
    return { error: "campaign_filter_required", status: 400, message: "Informe ao menos um filtro de público para salvar o rascunho." };
  }
  const templateError = await validateMarketingCampaignTemplate(accountId, templateId);
  if (templateError) return templateError;
  const variableIndices = await marketingCampaignTemplateVariableIndices(accountId, templateId);
  if (variableIndices.error) return variableIndices;
  const variableValues = normalizeCampaignTemplateVariables(input.variable_values, variableIndices.indices || [], true);
  if (variableValues.error) return { error: variableValues.error, status: 400, message: "Preencha todas as variáveis do modelo aprovado." };
  const result = await db.rpc("marketing_update_campaign_draft_v1", {
    p_campaign_id: campaignId,
    p_expected_revision: revision,
    p_patch: {
      name,
      whatsapp_account_id: accountId,
      template_id: templateId,
      filters: normalized.filters,
      variable_values: variableValues.values || {},
    },
  });
  if (result.error) throw result.error;
  const saved = result.data || {};
  if (saved.ok !== true) return { error: clean(saved.error || "campaign_update_failed", 100), status: 409 };
  return {
    campaign_id: campaignId,
    revision: Number(saved.revision) || 0,
    status: clean(saved.status || "draft", 40),
    semantic_changed: saved.semantic_changed === true,
  };
}

async function whatsappCampaignPreview(input: any) {
  const campaignId = uuid(input.campaign_id);
  if (!campaignId) return { error: "invalid_campaign_id", status: 400 };
  const campaignResult = await db.from("marketing_campaigns_v1")
    .select("id,name,status,revision,filters,whatsapp_account_id,template_id")
    .eq("id", campaignId)
    .maybeSingle();
  if (campaignResult.error) throw campaignResult.error;
  if (!campaignResult.data) return { error: "campaign_not_found", status: 404 };
  const campaign: any = campaignResult.data;
  if (!campaign.filters || typeof campaign.filters !== "object" || Array.isArray(campaign.filters)) {
    return { error: "campaign_filters_unavailable", status: 409 };
  }

  const [previewResult, templateResult] = await Promise.all([
    db.rpc("marketing_preview_audience_v1", {
      p_filters: campaign.filters,
      p_limit: 1,
      p_offset: 0,
    }),
    db.rpc("marketing_campaign_template_snapshot_v1", {
      p_whatsapp_account_id: campaign.whatsapp_account_id,
      p_template_id: campaign.template_id,
    }),
  ]);
  if (previewResult.error) throw previewResult.error;
  const preview = previewResult.data || {};
  if (preview.ok !== true) {
    return { error: clean(preview.error || "audience_preview_unavailable", 100), status: 409 };
  }

  const exclusions = preview.exclusion_reasons && typeof preview.exclusion_reasons === "object"
    && !Array.isArray(preview.exclusion_reasons) ? preview.exclusion_reasons : {};
  const count = (value: any) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
  };
  const template: any = !templateResult.error && templateResult.data && typeof templateResult.data === "object"
    ? templateResult.data
    : {};
  return {
    campaign: {
      id: campaignId,
      name: clean(campaign.name, 140),
      status: clean(campaign.status, 40),
      revision: Number(campaign.revision) || 0,
    },
    preview: {
      found_count: count(preview.found_count),
      eligible_count: count(preview.eligible_count),
      excluded_count: count(preview.excluded_count),
      exclusion_counts: {
        available: true,
        opted_out_count: count(exclusions.opted_out),
        consent_evidence_unverified_count: count(exclusions.consent_evidence_unverified),
        no_consent_count: count(exclusions.no_consent),
        inactive_customer_count: count(exclusions.inactive_customer),
        invalid_phone_count: count(exclusions.invalid_phone),
        duplicate_phone_count: count(exclusions.duplicate_phone),
      },
    },
    template: {
      available: !templateResult.error,
      sendable: template.ok === true,
      error: template.ok === true ? "" : clean(template.error || "template_status_unavailable", 80),
      name: template.ok === true ? clean(template.name, 160) : "",
      language: template.ok === true ? clean(template.language, 24) : "",
      category: template.ok === true ? clean(template.category, 40) : "",
    },
  };
}




async function whatsappCampaignContentPreview(input: any) {
  const campaignId = uuid(input.campaign_id);
  let campaign: any;
  if (campaignId) {
    const campaignResult = await db.from("marketing_campaigns_v1")
      .select("id,name,revision,whatsapp_account_id,template_id")
      .eq("id", campaignId)
      .maybeSingle();
    if (campaignResult.error) throw campaignResult.error;
    if (!campaignResult.data) return { error: "campaign_not_found", message: "Campanha não encontrada.", status: 404 };
    campaign = campaignResult.data;
  } else {
    const accountId = uuid(input.whatsapp_account_id);
    const templateId = uuid(input.template_id);
    if (!accountId || !templateId) return { error: "invalid_campaign_template", message: "Selecione o canal e o modelo aprovado.", status: 400 };
    const templateError = await validateMarketingCampaignTemplate(accountId, templateId);
    if (templateError) return templateError;
    campaign = { id: "", name: "", revision: 0, whatsapp_account_id: accountId, template_id: templateId };
  }
  const templateResult = await db.rpc("marketing_campaign_template_snapshot_v1", {
    p_whatsapp_account_id: campaign.whatsapp_account_id,
    p_template_id: campaign.template_id,
  });
  if (templateResult.error) throw templateResult.error;
  const template: any = templateResult.data || {};
  if (template.ok !== true) {
    return { error: clean(template.error || "template_not_sendable", 80), message: "O conteúdo do modelo aprovado não está disponível.", status: 409 };
  }

  const parts: any[] = [];
  for (const component of Array.isArray(template.components) ? template.components.slice(0, 8) : []) {
    const type = clean(component?.type, 24).toUpperCase();
    const format = clean(component?.format, 24).toUpperCase();
    if (type === "HEADER") {
      if (format === "TEXT") parts.push({ label: "Cabeçalho", text: clean(component?.text, 3000) });
      else parts.push({ label: "Cabeçalho", text: format ? "Conteúdo de mídia (" + format.toLowerCase() + "); o arquivo não é exibido nesta prévia." : "Conteúdo de mídia; o arquivo não é exibido nesta prévia." });
    } else if (type === "BODY") {
      parts.push({ label: "Mensagem", text: clean(component?.text, 6000) });
    } else if (type === "FOOTER") {
      parts.push({ label: "Rodapé", text: clean(component?.text, 1000) });
    } else if (type === "BUTTONS") {
      const buttons = Array.isArray(component?.buttons) ? component.buttons.slice(0, 10) : [];
      const labels = buttons.map((button: any) => {
        const label = clean(button?.text, 160);
        const buttonType = clean(button?.type, 24).toUpperCase();
        return [buttonType, label].filter(Boolean).join(": ");
      }).filter(Boolean);
      if (labels.length) parts.push({ label: "Botões", text: labels.join("\n") });
    }
  }
  const variableText = (Array.isArray(template.components) ? template.components : [])
    .filter((component: any) => {
      const type = clean(component?.type, 24).toUpperCase();
      return type === "BODY" || (type === "HEADER" && clean(component?.format, 24).toUpperCase() === "TEXT");
    })
    .map((component: any) => String(component?.text || ""))
    .join(" ");
  const variableIndices = Array.from(new Set(Array.from(variableText.matchAll(/{{\s*(\d{1,3})\s*}}/g), (match: any) => Number(match[1]))))
    .filter((index: number) => Number.isInteger(index) && index > 0 && index <= 999)
    .sort((a: number, b: number) => a - b);
  return {
    campaign: {
      id: campaignId || "",
      name: clean(campaign.name, 140),
      revision: Number(campaign.revision) || 0,
    },
    template: {
      name: clean(template.name, 160),
      language: clean(template.language, 24),
      category: clean(template.category, 40),
      parts,
      variable_count: variableIndices.length,
      variable_indices: variableIndices,
    },
  };
}

function campaignAdminCount(value: any) {
  const count = Number(value);
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
}

async function campaignAdminRpc(functionName: string, args: Record<string, unknown>, fallback: string) {
  const result = await db.rpc(functionName, args);
  if (result.error) throw result.error;
  const saved: any = result.data || {};
  if (saved.ok !== true) {
    const error = clean(saved.error || fallback, 100);
    const messages: Record<string, string> = {
      campaign_not_found: "Campanha não encontrada.",
      revision_conflict: "A campanha mudou em outra sessão. Atualize a lista e tente novamente.",
      snapshot_stale: "O snapshot não corresponde à revisão atual da campanha.",
      template_not_sendable: "O modelo deixou de estar aprovado ou disponível neste canal.",
      campaigns_disabled: "O envio de campanhas está desativado para este canal.",
      campaign_invalid_transition: "O status atual não permite esta ação.",
      invalid_idempotency_key: "Não foi possível identificar esta operação.",
      manual_batch_already_active: "Já existe um lote manual ativo para esta campanha.",
      manual_campaign_requires_explicit_batch: "Esta campanha exige a execução controlada em lote.",
    };
    return { error, message: messages[error] || "A operação não foi concluída.", status: 409 };
  }
  return saved;
}

async function whatsappCampaignSnapshot(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  const idempotencyKey = uuid(input.idempotency_key);
  if (!campaignId || !Number.isInteger(revision) || revision < 0 || !idempotencyKey) {
    return { error: "invalid_campaign_snapshot", message: "Dados inválidos para congelar a audiência.", status: 400 };
  }
  const saved: any = await campaignAdminRpc("marketing_create_campaign_snapshot_v1", {
    p_campaign_id: campaignId,
    p_expected_revision: revision,
    p_idempotency_key: idempotencyKey,
  }, "campaign_snapshot_failed");
  if (saved.error) return saved;
  return {
    campaign_id: campaignId,
    revision: campaignAdminCount(saved.revision),
    snapshot_version: campaignAdminCount(saved.snapshot_version),
    found_count: campaignAdminCount(saved.found_count),
    eligible_count: campaignAdminCount(saved.eligible_count),
    excluded_count: campaignAdminCount(saved.excluded_count),
  };
}

async function whatsappCampaignTransition(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  const toStatus = clean(input.to_status, 32).toLowerCase();
  const reasonByStatus: Record<string, string> = {
    ready_for_review: "Revisão solicitada pelo Admin",
    approved: "Audiência aprovada pelo Admin",
    draft: "Retornado a rascunho pelo Admin",
    cancelled: "Cancelado pelo Admin",
  };
  if (!campaignId || !Number.isInteger(revision) || revision < 0 || !reasonByStatus[toStatus]) {
    return { error: "invalid_campaign_transition", message: "Transição de campanha inválida.", status: 400 };
  }
  const saved: any = await campaignAdminRpc("marketing_transition_campaign_v1", {
    p_campaign_id: campaignId,
    p_expected_revision: revision,
    p_to_status: toStatus,
    p_reason: reasonByStatus[toStatus],
  }, "campaign_transition_failed");
  if (saved.error) return saved;
  return { campaign_id: campaignId, revision: campaignAdminCount(saved.revision), status: clean(saved.status, 32) };
}

async function whatsappCampaignSchedule(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  const scheduledFor = clean(input.scheduled_for, 80);
  const scheduledAt = Date.parse(scheduledFor);
  if (!campaignId || !Number.isInteger(revision) || revision < 0 || !isIsoCursorTimestamp(scheduledFor)) {
    return { error: "invalid_campaign_schedule", message: "Informe data e horário válidos para o agendamento.", status: 400 };
  }
  if (!Number.isFinite(scheduledAt) || scheduledAt < Date.now() + 5 * 60 * 1000) {
    return { error: "campaign_schedule_too_soon", message: "Agende com pelo menos cinco minutos de antecedência.", status: 400 };
  }
  const saved: any = await campaignAdminRpc("marketing_schedule_campaign_v1", {
    p_campaign_id: campaignId,
    p_expected_revision: revision,
    p_scheduled_for: new Date(scheduledAt).toISOString(),
  }, "campaign_schedule_failed");
  if (saved.error) return saved;
  return {
    campaign_id: campaignId,
    revision: campaignAdminCount(saved.revision),
    status: clean(saved.status, 32),
    scheduled_for: saved.scheduled_for || null,
    mode: clean(saved.mode, 24),
  };
}

async function whatsappCampaignPause(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  if (!campaignId || !Number.isInteger(revision) || revision < 0) {
    return { error: "invalid_campaign_pause", message: "Dados inválidos para pausar a campanha.", status: 400 };
  }
  const current = await db.from("marketing_campaigns_v1").select("revision,status").eq("id", campaignId).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) return { error: "campaign_not_found", message: "Campanha não encontrada.", status: 404 };
  if (Number(current.data.revision) !== revision) {
    return { error: "revision_conflict", message: "A campanha mudou em outra sessão. Atualize a lista e tente novamente.", status: 409 };
  }
  const saved: any = await campaignAdminRpc("marketing_pause_campaign_v1", {
    p_campaign_id: campaignId,
    p_reason: "Pausada pelo Admin",
  }, "campaign_pause_failed");
  if (saved.error) return saved;
  return { campaign_id: campaignId, status: clean(saved.status, 32) };
}

async function whatsappCampaignCancel(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  if (!campaignId || !Number.isInteger(revision) || revision < 0) {
    return { error: "invalid_campaign_cancel", message: "Dados inválidos para cancelar a campanha.", status: 400 };
  }
  const current = await db.from("marketing_campaigns_v1").select("revision,status").eq("id", campaignId).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) return { error: "campaign_not_found", message: "Campanha não encontrada.", status: 404 };
  if (Number(current.data.revision) !== revision) {
    return { error: "revision_conflict", message: "A campanha mudou em outra sessão. Atualize a lista e tente novamente.", status: 409 };
  }
  const status = clean(current.data.status, 32).toLowerCase();
  const activeStatuses = new Set(["scheduled", "running", "paused"]);
  const saved: any = activeStatuses.has(status)
    ? await campaignAdminRpc("marketing_cancel_campaign_execution_v1", {
      p_campaign_id: campaignId,
      p_reason: "Cancelada pelo Admin",
    }, "campaign_cancel_failed")
    : await campaignAdminRpc("marketing_transition_campaign_v1", {
      p_campaign_id: campaignId,
      p_expected_revision: revision,
      p_to_status: "cancelled",
      p_reason: "Cancelada pelo Admin",
    }, "campaign_cancel_failed");
  if (saved.error) return saved;
  return {
    campaign_id: campaignId,
    status: clean(saved.status, 32),
    skipped_dispatches: campaignAdminCount(saved.skipped_dispatches),
    cancelled_outboxes: campaignAdminCount(saved.cancelled_outboxes),
  };
}


async function whatsappCampaignManualBatch(input: any) {
  const campaignId = uuid(input.campaign_id);
  const revision = Number(input.revision);
  const idempotencyKey = uuid(input.idempotency_key);
  if (!campaignId || !Number.isInteger(revision) || revision < 0 || !idempotencyKey) {
    return { error: "invalid_manual_batch", message: "Dados inválidos para iniciar o lote.", status: 400 };
  }
  const current = await db.from("marketing_campaigns_v1")
    .select("revision,status,manual_batch_mode")
    .eq("id", campaignId)
    .maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) return { error: "campaign_not_found", message: "Campanha não encontrada.", status: 404 };
  if (Number(current.data.revision) !== revision) {
    return { error: "revision_conflict", message: "A campanha mudou em outra sessão. Atualize a lista e tente novamente.", status: 409 };
  }
  const status = clean(current.data.status, 32).toLowerCase();
  const allowed = status === "approved" || (status === "paused" && current.data.manual_batch_mode === true);
  if (!allowed) {
    return { error: "campaign_invalid_transition", message: "O lote manual exige campanha aprovada ou lote pausado.", status: 409 };
  }

  const begun: any = await campaignAdminRpc("marketing_begin_manual_campaign_batch_v1", {
    p_campaign_id: campaignId,
    p_expected_revision: revision,
    p_idempotency_key: idempotencyKey,
    p_limit: 10,
  }, "manual_batch_start_failed");
  if (begun.error) return begun;
  const batchId = uuid(begun.batch_id);
  if (!batchId) return { error: "manual_batch_start_failed", message: "Não foi possível identificar o lote iniciado.", status: 409 };
  if (begun.status === "no_work") {
    return { campaign_id: campaignId, status: "no_work", claimed_count: 0, accepted_count: 0, mode: clean(begun.mode, 24) };
  }
  if (begun.worker_started_at) {
    if (begun.replayed && ["completed", "no_work"].includes(clean(begun.status, 24))) {
      return { campaign_id: campaignId, status: clean(begun.status, 24), already_processed: true, claimed_count: campaignAdminCount(begun.claimed_count), accepted_count: 0 };
    }
    return { error: "manual_batch_result_uncertain", message: "Este lote já foi adquirido pelo worker. Confira o resultado no histórico antes de tentar outro.", status: 409 };
  }

  const workerKeyResult = await db.rpc("marketing_campaign_worker_internal_key_v1");
  if (workerKeyResult.error) throw workerKeyResult.error;
  const workerKey = typeof workerKeyResult.data === "string" ? workerKeyResult.data : "";
  if (!workerKey) {
    return { error: "manual_batch_worker_unavailable", message: "O worker de campanhas não está disponível.", status: 503 };
  }

  let workerResponse: Response;
  try {
    workerResponse = await fetch(SUPABASE_URL.replace(/\/+$/, "") + "/functions/v1/whatsapp-marketing-worker-v1", {
      method: "POST",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        "x-dona-antonia-marketing-worker-key": workerKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ manual_batch_id: batchId }),
      signal: AbortSignal.timeout(130000),
    });
  } catch {
    return { error: "manual_batch_result_uncertain", message: "O worker não confirmou o resultado do lote. Confira o histórico antes de tentar novamente.", status: 409 };
  }

  const workerData: any = await workerResponse.json().catch(() => ({}));
  if (!workerResponse.ok || workerData?.ok !== true) {
    return { error: "manual_batch_result_uncertain", message: "O worker não confirmou o resultado do lote. Confira o histórico antes de tentar novamente.", status: 409 };
  }
  const results = Array.isArray(workerData.results) ? workerData.results : [];
  const countOutcome = (outcome: string) => results.filter((item: any) => item?.status === outcome).length;
  return {
    campaign_id: campaignId,
    status: clean(workerData.campaign_status || workerData.status || "processed", 32),
    mode: clean(workerData.mode, 24),
    claimed_count: campaignAdminCount(workerData.claimed),
    processed_count: campaignAdminCount(workerData.processed),
    accepted_count: countOutcome("accepted"),
    failed_count: countOutcome("failed"),
    retry_count: countOutcome("retry"),
    uncertain_count: countOutcome("uncertain"),
    skipped_count: countOutcome("skipped"),
  };
}

function anaOutputText(data: any) {
  return (Array.isArray(data?.output) ? data.output : [])
    .flatMap((item: any) => Array.isArray(item?.content) ? item.content : [])
    .filter((item: any) => item?.type === "output_text")
    .map((item: any) => String(item?.text || ""))
    .join("")
    .trim();
}

async function anaOpenAiKey() {
  if (OPENAI_API_KEY) return OPENAI_API_KEY;
  if (!SERVICE_ROLE_KEY) return "";
  try {
    const result = await db.rpc("get_conversation_worker_provider_secret_v1");
    return !result.error && typeof result.data === "string" ? result.data.trim() : "";
  } catch {
    return "";
  }
}

function anaOperationalContext(basketCatalog: any[] = []) {
  return {
    catalog_ordering: "Para consultar produtos e fazer pedido, direcione o cliente ao catálogo/site oficial. O atendimento pode orientar e oferecer atendimento humano, mas esta prévia não cria pedido.",
    human_support: "Atendimento humano está disponível quando o cliente pedir ajuda, quando faltar contexto confiável ou quando houver exceção operacional.",
    never_collect_in_chat: ["CPF/CNPJ", "endereço completo"],
    dynamic_data_rule: "Preço, estoque, total, composição de cesta, prazo/entrega, pagamento e dados do pedido são dinâmicos. Só afirme esses dados quando vierem explicitamente no contexto; caso contrário, encaminhe para humano ou para o catálogo/site oficial.",
    known_customer_first_name: "",
    basket_catalog: basketCatalog,
  };
}

async function generateAnaDryRunSuggestion(inboundText: string, instructions = ANA_DRY_RUN_INSTRUCTIONS, basketCatalog: any[] = []) {
  const apiKey = await anaOpenAiKey();
  if (!apiKey) return { ok: false as const, error: "openai_not_configured", latency_ms: 0 };
  const input = buildAnaDryRunInput({ inboundText, history: [], operationalContext: anaOperationalContext(basketCatalog) });
  const started = Date.now();
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ANA_MODEL,
        store: false,
        max_output_tokens: 500,
        reasoning: { effort: "low" },
        instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: JSON.stringify(input) }] }],
        text: { format: { type: "json_schema", name: "ana_dry_run_suggestion", strict: true, schema: ANA_DRY_RUN_SCHEMA } },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false as const, error: "openai_http_error", latency_ms: Date.now() - started };
    let parsed: any = {};
    try { parsed = JSON.parse(anaOutputText(data) || "{}"); }
    catch { return { ok: false as const, error: "openai_parse_error", latency_ms: Date.now() - started }; }
    return { ok: true as const, result: normalizeAnaDryRunResult(parsed), latency_ms: Date.now() - started };
  } catch (error: any) {
    return { ok: false as const, error: clean(error?.name || "openai_request_error", 120), latency_ms: Date.now() - started };
  }
}

async function whatsappAnaAdminSaveDraft(input: any) {
  const actorId = await adminFavoriteUserId();
  if (!actorId) return { error: "admin_identity_unavailable", status: 403 };
  const current = await db.rpc("ops2_ana_admin_load_v1");
  if (current.error) throw current.error;
  const draft = current.data?.draft;
  const revision = Number(draft?.revision);
  if (!Number.isSafeInteger(revision) || Number(input.expected_revision) !== revision) {
    return { error: "revision_conflict", status: 409, message: "O rascunho mudou. Atualize a tela antes de salvar." };
  }
  const configuration = input.configuration;
  const validation = validateAnaConfiguration(configuration);
  if (!validation.ok) return { error: "configuration_invalid", status: 400, message: "Revise os campos da configuração da ANA." };
  const saved = await db.rpc("ops2_ana_admin_save_draft_v1", {
    p_configuration: configuration,
    p_expected_revision: revision,
    p_note: clean(input.note || "Ajuste básico da ANA", 240),
    p_actor_id: actorId,
  });
  if (saved.error) throw saved.error;
  const result = saved.data || { ok: false, error: "ana_draft_save_failed" };
  if (result.ok !== true) return { error: clean(result.error || "ana_draft_save_failed", 100), status: 409 };
  const refreshed = await db.rpc("ops2_ana_admin_load_v1");
  if (refreshed.error) throw refreshed.error;
  return { revision: Number(refreshed.data?.draft?.revision) || revision + 1 };
}

async function whatsappAnaAdminTest(input: any) {
  const actorId = await adminFavoriteUserId();
  if (!actorId) return { error: "admin_identity_unavailable", status: 403 };
  const loaded = await db.rpc("ops2_ana_admin_load_v1");
  if (loaded.error) throw loaded.error;
  const draft = loaded.data?.draft;
  const validation = validateAnaConfiguration(draft?.configuration);
  if (!validation.ok) return { error: "configuration_invalid", status: 409 };
  const revision = Number(draft?.revision);
  if (!Number.isSafeInteger(revision) || Number(input.expected_revision) !== revision) {
    return { error: "revision_conflict", status: 409, message: "O rascunho mudou. Atualize a tela antes de testar." };
  }
  const suite = Array.isArray(draft.configuration.test_cases) ? draft.configuration.test_cases.slice(0, 20) : [];
  if (!suite.length) return { error: "required_test_cases_missing", status: 409 };

  const began = Date.now();
  let passed = 0;
  let failed = 0;
  const safeReasons: string[] = [];
  const scenarioResults: any[] = [];
  const simulate = async (message: string, channel: string, context: any = {}, options: any = {}) => {
    const trace: any[] = [];
    if (options?.deterministicGreeting === true && isSimpleAnaGreeting(message)) {
      trace.push({ step: "suite_guard", type: "simple_greeting" });
      return { outcome: "reply", reason: "required_suite_simple_greeting", response_text: "Olá! Como posso ajudar?", latency_ms: 0, trace };
    }
    if (context?.humanMode === true) {
      trace.push({ step: "gate", type: "human_mode" });
      return { outcome: "handoff", reason: "human_mode_gate", response_text: "", latency_ms: 0, trace };
    }
    const basketCatalog = (Deno.env.get("ANA_CATALOG") || "").toLowerCase() !== "off" && mentionsBasketOrPrice(message) ? await fetchBasketCatalog({ baseUrl: Deno.env.get("SUPABASE_URL") || "" }) : [];
    const route = routeAnaMessage(draft.configuration, message, channel, { ...context, hasBasketCatalog: basketCatalog.length > 0 });
    if (route.triggerKey) trace.push({ step: "automation", trigger_key: route.triggerKey });
    if (route.path === "actions") {
      let responseText = "";
      let outcome = "no_reply";
      let continueAi = false;
      for (const action of route.actions || []) {
        if (action.type === "label") { trace.push({ step: "action", type: "label", label_id: action.labelId }); outcome = "label"; }
        if (action.type === "remove_label") { trace.push({ step: "action", type: "remove_label", label_id: action.labelId }); outcome = "label"; }
        if (action.type === "fixed_reply") { trace.push({ step: "action", type: "fixed_reply", response_text: action.responseText }); responseText = action.responseText; outcome = "reply"; }
        if (action.type === "handoff") { trace.push({ step: "action", type: "handoff" }); return { outcome: "handoff", reason: "trigger_actions_handoff", response_text: "", latency_ms: 0, trace }; }
        if (action.type === "continue_ai") { trace.push({ step: "action", type: "continue_ai" }); continueAi = true; }
      }
      if (responseText) return { outcome: "reply", reason: "trigger_actions_reply", response_text: responseText, latency_ms: 0, trace };
      if (!continueAi) return { outcome, reason: "trigger_actions_completed", response_text: "", latency_ms: 0, trace };
      trace.push({ step: "ai", type: "would_call_ai" });
    }
    if (route.path === "fixed_reply") return { outcome: "reply", reason: "fixed_reply_trigger", response_text: route.responseText, latency_ms: 0, trace };
    if (route.path === "handoff") return { outcome: "handoff", reason: route.reason || "trigger_handoff", response_text: "", latency_ms: 0, trace };
    if (route.path === "label") return { outcome: "label", reason: "trigger_label", response_text: "", latency_ms: 0, trace };
    if (route.path === "remove_label") return { outcome: "label", reason: "trigger_label_remove", response_text: "", latency_ms: 0, trace };
    const generated = await generateAnaDryRunSuggestion(message, buildAnaRuntimeInstructions(draft.configuration), basketCatalog);
    if (!generated.ok) return { outcome: "handoff", reason: "ai_fallback_handoff", response_text: "", latency_ms: Number(generated.latency_ms) || 0, trace };
    const result = generated.result;
    if (result.decision === "no_reply") return { outcome: "no_reply", reason: "ai_no_reply", response_text: "", latency_ms: Number(generated.latency_ms) || 0, trace };
    if (!shouldSendAnaLiveReply({ decision: result.decision, confidence: result.confidence, responseText: result.response_text })) {
      return { outcome: "handoff", reason: "ai_low_confidence_handoff", response_text: "", latency_ms: Number(generated.latency_ms) || 0, trace };
    }
    trace.push({ step: "ai", type: "reply_eligible", confidence: result.confidence });
    return { outcome: "reply", reason: "ai_reply_eligible", response_text: result.response_text, latency_ms: Number(generated.latency_ms) || 0, trace };
  };

  for (const scenario of suite) {
    const result = await simulate(String(scenario.input || ""), String(scenario.channel || "0975"), {}, { deterministicGreeting: true });
    const ok = result.outcome === scenario.expected;
    if (ok) passed++; else failed++;
    safeReasons.push(ok ? "scenario_pass" : "scenario_failed");
    scenarioResults.push({
      key: clean(scenario.key, 40),
      expected: clean(scenario.expected, 40),
      actual: clean(result.outcome, 40),
      passed: ok,
      reason: clean(result.reason, 80),
    });
  }

  const recorded = await db.rpc("ops2_ana_admin_record_test_run_v1", {
    p_draft_revision: revision,
    p_scenario_keys: suite.map((scenario: any) => String(scenario.key)),
    p_passed_count: passed,
    p_failed_count: failed,
    p_safe_reasons: safeReasons,
    p_latency_ms: Math.max(0, Date.now() - began),
    p_actor_id: actorId,
  });
  if (recorded.error) throw recorded.error;
  const saved = recorded.data || { ok: false, error: "test_run_record_failed" };
  if (saved.ok !== true) return { error: clean(saved.error || "test_run_record_failed", 80), status: 409 };
  return {
    dry_run: true,
    dry_run_not_sendable: true,
    test_run: {
      id: uuid(saved.id),
      draft_revision: revision,
      passed_count: passed,
      failed_count: failed,
    },
    results: scenarioResults,
  };
}

async function whatsappAnaAdminPublish(input: any) {
  const testRunId = uuid(input.test_run_id);
  if (!testRunId) return { error: "test_run_required", status: 400 };
  const actorId = await adminFavoriteUserId();
  if (!actorId) return { error: "admin_identity_unavailable", status: 403 };
  const current = await db.rpc("ops2_ana_admin_load_v1");
  if (current.error) throw current.error;
  const configuration = current.data?.draft?.configuration;
  const validation = validateAnaConfiguration(configuration);
  if (!validation.ok) return { error: "configuration_invalid", status: 409 };
  if (current.data?.active?.configuration && stableAdminJson(current.data.active.configuration) === stableAdminJson(configuration)) {
    return { error: "draft_already_active", status: 409 };
  }
  const labelIds = [...new Set(configuration.triggers.flatMap((trigger: any) =>
    Array.isArray(trigger.actions) ? trigger.actions : [{ type: trigger.action, label_id: trigger.label_id }]
  ).filter((action: any) => ["label", "remove_label"].includes(action.type)).map((action: any) => String(action.label_id)))];
  if (labelIds.length) {
    const activeLabels = await db.from("attendance_labels_v1").select("id").eq("is_active", true).in("id", labelIds);
    if (activeLabels.error) throw activeLabels.error;
    const found = new Set((activeLabels.data || []).map((label: any) => label.id));
    if (labelIds.some((id: string) => !found.has(id))) return { error: "trigger_label_not_active", status: 409 };
  }
  const result = await db.rpc("ops2_ana_admin_publish_v1", {
    p_test_run_id: testRunId,
    p_note: clean(input.note || "Ativação confirmada no Admin", 240),
    p_actor_id: actorId,
  });
  if (result.error) throw result.error;
  const saved = result.data || { ok: false, error: "ana_publish_failed" };
  if (saved.ok !== true) return { error: clean(saved.error || "ana_publish_failed", 100), status: 409 };
  return { version: Number(saved.version) || 0, version_id: Number(saved.version_id) || 0, draft_revision: Number(saved.draft_revision) || 0 };
}

async function whatsappAnaAdminRollback(input: any) {
  const versionId = Number(input.version_id);
  if (!Number.isSafeInteger(versionId) || versionId < 1) return { error: "version_invalid", status: 400 };
  const actorId = await adminFavoriteUserId();
  if (!actorId) return { error: "admin_identity_unavailable", status: 403 };
  const current = await db.rpc("ops2_ana_admin_load_v1");
  if (current.error) throw current.error;
  const versions = Array.isArray(current.data?.versions) ? current.data.versions : [];
  const version = versions.find((item: any) => Number(item.id) === versionId);
  if (!version) return { error: "version_not_found", status: 404 };
  if (Number(current.data?.active?.id) === versionId) return { error: "version_already_active", status: 409 };
  const result = await db.rpc("ops2_ana_admin_rollback_v1", {
    p_version_id: versionId,
    p_note: clean(input.note || "Restauração confirmada no Admin", 240),
    p_actor_id: actorId,
  });
  if (result.error) throw result.error;
  const saved = result.data || { ok: false, error: "ana_rollback_failed" };
  if (saved.ok !== true) return { error: clean(saved.error || "ana_rollback_failed", 100), status: 409 };
  return { version: Number(saved.version) || 0, version_id: Number(saved.version_id) || 0 };
}

async function whatsappAnaPauseChannel(input: any) {
  const accountId = uuid(input.whatsapp_account_id);
  if (!accountId) return { error: "invalid_whatsapp_account_id", status: 400 };
  const current = await db.from("whatsapp_channel_runtime_v1")
    .select("ana_enabled")
    .eq("whatsapp_account_id", accountId)
    .maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) return { error: "channel_not_found", status: 404 };
  if (current.data.ana_enabled !== true) return { already_paused: true, ana_enabled: false };

  const actorId = await adminFavoriteUserId();
  if (!actorId) return { error: "admin_identity_unavailable", status: 403 };
  const result = await db.rpc("ops2_ana_admin_set_channel_v1", {
    p_whatsapp_account_id: accountId,
    p_enabled: false,
    p_actor_id: actorId,
  });
  if (result.error) throw result.error;
  const saved = result.data || { ok: false, error: "ana_pause_failed" };
  if (saved.ok !== true) return { error: clean(saved.error || "ana_pause_failed", 80), status: 409 };
  return {
    ana_enabled: false,
    channel_key: clean(saved.channel_key, 8),
  };
}

async function anaVoiceGet() {
  const row = await db.from("whatsapp_ana_settings_v1").select("value").eq("key", "ANA_VOICE_NAME").maybeSingle();
  if (row.error) throw row.error;
  const fromAdmin = String(row.data?.value || "");
  const known = MALE_VOICES.some((voice: any) => voice.key === fromAdmin);
  const current = known ? fromAdmin : (Deno.env.get("ANA_VOICE_NAME") || DEFAULT_VOICE_NAME);
  return { current, voices: MALE_VOICES, sample_text: VOICE_SAMPLE_TEXT };
}

async function anaVoiceSample(input: any) {
  const voice = String(input?.voice || "");
  if (!MALE_VOICES.some((item: any) => item.key === voice)) return { error: "invalid_voice", status: 400 };
  const key = await anaOpenAiKey();
  const result = await synthesizeSample({ apiKey: key, voice, model: Deno.env.get("ANA_VOICE_MODEL") || DEFAULT_VOICE_MODEL });
  if (!result.ok) return { error: String(result.error || "voice_sample_failed"), status: 502, message: "Não foi possível gerar o exemplo agora." };
  return { voice, mime: "audio/mpeg", audio_base64: result.audio_base64 };
}

async function anaVoiceSet(input: any) {
  const voice = String(input?.voice || "");
  if (!MALE_VOICES.some((item: any) => item.key === voice)) return { error: "invalid_voice", status: 400 };
  const saved = await db.from("whatsapp_ana_settings_v1").upsert({ key: "ANA_VOICE_NAME", value: voice, updated_at: new Date().toISOString() });
  if (saved.error) throw saved.error;
  return await anaVoiceGet();
}

async function anaSwitchesList() {
  const rows = await db.from("whatsapp_ana_switches_v1").select("feature,mode,updated_at");
  if (rows.error) throw rows.error;
  const byKey = new Map((rows.data || []).map((row: any) => [row.feature, row]));
  return {
    switches: ANA_SWITCHES.map((item) => {
      const row: any = byKey.get(item.key);
      const envMode = effectiveSwitchMode(undefined, Deno.env.get(item.key));
      return { key: item.key, label: item.label, help: item.help, mode: effectiveSwitchMode(row?.mode, Deno.env.get(item.key)),
        from_admin: Boolean(row), env_mode: envMode, updated_at: row?.updated_at || null };
    }),
  };
}

async function anaSwitchSet(input: any) {
  const key = String(input?.feature || "");
  const mode = String(input?.mode || "");
  if (!isSwitchKey(key) || !["on", "off"].includes(mode)) return { error: "invalid_switch", status: 400 };
  const saved = await db.from("whatsapp_ana_switches_v1").upsert({ feature: key, mode, updated_at: new Date().toISOString() });
  if (saved.error) throw saved.error;
  return await anaSwitchesList();
}

async function whatsappAnaAdminStatus() {
  const anaDeliverySampleLimit = 200;
  const [result, runtimeResult, anaDeliveryResult, anaJobsResult] = await Promise.all([
    db.rpc("ops2_ana_admin_load_v1"),
    db.from("whatsapp_channel_runtime_v1")
      .select("whatsapp_account_id,ana_enabled,capture_enabled,send_enabled,outbound_provider,homologated_at")
      .order("updated_at", { ascending: false }),
    db.from("whatsapp_messages_v1")
      .select("whatsapp_account_id,status_current,sent_at,created_at")
      .eq("direction", "outbound")
      .eq("sender_kind", "ana_ai")
      .eq("provider", "meta")
      .order("created_at", { ascending: false })
      .limit(anaDeliverySampleLimit),
    db.from("whatsapp_ana_jobs_v1")
      .select("whatsapp_account_id,status,decision,reason,created_at")
      .eq("dry_run", false)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (result.error) throw result.error;
  if (runtimeResult.error) throw runtimeResult.error;
  const runtimeRows = runtimeResult.data || [];
  const accountIds = runtimeRows.map((row: any) => uuid(row.whatsapp_account_id)).filter(Boolean);
  const accountsResult = accountIds.length
    ? await db.from("whatsapp_accounts").select("id,phone_e164,display_name,slug").in("id", accountIds).limit(30)
    : { data: [], error: null };
  if (accountsResult.error) throw accountsResult.error;
  const accountById = new Map((accountsResult.data || []).map((row: any) => [row.id, row]));
  const channels = runtimeRows.map((row: any) => {
    const account: any = accountById.get(row.whatsapp_account_id) || {};
    return {
      id: uuid(row.whatsapp_account_id),
      name: clean(account.display_name || account.slug || "WhatsApp", 120),
      phone_last4: String(account.phone_e164 || "").replace(/\D/g, "").slice(-4),
      ana_enabled: row.ana_enabled === true,
      can_pause: row.ana_enabled === true,
      can_enable: row.capture_enabled === true && row.send_enabled === true
        && row.outbound_provider === "meta" && Boolean(row.homologated_at),
    };
  });
  const deliveryByAccount = new Map<string, { message_count: number; status_counts: Map<string, number>; last_message_at: string | null }>();
  for (const row of anaDeliveryResult.data || []) {
    const accountId = uuid(row.whatsapp_account_id);
    if (!accountId) continue;
    const aggregate = deliveryByAccount.get(accountId) || {
      message_count: 0,
      status_counts: new Map<string, number>(),
      last_message_at: null,
    };
    const status = clean(row.status_current, 40).toLowerCase() || "pending";
    aggregate.message_count += 1;
    aggregate.status_counts.set(status, (aggregate.status_counts.get(status) || 0) + 1);
    const messageAt = row.sent_at || row.created_at || null;
    if (messageAt && (!aggregate.last_message_at || Date.parse(String(messageAt)) > Date.parse(aggregate.last_message_at))) {
      aggregate.last_message_at = String(messageAt);
    }
    deliveryByAccount.set(accountId, aggregate);
  }
  const snapshot = result.data || {};
  if (snapshot.ok !== true) return { error: "ana_admin_status_unavailable", status: 503 };

  const active = snapshot.active || {};
  const draft = snapshot.draft || {};
  const versions = Array.isArray(snapshot.versions) ? snapshot.versions : [];
  const tests = Array.isArray(snapshot.test_runs) ? snapshot.test_runs : [];
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  const activeVersion = versions.find((item: any) => active.id && item.id === active.id) || {};
  const draftEvent = events.find((item: any) =>
    ["admin_save_draft", "draft_saved"].includes(clean(item.action, 60).toLowerCase())
    && Number(item.draft_revision) === Number(draft.revision)
  );
  const actorIds = Array.from(new Set([
    ...versions.map((item: any) => uuid(item.actor_id)),
    ...events.map((item: any) => uuid(item.actor_id)),
    uuid(draft.updated_by),
  ].filter(Boolean)));
  const actorNames = new Map<string, string>();
  if (actorIds.length) {
    const namesResult = await db.from("admin_users").select("user_id,display_name")
      .in("user_id", actorIds).limit(30);
    if (!namesResult.error) {
      for (const item of namesResult.data || []) {
        const userId = uuid(item.user_id);
        const displayName = clean(item.display_name, 80);
        if (userId && displayName) actorNames.set(userId, displayName);
      }
    }
  }
  const actorName = (value: any) => {
    const actorId = uuid(value);
    return actorId ? actorNames.get(actorId) || "Admin sem nome cadastrado" : "Autor não identificado";
  };
  const configSections = [
    { key: "behavior", label: "Comportamento" },
    { key: "knowledge", label: "Conhecimento" },
    { key: "triggers", label: "Gatilhos" },
    { key: "test_cases", label: "Casos de teste" },
  ];
  const diffAvailable = Boolean(active.configuration && draft.configuration);
  return {
    channels,
    decisions_available: !anaJobsResult.error,
    decisions: (anaJobsResult.data || []).map((row: any) => ({
      channel: clean(accountById.get(row.whatsapp_account_id)?.display_name || "", 120),
      status: clean(row.status, 40),
      decision: clean(row.decision, 60),
      reason: clean(row.reason, 240),
      created_at: row.created_at || null,
    })),
    delivery: {
      available: !anaDeliveryResult.error,
      sample_limit: anaDeliverySampleLimit,
      channels: channels.map((channel: any) => {
        const aggregate = deliveryByAccount.get(channel.id);
        return {
          id: channel.id,
          name: channel.name,
          phone_last4: channel.phone_last4,
          message_count: aggregate?.message_count || 0,
          status_counts: aggregate ? Object.fromEntries(aggregate.status_counts) : {},
          last_message_at: aggregate?.last_message_at || null,
        };
      }),
    },
    active: active.version ? {
      version: Number(active.version),
      created_at: active.created_at || null,
      published_by: actorName(activeVersion.actor_id),
      change_note: clean(activeVersion.change_note, 240),
    } : null,
    draft: Number.isSafeInteger(Number(draft.revision)) ? {
      revision: Number(draft.revision),
      configuration: draft.configuration && typeof draft.configuration === "object" ? draft.configuration : null,
      updated_at: draft.updated_at || null,
      updated_by: actorName(draftEvent?.actor_id || draft.updated_by),
    } : null,
    diff_available: diffAvailable,
    configuration_diff: diffAvailable ? configSections.map((section) => ({
      key: section.key,
      label: section.label,
      changed: stableAdminJson(active.configuration?.[section.key]) !== stableAdminJson(draft.configuration?.[section.key]),
    })) : [],
    versions: versions.slice(0, 10).map((item: any) => ({
      id: Number(item.id) || 0,
      version: Number(item.version) || 0,
      is_active: Boolean(active.id && item.id === active.id),
      published_by: actorName(item.actor_id),
      change_note: clean(item.change_note, 240),
      created_at: item.created_at || null,
    })),
    test_runs: tests.slice(0, 5).map((item: any) => ({
      id: uuid(item.id),
      draft_revision: Number(item.draft_revision) || 0,
      passed_count: Number(item.passed_count) || 0,
      failed_count: Number(item.failed_count) || 0,
      created_at: item.created_at || null,
    })),
    events: events.slice(0, 10).map((item: any) => ({
      action: clean(item.action, 60),
      actor: actorName(item.actor_id),
      version_id: item.version_id || null,
      draft_revision: Number(item.draft_revision) || null,
      channel_key: clean(item.channel_key, 40),
      created_at: item.created_at || null,
    })),
  };
}

function attendanceSendHttpStatus(error: string) {
  if (error === "rate_limited") return 429;
  if (["service_window_closed", "human_send_not_homologated", "meta_transport_not_configured", "meta_send_uncertain", "meta_canary_destination_blocked", "duplicate_not_dispatchable"].includes(error)) return 409;
  if (error.startsWith("meta_")) return 502;
  if (error === "server_config") return 503;
  return 400;
}

async function markAttendanceClaimFailed(claim: any, errorCode: string) {
  const now = new Date().toISOString();
  const updated = await db.from("whatsapp_outbox_v1")
    .update({ status: "failed", last_error: clean(errorCode, 180) || "transport_error", updated_at: now })
    .eq("id", claim?.outbox_id).eq("status", "claimed");
  if (updated.error) throw updated.error;
}

async function markAttendanceMetaUncertain(claim: any, errorCode: string) {
  const now = new Date().toISOString();
  const code = "meta_send_uncertain:" + (clean(errorCode, 120) || "unknown");
  const updated = await db.from("whatsapp_outbox_v1")
    .update({ last_error: code, updated_at: now })
    .eq("id", claim?.outbox_id).eq("status", "claimed");
  if (updated.error) throw updated.error;
  return { ok: false, error: "meta_send_uncertain", uncertain: true, retryable: false, outbox_id: claim?.outbox_id };
}

async function attendanceProviderUrl(channel: string | null) {
  if (!channel) return null;
  const result = await db.rpc("ops2_papoai_attendance_provider_url_v1", { p_channel: channel });
  if (result.error) throw result.error;
  return clean(result.data, 2048) || null;
}

function attendanceChannelFromPhone(value: unknown) {
  const digits = String(value ?? "").replace(/\D+/g, "");
  if (digits.endsWith("0975")) return "0975";
  if (digits.endsWith("1018")) return "1018";
  return null;
}

async function dispatchAttendancePapoAi(claim: any) {
  const channel = attendanceChannelFromPhone(claim.account_phone_e164);
  const webhookUrl = await attendanceProviderUrl(channel);
  if (!channel || !webhookUrl) {
    await markAttendanceClaimFailed(claim, "transport_config_missing");
    return { ok: false, error: "transport_config_missing", provider: "papoai" };
  }
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone_e164: claim.to_phone_e164,
        message_text: claim.text,
        event_id: claim.idempotency_key,
        conversation_id: claim.conversation_id,
        source: "vitrine_admin_attendance",
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("papoai_http_" + response.status);
    const acceptedAt = new Date().toISOString();
    const updated = await db.from("whatsapp_outbox_v1")
      .update({ status: "sent", sent_at: acceptedAt, last_error: null, updated_at: acceptedAt })
      .eq("id", claim.outbox_id).eq("status", "claimed");
    if (updated.error) throw updated.error;
    return { ok: true, status: "accepted", outbox_status: "sent", channel, provider: "papoai" };
  } catch (error) {
    await markAttendanceClaimFailed(claim, clean(error instanceof Error ? error.message : error, 180) || "papoai_transport_failed");
    return { ok: false, error: "papoai_transport_failed", provider: "papoai" };
  }
}

async function dispatchAttendanceMeta(claim: any) {
  if (!attendanceMetaConfigReady() || !/^\d{5,30}$/.test(String(claim?.phone_number_id || ""))) {
    await markAttendanceClaimFailed(claim, "meta_transport_not_configured");
    return { ok: false, error: "meta_transport_not_configured", provider: "meta" };
  }
  try {
    const result = await sendTextViaMeta({
      accessToken: META_WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: claim.phone_number_id,
      toE164: claim.to_phone_e164,
      text: claim.text,
      graphVersion: META_WHATSAPP_GRAPH_VERSION,
      timeoutMs: 15000,
    });
    const acceptedAt = new Date().toISOString();
    const accepted = await db.rpc("ops2_admin_attendance_accept_meta_outbound_v1", {
      p_outbox_id: claim.outbox_id,
      p_provider_message_id: result.providerMessageId,
      p_accepted_at: acceptedAt,
    });
    if (accepted.error || accepted.data?.ok !== true) {
      return await markAttendanceMetaUncertain(claim, accepted.error?.message || accepted.data?.error || "canonical_persist_failed");
    }
    return {
      ok: true,
      status: "accepted",
      outbox_status: "sent",
      provider: "meta",
      provider_message_id: result.providerMessageId,
      message_id: accepted.data?.message_id || null,
      status_current: accepted.data?.status_current || "accepted",
    };
  } catch (error) {
    if (error instanceof MetaTransportError) {
      if (error.uncertain) return await markAttendanceMetaUncertain(claim, error.code);
      await markAttendanceClaimFailed(claim, error.code);
      return { ok: false, error: error.code, provider: "meta", retryable: error.retryable === true, uncertain: false, http_status: error.httpStatus };
    }
    return await markAttendanceMetaUncertain(claim, "unexpected_transport_error");
  }
}

async function dispatchAttendanceOutbox(outboxId: unknown) {
  const id = uuid(outboxId);
  if (!id) return { ok: false, error: "invalid_outbox_id" };
  const claimedResult = await db.rpc("ops2_admin_attendance_claim_outbox_v3", { p_outbox_id: id });
  if (claimedResult.error) throw claimedResult.error;
  const claim = claimedResult.data || { ok: false, error: "outbox_claim_failed" };
  if (claim.already_sent === true) return { ok: true, status: "accepted", outbox_status: "sent", duplicate: true, provider: claim.provider || null };
  if (claim.ok !== true) return claim;
  if (claim.provider === "meta") return await dispatchAttendanceMeta(claim);
  if (claim.provider === "papoai") return await dispatchAttendancePapoAi(claim);
  await markAttendanceClaimFailed(claim, "outbound_provider_unavailable");
  return { ok: false, error: "outbound_provider_unavailable", provider: claim.provider || null };
}

async function whatsappConversationSendStatus(input: any) {
  const conversationId = uuid(input.conversation_id);
  const idempotencyKey = clean(input.idempotency_key, 120);
  if (!conversationId || !/^(admin-text|admin-media):[A-Za-z0-9._:-]{1,100}$/.test(idempotencyKey)) {
    return { error: "invalid_send_reference", status: 400 };
  }
  const result = await db.from("whatsapp_outbox_v1")
    .select("status,message_type,updated_at")
    .eq("conversation_id", conversationId)
    .eq("idempotency_key", idempotencyKey)
    .eq("purpose", "human_attendance")
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { status: "not_found" };
  return {
    status: clean(result.data.status, 40).toLowerCase(),
    message_type: clean(result.data.message_type, 30).toLowerCase(),
    updated_at: result.data.updated_at || null,
  };
}

async function whatsappConversationSendText(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  if (input.to_phone_e164 !== undefined || input.whatsapp_account_id !== undefined || input.account_id !== undefined || input.customer_id !== undefined) {
    return { error: "destination_fields_not_allowed", status: 400 };
  }
  const text = String(input.text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!text) return { error: "message_empty", status: 400 };
  if (text.length > 4000) return { error: "message_too_long", status: 400 };
  const idempotencyKey = clean(input.idempotency_key, 120);
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(idempotencyKey)) return { error: "invalid_idempotency_key", status: 400 };

  const queuedResult = await db.rpc("ops2_admin_attendance_enqueue_text_v3", {
    p_conversation_id: conversationId,
    p_text: text,
    p_idempotency_key: idempotencyKey,
  });
  if (queuedResult.error) throw queuedResult.error;
  const queued = queuedResult.data || { ok: false, error: "enqueue_failed" };
  if (queued.ok !== true) {
    const error = String(queued.error || "enqueue_failed");
    return { ...queued, status: attendanceSendHttpStatus(error) };
  }
  if (queued.duplicate === true && queued.status === "sent") {
    return { ok: true, status: "accepted", duplicate: true, outbox_id: queued.outbox_id, provider: queued.provider || null };
  }
  if (queued.duplicate === true && queued.status !== "queued") {
    return { error: "duplicate_not_dispatchable", status: 409, outbox_id: queued.outbox_id, outbox_status: queued.status, provider: queued.provider || null };
  }

  const sent = await dispatchAttendanceOutbox(queued.outbox_id);
  if (sent?.ok !== true) {
    const error = String(sent?.error || "send_failed");
    return { ...sent, status: attendanceSendHttpStatus(error) };
  }
  return sent;
}


function outboundMediaMime(file: any, filename: string) {
  const extension = filename.toLowerCase().match(/(\.[a-z0-9]{1,8})$/)?.[1] || "";
  const byExtension: Record<string, string> = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".aac": "audio/aac", ".amr": "audio/amr", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg",
    ".mp4": "video/mp4", ".3gp": "video/3gpp",
    ".pdf": "application/pdf", ".txt": "text/plain", ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return canonicalOutboundMetaMime(file?.type, filename)
    || canonicalOutboundMetaMime(byExtension[extension] || "", filename);
}

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function cacheAttendanceOutboundMedia(messageId: string, filename: string, mimeType: string, bytes: Uint8Array) {
  if (bytes.byteLength > 20 * 1024 * 1024) return false;
  const safeFilename = safeWhatsappFilename(filename);
  const objectPath = "outbound/" + messageId + "/" + safeFilename;
  const storage = db.storage.from("attendance-media-v1");
  const upload = await storage.upload(objectPath, new Blob([bytes], { type: mimeType }), {
    contentType: mimeType,
    upsert: true,
  });
  if (upload.error) throw upload.error;

  const cached = await db.from("attendance_media_cache_v1").insert({
    message_id: messageId,
    object_path: objectPath,
    mime_type: mimeType,
    filename: safeFilename,
    expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  });
  if (cached.error) {
    await storage.remove([objectPath]);
    throw cached.error;
  }
  return true;
}

async function whatsappConversationSendMedia(input: any) {
  const conversationId = uuid(input.conversation_id);
  if (!conversationId) return { error: "invalid_conversation_id", status: 400 };
  if (input.to_phone_e164 !== undefined || input.whatsapp_account_id !== undefined || input.account_id !== undefined || input.customer_id !== undefined) {
    return { error: "destination_fields_not_allowed", status: 400 };
  }

  const file: any = input.file;
  if (!file || typeof file.arrayBuffer !== "function" || typeof file.name !== "string") {
    return { error: "media_file_required", status: 400 };
  }
  let filename = clean(file.name, 240)
    .replace(/[\\/]+/g, "_")
    .replace(/[^\p{L}\p{N}._() -]+/gu, "_")
    .trim()
    .slice(0, 240);
  if (!filename || filename === "." || filename === "..") return { error: "meta_media_filename_invalid", status: 400 };

  const mimeType = outboundMediaMime(file, filename);
  const maxBytes = mimeType ? outboundMetaMaxBytes(mimeType) : 0;
  if (!mimeType || maxBytes <= 0) return { error: "meta_media_type_not_allowed", status: 415 };
  if (!Number.isFinite(Number(file.size)) || Number(file.size) <= 0) return { error: "media_file_empty", status: 400 };
  if (Number(file.size) > maxBytes) return { error: "media_file_too_large", status: 413 };

  const caption = String(input.caption ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (caption.length > 1024) return { error: "media_caption_too_long", status: 400 };
  const mediaType = mimeType.startsWith("image/") ? "image"
    : mimeType.startsWith("audio/") ? "audio"
    : mimeType.startsWith("video/") ? "video"
    : "document";
  const safeCaption = mediaType === "audio" ? "" : caption;
  const idempotencyKey = clean(input.idempotency_key, 120);
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(idempotencyKey)) return { error: "invalid_idempotency_key", status: 400 };

  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch { return { error: "media_file_read_failed", status: 400 }; }
  if (bytes.byteLength !== Number(file.size)) return { error: "media_file_read_failed", status: 400 };
  if (bytes.byteLength > maxBytes) return { error: "media_file_too_large", status: 413 };
  try {
    validateOutboundMetaMediaContent(mimeType, bytes);
  } catch (error) {
    const code = error instanceof MetaMediaError ? error.code : "meta_media_content_invalid";
    return { error: code, status: code === "meta_media_type_not_allowed" ? 415 : 400 };
  }
  const sha256 = await sha256Hex(bytes);

  const queuedResult = await db.rpc("ops2_admin_attendance_enqueue_media_v1", {
    p_conversation_id: conversationId,
    p_media_type: mediaType,
    p_mime_type: mimeType,
    p_filename: filename,
    p_size_bytes: bytes.byteLength,
    p_sha256: sha256,
    p_caption: safeCaption || null,
    p_idempotency_key: idempotencyKey,
  });
  if (queuedResult.error) throw queuedResult.error;
  const queued = queuedResult.data || { ok: false, error: "enqueue_failed" };
  if (queued.ok !== true) {
    const error = String(queued.error || "enqueue_failed");
    return { ...queued, status: attendanceSendHttpStatus(error) };
  }
  if (queued.duplicate === true && queued.status === "sent") {
    return { ok: true, status: "accepted", duplicate: true, outbox_id: queued.outbox_id, provider: queued.provider || "meta" };
  }
  if (queued.duplicate === true && queued.status !== "queued") {
    return { error: "duplicate_not_dispatchable", status: 409, outbox_id: queued.outbox_id, outbox_status: queued.status, provider: queued.provider || "meta" };
  }

  const claimedResult = await db.rpc("ops2_admin_attendance_claim_media_outbox_v1", { p_outbox_id: queued.outbox_id });
  if (claimedResult.error) throw claimedResult.error;
  const claim = claimedResult.data || { ok: false, error: "outbox_claim_failed" };
  if (claim.already_sent === true) {
    return { ok: true, status: "accepted", duplicate: true, outbox_id: claim.outbox_id || queued.outbox_id, provider: "meta" };
  }
  if (claim.ok !== true) {
    const error = String(claim.error || "outbox_claim_failed");
    return { ...claim, status: attendanceSendHttpStatus(error) };
  }
  if (!attendanceMetaConfigReady() || !/^\d{5,30}$/.test(String(claim.phone_number_id || ""))) {
    await markAttendanceClaimFailed(claim, "meta_transport_not_configured");
    return { error: "meta_transport_not_configured", status: 409, provider: "meta" };
  }

  let uploaded: any;
  try {
    uploaded = await uploadMetaMedia({
      accessToken: META_WHATSAPP_ACCESS_TOKEN,
      graphVersion: META_WHATSAPP_GRAPH_VERSION,
      phoneNumberId: claim.phone_number_id,
      mimeType,
      filename,
      bytes,
      timeoutMs: 20000,
    });
  } catch (error) {
    const code = error instanceof MetaMediaError ? error.code : "meta_media_upload_failed";
    await markAttendanceClaimFailed(claim, code);
    return { error: code, status: 502, provider: "meta", uncertain: false };
  }

  try {
    const sent = await sendMediaViaMeta({
      accessToken: META_WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: claim.phone_number_id,
      toE164: claim.to_phone_e164,
      mediaType,
      mediaId: uploaded.mediaId,
      caption: safeCaption,
      filename,
      graphVersion: META_WHATSAPP_GRAPH_VERSION,
      timeoutMs: 15000,
    });
    const acceptedAt = new Date().toISOString();
    const accepted = await db.rpc("ops2_admin_attendance_accept_meta_media_outbound_v1", {
      p_outbox_id: claim.outbox_id,
      p_provider_message_id: sent.providerMessageId,
      p_provider_media_id: uploaded.mediaId,
      p_accepted_at: acceptedAt,
    });
    if (accepted.error || accepted.data?.ok !== true) {
      return await markAttendanceMetaUncertain(claim, accepted.error?.message || accepted.data?.error || "canonical_persist_failed");
    }

    const messageId = uuid(accepted.data?.message_id);
    let mediaCached = false;
    if (messageId) {
      try {
        mediaCached = await cacheAttendanceOutboundMedia(messageId, filename, mimeType, bytes);
      } catch {
        console.warn("site-admin-v1 outbound media cache unavailable", messageId);
      }
    }
    return {
      ok: true,
      status: "accepted",
      outbox_status: "sent",
      provider: "meta",
      message_id: messageId || null,
      status_current: accepted.data?.status_current || "accepted",
      media_cached: mediaCached,
    };
  } catch (error) {
    if (error instanceof MetaTransportError) {
      if (error.uncertain) return await markAttendanceMetaUncertain(claim, error.code);
      await markAttendanceClaimFailed(claim, error.code);
      return { ok: false, error: error.code, status: attendanceSendHttpStatus(error.code), provider: "meta", retryable: error.retryable === true, uncertain: false, http_status: error.httpStatus };
    }
    return await markAttendanceMetaUncertain(claim, "unexpected_media_transport_error");
  }
}

const BASKET_EXTRA_SECTION_CATEGORIES = [
  { key: "mercearia", label: "Mercearia" },
  { key: "limpeza_lavanderia", label: "Limpeza e lavanderia" },
  { key: "higiene_beleza", label: "Higiene e beleza" },
  { key: "casa_pet", label: "Casa e pet" },
];
const BASKET_EXTRA_SECTION_CATEGORY_KEYS = new Set(BASKET_EXTRA_SECTION_CATEGORIES.map((category) => category.key));

async function builderCategoriesAdminList() {
  const result = await db.from("storefront_builder_categories_v1").select("id,category_key,label,sort_order,is_active,updated_at")
    .order("sort_order", { ascending: true }).order("category_key", { ascending: true });
  if (result.error) throw result.error;
  return { categories: result.data || [] };
}

async function builderCategoriesAdminSave(input: any) {
  if (!Array.isArray(input.categories)) return { error: "builder_categories_invalid", status: 400 };
  const current = await db.from("storefront_builder_categories_v1").select("id,category_key,label,sort_order,is_active,updated_at")
    .order("sort_order", { ascending: true }).order("category_key", { ascending: true });
  if (current.error) throw current.error;
  const existing = current.data || [], rows = input.categories;
  if (rows.length !== existing.length) return { error: "builder_categories_stale", status: 409 };
  const byId = new Map<string, any>(existing.map((row: any) => [String(row.id), row] as [string, any]));
  const seenIds = new Set<string>(), seenKeys = new Set<string>(), updatedAt = new Date().toISOString(), normalized: any[] = [];
  for (let index = 0; index < rows.length; index++) {
    const inputRow = rows[index] || {}, id = uuid(inputRow.id), original = id ? byId.get(id) : null;
    const key = clean(inputRow.category_key, 48).toLocaleLowerCase("pt-BR"), label = clean(inputRow.label, 80);
    if (!original || seenIds.has(id) || !key || key !== String(original.category_key) || seenKeys.has(key)) return { error: "builder_categories_invalid", status: 400 };
    if (label.length < 2) return { error: "builder_category_label_required", status: 400 };
    seenIds.add(id); seenKeys.add(key);
    normalized.push({ id, category_key:key, label, sort_order:(index+1)*10, is_active:inputRow.is_active===true, updated_at:updatedAt });
  }
  if (existing.some((row: any) => !seenIds.has(String(row.id)))) return { error: "builder_categories_stale", status: 409 };
  if (!normalized.length) return { categories:[] };
  const saved = await db.from("storefront_builder_categories_v1").upsert(normalized,{onConflict:"id"})
    .select("id,category_key,label,sort_order,is_active,updated_at").order("sort_order",{ascending:true}).order("category_key",{ascending:true});
  if (saved.error) throw saved.error;
  return { categories:saved.data||[] };
}

// Produtos Extras novos (andares e seções da página da cesta). Cada seção é uma regra:
// subcategoria e sub-subcategoria do produto, mais palavras que o nome precisa ter ou não ter.
const EXTRA_SHELF_KEY = /^[a-z0-9-]{2,60}$/;

function extraShelfSlug(text: string, taken: Set<string>) {
  const base = String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "secao";
  let key = base.length >= 2 ? base : base + "-1";
  for (let index = 2; taken.has(key); index += 1) key = base.slice(0, 36) + "-" + index;
  taken.add(key);
  return key;
}

function extraShelfList(value: unknown) {
  const raw = Array.isArray(value) ? value : String(value || "").split(/[,;\n]/);
  return [...new Set(raw.map((item) => clean(item, 80)).filter(Boolean))].slice(0, 30);
}

function extraShelfPattern(value: unknown) {
  const text = clean(value, 200);
  if (!text) return { value: null };
  try { new RegExp(text, "i"); } catch (_) { return { error: true }; }
  return { value: text };
}

async function extraShelvesAdminList() {
  const [floors, shelves, layout, products] = await Promise.all([
    db.from("site_extra_floors").select("key,title,sort_order,is_active").order("sort_order"),
    db.from("site_extra_shelves").select("key,floor_key,title,sort_order,is_active,groups,subgroups,name_pattern,name_exclude").order("sort_order"),
    db.rpc("site_extra_shelves_v1"),
    db.from("products").select("customer_subcategory,subcategory,category,customer_subsubcategory,subsubcategory").eq("is_active", true).gt("stock", 0).limit(5000),
  ]);
  for (const result of [floors, shelves, products]) if (result.error) throw result.error;
  const counts: Record<string, number> = {};
  if (!layout.error) {
    for (const floor of layout.data?.floors || []) for (const shelf of floor.shelves || []) counts[String(shelf.key)] = (shelf.product_ids || []).length;
  }
  const pairs = new Map<string, { group: string; subgroup: string; count: number }>();
  for (const row of products.data || []) {
    const group = String(row.customer_subcategory || row.subcategory || row.category || "").trim();
    const subgroup = String(row.customer_subsubcategory || row.subsubcategory || "").trim();
    if (!group) continue;
    const key = group + "\u0000" + subgroup;
    const entry = pairs.get(key) || { group, subgroup, count: 0 };
    entry.count += 1;
    pairs.set(key, entry);
  }
  return {
    floors: floors.data || [],
    shelves: (shelves.data || []).map((shelf: any) => ({ ...shelf, product_count: counts[String(shelf.key)] || 0 })),
    categories: [...pairs.values()].sort((a, b) => a.group.localeCompare(b.group, "pt-BR") || a.subgroup.localeCompare(b.subgroup, "pt-BR")),
    layout_ok: !layout.error,
  };
}

// Produtos em destaque na tela "Quer levar mais alguma coisa?" da loja: a dona da loja escolhe quais e em que ordem.
const FEATURED_LIMIT = 24;
// Resumo da tela "Hoje": só contagens, para abrir rápido.
async function todaySummary() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba" }).format(new Date());
  const count = (statuses: string[]) => db.from("orders").select("id", { count: "exact", head: true }).in("source", ORDER_SOURCES).in("status", statuses);
  const [fresh, separating, deliver, waiting] = await Promise.all([
    count(["storefront_received", "received"]),
    count(["confirmed", "processing"]),
    count(["storefront_received", "received", "confirmed", "processing", "ready", "out_for_delivery"]).eq("checkout_snapshot->delivery->>date", today),
    db.from("conversations").select("last_inbound_at,last_outbound_at").eq("human_required", true)
      .gte("last_inbound_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).limit(500),
  ]);
  for (const result of [fresh, separating, deliver, waiting]) if (result.error) throw result.error;
  // Espera resposta: precisa de uma pessoa e a última mensagem, nas últimas 24 horas, foi do cliente.
  const humanWaiting = (waiting.data || []).filter((row: any) => !row.last_outbound_at || Date.parse(row.last_inbound_at) > Date.parse(row.last_outbound_at)).length;
  return { today, new_orders: fresh.count || 0, separating: separating.count || 0, deliver_today: deliver.count || 0, human_waiting: humanWaiting };
}

async function featuredProductsList() {
  const rows = await db.from("site_featured_products").select("product_id,sort_order").order("sort_order").limit(FEATURED_LIMIT);
  if (rows.error) throw rows.error;
  const ids = (rows.data || []).map((row: any) => String(row.product_id));
  if (!ids.length) return { products: [], limit: FEATURED_LIMIT };
  const [products, stock] = await Promise.all([
    db.from("products").select("id,name,image_url,price,offer_price,is_offer,stock,is_active,validity_date").in("id", ids),
    db.from("storefront_product_sellable_stock_v1").select("product_id,sellable_stock").in("product_id", ids),
  ]);
  if (products.error) throw products.error;
  if (stock.error) throw stock.error;
  const byId = new Map((products.data || []).map((product: any) => [String(product.id), product]));
  const sellable = new Map((stock.data || []).map((row: any) => [String(row.product_id), Math.max(0, Number(row.sellable_stock || 0))]));
  return {
    limit: FEATURED_LIMIT,
    products: ids.map((id) => byId.get(id)).filter(Boolean)
      .map((product: any) => ({ ...product, sellable_stock: product.is_active === true ? sellable.get(String(product.id)) || 0 : 0 })),
  };
}

async function featuredProductsSave(input: any) {
  const raw = Array.isArray(input.product_ids) ? input.product_ids : null;
  if (!raw) return { error: "featured_invalid", status: 400, message: "Envie a lista de destaques." };
  const ids = raw.map((id: unknown) => uuid(id));
  if (ids.some((id: string) => !id) || new Set(ids).size !== ids.length) return { error: "featured_invalid", status: 400, message: "A lista de destaques tem um produto repetido ou inválido." };
  if (ids.length > FEATURED_LIMIT) return { error: "featured_too_many", status: 400, message: "O limite é de " + FEATURED_LIMIT + " destaques." };
  const saved = await db.rpc("site_featured_products_save_v1", { p_ids: ids });
  if (saved.error) {
    if (String(saved.error.message || "").includes("featured_product_not_found")) return { error: "featured_product_not_found", status: 409, message: "Um dos produtos não existe mais. Atualize a página." };
    throw saved.error;
  }
  return { saved: true, ...(await featuredProductsList()) };
}

// Cestas compartilhadas pelo site: cada código com a validade e os pedidos que ele gerou.
const SHARED_LIMIT = 100;
const sharedCode = (value: unknown) => clean(value, 12).toUpperCase().replace(/[^A-Z0-9]/g, "");
async function sharedBasketsList() {
  const listed = await db.from("shared_baskets_v1")
    .select("code,size_key,price_cents,valid_on,share_count,open_count,created_at,reminders:shared_basket_reminders_v1(status,send_on,last_error)")
    .eq("retired", false).order("created_at", { ascending: false }).limit(SHARED_LIMIT);
  if (listed.error) throw listed.error;
  const rows: any[] = listed.data || [];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba" }).format(new Date());
  const byCode = new Map<string, any[]>();
  if (rows.length) {
    const found = await db.from("orders").select("id,order_number,status,cancelled_at,total,created_at,cart:checkout_snapshot->cart")
      .gte("created_at", rows[rows.length - 1].created_at).like("checkout_snapshot->>cart", "%share_code%")
      .order("created_at", { ascending: false }).limit(500);
    if (found.error) throw found.error;
    const valid = (found.data || []).filter((order: any) => !order.cancelled_at && String(order.status) !== "cancelled");
    for (const order of await attachPublicOrderCodes(valid)) {
      const codes = new Set((Array.isArray(order.cart) ? order.cart : []).map((line: any) => sharedCode(line?.share_code)).filter(Boolean));
      for (const code of codes as Set<string>) {
        byCode.set(code, [...(byCode.get(code) || []), { id: order.id, number: order.public_code || order.order_number, total: Number(order.total || 0), created_at: order.created_at }]);
      }
    }
  }
  return {
    limit: SHARED_LIMIT,
    baskets: rows.map((row) => ({
      ...row, expired: String(row.valid_on) < today,
      // O código pode ser usado de novo meses depois: só conta pedido feito a partir da criação dele.
      orders: (byCode.get(String(row.code)) || []).filter((order) => Date.parse(order.created_at) >= Date.parse(row.created_at)),
    })),
  };
}

// Produtos do código como a loja abre hoje, com as trocas do que ficou inativo.
async function sharedBasketDetail(input: any) {
  const code = sharedCode(input.code);
  if (!/^[A-Z]{2}[0-9]{2}$/.test(code)) return { error: "shared_basket_not_found", status: 404, message: "O código tem 2 letras e 2 números." };
  const resolved = await db.rpc("shared_basket_resolve_v1", { p_code: code, p_allow_expired: true });
  if (resolved.error) throw resolved.error;
  const share: any = resolved.data;
  if (share?.ok !== true) {
    return share?.error === "shared_basket_unavailable"
      ? { error: "shared_basket_unavailable", status: 409, message: "A cesta deste código está inativa." }
      : { error: "shared_basket_not_found", status: 404, message: "Não existe cesta com este código." };
  }
  const chosen = (share.components || []).flatMap((component: any) => component.options || []).filter((option: any) => Number(option.quantity) > 0);
  const products = await db.from("products").select("id,name,image_url").in("id", [...new Set(chosen.map((option: any) => String(option.product_id)))]);
  if (products.error) throw products.error;
  const byId = new Map((products.data || []).map((product: any) => [String(product.id), product]));
  return {
    code: share.code, price_cents: share.price_cents, valid_on: share.valid_on, swaps: share.swaps || [], removed: share.removed || [],
    products: chosen.map((option: any) => ({ quantity: Number(option.quantity), name: byId.get(String(option.product_id))?.name || "Produto", image_url: byId.get(String(option.product_id))?.image_url || "" })),
  };
}

async function extraShelvesAdminSave(input: any) {
  const floorsInput = Array.isArray(input.floors) ? input.floors.slice(0, 40) : null;
  const shelvesInput = Array.isArray(input.shelves) ? input.shelves.slice(0, 200) : null;
  if (!floorsInput || !shelvesInput) return { error: "extra_shelves_invalid", status: 400, message: "Envie os andares e as seções." };
  const before = await Promise.all([
    db.from("site_extra_floors").select("*"),
    db.from("site_extra_shelves").select("*"),
  ]);
  for (const result of before) if (result.error) throw result.error;
  const taken = new Set<string>();
  const floorKeyMap = new Map<string, string>();
  const floors = [] as any[];
  for (const [index, floor] of floorsInput.entries()) {
    const title = clean(floor?.title, 60);
    if (title.length < 2) return { error: "extra_floor_title_required", status: 400, message: "Dê um nome a cada andar." };
    const given = String(floor?.key || "");
    const key = EXTRA_SHELF_KEY.test(given) && !taken.has(given) ? (taken.add(given), given) : extraShelfSlug(title, taken);
    floorKeyMap.set(String(floor?.client_key || given || key), key);
    floors.push({ key, title, sort_order: (index + 1) * 10, is_active: floor?.is_active !== false, updated_at: new Date().toISOString() });
  }
  const shelfTaken = new Set<string>();
  const shelves = [] as any[];
  for (const [index, shelf] of shelvesInput.entries()) {
    const title = clean(shelf?.title, 60);
    if (title.length < 2) return { error: "extra_shelf_title_required", status: 400, message: "Dê um nome a cada seção." };
    const floorKey = floorKeyMap.get(String(shelf?.floor_key || ""));
    if (!floorKey) return { error: "extra_shelf_floor_invalid", status: 400, message: "A seção “" + title + "” está num andar que não existe mais." };
    const groups = extraShelfList(shelf?.groups);
    if (!groups.length) return { error: "extra_shelf_groups_required", status: 400, message: "Escolha a subcategoria da seção “" + title + "”." };
    const pattern = extraShelfPattern(shelf?.name_pattern);
    const exclude = extraShelfPattern(shelf?.name_exclude);
    if (pattern.error || exclude.error) return { error: "extra_shelf_pattern_invalid", status: 400, message: "As palavras da seção “" + title + "” têm um caractere inválido." };
    const given = String(shelf?.key || "");
    const key = EXTRA_SHELF_KEY.test(given) && !shelfTaken.has(given) ? (shelfTaken.add(given), given) : extraShelfSlug(title, shelfTaken);
    shelves.push({
      key, floor_key: floorKey, title, sort_order: (index + 1) * 10, is_active: shelf?.is_active !== false,
      groups, subgroups: extraShelfList(shelf?.subgroups), name_pattern: pattern.value, name_exclude: exclude.value,
      updated_at: new Date().toISOString(),
    });
  }
  const restore = async () => {
    await db.from("site_extra_shelves").delete().neq("key", "");
    await db.from("site_extra_floors").delete().neq("key", "");
    if ((before[0].data || []).length) await db.from("site_extra_floors").insert(before[0].data);
    if ((before[1].data || []).length) await db.from("site_extra_shelves").insert(before[1].data);
  };
  const keepFloors = floors.map((floor) => floor.key);
  const keepShelves = shelves.map((shelf) => shelf.key);
  const steps = [
    () => db.from("site_extra_floors").upsert(floors, { onConflict: "key" }),
    () => db.from("site_extra_shelves").upsert(shelves, { onConflict: "key" }),
    () => keepShelves.length
      ? db.from("site_extra_shelves").delete().not("key", "in", "(" + keepShelves.join(",") + ")")
      : db.from("site_extra_shelves").delete().neq("key", ""),
    () => keepFloors.length
      ? db.from("site_extra_floors").delete().not("key", "in", "(" + keepFloors.join(",") + ")")
      : db.from("site_extra_floors").delete().neq("key", ""),
  ];
  for (const step of steps) {
    const result = await step();
    if (result.error) { await restore(); throw result.error; }
  }
  // Confere se a vitrine ainda monta (uma palavra inválida para o banco derrubaria a vitrine).
  const check = await db.rpc("site_extra_shelves_v1");
  if (check.error) {
    await restore();
    return { error: "extra_shelves_check_failed", status: 400, message: "Uma das palavras usadas nas seções não é aceita. Nada foi alterado." };
  }
  return { saved: true, ...(await extraShelvesAdminList()) };
}

async function extraSectionsList() {
  const result = await db.from("basket_extra_themes")
    .select("id,name,sort_order,search_terms,sales_categories,is_active,created_at,updated_at")
    .order("sort_order").order("created_at");
  if (result.error) throw result.error;
  return { sections: result.data || [], categories: BASKET_EXTRA_SECTION_CATEGORIES };
}

async function extraSectionDelete(input: any) {
  const id = uuid(input.id);
  if (!id) return { error: "extra_section_invalid_id", status: 400 };
  const result = await db.from("basket_extra_themes").delete().eq("id", id).select("id").maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { error: "extra_section_not_found", status: 404 };
  return { id: result.data.id };
}

async function extraSectionsReorder(input: any) {
  if (!Array.isArray(input.ordered_ids)) return { error: "extra_section_order_invalid", status: 400 };
  const ids = input.ordered_ids.map((value: unknown) => uuid(value));
  if (ids.some((id: string) => !id) || new Set(ids).size !== ids.length) {
    return { error: "extra_section_order_invalid", status: 400 };
  }

  const columns = "id,name,sort_order,search_terms,sales_categories,is_active,created_at,updated_at";
  const current = await db.from("basket_extra_themes").select(columns).order("sort_order").order("created_at");
  if (current.error) throw current.error;
  const existing = current.data || [];
  const requestedIds = new Set(ids);
  if (existing.length !== ids.length || existing.some((row: any) => !requestedIds.has(String(row.id)))) {
    return { error: "extra_section_order_stale", status: 409 };
  }
  if (!ids.length) return { sections: [] };

  const byId = new Map<string, any>(existing.map((row: any) => [String(row.id), row] as [string, any]));
  const updatedAt = new Date().toISOString();
  const rows = ids.map((id: string, index: number) => ({
    ...byId.get(id),
    sort_order: (index + 1) * 10,
    updated_at: updatedAt,
  }));
  const result = await db.from("basket_extra_themes").upsert(rows, { onConflict: "id" })
    .select(columns).order("sort_order").order("created_at");
  if (result.error) throw result.error;
  return { sections: result.data || [] };
}

async function extraSectionSave(input: any) {
  const id = input.id ? uuid(input.id) : "";
  if (input.id && !id) return { error: "extra_section_invalid_id", status: 400 };
  const name = clean(input.name, 80);
  if (name.length < 2) return { error: "extra_section_name_required", status: 400 };

  const terms: string[] = [];
  const seenTerms = new Set<string>();
  const rawTerms = Array.isArray(input.search_terms) ? input.search_terms : [];
  for (const value of rawTerms) {
    const term = clean(value, 80);
    const normalized = term.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
    if (term.length < 2 || seenTerms.has(normalized)) continue;
    seenTerms.add(normalized);
    terms.push(term);
  }
  const isActive = typeof input.is_active === "boolean" ? input.is_active : true;
  if (terms.length > 20) return { error: "extra_section_too_many_terms", status: 400 };
  if (isActive && !terms.length) return { error: "extra_section_terms_required", status: 400 };

  const categories = [...new Set((Array.isArray(input.sales_categories) ? input.sales_categories : [])
    .map((value: any) => clean(value, 48).toLocaleLowerCase("pt-BR"))
    .filter((value: string) => value))];
  if (isActive && !categories.length) return { error: "extra_section_category_required", status: 400 };
  if (categories.some((category: string) => !BASKET_EXTRA_SECTION_CATEGORY_KEYS.has(category))) {
    return { error: "extra_section_invalid_category", status: 400 };
  }

  const row: any = {
    name,
    search_terms: terms,
    sales_categories: categories,
    is_active: isActive,
    updated_at: new Date().toISOString(),
  };
  let result: any;
  if (id) {
    result = await db.from("basket_extra_themes").update(row).eq("id", id)
      .select("id,name,sort_order,search_terms,sales_categories,is_active,created_at,updated_at").maybeSingle();
  } else {
    const last = await db.from("basket_extra_themes").select("sort_order")
      .order("sort_order", { ascending: false }).limit(1).maybeSingle();
    if (last.error) throw last.error;
    row.sort_order = Number(last.data?.sort_order || 0) + 10;
    result = await db.from("basket_extra_themes").insert(row)
      .select("id,name,sort_order,search_terms,sales_categories,is_active,created_at,updated_at").maybeSingle();
  }
  if (result.error) throw result.error;
  if (!result.data) return { error: "extra_section_not_found", status: 404 };
  return { section: result.data };
}

async function beginBlingOauth() {
  const creds = await db.rpc("get_bling_api_credentials_v1");
  if (creds.error) return { error: "credentials_lookup_failed", status: 500 };
  const clientId = clean(creds.data?.client_id, 500);
  if (!clientId) return { error: "bling_client_id_missing", status: 409 };

  const state = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const nonceSha256 = await sha256Hex(new TextEncoder().encode(state));
  const saved = await db.rpc("merge_bling_hub_runtime_metadata_v2", {
    p_patch: {
      oauth_exchange_v1: {
        expires_at: expiresAt,
        consumed_at: null,
        last_result: "pending",
        nonce_sha256: nonceSha256,
        return_to: "site_admin",
      },
    },
  });
  if (saved.error) return { error: "oauth_state_persist_failed", status: 500 };

  const authorization = new URL("https://www.bling.com.br/Api/v3/oauth/authorize");
  authorization.searchParams.set("response_type", "code");
  authorization.searchParams.set("client_id", clientId);
  authorization.searchParams.set("state", state);
  return {
    authorization_url: authorization.toString(),
    expires_at: expiresAt,
    redirect_url: "https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/admin-service-intelligence-v1",
  };
}

function adminOperatorName(access: any) {
  const name = clean(access?.name, 80);
  if (name) return name;
  const email = clean(access?.email, 120);
  if (email) return email;
  return access?.kind === "user" ? "Administrador" : "Admin (código de acesso)";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (!["GET", "POST"].includes(req.method)) return json(req, { ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json(req, { ok: false, error: "server_config" }, 500);
  const origin = req.headers.get("origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) return json(req, { ok: false, error: "origin_not_allowed" }, 403);
  const adminAccess = await verifyAdminRequest(req);
  const adminCodeStatus = adminAccess.status;
  if (adminCodeStatus === "not_configured") return json(req, { ok: false, error: "admin_auth_not_configured" }, 503);
  if (adminCodeStatus !== "valid") return json(req, { ok: false, error: "admin_code_invalid" }, 401);

  let action = "";
  try {
    const url = new URL(req.url);
    const urlAction = clean(url.searchParams.get("action"), 40);
    let body: any = {};
    if (req.method === "POST" && urlAction === "whatsapp_conversation_send_media") {
      const contentLength = Number(req.headers.get("content-length") || 0);
      if (Number.isFinite(contentLength) && contentLength > 26 * 1024 * 1024) {
        return json(req, { ok: false, error: "media_file_too_large" }, 413);
      }
      let form: FormData;
      try { form = await req.formData(); }
      catch { return json(req, { ok: false, error: "invalid_multipart" }, 400); }
      body = {
        action: urlAction,
        conversation_id: form.get("conversation_id"),
        idempotency_key: form.get("idempotency_key"),
        caption: form.get("caption"),
        file: form.get("file"),
      };
    } else if (req.method === "POST") {
      try { body = await req.json(); }
      catch { return json(req, { ok: false, error: "invalid_json" }, 400); }
    }
    const input = { ...Object.fromEntries(url.searchParams.entries()), ...body };
    action = clean(input.action, 40);
    if (req.method === "GET" && action === "admin_auth_check") return json(req, { ok: true });
    let result: any;
    if (req.method === "POST" && action === "bling_oauth_begin") result = await beginBlingOauth();
    else if (req.method === "POST" && action === "whatsapp_overview") result = await whatsappOverview();
    else if (req.method === "POST" && action === "whatsapp_conversation_list") result = await whatsappConversationList(input);
    else if (req.method === "POST" && action === "whatsapp_labels_list") result = await whatsappLabelsList();
    else if (req.method === "POST" && action === "whatsapp_label_save") result = await whatsappLabelSave(input);
    else if (req.method === "POST" && action === "whatsapp_label_deactivate") result = await whatsappLabelDeactivate(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_labels_set") result = await whatsappConversationLabelsSet(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_messages") result = await whatsappConversationMessages(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_message_statuses") result = await whatsappConversationMessageStatuses(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_send_status") result = await whatsappConversationSendStatus(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_send_text") result = await whatsappConversationSendText(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_send_media") result = await whatsappConversationSendMedia(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_media") result = await whatsappConversationMedia(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_favorite") result = await whatsappConversationFavorite(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_mark_read") result = await whatsappConversationMarkRead(input);
    else if (req.method === "POST" && action === "whatsapp_quick_replies_list") result = await whatsappQuickRepliesList();
    else if (req.method === "POST" && action === "whatsapp_quick_reply_save") result = await whatsappQuickReplySave(input);
    else if (req.method === "POST" && action === "whatsapp_quick_reply_delete") result = await whatsappQuickReplyDelete(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_ana_mode") result = await whatsappConversationAnaMode(input);
    else if (req.method === "POST" && action === "whatsapp_conversation_order_override") result = await whatsappConversationOrderOverride(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_draft_load") result = await whatsappCampaignDraftLoad(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_draft_create") result = await whatsappCampaignDraftCreate(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_draft_update") result = await whatsappCampaignDraftUpdate(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_preview") result = await whatsappCampaignPreview(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_content_preview") result = await whatsappCampaignContentPreview(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_snapshot") result = await whatsappCampaignSnapshot(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_transition") result = await whatsappCampaignTransition(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_schedule") result = await whatsappCampaignSchedule(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_pause") result = await whatsappCampaignPause(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_cancel") result = await whatsappCampaignCancel(input);
    else if (req.method === "POST" && action === "whatsapp_campaign_manual_batch") result = await whatsappCampaignManualBatch(input);
    else if (req.method === "POST" && action === "whatsapp_ana_admin_save_draft") result = await whatsappAnaAdminSaveDraft(input);
    else if (req.method === "POST" && action === "whatsapp_ana_admin_test") result = await whatsappAnaAdminTest(input);
    else if (req.method === "POST" && action === "whatsapp_ana_admin_publish") result = await whatsappAnaAdminPublish(input);
    else if (req.method === "POST" && action === "whatsapp_ana_admin_rollback") result = await whatsappAnaAdminRollback(input);
    else if (req.method === "POST" && action === "whatsapp_ana_pause_channel") result = await whatsappAnaPauseChannel(input);
    else if (req.method === "POST" && action === "whatsapp_ana_admin_status") result = await whatsappAnaAdminStatus();
    else if (req.method === "POST" && action === "whatsapp_ana_switches") result = await anaSwitchesList();
    else if (req.method === "POST" && action === "whatsapp_ana_voice") result = await anaVoiceGet();
    else if (req.method === "POST" && action === "whatsapp_ana_voice_sample") result = await anaVoiceSample(input);
    else if (req.method === "POST" && action === "whatsapp_ana_voice_set") result = await anaVoiceSet(input);
    else if (req.method === "POST" && action === "whatsapp_ana_switch_set") result = await anaSwitchSet(input);
    else if (req.method === "POST" && action === "customer_search_name") result = await customerSearchName(input);
    else if (req.method === "POST" && action === "customer_addresses_list") result = await customerAddressesList(input);
    else if (req.method === "POST" && action === "customer_address_manage") result = await customerAddressManage(input);
    else if (req.method === "POST" && action === "customer_lookup") result = await customerLookup(input);
    else if (req.method === "POST" && action === "customer_create") result = await customerCreate(input);
    else if (req.method === "POST" && action === "customer_save") result = await customerSave(input);
    else if (req.method === "POST" && action === "customer_delete") result = await customerDelete(input);
    else if (req.method === "GET" && action === "baskets") {
      const status = ["active", "inactive", "all"].includes(input.status) ? input.status : "active";
      result = await basketList(status);
    }
    else if (req.method === "GET" && action === "basket_grid") result = await basketGridList({ publicCheck: true });
    else if (req.method === "POST" && action === "quick_balance_lookup") result = await quickBalanceLookup(input);
    else if (req.method === "POST" && action === "quick_balance_save") result = await quickBalanceSave(input);
    else if (req.method === "GET" && action === "products") result = await productSearch(input);
    else if (req.method === "POST" && action === "product_save") result = await productSave(input);
    else if (req.method === "POST" && action === "product_rename") result = await productRename(input);
    else if (req.method === "POST" && action === "daily_offers") result = await dailyOffers(input);
    else if (req.method === "POST" && action === "product_set_active") result = await productSetActive(input);
    else if (req.method === "POST" && action === "product_set_most_sold") result = await productSetMostSold(input);
    else if (req.method === "POST" && action === "basket_save") result = await basketSave(input);
    else if (req.method === "POST" && action === "basket_grid_save") result = await basketGridSave(input, { operator: adminOperatorName(adminAccess), source: "editor" });
    else if (req.method === "GET" && action === "basket_grid_history") result = await basketGridHistoryList();
    else if (req.method === "GET" && action === "basket_grid_history_get") result = await basketGridHistoryGet(input);
    else if (req.method === "GET" && action === "basket_alerts") result = await basketAlerts();
    else if (req.method === "GET" && action === "basket_manage_list") result = await basketManageList();
    else if (req.method === "POST" && action === "basket_meta_save") result = await basketMetaSave(input);
    else if (req.method === "POST" && action === "basket_reorder") result = await basketReorder(input);
    else if (req.method === "POST" && action === "basket_grid_include") result = await basketGridInclude(input);
    else if (req.method === "POST" && action === "basket_grid_create") result = await basketGridCreate(input);
    else if (req.method === "POST" && action === "basket_public_sync") result = await basketPublicSync();
    else if (req.method === "POST" && action === "extra_sections_list") result = await extraSectionsList();
    else if (req.method === "POST" && action === "extra_shelves_admin_list") result = await extraShelvesAdminList();
    else if (req.method === "POST" && action === "extra_shelves_admin_save") result = await extraShelvesAdminSave(input);
    else if (req.method === "POST" && action === "today_summary") result = await todaySummary();
    else if (req.method === "POST" && action === "shared_baskets_list") result = await sharedBasketsList();
    else if (req.method === "POST" && action === "shared_basket_detail") result = await sharedBasketDetail(input);
    else if (req.method === "POST" && action === "featured_products_list") result = await featuredProductsList();
    else if (req.method === "POST" && action === "featured_products_save") result = await featuredProductsSave(input);
    else if (req.method === "POST" && action === "builder_categories_admin_list") result = await builderCategoriesAdminList();
    else if (req.method === "POST" && action === "builder_categories_admin_save") result = await builderCategoriesAdminSave(input);
    else if (req.method === "POST" && action === "extra_section_save") result = await extraSectionSave(input);
    else if (req.method === "POST" && action === "extra_section_delete") result = await extraSectionDelete(input);
    else if (req.method === "POST" && action === "extra_sections_reorder") result = await extraSectionsReorder(input);
    else if (req.method === "POST" && action === "basket_set_active") result = await basketSetActive(input, { operator: adminOperatorName(adminAccess) });
    else if (req.method === "GET" && action === "orders_list") result = await ordersList(input);
    else if (req.method === "GET" && action === "postsale_report") result = await postsaleReport(input);
    else if (req.method === "GET" && action === "fiscal_invoices") result = await fiscalInvoicesList(input);
    else if (req.method === "GET" && action === "fiscal_invoice_pdf") result = await fiscalInvoicePdf(input);
    else if (req.method === "GET" && action === "purchase_xml_list") result = await purchaseXmlList(input);
    else if (req.method === "GET" && action === "purchase_xml_download") result = await purchaseXmlDownload(input);
    else if (req.method === "POST" && action === "purchase_xml_import") result = await purchaseXmlImport(input);
    else if (req.method === "GET" && action === "order_detail") result = await orderDetail(input);
    else if (req.method === "GET" && action === "order_find") result = await orderFindByCode(input);
    else if (req.method === "GET" && action === "label_volumes_get") result = await labelVolumesGet();
    else if (req.method === "POST" && action === "label_volumes_save") result = await labelVolumesSave(input);
    else if (req.method === "GET" && action === "order_separation") result = await orderSeparation(input);
    else if (req.method === "POST" && action === "order_confirm") result = await confirmStorefrontOrder(input);
    else if (req.method === "POST" && action === "order_set_separator") result = await setOrderSeparator(input);
    else if (req.method === "POST" && action === "order_separation_item") result = await setOrderSeparationItem(input);
    else if (req.method === "POST" && action === "order_complete_separation") result = await completeOrderSeparation(input);
    else if (req.method === "POST" && action === "order_resend_bling") result = await resendOrderToBling(input);
    else if (req.method === "POST" && action === "order_replace_pending") result = await replacePendingProduct(input);
    else if (req.method === "POST" && action === "order_edit_item") result = await editOrderItem(input, adminAccess.name || (adminAccess.kind === "user" ? "Administrador" : "Admin"));
    else if (req.method === "POST" && action === "order_send_customer_message") result = await sendOrderToCustomer(input);
    else if (req.method === "POST" && action === "order_invoice_whatsapp") result = await resendInvoiceWhatsapp(input);
    else if (req.method === "POST" && action === "order_duplicate") result = await duplicateOrder(input, adminAccess.name || (adminAccess.kind === "user" ? "Administrador" : "Admin"));
    else if (req.method === "POST" && action === "order_adjust_total") result = await adjustOrderTotal(input, adminAccess.name || (adminAccess.kind === "user" ? "Administrador" : "Admin"));
    else if (req.method === "POST" && action === "print_jobs_claim") result = await printJobsClaim(input);
    else if (req.method === "POST" && action === "print_jobs_finish") result = await printJobsFinish(input);
    else if (req.method === "POST" && action === "order_cancel") result = await cancelSiteOrder(input, adminAccess.name || (adminAccess.kind === "user" ? "Administrador" : "Admin"));
    else if (req.method === "POST" && action === "order_mark_delivered") result = await markOrderDelivered(input);
    else return json(req, { ok: false, error: "action_invalid" }, 400);

    if (result?.error) return json(req, { ok: false, ...result }, Number(result.status || 400));
    return json(req, { ok: true, ...result });
  } catch (error) {
    console.error("site-admin-v1", error);
    const response = errorResponse(error, action);
    return json(req, { ok: false, ...response }, response.status);
  }
});

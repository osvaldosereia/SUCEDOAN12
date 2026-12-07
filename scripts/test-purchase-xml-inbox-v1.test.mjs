import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZip, collectXmlFiles, chunk, fileOutcome, summarizeRun, reasonText, filterDocuments, summarizeDocuments, groupByIssueDay, localDay, dayText, BATCH, MAX_FILES } from "../site/admin/purchase-xml-report.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const KEY = "51261051385335000106550010000005171416702752";
const xml = (n) => `<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe><infNFe Id="NFe${KEY}"><ide><nNF>${n}</nNF></ide><emit><xNome>FORNECEDOR ÁÉ ${n}</xNome></emit></infNFe></NFe></nfeProc>`;

function makeZip(files, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pxml-"));
  mkdirSync(join(dir, "src", "sub"), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, "src", name), content);
  const out = join(dir, "out.zip");
  execFileSync("python3", ["-c", `
import zipfile,sys,os
src,out,stored=sys.argv[1],sys.argv[2],sys.argv[3]=="1"
with zipfile.ZipFile(out,"w",zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED) as z:
    for root,_,names in os.walk(src):
        for n in names:
            p=os.path.join(root,n); z.write(p,os.path.relpath(p,src))
`, join(dir, "src"), out, extra.stored ? "1" : "0"]);
  return new Uint8Array(readFileSync(out));
}

test("ZIP com deflate: lê só os XMLs e ignora o resto", async () => {
  const zip = makeZip({ "a.xml": xml(1), "sub/b.xml": xml(2), "leia-me.txt": "oi" });
  const rows = await readZip(zip);
  assert.deepEqual(rows.map((r) => r.name).sort(), ["a.xml", "sub/b.xml"]);
  assert.match(new TextDecoder().decode(rows.find((r) => r.name === "a.xml").bytes), /FORNECEDOR ÁÉ 1/);
});

test("ZIP sem compressão também é lido", async () => {
  const rows = await readZip(makeZip({ "a.xml": xml(7) }, { stored: true }));
  assert.equal(rows.length, 1);
  assert.match(new TextDecoder().decode(rows[0].bytes), /nNF>7</);
});

test("arquivo que não é ZIP válido dá erro claro", async () => {
  await assert.rejects(() => readZip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24])), /zip_invalid/);
});

test("arquivos soltos e ZIP viram uma lista só", async () => {
  const file = (name, content) => ({ name, arrayBuffer: async () => (typeof content === "string" ? new TextEncoder().encode(content) : content).buffer.slice(0) });
  const zipBytes = makeZip({ "z1.xml": xml(3), "z2.xml": xml(4) });
  const rows = await collectXmlFiles([file("nota.xml", xml(1)), file("foto.png", "x"), file("lote.zip", zipBytes)]);
  assert.deepEqual(rows.map((r) => r.name).sort(), ["foto.png", "nota.xml", "z1.xml", "z2.xml"]);
  assert.equal(rows.find((r) => r.name === "foto.png").error, "not_xml");
  assert.equal(rows.filter((r) => r.xml).length, 3);
  assert.ok(rows.find((r) => r.name === "z1.xml").xml.includes("FORNECEDOR"));
});

test("lotes de 10 e resultados por arquivo", () => {
  assert.equal(BATCH, 10);
  assert.equal(MAX_FILES, 300);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(chunk(Array.from({ length: 25 }, (_, i) => i)).length, 3);
  assert.equal(fileOutcome({ ok: true }).kind, "new");
  assert.equal(fileOutcome({ ok: true, duplicate: true }).kind, "duplicate");
  assert.equal(fileOutcome({ ok: false, error: "invalid_nfe_key" }).kind, "error");
  assert.match(reasonText("nfe_not_authorized"), /não autorizada/i);
  assert.match(reasonText("xml_storage_failed:abc"), /guardar/);
  assert.deepEqual(summarizeRun([{ ok: true }, { ok: true, duplicate: true }, { ok: false, error: "x" }, { ok: true }]), { total: 4, created: 2, duplicate: 1, error: 1 });
});

test("lista do mês: busca, totais e dias no horário de Cuiabá", () => {
  const docs = [
    { id: "1", number: "302249", supplier_name: "SENDAS DISTRIBUIDORA S/A", supplier_document: "06057223029153", total: 100.5, issued_at: "2026-12-05T01:30:00Z" },
    { id: "2", number: "3250158", supplier_name: "SE DISTRIBUIDORA DE ALIMENTOS", supplier_document: "06189300000147", total: 50.25, issued_at: "2026-12-04T15:00:00Z" },
  ];
  assert.equal(filterDocuments(docs, "sendas").length, 1);
  assert.equal(filterDocuments(docs, "06.189.300/0001-47").length, 1);
  assert.equal(filterDocuments(docs, "3250158").length, 1);
  assert.equal(filterDocuments(docs, "").length, 2);
  assert.deepEqual(summarizeDocuments(docs), { count: 2, total: 150.75, suppliers: 2 });
  assert.equal(localDay("2026-12-05T01:30:00Z"), "2026-12-04");
  const groups = groupByIssueDay(docs);
  assert.deepEqual(groups.map((g) => g.day), ["2026-12-04"]);
  assert.equal(groups[0].docs.length, 2);
  assert.equal(dayText("2026-12-04"), "04/12/2026");
});

test("servidor: importador só com acesso interno, listagem e download protegidos", () => {
  const importer = read("../supabase/functions/admin-service-intelligence-v1/purchase-xml-v1/index.ts");
  assert.match(importer, /action==="xml_inbox_import"\)\{\s*if\(!a\.internal\)return js\(req,\{ok:false,error:"internal_only"\},403\)/);
  const hub = read("../supabase/functions/admin-service-intelligence-v1/index.ts");
  assert.match(hub, /subaction==="purchase_xml_inbox_import"/);
  const site = read("../supabase/functions/site-admin-v1/index.ts");
  assert.match(site, /action === "purchase_xml_import"\) result = await purchaseXmlImport/);
  assert.match(site, /action === "purchase_xml_list"\) result = await purchaseXmlList/);
  assert.match(site, /action === "purchase_xml_download"\) result = await purchaseXmlDownload/);
  assert.match(site, /PURCHASE_XML_MAX_FILES = 10/);
  assert.match(site, /createSignedUrl\(doc\.data\.storage_path, 300/);
  const html = read("../site/admin/index.html");
  assert.match(html, /data-view="purchase-xml"/);
  assert.match(html, /data-panel="purchase-xml"/);
  assert.match(read("../site/admin/admin.js"), /name === "purchase-xml"\) window\.DonaPurchaseXmlAdmin\?\.load\(\)/);
});

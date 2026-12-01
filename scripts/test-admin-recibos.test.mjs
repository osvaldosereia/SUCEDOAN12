import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/receipts-admin.js", import.meta.url), "utf8");
const window = {};
runInNewContext(source, { window, document: { getElementById() { return null; } }, Intl, Math, Number, String, Array, Object, Promise, Date, Map });
const { amountInWords, parseMoney } = window.DonaReceiptsAdmin;

test("valor por extenso em reais e centavos", () => {
  const cases = new Map([
    [0.5, "cinquenta centavos"], [1, "um real"], [1.01, "um real e um centavo"], [2, "dois reais"],
    [19.9, "dezenove reais e noventa centavos"], [21, "vinte e um reais"], [100, "cem reais"], [101, "cento e um reais"],
    [110, "cento e dez reais"], [999.99, "novecentos e noventa e nove reais e noventa e nove centavos"],
    [1000, "mil reais"], [1100, "mil e cem reais"], [2005, "dois mil e cinco reais"], [12000, "doze mil reais"],
    [21000, "vinte e um mil reais"], [1234.56, "mil duzentos e trinta e quatro reais e cinquenta e seis centavos"],
    [89.9, "oitenta e nove reais e noventa centavos"], [410, "quatrocentos e dez reais"],
    [1000000, "um milhão de reais"], [2000000, "dois milhões de reais"], [1000001, "um milhão e um reais"],
    [1500000, "um milhão e quinhentos mil reais"],
    [1234567, "um milhão, duzentos e trinta e quatro mil quinhentos e sessenta e sete reais"],
  ]);
  for (const [value, words] of cases) assert.equal(amountInWords(value), words, String(value));
});

test("valor digitado é lido com vírgula, ponto e símbolo", () => {
  assert.equal(parseMoney("1.234,56"), 1234.56);
  assert.equal(parseMoney("R$ 80,5"), 80.5);
  assert.equal(parseMoney("10"), 10);
  assert.equal(parseMoney("1234.56"), 1234.56);
  assert.equal(parseMoney("abc"), 0);
  assert.equal(parseMoney(""), 0);
});
